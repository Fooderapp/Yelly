import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Domain, DomainsOverview } from '../hosting/domains';
import { canManageDomains } from '../memberships';
import { PlatformError } from '../platform';
import { dnsRecords, matchDomains, registerDomainTools, type DomainToolDeps } from './domain-tools';
import { createRemovalCode, verifyRemovalCode } from './removal-token';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';

const domain = (hostname: string, over: Partial<Domain> = {}): Domain => ({
  id: `id-${hostname}`, hostname, status: 'active', error: null, is_primary: false, redirect_to: null,
  verification: {}, checked_at: null, created_at: '2026-01-01', ...over,
});

async function setup(options: { access?: 'manage' | 'role' | 'one-site'; domains?: Domain[]; secret?: string | null; fail?: Error } = {}) {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const calls: string[] = [];
  const state = { tenantId: A, domains: options.domains ?? [] };
  const overview = (): DomainsOverview => ({ enabled: true, cname_target: 'cname.yelly.hu', domains: [...state.domains] });
  const deps: DomainToolDeps = {
    context: async () => ({ tenantId: state.tenantId, siteName: 'Berc', access: options.access ?? 'manage' }),
    secret: async () => (options.secret === undefined ? 'secret' : options.secret),
    list: async () => { if (options.fail) throw options.fail; return overview(); },
    add: async (_t, hostname) => {
      calls.push(`add ${hostname}`);
      state.domains.push(domain('www.uj.hu', { status: 'pending', is_primary: true }), domain('uj.hu', { status: 'pending', redirect_to: 'www.uj.hu' }));
      return overview();
    },
    check: async (_t, id) => {
      calls.push(`check ${id}`);
      const d = state.domains.find((x) => x.id === id)!;
      d.status = 'active';
      return d;
    },
    setPrimary: async (_t, id) => {
      calls.push(`primary ${id}`);
      state.domains = state.domains.map((d) => ({ ...d, is_primary: d.id === id }));
      return overview();
    },
    // Like the real one: the redirect goes with its www address.
    remove: async (_t, id) => {
      calls.push(`remove ${id}`);
      const gone = state.domains.find((d) => d.id === id)!;
      state.domains = state.domains.filter((d) => d.id !== id && d.redirect_to !== gone.hostname);
      return overview();
    },
  };
  const server = new McpServer({ name: 'test', version: '1' });
  registerDomainTools(server, deps);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'c', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args }) as {
      isError?: boolean; content: Array<{ text: string }>; structuredContent?: Record<string, unknown>;
    };
    return { error: !!r.isError, text: r.content[0].text, data: r.structuredContent };
  };
  return { call, calls, state, client };
}

const pair = () => [
  domain('www.kovacs.hu', { is_primary: true }),
  domain('kovacs.hu', { redirect_to: 'www.kovacs.hu' }),
  domain('shop.kovacs.hu'),
];

describe('domain tools: DNS records', () => {
  it('gives the same records as the settings page', () => {
    const txt = { txt_name: '_cf-custom-hostname.www.uj.hu', txt_value: 'abc' };
    const www = dnsRecords(domain('www.uj.hu', { status: 'pending', verification: txt }), 'cname.yelly.hu');
    assert.deepEqual(www.map((r) => [r.type, r.name, r.value]), [['CNAME', 'www', 'cname.yelly.hu'], ['TXT', txt.txt_name, 'abc']]);
    const [root] = dnsRecords(domain('uj.hu', { status: 'pending', redirect_to: 'www.uj.hu' }), 'cname.yelly.hu');
    assert.equal(root.name, '@');
    assert.match(root.note!, /redirect from uj\.hu to https:\/\/www\.uj\.hu/);
    assert.deepEqual(dnsRecords(domain('www.uj.hu'), 'cname.yelly.hu'), [], 'nothing left to do once active');
  });

  it('takes a root domain as its www address and redirect, a subdomain on its own', () => {
    const names = (input: string) => matchDomains(pair(), input).map((d) => d.hostname);
    assert.deepEqual(names('https://KOVACS.hu/'), ['www.kovacs.hu', 'kovacs.hu']);
    assert.deepEqual(names('www.kovacs.hu'), ['www.kovacs.hu', 'kovacs.hu']);
    assert.deepEqual(names('shop.kovacs.hu'), ['shop.kovacs.hu']);
    assert.throws(() => names('other.hu'), /not connected/);
    assert.throws(() => names('nonsense'), /Enter a domain/);
  });
});

describe('domain tools: who may do what', () => {
  it('lets only owners and admins with an account connector make changes', async () => {
    for (const access of ['role', 'one-site'] as const) {
      const { call, calls } = await setup({ access, domains: pair() });
      assert.equal((await call('list_domains')).error, false, 'anyone on the site can look');
      for (const name of ['add_domain', 'set_primary_domain', 'remove_domain']) {
        const r = await call(name, { domain: 'shop.kovacs.hu' });
        assert.equal(r.error, true, `${name} as ${access}`);
        assert.match(r.text, access === 'role' ? /Only owners and admins/ : /can only list/);
      }
      assert.deepEqual(calls, []);
    }
  });

  it('counts owners and admins as managers, not designers or editors', () => {
    assert.deepEqual((['owner', 'admin', 'designer', 'editor'] as const).filter(canManageDomains), ['owner', 'admin']);
  });

  it('marks only removal as destructive', async () => {
    const { client } = await setup();
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => [t.name, t.annotations?.readOnlyHint, t.annotations?.destructiveHint]), [
      ['list_domains', true, false], ['add_domain', false, false], ['set_primary_domain', false, false], ['remove_domain', false, true],
    ]);
  });

  it('keeps internal errors out of the chat', async () => {
    const quiet = console.error;
    console.error = () => {};
    try {
      const hidden = await (await setup({ fail: new Error('password=hunter2') })).call('list_domains');
      assert.equal(hidden.error, true);
      assert.equal(hidden.text.includes('hunter2'), false);
    } finally {
      console.error = quiet;
    }
    assert.match((await (await setup({ fail: new PlatformError('Known problem') })).call('list_domains')).text, /Known problem/);
  });
});

describe('domain tools: connecting', () => {
  it('returns the DNS records, then checks again on list', async () => {
    const { call, calls } = await setup();
    const added = await call('add_domain', { domain: 'uj.hu' });
    assert.match(added.text, /www\.uj\.hu: pending, main address/);
    assert.match(added.text, /CNAME \| name www \| value cname\.yelly\.hu/);
    const listed = await call('list_domains');
    assert.deepEqual(calls, ['add uj.hu', 'check id-www.uj.hu', 'check id-uj.hu']);
    assert.match(listed.text, /www\.uj\.hu: active/);
    assert.equal(listed.text.includes('DNS:'), false);
  });

  it('makes only a working domain the main address', async () => {
    const domains = [...pair(), domain('blog.kovacs.hu', { status: 'pending' })];
    const { call, calls } = await setup({ domains });
    assert.match((await call('set_primary_domain', { domain: 'blog.kovacs.hu' })).text, /doesn't work yet/);
    assert.equal((await call('set_primary_domain', { domain: 'kovacs.hu' })).error, false, 'already the main address');
    assert.deepEqual(calls, []);
    await call('set_primary_domain', { domain: 'shop.kovacs.hu' });
    assert.deepEqual(calls, ['primary id-shop.kovacs.hu']);
  });
});

describe('domain tools: disconnecting', () => {
  it('changes nothing until the code from the first call comes back', async () => {
    const { call, calls, state } = await setup({ domains: pair() });
    const first = await call('remove_domain', { domain: 'kovacs.hu' });
    assert.match(first.text, /Nothing has been changed yet/);
    assert.deepEqual(first.data?.would_disconnect, ['www.kovacs.hu', 'kovacs.hu']);
    assert.equal((await call('remove_domain', { domain: 'kovacs.hu', confirmation_code: 'yes' })).error, true);
    assert.deepEqual(calls, []);

    const code = first.data!.confirmation_code as string;
    assert.equal((await call('remove_domain', { domain: 'shop.kovacs.hu', confirmation_code: code })).error, true, 'not for another domain');
    state.tenantId = B;
    assert.equal((await call('remove_domain', { domain: 'kovacs.hu', confirmation_code: code })).error, true, 'not for another site');
    state.tenantId = A;
    assert.deepEqual(calls, []);

    const done = await call('remove_domain', { domain: 'kovacs.hu', confirmation_code: code });
    assert.equal(done.error, false);
    assert.deepEqual(calls, ['remove id-www.kovacs.hu'], 'the redirect goes with it');
    assert.deepEqual(state.domains.map((d) => d.hostname), ['shop.kovacs.hu']);
  });

  it('refuses without a signing secret, and codes expire after ten minutes', async () => {
    assert.equal((await (await setup({ domains: pair(), secret: null })).call('remove_domain', { domain: 'kovacs.hu' })).error, true);
    const now = 1_800_000_000_000;
    const code = createRemovalCode(A, ['x', 'y'], 's', now);
    assert.equal(verifyRemovalCode(code, A, ['y', 'x'], 's', now + 9 * 60_000), true);
    assert.equal(verifyRemovalCode(code, A, ['x', 'y'], 's', now + 11 * 60_000), false);
    assert.equal(verifyRemovalCode(code, A, ['x'], 's', now), false);
    assert.equal(verifyRemovalCode(code, A, ['x', 'y'], 'other', now), false);
  });
});
