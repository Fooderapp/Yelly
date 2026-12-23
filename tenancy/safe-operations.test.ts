import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { SiteStore } from './hosting/store';
import type { UptimeRow } from './uptime/monitor';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const USER = 'eeeeeeee-0000-4000-8000-000000000005';

function memoryStore() {
  const data = new Map<string, string>();
  const store: SiteStore = {
    get: async (key) => data.get(key) ?? null,
    put: async (key, body) => { data.set(key, body.toString()); },
    copy: async (from, to) => {
      if (!data.has(from)) throw new Error(`missing ${from}`);
      data.set(to, data.get(from) as string);
    },
    remove: async (keys) => { keys.forEach((k) => data.delete(k)); },
    list: async (prefix) => [...data.keys()].filter((k) => k.startsWith(prefix)),
  };
  return { store, data };
}

type Row = Record<string, unknown>;
/** The Supabase calls these modules make, over plain arrays. */
function fakeDb(tables: Record<string, Row[]>, users: Array<{ id: string; app_metadata: Row }> = []) {
  const from = (table: string) => {
    let rows = tables[table] ?? [];
    let patch: Row | null = null;
    let remove = false;
    const q: Row = {
      select: () => q, order: () => q,
      eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q; },
      neq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] !== v); return q; },
      in: (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return q; },
      or: () => q,
      update: (p: Row) => { patch = p; return q; },
      delete: () => { remove = true; return q; },
      upsert: async (list: Row[]) => {
        for (const row of list) {
          tables[table] = [...(tables[table] ?? []).filter((r) => r.tenant_id !== row.tenant_id), row];
        }
        return { error: null };
      },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (done: (r: unknown) => unknown) => {
        if (patch) rows.forEach((r) => Object.assign(r, patch));
        if (remove) tables[table] = tables[table].filter((r) => !rows.includes(r));
        return Promise.resolve({ data: rows, count: rows.length, error: null }).then(done);
      },
    };
    return q;
  };
  const client = {
    from,
    auth: { admin: {
      listUsers: async () => ({ data: { users }, error: null }),
      getUserById: async (id: string) => ({ data: { user: users.find((u) => u.id === id) ?? null }, error: null }),
      updateUserById: async (id: string, a: { app_metadata: Row }) => {
        const user = users.find((u) => u.id === id)!;
        user.app_metadata = { ...user.app_metadata, ...a.app_metadata };
        return { error: null };
      },
    } },
  };
  return { client: client as never, tables, users };
}

const tenant = (id: string, slug: string, extra: Row = {}): Row =>
  ({ id, slug, name: slug, status: 'active', agency_id: null, settings: {}, ...extra });
const page = (key: string, body: string) => ({ key, body, contentType: 'text/html' });
const config = { sitesDomain: 'yelly.hu' };

describe('published versions', () => {
  const day = (n: number) => new Date(Date.UTC(2026, 11, n));
  const live = (data: Map<string, string>, tenantId = A) => Object.fromEntries(
    [...data].filter(([k]) => k.startsWith(`sites/${tenantId}/`) && !k.endsWith('_manifest.json')).map(([k, v]) => [k.slice(`sites/${tenantId}/`.length), v]),
  );
  /** What Publish does: the live files, then the version. */
  async function publish(m: ReturnType<typeof memoryStore>, files: ReturnType<typeof page>[], now: Date) {
    const { saveVersion } = await import('./hosting/versions');
    for (const key of m.data.keys()) if (key.startsWith(`sites/${A}/`)) m.data.delete(key);
    for (const f of files) m.data.set(`sites/${A}/${f.key}`, f.body);
    m.data.set(`sites/${A}/_manifest.json`, JSON.stringify(files.map((f) => f.key)));
    return saveVersion(m.store, A, files, now);
  }

  it('restores exactly the earlier files, and back again', async () => {
    const { listVersions, restoreVersion } = await import('./hosting/versions');
    const m = memoryStore();
    m.data.set(`sites/${B}/index.html`, 'other site');
    const first = await publish(m, [page('index.html', 'one'), page('old/index.html', 'gone later'), page('a/é k.css', 'css')], day(1));
    const second = await publish(m, [page('index.html', 'two'), page('new/index.html', 'new'), page('a/é k.css', 'css')], day(2));
    assert.deepEqual(await listVersions(m.store, A), [
      { id: second, published_at: '2026-12-02T00:00:00.000Z', current: true },
      { id: first, published_at: '2026-12-01T00:00:00.000Z', current: false },
    ]);

    const after = await restoreVersion(m.store, A, first);
    assert.deepEqual(live(m.data), { 'index.html': 'one', 'old/index.html': 'gone later', 'a/é k.css': 'css' });
    assert.deepEqual(after.map((v) => v.current), [false, true]);
    await restoreVersion(m.store, A, second);
    assert.deepEqual(live(m.data), { 'index.html': 'two', 'new/index.html': 'new', 'a/é k.css': 'css' });
    assert.equal(m.data.get(`sites/${B}/index.html`), 'other site');
  });

  it('stores equal files once, keeps ten versions and clears only unused contents', async () => {
    const { KEEP_VERSIONS, listVersions, restoreVersion } = await import('./hosting/versions');
    const m = memoryStore();
    for (let i = 1; i <= 13; i++) await publish(m, [page('index.html', `v${i}`), page('same.html', 'same')], day(i));
    const versions = await listVersions(m.store, A);
    assert.equal(versions.length, KEEP_VERSIONS);
    assert.equal([...m.data.keys()].filter((k) => k.includes('/blobs/')).length, KEEP_VERSIONS + 1);
    await restoreVersion(m.store, A, versions.at(-1)!.id);
    assert.deepEqual(live(m.data), { 'index.html': 'v4', 'same.html': 'same' });
  });

  it('refuses unknown ids and another site’s version, changing nothing', async () => {
    const { restoreVersion } = await import('./hosting/versions');
    const m = memoryStore();
    const id = await publish(m, [page('index.html', 'one')], day(1));
    const before = new Map(m.data);
    for (const bad of ['', 'x', '../../x', '20200101T000000000Z']) await assert.rejects(restoreVersion(m.store, A, bad), { status: 404 });
    await assert.rejects(restoreVersion(m.store, B, id), { status: 404 });
    assert.deepEqual(m.data, before);
  });
});

describe('suspending and deleting a site', () => {
  function setup(extra: Row = {}) {
    const m = memoryStore();
    m.data.set(`sites/${A}/_manifest.json`, '["index.html"]');
    m.data.set('hosts/berc.yelly.hu', JSON.stringify({ tenantId: A }));
    m.data.set('hosts/masik.yelly.hu', JSON.stringify({ tenantId: B }));
    const db = fakeDb({
      tenants: [tenant(A, 'berc', extra), tenant(B, 'masik')],
      yelly_domains: [
        { tenant_id: A, hostname: 'www.berc.hu', redirect_to: null, status: 'active', is_primary: true },
        { tenant_id: A, hostname: 'berc.hu', redirect_to: 'www.berc.hu', status: 'active', is_primary: false },
        { tenant_id: A, hostname: 'waiting.hu', redirect_to: null, status: 'pending', is_primary: false },
      ],
    }, [{ id: USER, app_metadata: { tenant_id: A, role: 'owner', sites: { [A]: 'owner', [B]: 'editor' } } }]);
    const host = (h: string) => JSON.parse(m.data.get(`hosts/${h}`) ?? 'null');
    return { ...m, ...db, hosting: { config, store: m.store }, host };
  }

  it('takes every address offline and puts them back, redirects included', async () => {
    const { changeSiteStatus } = await import('./site-status');
    const s = setup();
    await changeSiteStatus(s.client, A, 'suspended', s.hosting);
    for (const h of ['berc.yelly.hu', 'www.berc.hu', 'berc.hu']) assert.deepEqual(s.host(h), { suspended: true, site: A });
    assert.equal(s.host('waiting.hu'), null);
    assert.deepEqual(s.host('masik.yelly.hu'), { tenantId: B });
    assert.equal(s.users[0].app_metadata.tenant_id, A);

    await changeSiteStatus(s.client, A, 'active', s.hosting);
    assert.deepEqual(s.host('berc.yelly.hu'), { tenantId: A });
    assert.deepEqual(s.host('berc.hu'), { tenantId: A, redirectTo: 'www.berc.hu' });
  });

  it('does not put a never published site online', async () => {
    const { changeSiteStatus } = await import('./site-status');
    const s = setup({ status: 'suspended' });
    s.data.delete(`sites/${A}/_manifest.json`);
    await changeSiteStatus(s.client, A, 'active', s.hosting);
    assert.equal(s.host('berc.yelly.hu'), null);
  });

  it('says so when the site could not be taken offline, and can be retried', async () => {
    const { changeSiteStatus } = await import('./site-status');
    const s = setup();
    const broken = { ...s.store, put: async () => { throw new Error('R2 down'); } };
    await assert.rejects(changeSiteStatus(s.client, A, 'suspended', { config, store: broken }), { status: 502 });
    assert.equal(s.tables.tenants[0].status, 'suspended');
    await changeSiteStatus(s.client, A, 'suspended', s.hosting);
    assert.deepEqual(s.host('www.berc.hu'), { suspended: true, site: A });
  });

  it('deletes only for the owner who types the name; content and membership stay', async () => {
    const { deleteSite, listSites } = await import('./sites');
    const { changeSiteStatus } = await import('./site-status');
    const s = setup();
    await assert.rejects(deleteSite(USER, A, 'Berc!', s.client, s.hosting), { status: 400 });
    await assert.rejects(deleteSite(USER, B, 'masik', s.client, s.hosting), { status: 403 });
    assert.ok(s.tables.tenants.every((t) => t.status === 'active'));

    await deleteSite(USER, A, ' berc ', s.client, s.hosting);
    assert.equal(s.tables.tenants[0].status, 'deleted');
    assert.ok((s.tables.tenants[0].settings as Row).deleted_at);
    assert.deepEqual(s.host('berc.yelly.hu'), { suspended: true, site: A });
    assert.ok(s.data.has(`sites/${A}/_manifest.json`));
    assert.deepEqual(s.users[0].app_metadata, { tenant_id: B, role: 'editor', sites: { [A]: 'owner', [B]: 'editor' } });
    const overview = await listSites(USER, s.client);
    assert.deepEqual(overview.sites.map((x) => x.id), [B]);
    assert.equal(overview.account?.site_count, 0);
    assert.equal(overview.account?.blocked, null);

    await changeSiteStatus(s.client, A, 'active', s.hosting);
    assert.deepEqual(s.tables.tenants[0].settings, {});
    assert.equal((await listSites(USER, s.client)).sites.length, 2);
  });

  it('leaves someone whose only site was deleted without an open one', async () => {
    const { changeSiteStatus } = await import('./site-status');
    const s = setup();
    s.users[0].app_metadata = { tenant_id: A, role: 'owner' };
    await changeSiteStatus(s.client, A, 'deleted', s.hosting);
    assert.deepEqual(s.users[0].app_metadata, { tenant_id: null, role: null, sites: { [A]: 'owner' } });
  });
});

describe('uptime check', () => {
  const mails: Array<{ subject: string; text: string }> = [];
  function setup() {
    mails.length = 0;
    const m = memoryStore();
    const db = fakeDb({
      tenants: [tenant(A, 'berc'), tenant(B, 'uj')],
      yelly_domains: [{ tenant_id: A, hostname: 'www.berc.hu', status: 'active', is_primary: true, redirect_to: null }],
      yelly_uptime: [],
    });
    let mailWorks = true;
    const run = (problems: Record<string, string>, checked: string[] = []) => import('./uptime/monitor').then(({ checkSites }) => checkSites(
      db.client, { config, store: m.store }, {
        retryMs: 0, now: new Date('2026-12-23T10:00:00Z'),
        probe: async (url) => { checked.push(url); return problems[url] ?? null; },
        send: async (mail) => { if (mailWorks) mails.push(mail); return mailWorks; },
      },
    ));
    return { ...m, ...db, run, mail: (on: boolean) => { mailWorks = on; }, state: () => (db.tables.yelly_uptime as unknown as UptimeRow[]).find((r) => r.tenant_id === A) };
  }
  const URL_A = 'https://www.berc.hu/';
  const DOWN = { [URL_A]: 'HTTP 500', 'https://uj.yelly.hu/': 'HTTP 404' };

  it('emails once after two failed runs, then once when the site is back', async () => {
    const s = setup();
    await s.run({ 'https://uj.yelly.hu/': 'HTTP 404' });
    await s.run(DOWN);
    assert.equal(mails.length, 0);
    assert.equal(s.state()?.up, true);
    await s.run(DOWN);
    await s.run(DOWN);
    assert.deepEqual(mails.map((m) => m.subject), ['Leállt: berc']);
    assert.match(mails[0].text, /HTTP 500/);
    assert.equal(s.tables.yelly_uptime.length, 1, 'a never published site is not watched');
    await s.run({});
    await s.run({});
    assert.deepEqual(mails.map((m) => m.subject), ['Leállt: berc', 'Újra elérhető: berc']);
    assert.match(mails[1].text, /2026/);
  });

  it('tries the email again when it could not be sent', async () => {
    const s = setup();
    await s.run({ 'https://uj.yelly.hu/': 'HTTP 404' });
    s.mail(false);
    await s.run(DOWN);
    await s.run(DOWN);
    assert.equal(s.state()?.alerted, false);
    s.mail(true);
    await s.run(DOWN);
    s.mail(false);
    await s.run({});
    s.mail(true);
    await s.run({});
    assert.deepEqual(mails.map((m) => m.subject), ['Leállt: berc', 'Újra elérhető: berc']);
    assert.match(mails[1].text, /2026/);
  });

  it('skips suspended sites, and takes them offline if they are still served', async () => {
    const s = setup();
    await s.run({});
    s.tables.tenants[0].status = 'suspended';
    s.data.set('hosts/berc.yelly.hu', JSON.stringify({ tenantId: A }));
    const checked: string[] = [];
    assert.equal((await s.run({}, checked)).taken_offline, 1);
    assert.deepEqual(checked, ['https://uj.yelly.hu/']);
    assert.deepEqual(JSON.parse(s.data.get('hosts/www.berc.hu')!), { suspended: true, site: A });
    assert.equal(s.state(), undefined);
    assert.equal((await s.run({})).taken_offline, 0);
  });
});

describe('version tools for the AI', () => {
  it('lists for everyone, restores only for owners and admins', async () => {
    const { registerVersionTools } = await import('./connector/version-tools');
    const restored: string[] = [];
    const tools = (access: 'manage' | 'role' | 'one-site') => {
      const map = new Map<string, (input: Row) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>>();
      registerVersionTools({ registerTool: (name: string, _: unknown, fn: never) => map.set(name, fn) } as never, {
        context: async () => ({ tenantId: A, siteName: 'Berc', access }),
        list: async () => [{ id: 'v1', published_at: '2026-12-01T00:00:00.000Z', current: true }],
        restore: async (_t, id) => { restored.push(id); return []; },
      });
      return map;
    };
    for (const access of ['role', 'one-site'] as const) {
      assert.match((await tools(access).get('list_versions')!({})).content[0].text, /v1.*live now/);
      assert.equal((await tools(access).get('restore_version')!({ version_id: 'v1' })).isError, true);
    }
    assert.deepEqual(restored, []);
    assert.equal((await tools('manage').get('restore_version')!({ version_id: 'v1' })).isError, undefined);
    assert.deepEqual(restored, ['v1']);
  });
});
