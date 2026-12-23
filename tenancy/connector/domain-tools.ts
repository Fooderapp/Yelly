/**
 * MCP tools for the current site's own domains, on the same code as
 * Settings → Domains (hosting/domains.ts):
 *
 *   list_domains        the domains, their state and the DNS records to set
 *   add_domain          connect a domain
 *   set_primary_domain  make a connected domain the site's main address
 *   remove_domain       disconnect, in two calls (removal-token.ts)
 *
 * As in the editor, only the site's owners and admins may change domains. The
 * role is looked up on every call for the person behind an account connector.
 * A one-site connection doesn't say who is using it (designers can create
 * those too), so it can only list.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { headers } from 'next/headers';
import { z } from 'zod';

import { getSupabaseConfig } from '@/lib/supabase-server';

import {
  addDomain, checkDomain, listDomains, removeDomain, setPrimary, type Domain, type DomainsOverview,
} from '../hosting/domains';
import { dnsName, isRootDomain, normalizeHostname, plan } from '../hosting/hostnames';
import { canManageDomains } from '../memberships';
import { PlatformError } from '../platform';
import { accessTo } from '../sites';
import { getPlatformSupabaseAdmin, getTenantIdFromHeaders } from '../supabase-server';
import { ACCOUNT_TOKEN_HEADER } from './account-tokens';
import { previewSecret } from './preview-link';
import { createRemovalCode, verifyRemovalCode } from './removal-token';

export const DOMAIN_INSTRUCTIONS = `
## Domains (Yelly)

Connect the site's own domain with add_domain, then give the person the exact
DNS records it returns; they add them at the company that manages the domain.
Later, list_domains checks again. A domain works only once its status is
"active": never say it is live before that. remove_domain takes a site off
its address: show the person what the first call lists, and make the second
call only after they clearly say yes.`;

export interface SiteContext {
  tenantId: string;
  siteName: string;
  access: 'manage' | 'role' | 'one-site';
}

/** What the tools need from outside, so they can be tested without a server. */
export interface DomainToolDeps {
  context(): Promise<SiteContext>;
  secret(): Promise<string | null>;
  list(tenantId: string): Promise<DomainsOverview>;
  add(tenantId: string, hostname: string): Promise<DomainsOverview>;
  check(tenantId: string, id: string): Promise<Domain>;
  setPrimary(tenantId: string, id: string): Promise<DomainsOverview>;
  remove(tenantId: string, id: string): Promise<DomainsOverview>;
}

/** The selected site and whether this person may manage its domains and versions. */
export async function siteContext(): Promise<SiteContext> {
  const tenantId = await getTenantIdFromHeaders();
  const client = await getPlatformSupabaseAdmin();
  if (!tenantId || !client) throw new PlatformError('No site selected. Call list_sites, then select_site.');
  const { data: tenant } = await client.from('tenants').select('name').eq('id', tenantId).maybeSingle();
  if (!tenant) throw new PlatformError('Site not found', 404);

  const tokenId = (await headers()).get(ACCOUNT_TOKEN_HEADER);
  let access: 'manage' | 'role' | 'one-site' = 'one-site';
  if (tokenId) {
    access = 'role';
    const { data: token } = await client.from('yelly_account_tokens')
      .select('user_id').eq('id', tokenId).is('revoked_at', null).maybeSingle();
    const { data } = token ? await client.auth.admin.getUserById(token.user_id) : { data: null };
    const role = data?.user ? await accessTo(client, data.user, tenantId) : null;
    if (role && canManageDomains(role)) access = 'manage';
  }
  return { tenantId, siteName: tenant.name as string, access };
}

const defaultDeps: DomainToolDeps = {
  context: siteContext,
  async secret() {
    const config = await getSupabaseConfig().catch(() => null);
    return previewSecret(process.env, config?.serviceRoleKey ?? null);
  },
  list: listDomains,
  add: addDomain,
  check: checkDomain,
  setPrimary,
  remove: removeDomain,
};

export interface DnsRecord {
  type: string;
  name: string;
  value: string;
  note?: string;
}

/** The DNS records a domain still needs, as the Domains settings page shows them. */
export function dnsRecords(domain: Domain, target: string | null): DnsRecord[] {
  if (domain.status === 'active' || !target) return [];
  const root = isRootDomain(domain.hostname);
  const records: DnsRecord[] = [{
    type: 'CNAME',
    name: dnsName(domain.hostname),
    value: target,
    ...(root ? {
      note: 'Some providers call this ALIAS, ANAME or CNAME flattening. If the provider allows none of these on the root, '
        + `set up a redirect from ${domain.hostname} to https://${domain.redirect_to ?? `www.${domain.hostname}`} there instead.`,
    } : {}),
  }];
  if (domain.verification?.txt_name && domain.verification.txt_value) {
    records.push({
      type: 'TXT',
      name: domain.verification.txt_name,
      value: domain.verification.txt_value,
      note: 'Optional: only when moving a live site. Added before the CNAME is switched, it avoids downtime.',
    });
  }
  return records;
}

function describe(domain: Domain, target: string | null) {
  return {
    hostname: domain.hostname,
    status: domain.status,
    main_address: domain.is_primary,
    redirects_to: domain.redirect_to,
    last_check: domain.status === 'active' ? null : domain.error,
    dns_records: dnsRecords(domain, target),
  };
}

function overviewResult(siteName: string, overview: DomainsOverview, note?: string) {
  const domains = overview.domains.map((d) => describe(d, overview.cname_target));
  const lines = domains.flatMap((d) => [
    `${d.hostname}: ${d.status}${d.main_address ? ', main address' : ''}${d.redirects_to ? `, redirects to ${d.redirects_to}` : ''}`
      + (d.last_check ? ` (last check: ${d.last_check})` : ''),
    ...d.dns_records.map((r) => `  DNS: ${r.type} | name ${r.name} | value ${r.value}${r.note ? ` | ${r.note}` : ''}`),
  ]);
  const text = [
    note,
    `Domains of "${siteName}":`,
    ...(lines.length ? lines : ['none connected, the site uses its free address']),
    ...(overview.enabled ? [] : ['Custom domains are not set up on this server yet.']),
    ...(domains.some((d) => d.status === 'pending') ? ['DNS changes usually take a few minutes, sometimes a few hours. Call list_domains to check again.'] : []),
  ].filter(Boolean).join('\n');
  return { content: [{ type: 'text' as const, text }], structuredContent: { site: siteName, domains } };
}

const failure = (error: unknown) => {
  // Only our own messages reach the chat; anything else stays in the log.
  if (!(error instanceof PlatformError)) console.error('[yelly domains mcp]', error);
  const text = error instanceof PlatformError ? error.message : 'Something went wrong. Please try again.';
  return { content: [{ type: 'text' as const, text: `Error: ${text}` }], isError: true };
};

/** The connected domains an input means: "example.hu" is its www address and the redirect to it. */
export function matchDomains(domains: Domain[], input: string): Domain[] {
  const hostname = normalizeHostname(input);
  if (!hostname) throw new PlatformError('Enter a domain like example.hu or shop.example.hu');
  const names = plan(hostname).map((p) => p.hostname);
  const found = domains.filter((d) => names.includes(d.hostname) || (d.redirect_to !== null && names.includes(d.redirect_to)));
  if (!found.length) throw new PlatformError(`${hostname} is not connected to this site`, 404);
  return found;
}

export function registerDomainTools(server: McpServer, deps: DomainToolDeps = defaultDeps): void {
  const manager = async () => {
    const context = await deps.context();
    if (context.access === 'one-site') {
      throw new PlatformError('This connection is for one site and can only list domains. Use the account connector '
        + '(Build with AI in the editor) or Settings → Domains in the editor.', 403);
    }
    if (context.access !== 'manage') throw new PlatformError('Only owners and admins can manage domains', 403);
    return context;
  };
  const domainInput = z.string().min(3).max(300).describe('The domain, e.g. example.hu or shop.example.hu');

  server.registerTool(
    'list_domains',
    {
      title: 'List domains',
      description: 'The current site\'s own domains: whether each one works yet, which is the main address, and the DNS records '
        + 'still to be set. Checks waiting domains again, so call it to see whether DNS has been set up.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => {
      try {
        const { tenantId, siteName, access } = await deps.context();
        let overview = await deps.list(tenantId);
        const waiting = overview.enabled && access === 'manage' ? overview.domains.filter((d) => d.status !== 'active') : [];
        if (waiting.length) {
          // "Check now" in the editor: ask for a new validation, not just the last known state.
          await Promise.all(waiting.map((d) => deps.check(tenantId, d.id).catch(() => null)));
          overview = await deps.list(tenantId);
        }
        return overviewResult(siteName, overview);
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'add_domain',
    {
      title: 'Connect domain',
      description: 'Connect a domain the person owns to the current site and get the exact DNS records to set. A root domain '
        + '(example.hu) connects www.example.hu as the address, with example.hu redirecting to it. It works only after '
        + 'the DNS records are set at the domain\'s provider. Owners and admins only.',
      inputSchema: { domain: domainInput },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ domain }) => {
      try {
        const { tenantId, siteName } = await manager();
        const overview = await deps.add(tenantId, domain);
        return overviewResult(siteName, overview, 'Domain added. It starts working once these DNS records are set and checked.');
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'set_primary_domain',
    {
      title: 'Set main address',
      description: 'Make a connected, active domain the main address of the current site. Owners and admins only.',
      inputSchema: { domain: domainInput },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ domain }) => {
      try {
        const { tenantId, siteName } = await manager();
        const overview = await deps.list(tenantId);
        const target = matchDomains(overview.domains, domain).find((d) => !d.redirect_to);
        if (!target) throw new PlatformError('This domain only redirects; it can\'t be the main address');
        if (target.status !== 'active') {
          throw new PlatformError(`${target.hostname} doesn't work yet. Set its DNS records first (list_domains shows them).`);
        }
        const next = target.is_primary ? overview : await deps.setPrimary(tenantId, target.id);
        return overviewResult(siteName, next, `The main address is https://${target.hostname}.`);
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'remove_domain',
    {
      title: 'Disconnect domain',
      description: 'Disconnect a domain from the current site: visitors no longer reach the site there. Two calls: the first '
        + 'changes nothing and returns what would be disconnected with a confirmation_code. Show that to the person and '
        + 'call again with the code only after they clearly agree. Owners and admins only.',
      inputSchema: {
        domain: domainInput,
        confirmation_code: z.string().max(100).optional()
          .describe('The code from the first call, once the person has agreed to disconnect'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ domain, confirmation_code }) => {
      try {
        const { tenantId, siteName } = await manager();
        const secret = await deps.secret();
        if (!secret) throw new PlatformError('Domains can only be disconnected in the editor on this server', 503);
        const overview = await deps.list(tenantId);
        const targets = matchDomains(overview.domains, domain);
        const ids = targets.map((d) => d.id);
        const names = targets.map((d) => d.hostname);

        if (!confirmation_code) {
          const others = overview.domains.filter((d) => !ids.includes(d.id) && !d.redirect_to);
          const next = others.find((d) => d.status === 'active');
          const text = [
            `Nothing has been changed yet. This would disconnect from "${siteName}": ${names.join(', ')}.`,
            targets.some((d) => d.status === 'active') ? 'Visitors would no longer reach the site there.' : 'It is not working yet, so no visitors are affected.',
            ...(targets.some((d) => d.is_primary)
              ? [others.length ? `Another connected domain becomes the main address${next ? '' : ' once it is active'}.` : 'The site stays available at its free address.']
              : []),
            'Ask the person to confirm. After a clear yes, call remove_domain again with the confirmation_code (valid for 10 minutes).',
          ].join('\n');
          const code = createRemovalCode(tenantId, ids, secret);
          return {
            content: [{ type: 'text' as const, text: `${text}\nconfirmation_code: ${code}` }],
            structuredContent: { site: siteName, would_disconnect: names, confirmation_code: code },
          };
        }
        if (!verifyRemovalCode(confirmation_code, tenantId, ids, secret)) {
          throw new PlatformError('This confirmation code is not valid for this domain or has expired. Nothing was changed; call remove_domain without a code to start again.');
        }
        // Removing the www address takes its redirect along, so skip what is already gone.
        let next = overview;
        for (const target of [...targets].sort((a, b) => Number(!!a.redirect_to) - Number(!!b.redirect_to))) {
          if (next.domains.some((d) => d.id === target.id)) next = await deps.remove(tenantId, target.id);
        }
        return overviewResult(siteName, next, `Disconnected: ${names.join(', ')}.`);
      } catch (error) {
        return failure(error);
      }
    },
  );
}
