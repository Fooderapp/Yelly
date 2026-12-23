/**
 * A site's status, and everything that follows from changing it:
 *
 *   active     editable and served
 *   suspended  nobody can open it, and it is off the web (operator only)
 *   deleted    like suspended, hidden from its members and not counted toward
 *              their limit. Nothing is erased: the operator can bring it back.
 *
 * The database refuses every request for a site that is not active
 * (yelly_pre_request), so the status is written first: from then on nothing
 * can publish it again.
 */

import type { SupabaseClient, User } from '@supabase/supabase-js';

import { bringOnline, hostsOf, takeOffline } from './hosting/availability';
import { getHostingConfig, type HostingConfig } from './hosting/r2';
import { createR2Store, type SiteStore } from './hosting/store';
import { siteRoles } from './memberships';
import { PlatformError } from './platform';
import { isTenantId } from './tenant-id';

export type SiteStatus = 'active' | 'suspended' | 'deleted';
export const SITE_STATUSES: SiteStatus[] = ['active', 'suspended', 'deleted'];

export interface Hosting { config: Pick<HostingConfig, 'sitesDomain'>; store: SiteStore }

export async function getHosting(): Promise<Hosting | null> {
  const config = getHostingConfig();
  return config ? { config, store: await createR2Store(config) } : null;
}

/** Everyone who has the site open moves to another of their sites, or to the site list. */
async function closeForMembers(client: SupabaseClient, tenantId: string): Promise<void> {
  const members: User[] = [];
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new PlatformError(error.message, 500);
    members.push(...data.users.filter((u) => u.app_metadata?.tenant_id === tenantId));
    if (data.users.length < 1000) break;
  }
  for (const user of members) {
    const roles = siteRoles(user.app_metadata);
    const others = Object.keys(roles).filter((id) => id !== tenantId);
    const { data } = others.length
      ? await client.from('tenants').select('id, status').in('id', others)
      : { data: [] };
    const next = (data ?? []).find((t) => t.status === 'active')?.id as string | undefined;
    // `sites` keeps this membership, so it is there again if the site comes back.
    const { error } = await client.auth.admin.updateUserById(user.id, {
      app_metadata: { sites: roles, tenant_id: next ?? null, role: next ? roles[next] : null },
    });
    if (error) throw new PlatformError(error.message, 500);
  }
}

export async function changeSiteStatus(
  client: SupabaseClient, tenantId: string, status: SiteStatus, hosting?: Hosting | null,
): Promise<void> {
  if (!SITE_STATUSES.includes(status)) throw new PlatformError('Invalid status');
  if (!isTenantId(tenantId)) throw new PlatformError('Unknown site', 404);
  const { data: tenant } = await client.from('tenants').select('id, slug, settings').eq('id', tenantId).maybeSingle();
  if (!tenant || tenant.slug === 'template') throw new PlatformError('Unknown site', 404);

  const now = new Date().toISOString();
  const { deleted_at: _was, ...settings } = (tenant.settings ?? {}) as Record<string, unknown>;
  const { error } = await client.from('tenants').update({
    status, updated_at: now, settings: status === 'deleted' ? { ...settings, deleted_at: now } : settings,
  }).eq('id', tenantId);
  if (error) throw new PlatformError(error.message, 500);

  hosting = hosting === undefined ? await getHosting() : hosting;
  if (hosting) {
    try {
      const hosts = await hostsOf(client, tenant as { id: string; slug: string }, hosting.config);
      if (status === 'active') await bringOnline(hosting.store, tenantId, hosts);
      else await takeOffline(hosting.store, tenantId, hosts);
    } catch (e) {
      console.error('[yelly hosting] status change:', e);
      throw new PlatformError(status === 'active'
        ? 'The site is active again, but could not be put back on the web. Try again, or publish it.'
        : 'The status was saved, but the published site could not be taken off the web. Try again.', 502);
    }
  }
  if (status === 'deleted') await closeForMembers(client, tenantId);
}
