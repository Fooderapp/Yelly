/**
 * Which site a form message came from.
 *
 * The browser sets the Origin header, so a page on one site cannot post into
 * another site's inbox. The hostname is looked up the same way the hosting
 * serves it: <slug>.<sites domain>, or a connected custom domain.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

export type OriginHost = { kind: 'slug'; slug: string } | { kind: 'domain'; hostname: string };

export function parseSiteOrigin(origin: string | null, sitesDomain: string): (OriginHost & { host: string }) | null {
  if (!origin) return null;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (sitesDomain && host === sitesDomain) return null;
  if (sitesDomain && host.endsWith(`.${sitesDomain}`)) {
    const slug = host.slice(0, -sitesDomain.length - 1);
    return /^[a-z0-9][a-z0-9-]{1,62}$/.test(slug) ? { kind: 'slug', slug, host } : null;
  }
  return { kind: 'domain', hostname: host, host };
}

export interface OriginSite {
  tenantId: string;
  host: string;
}

/** The active site behind an Origin header, or null. `client` is the unscoped platform client. */
export async function siteOfOrigin(
  client: SupabaseClient, origin: string | null, sitesDomain: string,
): Promise<OriginSite | null> {
  const parsed = parseSiteOrigin(origin, sitesDomain);
  if (!parsed) return null;

  let query = client.from('tenants').select('id, status');
  if (parsed.kind === 'slug') {
    query = query.eq('slug', parsed.slug);
  } else {
    const { data, error } = await client.from('yelly_domains')
      .select('tenant_id').eq('hostname', parsed.hostname).eq('status', 'active').maybeSingle();
    if (error) throw new Error(`Domain lookup failed: ${error.message}`);
    if (!data) return null;
    query = query.eq('id', data.tenant_id);
  }
  const { data: tenant, error } = await query.maybeSingle();
  if (error) throw new Error(`Site lookup failed: ${error.message}`);
  return tenant?.status === 'active' ? { tenantId: tenant.id, host: parsed.host } : null;
}
