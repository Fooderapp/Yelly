/* global Request, Response, Headers, URL */
/**
 * Yelly sites Worker: serves every published site from one R2 bucket.
 *
 *   hosts/<hostname>          {"tenantId": "..."}  which site a hostname serves
 *   sites/<tenantId>/<path>   the site's files, written by the builder's Publish
 *
 * Clean URLs: /about serves sites/<id>/about/index.html.
 */

import { candidates } from './paths.js';

const HOST_TTL_MS = 60_000;
const hostCache = new Map();

async function tenantFor(env, host) {
  const hit = hostCache.get(host);
  if (hit && hit.expires > Date.now()) return hit.tenantId;
  const obj = await env.SITES.get(`hosts/${host}`);
  let tenantId = null;
  if (obj) {
    try {
      tenantId = (await obj.json()).tenantId ?? null;
    } catch {
      tenantId = null;
    }
  }
  if (hostCache.size > 10_000) hostCache.clear();
  hostCache.set(host, { tenantId, expires: Date.now() + (tenantId ? HOST_TTL_MS : 10_000) });
  return tenantId;
}

function respond(obj, status = 200, method = 'GET') {
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('x-content-type-options', 'nosniff');
  return new Response(method === 'HEAD' ? null : obj.body, { status, headers });
}

function notFoundPage(message) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
    `<title>Not found</title><body style="font-family:system-ui;display:grid;place-items:center;min-height:90vh;color:#444">` +
    `<p>${message}</p></body>`,
    { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    }
    const url = new URL(request.url);
    const host = url.hostname.toLowerCase();

    const tenantId = await tenantFor(env, host);
    if (!tenantId) return notFoundPage('This site has not been published yet.');

    const root = `sites/${tenantId}/`;
    for (const key of candidates(url.pathname)) {
      const ifNoneMatch = request.headers.get('if-none-match');
      const obj = await env.SITES.get(root + key, ifNoneMatch ? { onlyIf: { etagDoesNotMatch: ifNoneMatch } } : {});
      if (!obj) continue;
      if (!('body' in obj)) return new Response(null, { status: 304, headers: { etag: obj.httpEtag } });
      return respond(obj, 200, request.method);
    }

    // The site's own 404 page, if it has one.
    for (const key of ['404/index.html', '404.html']) {
      const obj = await env.SITES.get(root + key);
      if (obj) return respond(obj, 404, request.method);
    }
    return notFoundPage('Page not found.');
  },
};
