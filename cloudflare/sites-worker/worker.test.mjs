/* global Request */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { candidates } from './paths.js';
import worker from './worker.js';

test('clean URLs map to index files', () => {
  assert.deepEqual(candidates('/'), ['index.html']);
  assert.deepEqual(candidates('/about'), ['about', 'about/index.html', 'about.html']);
  assert.deepEqual(candidates('/blog/'), ['blog/index.html']);
  assert.deepEqual(candidates('/a/abc/logo.png'), ['a/abc/logo.png', 'a/abc/logo.png/index.html', 'a/abc/logo.png.html']);
});

test('refuses traversal and the manifest', () => {
  assert.deepEqual(candidates('/../other/index.html'), []);
  assert.deepEqual(candidates('/%2e%2e/x'), []);
  assert.deepEqual(candidates('/_manifest.json'), []);
});

function fakeBucket(objects) {
  return {
    async get(key) {
      if (!(key in objects)) return null;
      const body = objects[key];
      return {
        body,
        httpEtag: '"e"',
        writeHttpMetadata(h) { h.set('content-type', key.endsWith('.json') ? 'application/json' : 'text/html'); },
        async json() { return JSON.parse(body); },
      };
    },
  };
}

test('serves the site of the hostname, and only that site', async () => {
  const env = { SITES: fakeBucket({
    'hosts/alpha.yellysites.hu': JSON.stringify({ tenantId: 'A' }),
    'hosts/beta.yellysites.hu': JSON.stringify({ tenantId: 'B' }),
    'sites/A/index.html': 'alpha home',
    'sites/A/about/index.html': 'alpha about',
    'sites/B/index.html': 'beta home',
  }) };
  const get = async (url) => worker.fetch(new Request(url), env);

  assert.equal(await (await get('https://alpha.yellysites.hu/')).text(), 'alpha home');
  assert.equal(await (await get('https://alpha.yellysites.hu/about')).text(), 'alpha about');
  assert.equal(await (await get('https://beta.yellysites.hu/')).text(), 'beta home');
  assert.equal((await get('https://beta.yellysites.hu/about')).status, 404);
  assert.equal((await get('https://unknown.yellysites.hu/')).status, 404);
  assert.equal((await worker.fetch(new Request('https://alpha.yellysites.hu/', { method: 'POST' }), env)).status, 405);
});

test('a root domain redirects to its www address, keeping the path', async () => {
  const env = { SITES: fakeBucket({
    'hosts/www.kovacs.hu': JSON.stringify({ tenantId: 'A' }),
    'hosts/kovacs.hu': JSON.stringify({ tenantId: 'A', redirectTo: 'www.kovacs.hu' }),
    'sites/A/index.html': 'home',
  }) };
  const res = await worker.fetch(new Request('https://kovacs.hu/rolunk?x=1'), env);
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), 'https://www.kovacs.hu/rolunk?x=1');
  assert.equal(await (await worker.fetch(new Request('https://www.kovacs.hu/'), env)).text(), 'home');
});

test('the files host serves uploaded files with their cache header, nothing outside assets/', async () => {
  const env = { SITES: fakeBucket({
    'assets/T1/images/logo.webp': 'img',
    'sites/T1/index.html': 'secret-ish',
  }) };
  const res = await worker.fetch(new Request('https://files.yelly.hu/T1/images/logo.webp'), env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'img');
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.match(res.headers.get('content-security-policy'), /sandbox/);
  assert.equal((await worker.fetch(new Request('https://files.yelly.hu/../sites/T1/index.html'), env)).status, 404);
  assert.equal((await worker.fetch(new Request('https://files.yelly.hu/T1/%2e%2e/x'), env)).status, 404);
  assert.equal((await worker.fetch(new Request('https://files.yelly.hu/T1/missing.png'), env)).status, 404);
});

test('a suspended site answers 503 on every address, without showing its pages', async () => {
  const env = { SITES: fakeBucket({
    'hosts/paused.yellysites.hu': JSON.stringify({ suspended: true, site: 'P' }),
    'sites/P/index.html': 'still stored',
  }) };
  for (const path of ['/', '/about']) {
    const res = await worker.fetch(new Request(`https://paused.yellysites.hu${path}`), env);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(await res.text(), /still stored/);
  }
});

test('the cron trigger calls the uptime check with the secret, and reports a failure', async () => {
  const real = globalThis.fetch;
  const calls = [];
  let status = 200;
  globalThis.fetch = async (url, init) => { calls.push([url, init.headers.authorization]); return { status }; };
  try {
    await worker.scheduled({}, {});
    assert.equal(calls.length, 0);
    const env = { APP_URL: 'https://www.yelly.hu/', CRON_SECRET: 's' };
    await worker.scheduled({}, env);
    assert.deepEqual(calls, [['https://www.yelly.hu/api/cron/uptime', 'Bearer s']]);
    status = 307;
    await assert.rejects(worker.scheduled({}, env), /307/);
  } finally {
    globalThis.fetch = real;
  }
});
