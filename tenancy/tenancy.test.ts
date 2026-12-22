import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { NextRequest } from 'next/server';

import { SITE_VIEW_URI as SITE_URI, SITES_VIEW_URI as SITES_URI } from './connector/app-views';
import { isPlatformAuthorized } from './platform';
import { prepareTenancy, attachTenant, needsTenantSession } from './proxy-tenancy';
import { scopeAuthAdmin, scopeStorage, stripTenantPath, tenantPath } from './scope-client';
import { isTenantId, TEMPLATE_TENANT_ID, tenantIdOfUser } from './tenant-id';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';

describe('tenant ids', () => {
  it('accepts uuids, refuses the template tenant and junk', () => {
    assert.equal(isTenantId(A), true);
    assert.equal(isTenantId(TEMPLATE_TENANT_ID), false);
    assert.equal(isTenantId("x' or 1=1"), false);
    assert.equal(isTenantId(undefined), false);
  });

  it('reads the tenant from app_metadata only', () => {
    assert.equal(tenantIdOfUser({ app_metadata: { tenant_id: A } }), A);
    assert.equal(tenantIdOfUser({ app_metadata: {} }), null);
    assert.equal(tenantIdOfUser(null), null);
  });
});

describe('storage scoping', () => {
  it('prefixes paths and refuses path traversal', () => {
    assert.equal(tenantPath(A, 'website/a.png'), `${A}/website/a.png`);
    assert.equal(tenantPath(A, '/website/a.png'), `${A}/website/a.png`);
    assert.throws(() => tenantPath(A, `../${B}/website/a.png`));
    assert.equal(stripTenantPath(A, `${A}/website/a.png`), 'website/a.png');
  });

  function fakeClient() {
    const calls: Array<[string, unknown[]]> = [];
    const fileApi = {
      upload: async (...args: unknown[]) => {
        calls.push(['upload', args]);
        return { data: { path: args[0], fullPath: `assets/${args[0]}` }, error: null };
      },
      getPublicUrl: (...args: unknown[]) => {
        calls.push(['getPublicUrl', args]);
        return { data: { publicUrl: `https://cdn/assets/${args[0]}` } };
      },
      remove: async (...args: unknown[]) => {
        calls.push(['remove', args]);
        return { data: (args[0] as string[]).map((name) => ({ name })), error: null };
      },
      list: async (...args: unknown[]) => {
        calls.push(['list', args]);
        return { data: [], error: null };
      },
      move: async (...args: unknown[]) => {
        calls.push(['move', args]);
        return { data: { message: 'ok' }, error: null };
      },
      purgeCache: async () => ({}),
    };
    const storage = { from: () => fileApi, createBucket: async () => ({}), url: 'https://x' };
    return { client: { storage } as never, calls };
  }

  it('puts every object under the tenant folder and returns unprefixed paths', async () => {
    const { client, calls } = fakeClient();
    scopeStorage(client, A);
    const api = (client as { storage: { from(b: string): Record<string, (...a: unknown[]) => unknown> } }).storage.from('assets');

    const up = (await api.upload('website/a.png', 'bytes')) as { data: { path: string } };
    assert.equal(calls[0][1][0], `${A}/website/a.png`);
    assert.equal(up.data.path, 'website/a.png');

    const url = api.getPublicUrl('website/a.png') as { data: { publicUrl: string } };
    assert.equal(url.data.publicUrl, `https://cdn/assets/${A}/website/a.png`);

    const removed = (await api.remove(['website/a.png', 'fonts/b.woff'])) as { data: Array<{ name: string }> };
    assert.deepEqual(calls[2][1][0], [`${A}/website/a.png`, `${A}/fonts/b.woff`]);
    assert.deepEqual(removed.data.map((r) => r.name), ['website/a.png', 'fonts/b.woff']);

    await api.list();
    assert.equal(calls[3][1][0], A);

    await api.move('x/1.png', 'x/2.png');
    assert.deepEqual(calls[4][1].slice(0, 2), [`${A}/x/1.png`, `${A}/x/2.png`]);
  });

  it('closes unknown file methods and bucket management', () => {
    const { client } = fakeClient();
    scopeStorage(client, A);
    const storage = (client as { storage: Record<string, unknown> & { from(b: string): Record<string, () => unknown> } }).storage;
    assert.throws(() => storage.from('assets').purgeCache());
    assert.throws(() => (storage.createBucket as () => unknown)());
    assert.equal(storage.url, 'https://x');
  });
});

describe('auth admin scoping', () => {
  function fakeAuth() {
    const users = new Map<string, { id: string; email: string; app_metadata: Record<string, unknown> }>([
      ['u-a', { id: 'u-a', email: 'a@x.hu', app_metadata: { tenant_id: A, role: 'owner' } }],
      ['u-b', { id: 'u-b', email: 'b@x.hu', app_metadata: { tenant_id: B, role: 'owner' } }],
    ]);
    const updates: Array<[string, Record<string, unknown>]> = [];
    const deleted: string[] = [];
    const admin = {
      listUsers: async () => ({ data: { users: [...users.values()], aud: 'authenticated' }, error: null }),
      getUserById: async (id: string) => ({ data: { user: users.get(id) ?? null }, error: null }),
      updateUserById: async (id: string, attrs: Record<string, unknown>) => {
        updates.push([id, attrs]);
        const u = users.get(id)!;
        if (attrs.app_metadata) u.app_metadata = attrs.app_metadata as Record<string, unknown>;
        return { data: { user: u }, error: null };
      },
      deleteUser: async (id: string) => {
        deleted.push(id);
        return { data: { user: null }, error: null };
      },
      inviteUserByEmail: async (email: string) => {
        const u = { id: 'u-new', email, app_metadata: {} };
        users.set(u.id, u);
        return { data: { user: u }, error: null };
      },
      generateLink: async () => ({}),
      mfa: { deleteFactor: async () => ({}) },
    };
    const client = { auth: { admin } } as never;
    scopeAuthAdmin(client, A);
    const scoped = (client as { auth: { admin: Record<string, any> } }).auth.admin;
    return { admin: scoped, updates, deleted, users };
  }

  it('lists only the tenant’s users', async () => {
    const { admin } = fakeAuth();
    const res = await admin.listUsers();
    assert.deepEqual(res.data.users.map((u: { id: string }) => u.id), ['u-a']);
  });

  it('refuses to read, change or delete users of another tenant', async () => {
    const { admin, updates, deleted } = fakeAuth();
    const read = await admin.getUserById('u-b');
    assert.ok(read.error);
    const upd = await admin.updateUserById('u-b', { app_metadata: { role: 'editor' } });
    assert.ok(upd.error);
    const del = await admin.deleteUser('u-b');
    assert.ok(del.error);
    assert.equal(updates.length, 0);
    assert.equal(deleted.length, 0);
  });

  it('keeps the tenant when a role changes, so it cannot be moved out', async () => {
    const { admin, users } = fakeAuth();
    await admin.updateUserById('u-a', { app_metadata: { role: 'editor', tenant_id: B } });
    assert.deepEqual(users.get('u-a')!.app_metadata, { role: 'editor', tenant_id: A, sites: { [A]: 'editor' } });
  });

  it('lists agency members as this site sees them and changes only their role here', async () => {
    const { admin, users } = fakeAuth();
    // Active on site B, also a designer on site A.
    users.set('u-ag', { id: 'u-ag', email: 'ag@x.hu', app_metadata: { tenant_id: B, role: 'owner', sites: { [A]: 'designer', [B]: 'owner' } } });
    const listed = (await admin.listUsers()).data.users.find((u: { id: string }) => u.id === 'u-ag');
    assert.equal(listed.app_metadata.role, 'designer');
    assert.equal(listed.app_metadata.tenant_id, A);
    await admin.updateUserById('u-ag', { app_metadata: { role: 'admin' } });
    const meta = users.get('u-ag')!.app_metadata;
    assert.equal(meta.tenant_id, B, 'their active site stays');
    assert.equal(meta.role, 'owner', 'their role on the active site stays');
    assert.deepEqual(meta.sites, { [A]: 'admin', [B]: 'owner' });
  });

  it('removes only the membership of someone who has other sites', async () => {
    const { admin, users, deleted } = fakeAuth();
    users.set('u-ag', { id: 'u-ag', email: 'ag@x.hu', app_metadata: { tenant_id: A, role: 'designer', sites: { [A]: 'designer', [B]: 'owner' } } });
    await admin.deleteUser('u-ag');
    assert.deepEqual(deleted, []);
    assert.deepEqual(users.get('u-ag')!.app_metadata, { tenant_id: B, role: 'owner', sites: { [B]: 'owner' } });
    await admin.deleteUser('u-a');
    assert.deepEqual(deleted, ['u-a'], 'an account with only this site is deleted as before');
  });

  it('does not list agency staff who are not members, so a site cannot remove them', async () => {
    const { admin, users } = fakeAuth();
    users.set('u-staff', { id: 'u-staff', email: 's@x.hu', app_metadata: { tenant_id: A, role: 'owner', sites: {}, agency_id: B, agency_role: 'owner' } });
    const ids = (await admin.listUsers()).data.users.map((u: { id: string }) => u.id);
    assert.ok(!ids.includes('u-staff'));
    assert.ok((await admin.deleteUser('u-staff')).error);
  });

  it('adds an existing account as a member instead of inviting it again', async () => {
    const { admin, users } = fakeAuth();
    const res = await admin.inviteUserByEmail('b@x.hu');
    assert.equal(res.error, null);
    assert.deepEqual(users.get('u-b')!.app_metadata, { tenant_id: B, role: 'owner', sites: { [B]: 'owner', [A]: 'designer' } });
    assert.equal(users.has('u-new'), false);
  });

  it('puts invited users into the tenant', async () => {
    const { admin, users } = fakeAuth();
    await admin.inviteUserByEmail('new@x.hu');
    assert.equal(users.get('u-new')!.app_metadata.tenant_id, A);
  });

  it('closes other admin functions', () => {
    const { admin } = fakeAuth();
    assert.throws(() => admin.generateLink());
    assert.throws(() => admin.mfa());
  });
});

describe('site memberships', () => {
  it('reads legacy accounts as one membership', async () => {
    const m = await import('./memberships');
    assert.deepEqual(m.siteRoles({ tenant_id: A, role: 'owner' }), { [A]: 'owner' });
    assert.deepEqual(m.siteRoles({}), {});
    assert.deepEqual(m.siteRoles({ tenant_id: A, role: 'owner', sites: { [B]: 'editor', 'not-a-uuid': 'owner' } }), { [B]: 'editor' });
  });

  it('makes the first site active and keeps the active one when adding more', async () => {
    const m = await import('./memberships');
    const first = m.withMembership({}, A, 'owner');
    assert.equal(first.tenant_id, A);
    const second = m.withMembership(first, B, 'editor');
    assert.equal(second.tenant_id, A);
    assert.equal(second.role, 'owner');
    assert.deepEqual(second.sites, { [A]: 'owner', [B]: 'editor' });
  });

  it('moves to the next site when the active one is removed, or clears it', async () => {
    const m = await import('./memberships');
    const both = { tenant_id: A, role: 'owner', sites: { [A]: 'owner', [B]: 'editor' } };
    assert.deepEqual(m.withoutMembership(both, A), { tenant_id: B, role: 'editor', sites: { [B]: 'editor' } });
    assert.deepEqual(m.withoutMembership({ tenant_id: A, role: 'owner' }, A), { tenant_id: null, role: null, sites: {} });
  });

  it('gives agency staff a role from their agency role', async () => {
    const m = await import('./memberships');
    assert.deepEqual(m.agencyOf({ agency_id: A, agency_role: 'admin' }), { agencyId: A, role: 'admin' });
    assert.equal(m.agencyOf({ agency_id: 'x' }), null);
    assert.equal(m.agencySiteRole('owner'), 'owner');
    assert.equal(m.agencySiteRole('member'), 'designer');
    assert.equal(m.hasOtherAccess({ tenant_id: A, role: 'owner', agency_id: B }, A), true);
  });

  it('keeps the sites zone’s own names away from sites', async () => {
    const { isReservedSlug } = await import('./tenant-id');
    for (const slug of ['www', 'cname', 'fallback', 'app', 'API']) assert.equal(isReservedSlug(slug), true, slug);
    assert.equal(isReservedSlug('kovacs-pekseg'), false);
  });

  it('turns a site name into an address', async () => {
    const { slugify } = await import('./sites');
    assert.equal(slugify('Kovács Pékség Kft.'), 'kovacs-pekseg-kft');
    assert.equal(slugify('É'), 'site-e');
  });

  it('lets the site list through without an active site, but nothing else', async () => {
    const { attachTenant } = await import('./proxy-tenancy');
    const req = (path: string) => new NextRequest(new URL(path, 'https://app.yelly.hu'));
    assert.equal(attachTenant(req('/ycode/api/sites'), { app_metadata: {} }), null);
    assert.equal(attachTenant(req('/ycode/api/sites/switch'), { app_metadata: {} }), null);
    assert.equal(attachTenant(req('/ycode/api/pages'), { app_metadata: {} })?.status, 403);
  });
});

describe('proxy hooks', () => {
  const req = (path: string, init?: { method?: string; headers?: Record<string, string> }) =>
    new NextRequest(new URL(path, 'https://app.yelly.hu'), init);

  it('strips forged tenant and pathname headers', () => {
    const r = req('/ycode/api/pages', { headers: { 'x-tenant-id': B, 'x-pathname': '/ycode/api/platform/x' } });
    assert.equal(prepareTenancy(r), null);
    assert.equal(r.headers.get('x-tenant-id'), null);
    assert.equal(r.headers.get('x-pathname'), null);
  });

  it('closes whole-database and tenant-less routes', () => {
    for (const path of ['/ycode/api/project/import', '/ycode/api/devtools/reset-db', '/ycode/api/v1/pages']) {
      assert.equal(prepareTenancy(req(path, { method: 'POST' }))?.status, 404, path);
    }
  });

  it('keeps the template list open but closes template apply', () => {
    assert.equal(prepareTenancy(req('/api/templates')), null);
    assert.equal(prepareTenancy(req('/api/templates/abc/apply', { method: 'POST' }))?.status, 403);
    assert.equal(prepareTenancy(req('/api/templates/export-and-upload', { method: 'POST' }))?.status, 403);
  });

  it('sends site pages to the builder', () => {
    const res = prepareTenancy(req('/about'));
    assert.equal(res?.status, 307);
    assert.equal(res?.headers.get('location'), 'https://app.yelly.hu/ycode');
  });

  it('keeps visitor endpoints behind the session', () => {
    assert.equal(needsTenantSession(req('/ycode/api/form-submissions', { method: 'POST' })), true);
    assert.equal(needsTenantSession(req('/ycode/api/collections/1/items/filter', { method: 'POST' })), true);
    assert.equal(needsTenantSession(req('/ycode/api/pages')), false);
  });

  it('attaches the user’s tenant or refuses', () => {
    const ok = req('/ycode/api/pages');
    assert.equal(attachTenant(ok, { app_metadata: { tenant_id: A } }), null);
    assert.equal(ok.headers.get('x-tenant-id'), A);
    assert.equal(attachTenant(req('/ycode/api/pages'), { app_metadata: {} })?.status, 403);
  });
});

describe('platform secret', () => {
  it('needs a long secret and an exact match', () => {
    const before = process.env.YELLY_PLATFORM_SECRET;
    process.env.YELLY_PLATFORM_SECRET = 'short';
    assert.equal(isPlatformAuthorized('Bearer short'), false);
    process.env.YELLY_PLATFORM_SECRET = 's'.repeat(40);
    assert.equal(isPlatformAuthorized(`Bearer ${'s'.repeat(40)}`), true);
    assert.equal(isPlatformAuthorized(`Bearer ${'s'.repeat(39)}x`), false);
    assert.equal(isPlatformAuthorized(null), false);
    process.env.YELLY_PLATFORM_SECRET = before;
  });
});

describe('realtime channel names', () => {
  it('namespaces channels by tenant, or by user without one', async () => {
    const { channelPrefix } = await import('./supabase-browser');
    assert.equal(channelPrefix(A, 'u1'), `t:${A}:`);
    assert.notEqual(channelPrefix(A, 'u1'), channelPrefix(B, 'u1'));
    assert.equal(channelPrefix(null, 'u1'), 'u:u1:');
  });
});

describe('build-time client', () => {
  it('answers every query with no rows', async () => {
    const { emptyBuildClient } = await import('./scope-client');
    const client = emptyBuildClient();
    const list = await client.from('pages').select('*').eq('is_published', true);
    assert.deepEqual(list.data, []);
    const one = await client.from('pages').select('*').limit(1).single();
    assert.equal(one.data, null);
  });
});

describe('platform console helpers', () => {
  it('recognises platform admins from YELLY_PLATFORM_ADMINS', async () => {
    const { isPlatformAdminEmail } = await import('./platform-admins');
    const before = process.env.YELLY_PLATFORM_ADMINS;
    process.env.YELLY_PLATFORM_ADMINS = ' Berci@Example.hu , other@x.hu';
    assert.equal(isPlatformAdminEmail('berci@example.hu'), true);
    assert.equal(isPlatformAdminEmail('nobody@x.hu'), false);
    assert.equal(isPlatformAdminEmail(undefined), false);
    process.env.YELLY_PLATFORM_ADMINS = '';
    assert.equal(isPlatformAdminEmail('berci@example.hu'), false);
    process.env.YELLY_PLATFORM_ADMINS = before;
  });

  it('normalises site addresses', async () => {
    const { normalizeSiteUrl } = await import('./platform');
    assert.equal(normalizeSiteUrl('expresszfoldmunka.hu'), 'https://expresszfoldmunka.hu');
    assert.equal(normalizeSiteUrl('http://www.example.hu/akarmi'), 'http://www.example.hu');
    assert.equal(normalizeSiteUrl(''), undefined);
    assert.throws(() => normalizeSiteUrl('nem egy cím'));
  });

  it('lets the platform pages through', async () => {
    assert.equal(prepareTenancy(new NextRequest(new URL('/platform', 'https://app.yelly.hu'))), null);
    assert.equal(prepareTenancy(new NextRequest(new URL('/no-workspace', 'https://app.yelly.hu'))), null);
    assert.equal(prepareTenancy(new NextRequest(new URL('/.well-known/oauth-authorization-server', 'https://app.yelly.hu'))), null);
    assert.equal(prepareTenancy(new NextRequest(new URL('/.well-known/oauth-protected-resource/ycode/mcp', 'https://app.yelly.hu'))), null);
  });
});

describe('tenancy SQL', () => {
  it('has no UPDATE or DELETE without WHERE (Supabase pg-safeupdate refuses them)', async () => {
    const { TENANCY_SQL } = await import('./tenancy-sql');
    const sql = TENANCY_SQL.replace(/--.*$/gm, ' ');
    const statements = [...sql.matchAll(/\b(DELETE FROM\s+[\w.%]+|UPDATE\s+[\w.%]+\s+SET)\b([^;]*)/gi)];
    assert.ok(statements.length > 0);
    for (const [, head, rest] of statements) {
      assert.match(rest, /\bWHERE\b/i, `${head} has no WHERE`);
    }
    // The old offender, kept out on purpose:
    assert.doesNotMatch(sql, /DELETE FROM yelly_id_map\s*;/);
  });
});

describe('MCP credential lookup', () => {
  const req = (path: string, init?: ConstructorParameters<typeof NextRequest>[1]) =>
    new NextRequest(new URL(path, 'https://app.yelly.hu'), init);

  it('takes the token from the URL or the Bearer header', async () => {
    const { credentialLookup } = await import('./proxy-mcp');
    assert.deepEqual(await credentialLookup(req('/ycode/mcp/ymc_abc', { method: 'POST' })),
      { table: 'mcp_tokens', column: 'token', value: 'ymc_abc' });
    assert.deepEqual(await credentialLookup(req('/ycode/mcp', { method: 'POST', headers: { authorization: 'Bearer ymo_xyz' } })),
      { table: 'mcp_tokens', column: 'token', value: 'ymo_xyz' });
    assert.equal(await credentialLookup(req('/ycode/mcp', { method: 'POST' })), null);
    assert.equal(await credentialLookup(req('/ycode/api/pages')), null);
  });

  it('reads the code or hashed refresh token from the token request and leaves the body for the route', async () => {
    const { credentialLookup } = await import('./proxy-mcp');
    const codeReq = req('/ycode/api/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=authorization_code&code=c123&code_verifier=v',
    });
    assert.deepEqual(await credentialLookup(codeReq), { table: 'mcp_oauth_codes', column: 'code', value: 'c123' });
    assert.match(await codeReq.text(), /grant_type=authorization_code/);

    const refresh = await credentialLookup(req('/ycode/api/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: 'ymr_1' }),
    }));
    assert.equal(refresh?.column, 'refresh_token_hash');
    assert.match(refresh?.value ?? '', /^[0-9a-f]{64}$/);
  });
});

describe('server realtime channels', () => {
  it('match the browser namespace', async () => {
    const { scopeRealtime } = await import('./scope-client');
    const { channelPrefix } = await import('./tenant-id');
    const names: string[] = [];
    const client = { channel: (name: string) => { names.push(name); return {}; } } as never;
    scopeRealtime(client, A);
    (client as { channel(n: string): unknown }).channel('pages:updates');
    assert.deepEqual(names, [`${channelPrefix(A)}pages:updates`]);
  });
});

describe('MCP broadcast cache', () => {
  it('sends MCP updates over HTTP on the tenant channel, without a socket', async () => {
    const { broadcastTenant, broadcastClient } = await import('./mcp-broadcast-cache');
    const { scopeRealtime } = await import('./scope-client');
    const { channelPrefix } = await import('./tenant-id');
    const sent: Array<{ topic: string; event: string; payload: Record<string, unknown> }> = [];
    let subscribed = false;
    const original = broadcastClient.get;
    broadcastClient.get = (async (tenantId: string) => {
      const client = {
        channel: (topic: string) => ({
          httpSend: async (event: string, payload: Record<string, unknown>) => { sent.push({ topic, event, payload }); },
          subscribe: () => { subscribed = true; },
        }),
      };
      scopeRealtime(client as never, tenantId);
      return client;
    }) as never;
    try {
      const upstream = await import('../lib/mcp/broadcast');
      await broadcastTenant.run(A, () => upstream.broadcastComponentLayersUpdated('c1', []));
      await broadcastTenant.run(B, () => upstream.broadcastPageDeleted('p1'));
      assert.equal(subscribed, false);
      assert.deepEqual(sent.map((m) => [m.topic, m.event]), [
        [`${channelPrefix(A)}components:updates`, 'component_layers_updated'],
        [`${channelPrefix(A)}yelly-sync:updates`, 'changed'],
        [`${channelPrefix(B)}pages:updates`, 'page_deleted'],
        [`${channelPrefix(B)}yelly-sync:updates`, 'changed'],
      ]);
      assert.equal(sent[0].payload.component_id, 'c1');
      assert.equal(sent[1].payload.component_id, 'c1');
      assert.equal(sent[1].payload.layers, undefined, 'the sync note stays small');
      assert.equal(sent[3].payload.page_id, 'p1');
    } finally {
      broadcastClient.get = original;
    }
  });

  it('wraps every broadcast function upstream exports', async () => {
    const overlay = await import('./mcp-broadcast');
    const upstream = await import('../lib/mcp/broadcast');
    const fns = (m: object) => Object.entries(m).filter(([, v]) => typeof v === 'function').map(([k]) => k).sort();
    assert.deepEqual(fns(overlay), fns(upstream), 'lib/mcp/broadcast.ts changed: update tenancy/mcp-broadcast.ts');
  });
});

describe('account-wide AI connector', () => {
  it('makes long random tokens with a recognisable prefix and stores only a hash', async () => {
    const { generateToken, isAccountToken, hashToken } = await import('./connector/account-tokens');
    const a = generateToken();
    const b = generateToken();
    assert.match(a, /^yelly_[A-Za-z0-9]{32}$/);
    assert.notEqual(a, b);
    assert.equal(isAccountToken(a), true);
    assert.equal(isAccountToken('yelly_short'), false);
    assert.equal(isAccountToken('ycode_mcp_abc'), false);
    assert.equal(hashToken(a).length, 64);
  });

  it('reads the MCP token from the URL or the Bearer header', async () => {
    const { mcpTokenOf } = await import('./proxy-mcp');
    const url = (path: string, auth?: string) => new NextRequest(new URL(path, 'https://yelly.hu'), auth ? { headers: { authorization: auth } } : undefined);
    assert.equal(mcpTokenOf(url('/ycode/mcp/yelly_abc')), 'yelly_abc');
    assert.equal(mcpTokenOf(url('/ycode/mcp', 'Bearer yelly_xyz')), 'yelly_xyz');
    assert.equal(mcpTokenOf(url('/ycode/api/pages')), null);
  });

  it('strips a forged account header from incoming requests', async () => {
    const { prepareTenancy } = await import('./proxy-tenancy');
    const req = new NextRequest(new URL('/ycode/mcp/x', 'https://yelly.hu'), { headers: { 'x-yelly-account-token': 'forged' } });
    prepareTenancy(req);
    assert.equal(req.headers.get('x-yelly-account-token'), null);
  });

  it('registers the site tools with their MCP Apps views and wraps publish', async () => {
    const { registerConnectorTools } = await import('./connector/mcp-tools');
    const tools: Record<string, { _meta?: { ui?: { resourceUri?: string } } }> = {};
    const resources: Record<string, unknown> = {};
    const original = async () => ({ content: [{ type: 'text', text: 'published' }] });
    const server = {
      _registeredTools: { publish: { handler: original } } as Record<string, { handler: unknown }>,
      registerTool: (name: string, config: { _meta?: { ui?: { resourceUri?: string } } }) => { tools[name] = config; },
      registerResource: (name: string, uri: string, meta: { mimeType: string }) => { resources[uri] = meta.mimeType; },
    };
    const saved = { ...process.env };
    Object.assign(process.env, { YELLY_R2_ACCOUNT_ID: 'a', YELLY_R2_ACCESS_KEY_ID: 'k', YELLY_R2_SECRET_ACCESS_KEY: 's', YELLY_SITES_DOMAIN: 'yelly.hu' });
    try {
      registerConnectorTools(server as never);
    } finally {
      for (const key of ['YELLY_R2_ACCOUNT_ID', 'YELLY_R2_ACCESS_KEY_ID', 'YELLY_R2_SECRET_ACCESS_KEY', 'YELLY_SITES_DOMAIN']) {
        if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
      }
    }
    assert.deepEqual(Object.keys(tools).sort(), ['add_comment', 'list_sites', 'select_site', 'show_site', 'site_card_version', 'site_page', 'site_snapshot']);
    for (const name of ['add_comment', 'site_card_version', 'site_page', 'site_snapshot']) {
      assert.deepEqual((tools[name]._meta as { ui?: { visibility?: string[] } })?.ui?.visibility, ['app'], `${name} is for the site card only`);
    }
    assert.equal(tools.list_sites._meta?.ui?.resourceUri, SITES_URI);
    assert.equal(tools.show_site._meta?.ui?.resourceUri, SITE_URI);
    assert.equal(tools.select_site._meta?.ui?.resourceUri, SITE_URI, 'switching shows the card');
    assert.deepEqual((tools.show_site._meta as Record<string, unknown>)['openai/ui'], { entrypoints: [{ type: 'global' }] }, 'listed in Claude\'s apps');
    assert.equal((server._registeredTools.publish as { _meta?: { ui?: { resourceUri?: string } } })._meta?.ui?.resourceUri, SITE_URI, 'publishing shows the card');
    assert.deepEqual(resources, { [SITES_URI]: 'text/html;profile=mcp-app', [SITE_URI]: 'text/html;profile=mcp-app' });
    assert.match(SITE_URI, /^ui:\/\/yelly\/site-[0-9a-f]{10}\.html$/, 'versioned, so hosts fetch a new card');
    assert.notEqual(server._registeredTools.publish.handler, original, 'publish also puts the site live on hosting');
  });

  it('ships views whose scripts parse and speak the MCP Apps protocol', async () => {
    const { SITES_VIEW_HTML, SITE_VIEW_HTML } = await import('./connector/app-views');
    for (const html of [SITES_VIEW_HTML, SITE_VIEW_HTML]) {
      const script = html.match(/<script>([\s\S]*)<\/script>/)![1];
      assert.doesNotThrow(() => new Function(script));
      assert.match(script, /ui\/initialize/);
      assert.match(script, /2026-01-26/);
      assert.match(script, /ui\/notifications\/tool-result/);
    }
  });

  it('lists the tools with their view to a real MCP client and serves the view HTML', async () => {
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { registerConnectorTools } = await import('./connector/mcp-tools');
    const server = new McpServer({ name: 'test', version: '1' });
    registerConnectorTools(server);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'c', version: '1' });
    await Promise.all([server.connect(a), client.connect(b)]);
    const { tools } = await client.listTools();
    const listSites = tools.find((t) => t.name === 'list_sites')!;
    assert.deepEqual((listSites._meta as { ui?: { resourceUri?: string } })?.ui?.resourceUri, SITES_URI);
    const read = await client.readResource({ uri: SITES_URI });
    assert.equal(read.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.match(String((read.contents[0] as { text?: string }).text), /select_site/);
    await client.close();
  });

  it('shows a site at its main domain, else its free address', async () => {
    const { siteUrl } = await import('./connector/mcp-tools');
    assert.equal(siteUrl({ slug: 'berc', settings: null }, 'yelly.hu'), 'https://berc.yelly.hu');
    assert.equal(siteUrl({ slug: 'berc', settings: { site_url: 'https://www.berc.hu/' } }, 'yelly.hu'), 'https://www.berc.hu');
  });
});

describe('site card', () => {
  it('frames a short, stable list of origins Claude accepts', async () => {
    const { cardFrameDomains } = await import('./connector/card-domains');
    assert.deepEqual(cardFrameDomains('https://yelly.hu', 'yelly.hu'), ['https://yelly.hu', 'https://*.yelly.hu']);
    assert.deepEqual(cardFrameDomains('https://www.yelly.hu', 'yelly.hu'), ['https://yelly.hu', 'https://*.yelly.hu']);
    assert.deepEqual(cardFrameDomains('https://app.example.com', 'sites.hu'), ['https://sites.hu', 'https://*.sites.hu', 'https://app.example.com']);
    // One refused origin closes the whole view: never localhost or http.
    assert.deepEqual(cardFrameDomains('http://localhost:3000', 'yelly.hu'), ['https://yelly.hu', 'https://*.yelly.hu']);
    assert.deepEqual(cardFrameDomains('http://localhost:3000', null), []);
  });

  it('renders a page inside the card: no scripts, absolute addresses, comment script', async () => {
    const { staticPage } = await import('./connector/page-html');
    const html = '<html><head><style>.a{background:url(/a/x.png)} [data-layer-id="h"] { opacity: 0; } [data-gsap-hidden=""] { display: none !important; }</style>'
      + '<script src="/_next/main.js"></script><link rel="modulepreload" href="/_next/x.js"><link rel="stylesheet" href="/ycode/site.css"></head>'
      + '<body><img src="/a/1.webp" srcset="/a/1.webp 1x, /a/2.webp 2x, https://cdn.x/3.webp 3x"><a href="/about">About</a><a href="//cdn.x/y">cdn</a>'
      + '<script>document.body.innerHTML = "</p>"</script></body></html>';
    const out = staticPage(html, 'https://yelly.hu', { path: '/', origins: ['https://berc.yelly.hu'] });
    assert.doesNotMatch(out, /_next\/main\.js|modulepreload|innerHTML = "/, 'site scripts are gone');
    assert.match(out, /href="https:\/\/yelly\.hu\/ycode\/site\.css"/);
    assert.match(out, /src="https:\/\/yelly\.hu\/a\/1\.webp"/);
    assert.match(out, /srcset="https:\/\/yelly\.hu\/a\/1\.webp 1x, https:\/\/yelly\.hu\/a\/2\.webp 2x, https:\/\/cdn\.x\/3\.webp 3x"/);
    assert.match(out, /url\(https:\/\/yelly\.hu\/a\/x\.png\)/);
    assert.match(out, /href="\/\/cdn\.x\/y"/, 'protocol-relative addresses stay');
    assert.doesNotMatch(out, /\[data-layer-id="h"\]/, 'animation start states are dropped');
    assert.match(out, /data-gsap-hidden/, 'hidden-by-design elements stay hidden');
    assert.match(out, /__yellyOrigins=\["https:\/\/yelly\.hu","https:\/\/berc\.yelly\.hu"\]/);
    assert.match(out, /yelly-preview/);
    const script = out.match(/<script>(\(function\(\)[\s\S]*?)<\/script>/)![1];
    assert.doesNotThrow(() => new Function(script));
    assert.ok(out.indexOf('__yellyPath') > out.indexOf('<body>'), 'the script runs in the body');
    assert.doesNotMatch(staticPage('<p>x</p>', 'https://yelly.hu', { path: '/</script><b>' }), /<\/script><b>/, 'the path cannot close the script');
  });

  it('sends a large page in parts under the host limit', async () => {
    const { pagePart, PAGE_PART_CHARS } = await import('./connector/page-html');
    const html = 'x'.repeat(PAGE_PART_CHARS * 2 + 10);
    const parts = [0, 1, 2].map((i) => pagePart(html, i));
    assert.deepEqual(parts.map((p) => [p.part, p.parts, p.total]), [[0, 3, html.length], [1, 3, html.length], [2, 3, html.length]]);
    assert.equal(parts.map((p) => p.html).join(''), html);
    assert.ok(parts.every((p) => p.html.length <= PAGE_PART_CHARS && PAGE_PART_CHARS < 150_000));
    assert.equal(pagePart('<p>small</p>', 5).parts, 1);
    assert.equal(pagePart('<p>small</p>', 5).html, '<p>small</p>');
  });

  it('keeps connector URLs lower case', async () => {
    const { generateToken } = await import('./connector/account-tokens');
    for (let i = 0; i < 20; i++) assert.match(generateToken(), /^yelly_[a-z0-9]{32,}$/);
  });

  it('takes a snapshot, falling back to the renamed API', async () => {
    const { takeScreenshot, snapshotPath, getBrowserConfig } = await import('./connector/screenshot');
    assert.equal(getBrowserConfig({}), null);
    assert.deepEqual(getBrowserConfig({ YELLY_R2_ACCOUNT_ID: 'acc', YELLY_CF_API_TOKEN: 't' }), { accountId: 'acc', token: 't' });
    assert.equal(getBrowserConfig({ YELLY_R2_ACCOUNT_ID: 'acc', YELLY_CF_API_TOKEN: 't', YELLY_CF_BROWSER_TOKEN: 'b' })?.token, 'b');
    assert.notEqual(snapshotPath('draft', '/', 'v1'), snapshotPath('draft', '/', 'v2'));
    assert.match(snapshotPath('live', '/about', 'v1'), /^_yelly\/snapshots\/[0-9a-f]{24}\.jpg$/);
    const calls: string[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push(url);
      assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer t');
      assert.equal(JSON.parse(String(init.body)).screenshotOptions.fullPage, true);
      if (url.includes('/browser-rendering/')) return new Response('nope', { status: 404 });
      return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });
    }) as unknown as typeof fetch;
    const image = await takeScreenshot({ accountId: 'acc', token: 't' }, 'https://x.yelly.hu/', fake);
    assert.deepEqual([...image], [1, 2, 3]);
    assert.equal(calls.length, 2);
    await assert.rejects(takeScreenshot({ accountId: 'acc', token: 't' }, 'https://x/', (async () => new Response('denied', { status: 403 })) as unknown as typeof fetch), /403/);
  });
});

describe('AI toolbar', () => {
  it('opens a chat that selects this site and shows its card', async () => {
    const { siteChatPrompt } = await import('./ui/comments/agent-links');
    const prompt = siteChatPrompt({ id: A, name: 'Kovács Pékség' }, 2);
    assert.match(prompt, /select_site with site_id "[0-9a-f-]{36}"/);
    assert.match(prompt, /site card/);
    assert.match(prompt, /2 open comments/);
    assert.doesNotMatch(siteChatPrompt(null), /select_site/);
    const { agentLink } = await import('./ui/comments/agent-links');
    assert.ok(agentLink('claude', prompt).length < 2000, 'fits a link');
  });
});

describe('signed draft previews for the chat card', () => {
  const secret = 'test-secret';

  it('signs a site and an expiry, and rejects tampering, other secrets and old links', async () => {
    const { createPreviewToken, verifyPreviewToken } = await import('./connector/preview-link');
    const now = Date.parse('2026-12-05T18:00:00Z');
    const token = createPreviewToken(A, secret, now);
    assert.equal(verifyPreviewToken(token, secret, now), A);
    assert.equal(verifyPreviewToken(token, 'other', now), null);
    assert.equal(verifyPreviewToken(token, secret, now + 61 * 60_000), null, 'expires after an hour');
    const [payload, sig] = token.split('.');
    const forged = Buffer.from(`${B}.${Math.floor(now / 1000) + 3600}`).toString('base64url');
    assert.equal(verifyPreviewToken(`${forged}.${sig}`, secret, now), null);
    assert.equal(verifyPreviewToken(`${payload}.${sig}.x`, secret, now), null);
  });

  it('derives the secret from the service key unless one is set', async () => {
    const { previewSecret } = await import('./connector/preview-link');
    assert.equal(previewSecret({ YELLY_PREVIEW_SECRET: ' s ' }, 'key'), 's');
    assert.equal(previewSecret({}, 'key')?.length, 64);
    assert.notEqual(previewSecret({}, 'key'), 'key');
    assert.equal(previewSecret({}, null), null);
  });

  it('rewrites /yp/<token>/<path> to that site’s draft preview, nothing else', async () => {
    const { createPreviewToken } = await import('./connector/preview-link');
    const { previewRewrite } = await import('./proxy-tenancy');
    const token = createPreviewToken(A, secret);
    const req = new NextRequest(new URL(`/yp/${token}/rolunk?x=1`, 'https://yelly.hu'));
    const res = await previewRewrite(req, async () => secret);
    assert.ok(res);
    assert.equal(new URL(res!.headers.get('x-middleware-rewrite')!).pathname, '/ycode/preview/rolunk');
    assert.equal(req.headers.get('x-tenant-id'), A);
    const root = await previewRewrite(new NextRequest(new URL(`/yp/${token}`, 'https://yelly.hu')), async () => secret);
    assert.equal(new URL(root!.headers.get('x-middleware-rewrite')!).pathname, '/ycode/preview');
    assert.equal((await previewRewrite(new NextRequest(new URL('/yp/bad/x', 'https://yelly.hu')), async () => secret))?.status, 401);
    assert.equal((await previewRewrite(new NextRequest(new URL(`/yp/${token}/x`, 'https://yelly.hu'), { method: 'POST' }), async () => secret))?.status, 405);
    assert.equal(await previewRewrite(new NextRequest(new URL('/ycode/preview/x', 'https://yelly.hu')), async () => secret), null);
  });

  it('keeps links inside the signed preview and sends outside links to the host', async () => {
    const { previewPrefix, previewHref } = await import('./ui/preview/PreviewBridge');
    assert.deepEqual(previewPrefix('/yp/tok/rolunk'), { prefix: '/yp/tok', path: '/rolunk' });
    assert.deepEqual(previewPrefix('/yp/tok'), { prefix: '/yp/tok', path: '/' });
    assert.equal(previewPrefix('/ycode/preview/x'), null);
    const o = 'https://yelly.hu';
    assert.deepEqual(previewHref('/ycode/preview/kapcsolat#form', '/yp/tok', o), { internal: '/yp/tok/kapcsolat#form' });
    assert.deepEqual(previewHref('/', '/yp/tok', o), { internal: '/yp/tok' });
    assert.deepEqual(previewHref('https://instagram.com/x', '/yp/tok', o), { external: 'https://instagram.com/x' });
    assert.equal(previewHref('/ycode/settings', '/yp/tok', o), null);
    assert.equal(previewHref('mailto:a@b.hu', '/yp/tok', o), null);
  });
});

describe('uploaded files in R2', () => {
  const env = {
    YELLY_ASSETS_STORAGE: 'r2', YELLY_R2_ACCOUNT_ID: 'acc', YELLY_R2_ACCESS_KEY_ID: 'k', YELLY_R2_SECRET_ACCESS_KEY: 's', YELLY_SITES_DOMAIN: 'yelly.hu',
  };

  function fakeS3(objects: Record<string, string> = {}) {
    const sent: Array<{ name: string; input: Record<string, unknown> }> = [];
    const client = {
      async send(cmd: { constructor: { name: string }; input: Record<string, unknown> }) {
        const name = cmd.constructor.name;
        sent.push({ name, input: cmd.input });
        const key = cmd.input.Key as string;
        if (name === 'HeadObjectCommand' || name === 'GetObjectCommand') {
          if (!(key in objects)) throw Object.assign(new Error('NotFound'), { name: 'NotFound' });
          return { ContentType: 'image/png', Body: { transformToByteArray: async () => new TextEncoder().encode(objects[key]) } };
        }
        return {};
      },
    };
    return { sent, factory: async () => client as never };
  }

  it('is off unless switched on, and serves files from the files host', async () => {
    const { getFilesConfig, publicFileUrl } = await import('./storage/r2-files');
    assert.equal(getFilesConfig({ ...env, YELLY_ASSETS_STORAGE: '' }), null);
    const config = getFilesConfig(env)!;
    assert.equal(config.filesHost, 'files.yelly.hu');
    assert.equal(publicFileUrl(config, A, 'website/1-a b.png'), `https://files.yelly.hu/${A}/website/1-a%20b.png`);
  });

  it('keeps each site in its own folder, never overwrites by accident, and refuses escapes', async () => {
    const { createR2FileApi, getFilesConfig, fileKey } = await import('./storage/r2-files');
    const s3 = fakeS3({ [`assets/${A}/website/taken.png`]: 'x' });
    const files = createR2FileApi(A, getFilesConfig(env)!, undefined, s3.factory);
    const up = await files.upload('website/new.png', new Uint8Array([1]), { contentType: 'image/png', cacheControl: '3600' });
    assert.equal(up.error, null);
    const put = s3.sent.find((c) => c.name === 'PutObjectCommand')!;
    assert.equal(put.input.Key, `assets/${A}/website/new.png`);
    assert.equal(put.input.CacheControl, 'public, max-age=3600');
    assert.equal((await files.upload('website/taken.png', 'y')).error?.statusCode, '409');
    assert.equal((await files.upload('website/taken.png', 'y', { upsert: true })).error, null);
    assert.throws(() => fileKey(A, '../other/x.png'));
    assert.equal(files.getPublicUrl('website/new.png').data.publicUrl, `https://files.yelly.hu/${A}/website/new.png`);
  });

  it('falls back to the Supabase copy for files not moved yet, and removes both', async () => {
    const { createR2FileApi, getFilesConfig } = await import('./storage/r2-files');
    const removed: string[][] = [];
    const legacy = {
      download: async (path: string) => ({ data: path === 'website/old.png' ? new Blob(['old']) : null, error: path === 'website/old.png' ? null : 'nope' }),
      remove: async (paths: string[]) => { removed.push(paths); return { data: [], error: null }; },
    };
    const s3 = fakeS3();
    const files = createR2FileApi(A, getFilesConfig(env)!, legacy, s3.factory);
    const got = await files.download('website/old.png');
    assert.equal(await (got.data as Blob).text(), 'old');
    await files.remove(['website/old.png']);
    assert.deepEqual(removed, [['website/old.png']]);
    assert.ok(s3.sent.some((c) => c.name === 'DeleteObjectsCommand'));
  });

  it('finds the asset behind an /a/ proxy URL, so the route can run for its site', async () => {
    const { assetIdFromPath } = await import('./proxy-assets');
    assert.equal(assetIdFromPath('/a/7NCsV8moFAYchoqa6ceQcg/4.webp'), 'f24c0226-db45-4fdb-9d95-a174f598a326');
    assert.equal(assetIdFromPath('/a/short/x.png'), null);
    assert.equal(assetIdFromPath('/ycode/a/7NCsV8moFAYchoqa6ceQcg/4.webp'), null);
  });

  it('reads the storage path from an old Supabase URL', async () => {
    const { pathFromSupabaseUrl } = await import('./storage/migrate');
    assert.equal(pathFromSupabaseUrl(`https://x.supabase.co/storage/v1/object/public/assets/${A}/components/c1.webp?v=2`, A), 'components/c1.webp');
    assert.equal(pathFromSupabaseUrl('https://example.com/x.png', A), null);
  });
});

describe('per-tenant upserts', () => {
  it('puts tenant_id in front of conflict targets tenancy made per tenant', async () => {
    const { scopeUpserts, tenantConflictTarget } = await import('./scope-client');
    assert.equal(tenantConflictTarget('settings', 'key'), 'tenant_id,key');
    assert.equal(tenantConflictTarget('app_settings', 'app_id, key'), 'tenant_id,app_id,key');
    assert.equal(tenantConflictTarget('pages', 'id,is_published'), 'id,is_published');
    assert.equal(tenantConflictTarget('settings', undefined), undefined);

    const seen: Array<[string, unknown]> = [];
    const client = {
      from: (table: string) => ({ upsert: (_values: unknown, options?: { onConflict?: string }) => { seen.push([table, options?.onConflict]); return 'ok'; } }),
    };
    scopeUpserts(client as never);
    (client as never as { from: (t: string) => { upsert: (v: unknown, o?: unknown) => unknown } }).from('settings').upsert({ key: 'draft_css' }, { onConflict: 'key' });
    (client as never as { from: (t: string) => { upsert: (v: unknown, o?: unknown) => unknown } }).from('pages').upsert({}, { onConflict: 'id,is_published' });
    assert.deepEqual(seen, [['settings', 'tenant_id,key'], ['pages', 'id,is_published']]);
  });
});

describe('builder session cookie', () => {
  it('keeps every Supabase client on one cookie name that sites cannot set', async () => {
    const { createServerClient, AUTH_COOKIE_NAME, authCookieOptions } = await import('./supabase-ssr');
    const client = createServerClient('https://x.supabase.co', 'anon', {
      cookies: { getAll: () => [], setAll: () => {} },
      cookieOptions: { name: 'something-else' },
    });
    assert.equal((client.auth as unknown as { storageKey: string }).storageKey, AUTH_COOKIE_NAME);
    assert.equal(AUTH_COOKIE_NAME, 'yelly-auth', 'plain name outside production');
    assert.equal(authCookieOptions().path, '/');
  });
});

describe('custom domains', () => {
  it('reads what people type as a hostname', async () => {
    const { normalizeHostname } = await import('./hosting/hostnames');
    assert.equal(normalizeHostname(' https://WWW.Kovacs.hu/rolunk?x=1 '), 'www.kovacs.hu');
    assert.equal(normalizeHostname('kovács.hu'), 'xn--kovcs-zqa.hu');
    assert.equal(normalizeHostname('shop.example.co.uk.'), 'shop.example.co.uk');
    for (const bad of ['', 'localhost', 'not a domain', '-x.hu', 'x..hu', '1.2.3.4']) assert.equal(normalizeHostname(bad), null, bad);
  });

  it('connects a root domain as www plus a redirect, a subdomain on its own', async () => {
    const { plan, dnsName } = await import('./hosting/hostnames');
    assert.deepEqual(plan('kovacs.hu'), [
      { hostname: 'www.kovacs.hu', redirectTo: null, primaryCandidate: true },
      { hostname: 'kovacs.hu', redirectTo: 'www.kovacs.hu', primaryCandidate: false },
    ]);
    assert.deepEqual(plan('www.kovacs.hu'), plan('kovacs.hu'));
    assert.deepEqual(plan('shop.kovacs.hu'), [{ hostname: 'shop.kovacs.hu', redirectTo: null, primaryCandidate: true }]);
    assert.equal(plan('example.co.uk')[0].hostname, 'www.example.co.uk');
    assert.equal(dnsName('www.kovacs.hu'), 'www');
    assert.equal(dnsName('kovacs.hu'), '@');
    assert.equal(dnsName('shop.example.co.uk'), 'shop');
    assert.equal(dnsName('a.b.kovacs.hu'), 'a.b');
  });

  it('serves a domain only once Cloudflare has validated it and issued the certificate', async () => {
    const { domainStatus } = await import('./hosting/cloudflare');
    assert.deepEqual(domainStatus({ id: '1', hostname: 'x', status: 'active', ssl: { status: 'active' } }), { status: 'active', error: null });
    assert.equal(domainStatus({ id: '1', hostname: 'x', status: 'active', ssl: { status: 'pending_validation' } }).status, 'pending');
    assert.equal(domainStatus({ id: '1', hostname: 'x', status: 'pending', verification_errors: ['custom hostname does not CNAME to this zone.'] }).error, 'custom hostname does not CNAME to this zone.');
    assert.equal(domainStatus({ id: '1', hostname: 'x', status: 'moved' }).status, 'error');
  });

  it('asks Cloudflare for an HTTP-validated certificate on the sites zone', async () => {
    const { createCustomHostname, getSaasConfig, deleteCustomHostname } = await import('./hosting/cloudflare');
    const config = getSaasConfig({ YELLY_CF_API_TOKEN: 't', YELLY_CF_ZONE_ID: 'z', YELLY_SITES_DOMAIN: 'yellysites.hu' })!;
    assert.equal(config.cnameTarget, 'cname.yellysites.hu');
    assert.equal(getSaasConfig({ YELLY_CF_ZONE_ID: 'z' }), null);
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (init.method === 'DELETE') return new Response(JSON.stringify({ success: false, errors: [{ message: 'not found' }] }), { status: 404 });
      return new Response(JSON.stringify({ success: true, result: { id: 'ch1', hostname: 'www.kovacs.hu', status: 'pending' } }));
    }) as unknown as typeof fetch;
    const ch = await createCustomHostname(config, 'www.kovacs.hu', fake);
    assert.equal(ch.id, 'ch1');
    assert.equal(calls[0].url, 'https://api.cloudflare.com/client/v4/zones/z/custom_hostnames');
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer t');
    assert.deepEqual(JSON.parse(String(calls[0].init.body)).ssl, { method: 'http', type: 'dv', settings: { min_tls_version: '1.2' } });
    await deleteCustomHostname(config, 'gone', fake); // already gone is fine
  });

  it('adds the Domains page to settings without touching upstream’s list', async () => {
    const { SETTINGS_NAV_ITEMS } = await import('./settings-nav-items');
    assert.deepEqual(SETTINGS_NAV_ITEMS.slice(0, 2).map((i) => i.id), ['general', 'domains']);
    assert.ok(SETTINGS_NAV_ITEMS.some((i) => i.id === 'users'));
    assert.ok(!SETTINGS_NAV_ITEMS.some((i) => i.id === 'updates'));
  });
});

describe('Yelly live sync', () => {
  it('turns change notes into the refreshes the editor needs', async () => {
    const { collect } = await import('./ui/useYellySync');
    const blank = () => ({ pages: false, pageIds: new Set<string>(), components: false, componentIds: new Set<string>(), fonts: false, colors: false, globals: false });
    let p = blank();
    p = collect(p, { channel: 'page:p1:updates', event: 'layers_full_sync', page_id: 'p1', at: 0 });
    p = collect(p, { channel: 'components:updates', event: 'component_layers_updated', component_id: 'c1', at: 0 });
    p = collect(p, { channel: 'fonts:updates', event: 'fonts_changed', at: 0 });
    assert.deepEqual([...p.pageIds], ['p1']);
    assert.equal(p.pages, false);
    assert.equal(p.components, true);
    assert.deepEqual([...p.componentIds], ['c1']);
    assert.equal(p.fonts, true);
    p = collect(p, { channel: 'pages:updates', event: 'page_created', at: 0 });
    assert.equal(p.pages, true);
  });
});

describe('Yelly hosting', () => {
  it('is off until every R2 setting and the sites domain are present', async () => {
    const { getHostingConfig } = await import('./hosting/r2');
    assert.equal(getHostingConfig({}), null);
    const config = getHostingConfig({
      YELLY_R2_ACCOUNT_ID: 'acc', YELLY_R2_ACCESS_KEY_ID: 'k', YELLY_R2_SECRET_ACCESS_KEY: 's',
      YELLY_SITES_DOMAIN: ' YellySites.hu/ ',
    });
    assert.equal(config?.bucket, 'yelly-sites');
    assert.equal(config?.sitesDomain, 'yellysites.hu');
  });

  it('keeps every file inside the tenant folder', async () => {
    const { siteKey } = await import('./hosting/r2');
    assert.equal(siteKey(A, 'index.html'), `sites/${A}/index.html`);
    assert.equal(siteKey(A, '/a/x/logo.png'), `sites/${A}/a/x/logo.png`);
    assert.throws(() => siteKey(A, `../${B}/index.html`));
  });

  it('removes only files the new publish no longer has', async () => {
    const { staleKeys } = await import('./hosting/r2');
    assert.deepEqual(staleKeys(['index.html', 'old/index.html', 'a/1.png'], ['index.html', 'a/1.png', 'new/index.html']), ['old/index.html']);
  });

  it('revalidates HTML and caches assets', async () => {
    const { cacheControlFor } = await import('./hosting/r2');
    assert.match(cacheControlFor('about/index.html'), /max-age=0/);
    assert.match(cacheControlFor('a/x/logo.webp'), /max-age=86400/);
  });

  it('the webhook overlay keeps every upstream export', async () => {
    const overlay = await import('./webhook-service');
    const upstream = await import('../lib/services/webhookService');
    const fns = (m: object) => Object.keys(m).sort();
    assert.deepEqual(fns(overlay), fns(upstream));
    assert.notEqual(overlay.dispatchSitePublishedEvent, upstream.dispatchSitePublishedEvent);
  });
});

describe('comments', () => {
  const base = {
    page_id: 'p1', component_id: null, layer_id: 'heading-1', layer_snapshot: { name: 'Heading', text: 'Welcome home' },
    author_kind: 'user' as const, author_id: 'u1', author_name: 'Berci', status: 'open' as const,
    anchor: {}, ai_status: null, ai_error: null,
    resolved_at: null, resolved_by: null, created_at: '2026-12-02T10:00:00Z', updated_at: '2026-12-02T10:00:00Z',
  };

  it('groups replies under their thread, oldest first', async () => {
    const { groupThreads } = await import('./comments/repository');
    const threads = groupThreads([
      { ...base, id: 't1', parent_id: null, body: 'Shorter please' },
      { ...base, id: 'r1', parent_id: 't1', body: 'Done', author_kind: 'ai', author_name: 'AI' },
      { ...base, id: 't2', parent_id: null, body: 'Bluer' },
      { ...base, id: 'orphan', parent_id: 'missing', body: 'x' },
    ]);
    assert.deepEqual(threads.map((t) => [t.id, t.replies.map((r) => r.id)]), [['t1', ['r1']], ['t2', []]]);
  });

  it('builds an agent prompt with the element and the whole conversation', async () => {
    const { aiPromptForThread } = await import('./comments/prompt');
    const thread = {
      ...base, id: 't1', parent_id: null, body: 'Shorter please',
      replies: [{ ...base, id: 'r1', parent_id: 't1', body: 'Even shorter', author_name: 'Berci' }],
    };
    const prompt = aiPromptForThread(thread);
    assert.match(prompt, /heading-1/);
    assert.match(prompt, /Welcome home/);
    assert.match(prompt, /Berci: Shorter please\nBerci: Even shorter/);
    assert.match(prompt, /resolve_comment/);
    assert.doesNotMatch(aiPromptForThread(thread, { commentTools: false }), /resolve_comment/);
  });

  it('builds one prompt for every open thread and a short MCP prompt', async () => {
    const { allThreadsPrompt, mcpAgentPrompt } = await import('./comments/prompt');
    const t = (id: string, body: string) => ({ ...base, id, parent_id: null, body, replies: [] });
    const all = allThreadsPrompt([t('t1', 'Shorter please'), t('t2', 'Bluer')]);
    assert.match(all, /2 open comments/);
    assert.match(all, /1\. \[t1\][\s\S]*Shorter please[\s\S]*2\. \[t2\][\s\S]*Bluer/);
    const short = mcpAgentPrompt({ pageId: 'p1', pageName: 'Home' });
    assert.match(short, /page "Home" \(p1\)/);
    assert.match(short, /list_comments/);
    assert.ok(short.length < 500);
  });

  it('gives authors stable initials and colours', async () => {
    const { avatarColor, initials } = await import('./ui/comments/parts');
    assert.equal(initials('berci@yelly.hu'), 'B');
    assert.equal(initials('anna.kovacs@x.hu'), 'AK');
    assert.equal(initials('Nagy Bertalan'), 'NB');
    assert.equal(avatarColor('berci@yelly.hu'), avatarColor('berci@yelly.hu'));
  });

  it('builds prefilled links for each AI client', async () => {
    const { agentLink } = await import('./ui/comments/agent-links');
    assert.equal(agentLink('claude', 'a b&c'), 'https://claude.ai/new?q=a%20b%26c');
    assert.equal(agentLink('claude-desktop', 'x'), 'claude://claude.ai/new?q=x');
    assert.equal(agentLink('chatgpt', 'x'), 'https://chatgpt.com/?q=x');
    assert.equal(agentLink('cursor', 'x'), 'https://cursor.com/link/prompt?text=x');
  });

  it('takes a readable text excerpt from a layer', async () => {
    const { layerText } = await import('./comments/prompt');
    const layer = { id: 'h', name: 'heading', variables: { text: { type: 'dynamic_rich_text', data: { content: [{ type: 'text', text: 'Welcome <b>home</b>' }] } } } };
    assert.equal(layerText(layer as never), 'Welcome home');
    assert.equal(layerText({ id: 'd', name: 'div' } as never), undefined);
  });

  it('the MCP server overlay adds the comment tools and instructions', async () => {
    const { createMcpServer } = await import('./mcp-server');
    const server = createMcpServer() as unknown as { _registeredTools: Record<string, unknown>; server: { _instructions?: string } };
    for (const name of ['list_comments', 'reply_to_comment', 'resolve_comment', 'list_pages']) {
      assert.ok(server._registeredTools[name], `${name} missing`);
    }
    assert.match(server.server._instructions ?? '', /list_comments/);
    assert.ok((server.server._instructions ?? '').startsWith('## Sites (Yelly): the site card is the interface'), 'site card rules come first');
  });
});

describe('canvas comment geometry', () => {
  it('maps clicks into the scaled canvas and pins back out', async () => {
    const g = await import('./ui/comments/geometry');
    const frame = { left: 100, top: 50, width: 800, height: 600 };
    const scale = g.canvasScale(frame, 1000); // drawn at 80%
    assert.equal(scale, 0.8);
    const point = g.toCanvasPoint(500, 450, frame, scale);
    assert.deepEqual(point, { x: 500, y: 500 });
    const element = { left: 400, top: 450, width: 200, height: 100 };
    const anchor = g.anchorOn(point, element);
    assert.deepEqual(anchor, { x: 0.5, y: 0.5 });
    assert.deepEqual(g.pinPosition(anchor, element, frame, scale), { x: 500, y: 450 });
    // Scrolled out of view: no pin.
    assert.equal(g.pinPosition(anchor, { ...element, top: -900 }, frame, scale), null);
  });

  it('keeps popovers on screen', async () => {
    const g = await import('./ui/comments/geometry');
    assert.deepEqual(g.placePopover({ x: 200, y: 300 }, { width: 300, height: 200 }, { width: 1440, height: 1000 }), { left: 240, top: 268 });
    assert.deepEqual(g.placePopover({ x: 1400, y: 900 }, { width: 300, height: 200 }, { width: 1440, height: 1000 }), { left: 1092, top: 788 });
  });
});

describe('comment AI runner helpers', () => {
  it('clamps pin anchors and trims agent replies', async () => {
    const { clampAnchor } = await import('./comments/repository');
    assert.deepEqual(clampAnchor({ x: 1.4, y: -2 }), { x: 1, y: 0 });
    assert.deepEqual(clampAnchor({ x: 0.12345, y: 0.5 }), { x: 0.123, y: 0.5 });
    assert.deepEqual(clampAnchor(undefined), {});
    const { replyFromAgentText } = await import('./comments/ai-runner');
    assert.equal(replyFromAgentText('  '), 'Done.');
    assert.equal(replyFromAgentText('a\n\n\n\nb'), 'a\n\nb');
    assert.ok(replyFromAgentText('x'.repeat(3000)).length <= 1501);
  });
});

describe('update notice', () => {
  it('is never shown to someone who is not a platform admin', async () => {
    const realFetch = globalThis.fetch;
    let called = false;
    globalThis.fetch = (async () => { called = true; throw new Error('no network'); }) as typeof fetch;
    try {
      const { checkForUpdates } = await import('./check-updates');
      assert.deepEqual(await checkForUpdates('1.0.0'), { available: false, currentVersion: '1.0.0' });
      assert.equal(called, false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('sites of a person without an agency', () => {
  const C = 'cccccccc-0000-4000-8000-000000000003';
  const D = 'dddddddd-0000-4000-8000-000000000004';
  const USER = 'eeeeeeee-0000-4000-8000-000000000005';
  type Row = { id: string; slug: string; name: string; status: string; agency_id: string | null; settings: object };
  const row = (id: string, extra: Partial<Row> = {}): Row => ({ id, slug: id.slice(0, 4), name: id.slice(0, 4), status: 'active', agency_id: null, settings: {}, ...extra });

  /** The few Supabase calls sites.ts makes, over plain arrays. */
  function fake(meta: Record<string, unknown>, tenants: Row[], opts: { failUserUpdate?: boolean; agency?: object } = {}) {
    const user = { id: USER, email: 'anna@example.hu', app_metadata: meta };
    const from = (table: string) => {
      let rows: Array<Record<string, unknown>> = table === 'tenants' ? tenants as never : opts.agency ? [opts.agency as never] : [];
      let patch: object | null = null;
      let remove = false;
      const q: Record<string, unknown> = {
        select: () => q, order: () => q, neq: () => q,
        or: (f: string) => { rows = rows.filter((r) => f.includes(String(r.id)) || (r.agency_id && f.includes(String(r.agency_id)))); return q; },
        in: (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return q; },
        eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q; },
        update: (p: object) => { patch = p; return q; },
        delete: () => { remove = true; return q; },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (done: (r: unknown) => unknown) => {
          if (patch) rows.forEach((r) => Object.assign(r, patch));
          if (remove) rows.forEach((r) => tenants.splice(tenants.indexOf(r as never), 1));
          return Promise.resolve({ data: rows, count: rows.length, error: null }).then(done);
        },
      };
      return q;
    };
    const client = {
      from,
      rpc: async (_: string, args: { p_slug: string; p_name: string }) => {
        tenants.push(row(D, { slug: args.p_slug, name: args.p_name }));
        return { data: D, error: null };
      },
      auth: { admin: {
        getUserById: async () => ({ data: { user }, error: null }),
        listUsers: async () => ({ data: { users: [user] }, error: null }),
        updateUserById: async (_: string, a: { app_metadata: object }) => {
          if (opts.failUserUpdate) return { error: { message: 'auth is down' } };
          user.app_metadata = { ...user.app_metadata, ...a.app_metadata };
          return { error: null };
        },
      } },
    };
    return { client: client as never, user, tenants };
  }

  it('creates a second site, owned by the person and opened', async () => {
    const { createSite, listSites } = await import('./sites');
    const f = fake({ tenant_id: A, role: 'owner' }, [row(A)]);
    const site = await createSite(USER, { name: 'Kovács Pékség' }, f.client);
    assert.equal(site.slug, 'kovacs-pekseg');
    assert.equal(site.agency_id, null);
    assert.deepEqual(f.user.app_metadata, { tenant_id: D, role: 'owner', sites: { [A]: 'owner', [D]: 'owner' } });
    const { account, agency, sites } = await listSites(USER, f.client);
    assert.equal(agency, null);
    assert.equal(sites.length, 2);
    assert.deepEqual(account, { site_count: 2, site_limit: 3, can_create: true, blocked: null });
  });

  it('stops at the limit, and a raised limit lifts it', async () => {
    const { createSite, setAccountSiteLimit } = await import('./sites');
    const f = fake({ tenant_id: A, role: 'owner', sites: { [A]: 'owner', [B]: 'owner', [C]: 'owner' } }, [row(A), row(B), row(C)]);
    await assert.rejects(createSite(USER, { name: 'Fourth' }, f.client), { status: 402 });
    assert.equal(f.tenants.length, 3);
    await setAccountSiteLimit(USER, 4, f.client);
    assert.equal(f.user.app_metadata.tenant_id, A);
    await createSite(USER, { name: 'Fourth' }, f.client);
    assert.equal(f.tenants.length, 4);
    for (const bad of [-1, 1.5, '4', null, 1001]) await assert.rejects(setAccountSiteLimit(USER, bad, f.client));
  });

  it('counts only owned sites outside an agency', async () => {
    const { accountPlan } = await import('./memberships');
    const meta = { sites: { [A]: 'owner', [B]: 'editor', [C]: 'owner' } };
    assert.equal(accountPlan(meta, [row(A), row(B), row(C, { agency_id: D })])?.site_count, 1);
    assert.equal(accountPlan({ ...meta, agency_id: D, agency_role: 'member' }, []), null);
  });

  it('refuses uninvited accounts, owners of a suspended site and agency members', async () => {
    const { createSite } = await import('./sites');
    const refused = async (f: ReturnType<typeof fake>) => {
      const before = f.tenants.length;
      await assert.rejects(createSite(USER, { name: 'X site' }, f.client), { status: 403 });
      assert.equal(f.tenants.length, before);
    };
    await refused(fake({}, []));
    await refused(fake({ tenant_id: A, role: 'owner' }, [row(A, { status: 'suspended' })]));
    await refused(fake({ agency_id: B, agency_role: 'member' }, []));
  });

  it('still puts an agency owner’s site in the agency, within its limit', async () => {
    const { createSite } = await import('./sites');
    const agency = { id: B, name: 'Pixel', status: 'active', site_limit: 1 };
    const f = fake({ agency_id: B, agency_role: 'owner' }, [], { agency });
    assert.equal((await createSite(USER, { name: 'Client' }, f.client)).agency_id, B);
    assert.equal(f.tenants[0].agency_id, B);
    await assert.rejects(createSite(USER, { name: 'Another' }, f.client), { status: 402 });
  });

  it('takes the new site back when the account can’t be linked', async () => {
    const { createSite } = await import('./sites');
    const f = fake({ tenant_id: A, role: 'owner' }, [row(A)], { failUserUpdate: true });
    await assert.rejects(createSite(USER, { name: 'Lost' }, f.client), /auth is down/);
    assert.deepEqual(f.tenants.map((t) => t.id), [A]);
  });

  it('lists accounts with their limits for the console', async () => {
    const { listAccounts } = await import('./sites');
    const f = fake({ tenant_id: A, role: 'owner', site_limit: 0 }, [row(A)]);
    assert.deepEqual(await listAccounts(f.client), [{ id: USER, email: 'anna@example.hu', site_count: 1, site_limit: 0, can_create: false, blocked: 'limit' }]);
  });
});
