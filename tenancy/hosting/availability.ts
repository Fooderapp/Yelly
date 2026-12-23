/**
 * Taking a site off the web and putting it back, without touching its files.
 *
 * Offline, each of its hostnames maps to {"suspended": true} instead of the
 * site; the Worker then answers "temporarily unavailable" (an older Worker
 * answers "not published"). Edge caches of the mapping expire within a minute.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { defaultSiteHost, siteKey, type HostingConfig } from './r2';
import type { SiteStore } from './store';

interface Host { hostname: string; redirectTo: string | null }

const hostKey = (hostname: string) => `hosts/${hostname.toLowerCase()}`;

/** Reads with the platform client: a suspended tenant's own client is refused. */
export async function hostsOf(
  client: SupabaseClient, tenant: { id: string; slug: string }, config: Pick<HostingConfig, 'sitesDomain'>,
): Promise<Host[]> {
  const { data, error } = await client.from('yelly_domains')
    .select('hostname, redirect_to').eq('tenant_id', tenant.id).eq('status', 'active');
  if (error) throw new Error(`Domain lookup failed: ${error.message}`);
  return [
    { hostname: defaultSiteHost(tenant.slug, config as HostingConfig), redirectTo: null },
    ...(data ?? []).map((d) => ({ hostname: d.hostname as string, redirectTo: d.redirect_to as string | null })),
  ];
}

export async function takeOffline(store: SiteStore, tenantId: string, hosts: Host[]): Promise<void> {
  for (const { hostname } of hosts) {
    await store.put(hostKey(hostname), JSON.stringify({ suspended: true, site: tenantId }), 'application/json');
  }
}

/** Put the last published site back; one that was never published stays unpublished. */
export async function bringOnline(store: SiteStore, tenantId: string, hosts: Host[]): Promise<void> {
  const published = await store.get(siteKey(tenantId, '_manifest.json')) !== null;
  if (!published) return store.remove(hosts.map((h) => hostKey(h.hostname)));
  for (const { hostname, redirectTo } of hosts) {
    await store.put(hostKey(hostname), JSON.stringify(redirectTo ? { tenantId, redirectTo } : { tenantId }), 'application/json');
  }
}

/** Whether any of the hostnames still serves the site. */
export async function isServed(store: SiteStore, hosts: Host[]): Promise<boolean> {
  for (const { hostname } of hosts) {
    const raw = await store.get(hostKey(hostname));
    if (raw && (JSON.parse(raw) as { tenantId?: string }).tenantId) return true;
  }
  return false;
}
