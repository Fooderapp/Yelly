/* global Request, Response, Headers, URL, fetch */
/**
 * Yelly sites Worker: serves every published site from one R2 bucket.
 *
 *   hosts/<hostname>          {"tenantId": "...", "redirectTo"?: "www.example.hu"}
 *                             which site a hostname serves, or where it redirects
 *                             (a customer's root domain → its www address);
 *                             {"suspended": true} while the site is offline
 *   sites/<tenantId>/<path>   the site's files, written by the builder's Publish
 *
 *   assets/<tenantId>/<path>  files uploaded in the builder, served on the files
 *                             host: https://files.<sites domain>/<tenantId>/<path>
 *
 * Clean URLs: /about serves sites/<id>/about/index.html.
 *
 * Its cron trigger starts the builder's uptime check (variables APP_URL, the
 * builder's address, and CRON_SECRET, the same as in Vercel).
 */

import { candidates } from './paths.js';

const HOST_TTL_MS = 60_000;
const hostCache = new Map();

async function siteFor(env, host) {
  const hit = hostCache.get(host);
  if (hit && hit.expires > Date.now()) return hit.site;
  const obj = await env.SITES.get(`hosts/${host}`);
  let site = null;
  if (obj) {
    try {
      const value = await obj.json();
      if (value.suspended) site = { suspended: true };
      else if (value.tenantId) site = { tenantId: value.tenantId, redirectTo: value.redirectTo ?? null };
    } catch {
      site = null;
    }
  }
  if (hostCache.size > 10_000) hostCache.clear();
  hostCache.set(host, { site, expires: Date.now() + (site ? HOST_TTL_MS : 10_000) });
  return site;
}

function respond(obj, status = 200, method = 'GET') {
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('x-content-type-options', 'nosniff');
  return new Response(method === 'HEAD' ? null : obj.body, { status, headers });
}

/** Uploaded files: files.<domain>/<tenantId>/<path> → assets/<tenantId>/<path>. */
async function serveFile(request, env, url) {
  let key;
  try {
    key = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  } catch {
    return new Response('Not found', { status: 404 });
  }
  if (!key || key.split('/').some((s) => s === '..' || s === '.') || key.split('/').length < 2) {
    return new Response('Not found', { status: 404 });
  }
  const obj = await env.SITES.get(`assets/${key}`);
  if (!obj) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  if (!headers.has('cache-control')) headers.set('cache-control', 'public, max-age=3600');
  headers.set('etag', obj.httpEtag);
  // Fonts and images are used from other origins (the builder, customer domains).
  headers.set('access-control-allow-origin', '*');
  headers.set('x-content-type-options', 'nosniff');
  // An uploaded HTML or SVG file must not run as a page on this host.
  headers.set('content-security-policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
  return new Response(request.method === 'HEAD' ? null : obj.body, { headers });
}

function notFoundPage(message) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
    `<title>Not found</title><body style="font-family:system-ui;display:grid;place-items:center;min-height:90vh;color:#444">` +
    `<p>${message}</p></body>`,
    { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}

function unavailablePage() {
  return new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<title>Az oldal jelenleg nem elérhető</title><body style="font-family:system-ui;display:grid;place-items:center;min-height:90vh;color:#444;text-align:center">' +
    '<div><p>Ez az oldal jelenleg nem elérhető.</p><p lang="en">This site is currently unavailable.</p></div></body>',
    { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '86400' } },
  );
}

export default {
  async scheduled(_event, env) {
    if (!env.APP_URL || !env.CRON_SECRET) return;
    const res = await fetch(`${env.APP_URL.replace(/\/+$/, '')}/api/cron/uptime`, {
      headers: { authorization: `Bearer ${env.CRON_SECRET}` },
      // A redirect to another host would drop the secret: APP_URL must be the final address.
      redirect: 'manual',
    });
    if (res.status !== 200) throw new Error(`Uptime check answered ${res.status}`);
  },

  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    }
    const url = new URL(request.url);
    const host = url.hostname.toLowerCase();

    if (host.startsWith('files.')) return serveFile(request, env, url);

    const site = await siteFor(env, host);
    if (!site) return notFoundPage('This site has not been published yet.');
    if (site.suspended) return unavailablePage();
    if (site.redirectTo && /^[a-z0-9.-]+$/.test(site.redirectTo) && site.redirectTo !== host) {
      return Response.redirect(`https://${site.redirectTo}${url.pathname}${url.search}`, 301);
    }
    const { tenantId } = site;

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
