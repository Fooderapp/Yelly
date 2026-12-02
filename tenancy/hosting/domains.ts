/**
 * Custom domains of a site.
 *
 * Adding "example.hu" connects www.example.hu as the site's address and
 * example.hu as a redirect to it: Cloudflare for SaaS (on Free/Pro/Business)
 * cannot take a root domain unless the customer's DNS can CNAME it
 * (flattening / ALIAS), so www is the one that always works. A subdomain
 * ("shop.example.hu") is connected on its own.
 *
 * A domain only starts serving once Cloudflare has validated it, which needs
 * the domain's DNS to point at us, so nobody can claim a domain they don't
 * control. The hostname → site mapping in R2 is written only then.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { PlatformError } from '../platform';
import { getPlatformSupabaseAdmin, getTenantSupabaseAdmin } from '../supabase-server';
import {
  CloudflareError, createCustomHostname, deleteCustomHostname, domainStatus, getCustomHostname,
  getSaasConfig, recheckCustomHostname, type CustomHostname, type SaasConfig,
} from './cloudflare';
import { normalizeHostname, plan } from './hostnames';
import { getHostingConfig, mapHost, unmapHost } from './r2';

export interface Domain {
  id: string;
  hostname: string;
  status: 'pending' | 'active' | 'error';
  error: string | null;
  is_primary: boolean;
  /** Set on a root domain that sends visitors to the www address. */
  redirect_to: string | null;
  verification: {
    /** Optional: proves ownership before DNS is switched (no downtime). */
    txt_name?: string;
    txt_value?: string;
  };
  checked_at: string | null;
  created_at: string;
}

export interface DomainsOverview {
  enabled: boolean;
  cname_target: string | null;
  domains: Domain[];
}

const TABLE = 'yelly_domains';
const MAX_DOMAINS = 10;
function verificationOf(ch: CustomHostname): Domain['verification'] {
  const ov = ch.ownership_verification;
  return ov?.name && ov.value ? { txt_name: ov.name, txt_value: ov.value } : {};
}

async function db(tenantId: string): Promise<SupabaseClient> {
  const client = await getTenantSupabaseAdmin(tenantId);
  if (!client) throw new PlatformError('Supabase is not configured', 503);
  return client;
}

function saas(): SaasConfig {
  const config = getSaasConfig();
  if (!config) throw new PlatformError('Custom domains are not set up on this server yet', 503);
  return config;
}

/** Keep the site's address (used by Publish and "View site") in step with its primary domain. */
async function syncSiteUrl(tenantId: string, client: SupabaseClient): Promise<void> {
  const { data: primary } = await client.from(TABLE).select('hostname, status').eq('is_primary', true).maybeSingle();
  const platform = await getPlatformSupabaseAdmin();
  if (!platform) return;
  const { data: tenant } = await platform.from('tenants').select('settings').eq('id', tenantId).maybeSingle();
  const settings = { ...((tenant?.settings as Record<string, unknown>) ?? {}) };
  if (primary && primary.status === 'active') settings.site_url = `https://${primary.hostname}`;
  else delete settings.site_url;
  await platform.from('tenants').update({ settings }).eq('id', tenantId);
}

/** Apply Cloudflare's state to a row; start or stop serving it as it changes. */
async function applyState(tenantId: string, client: SupabaseClient, row: Domain & { cf_id: string | null }, ch: CustomHostname | null): Promise<Domain> {
  const next = ch ? domainStatus(ch) : { status: 'error' as const, error: 'Not found at Cloudflare. Remove it and add it again.' };
  const patch = {
    status: next.status,
    error: next.error,
    cf_status: ch?.status ?? null,
    ssl_status: ch?.ssl?.status ?? null,
    verification: ch ? verificationOf(ch) : row.verification,
    checked_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const { data, error } = await client.from(TABLE).update(patch).eq('id', row.id).select('*').single();
  if (error) throw new PlatformError(error.message, 500);

  const hosting = getHostingConfig();
  if (hosting && next.status !== row.status) {
    if (next.status === 'active') await mapHost(hosting, row.hostname, tenantId, { redirectTo: row.redirect_to });
    else if (row.status === 'active') await unmapHost(hosting, row.hostname);
  }
  if (row.is_primary && next.status !== row.status) await syncSiteUrl(tenantId, client);
  return data as Domain;
}

async function refresh(tenantId: string, client: SupabaseClient, row: Domain & { cf_id: string | null }, config: SaasConfig, recheck = false): Promise<Domain> {
  if (!row.cf_id) return row;
  try {
    const ch = recheck ? await recheckCustomHostname(config, row.cf_id) : await getCustomHostname(config, row.cf_id);
    return await applyState(tenantId, client, row, ch);
  } catch (error) {
    if (error instanceof CloudflareError && error.status === 404) return applyState(tenantId, client, row, null);
    throw error;
  }
}

export async function listDomains(tenantId: string): Promise<DomainsOverview> {
  const config = getSaasConfig();
  const client = await db(tenantId);
  const { data, error } = await client.from(TABLE).select('*').order('created_at');
  if (error) throw new PlatformError(error.message, 500);
  let domains = (data ?? []) as Array<Domain & { cf_id: string | null }>;
  // Pending ones are looked up again (at most every 20 s), so the list shows progress.
  if (config) {
    const stale = (d: Domain) => d.status !== 'active' && (!d.checked_at || Date.now() - Date.parse(d.checked_at) > 20_000);
    domains = await Promise.all(domains.map((d) => (stale(d) ? refresh(tenantId, client, d, config).catch(() => d) : d))) as typeof domains;
  }
  return {
    enabled: !!config,
    cname_target: config?.cnameTarget ?? null,
    domains: domains.map(({ cf_id: _cfId, ...d }) => d),
  };
}

export async function addDomain(tenantId: string, input: string): Promise<DomainsOverview> {
  const config = saas();
  const hostname = normalizeHostname(input ?? '');
  if (!hostname) throw new PlatformError('Enter a domain like example.hu or shop.example.hu');
  const sitesDomain = process.env.YELLY_SITES_DOMAIN?.trim().toLowerCase();
  if (sitesDomain && (hostname === sitesDomain || hostname.endsWith(`.${sitesDomain}`))) {
    throw new PlatformError('That address is already your free Yelly address');
  }

  const client = await db(tenantId);
  const { data: existing } = await client.from(TABLE).select('id, hostname, is_primary');
  const wanted = plan(hostname).filter((p) => !(existing ?? []).some((d) => d.hostname === p.hostname));
  if (!wanted.length) throw new PlatformError('This domain is already connected');
  if ((existing?.length ?? 0) + wanted.length > MAX_DOMAINS) throw new PlatformError(`A site can have up to ${MAX_DOMAINS} domains`);
  const hasPrimary = (existing ?? []).some((d) => d.is_primary);

  for (const item of wanted) {
    // Claim the hostname first: the unique index stops two sites taking one domain.
    const { data: row, error } = await client.from(TABLE).insert({
      hostname: item.hostname,
      redirect_to: item.redirectTo,
      is_primary: item.primaryCandidate && !hasPrimary,
    }).select('*').single();
    if (error) {
      if (error.code === '23505') throw new PlatformError(`${item.hostname} is connected to another site`, 409);
      throw new PlatformError(error.message, 500);
    }
    try {
      const ch = await createCustomHostname(config, item.hostname);
      await client.from(TABLE).update({ cf_id: ch.id }).eq('id', row.id);
      await applyState(tenantId, client, { ...row, cf_id: ch.id } as Domain & { cf_id: string }, ch);
    } catch (e) {
      await client.from(TABLE).delete().eq('id', row.id);
      const message = e instanceof CloudflareError
        ? (e.code === 1406 ? `${item.hostname} is already in use on Cloudflare` : e.message)
        : 'Could not add the domain';
      throw new PlatformError(message, 502);
    }
  }
  return listDomains(tenantId);
}

async function getRow(client: SupabaseClient, id: string): Promise<Domain & { cf_id: string | null }> {
  const { data } = await client.from(TABLE).select('*').eq('id', id).maybeSingle();
  if (!data) throw new PlatformError('Domain not found', 404);
  return data as Domain & { cf_id: string | null };
}

/** "Check now": ask Cloudflare to validate again and return the fresh state. */
export async function checkDomain(tenantId: string, id: string): Promise<Domain> {
  const client = await db(tenantId);
  return refresh(tenantId, client, await getRow(client, id), saas(), true);
}

export async function setPrimary(tenantId: string, id: string): Promise<DomainsOverview> {
  const client = await db(tenantId);
  const row = await getRow(client, id);
  if (row.redirect_to) throw new PlatformError('This domain redirects; make its www address the main one');
  await client.from(TABLE).update({ is_primary: false }).neq('id', id);
  await client.from(TABLE).update({ is_primary: true }).eq('id', id);
  await syncSiteUrl(tenantId, client);
  return listDomains(tenantId);
}

export async function removeDomain(tenantId: string, id: string): Promise<DomainsOverview> {
  const client = await db(tenantId);
  const row = await getRow(client, id);
  const config = getSaasConfig();
  if (config && row.cf_id) await deleteCustomHostname(config, row.cf_id);
  const hosting = getHostingConfig();
  if (hosting) await unmapHost(hosting, row.hostname).catch(() => {});
  await client.from(TABLE).delete().eq('id', id);

  // A root domain's redirect goes with its www address.
  const { data: dependents } = await client.from(TABLE).select('*').eq('redirect_to', row.hostname);
  for (const d of dependents ?? []) await removeDomain(tenantId, d.id);

  if (row.is_primary) {
    const { data: next } = await client.from(TABLE).select('id').is('redirect_to', null).order('created_at').limit(1).maybeSingle();
    if (next) await client.from(TABLE).update({ is_primary: true }).eq('id', next.id);
    await syncSiteUrl(tenantId, client);
  }
  return listDomains(tenantId);
}
