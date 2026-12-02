/**
 * Publishing a workspace's site to Yelly hosting (Cloudflare R2 + Worker).
 *
 * Reuses upstream's static export engine with our own writer, inside the
 * tenant's context, so every query and asset download stays in the tenant.
 */

import { randomUUID } from 'crypto';

import { exportSite } from '@/lib/apps/static-export';
import type { ExportJob } from '@/lib/apps/static-export/types';

import { getPlatformSupabaseAdmin, getTenantSupabaseAdmin, runWithTenantId } from '../supabase-server';
import { isTenantId } from '../tenant-id';
import { createR2SiteWriter, defaultSiteHost, getHostingConfig, mapHost } from './r2';

export interface SiteInfo {
  /** Hosting is configured on this deployment. */
  enabled: boolean;
  /** Where the published site is reachable (custom domain first). */
  url: string | null;
  /** The free <slug>.<sitesDomain> address. */
  defaultUrl: string | null;
}

async function readTenant(tenantId: string): Promise<{ slug: string; settings: { site_url?: string } } | null> {
  const client = await getPlatformSupabaseAdmin();
  if (!client) return null;
  const { data } = await client.from('tenants').select('slug, settings').eq('id', tenantId).maybeSingle();
  return data as { slug: string; settings: { site_url?: string } } | null;
}

export async function getSiteInfo(tenantId: string): Promise<SiteInfo> {
  const config = getHostingConfig();
  const tenant = isTenantId(tenantId) ? await readTenant(tenantId) : null;
  const defaultUrl = config && tenant ? `https://${defaultSiteHost(tenant.slug, config)}` : null;
  return {
    enabled: !!config,
    url: tenant?.settings?.site_url || defaultUrl,
    defaultUrl,
  };
}

/** Export every published page of the tenant to its hosting folder. */
export async function publishTenantSite(tenantId: string, jobId: string = randomUUID()): Promise<ExportJob> {
  const config = getHostingConfig();
  if (!config) throw new Error('Yelly hosting is not configured (YELLY_R2_* and YELLY_SITES_DOMAIN)');
  if (!isTenantId(tenantId)) throw new Error('Invalid tenant');

  const tenant = await readTenant(tenantId);
  if (!tenant) throw new Error('Tenant not found');

  const job = await runWithTenantId(tenantId, () =>
    exportSite(jobId, { writers: [createR2SiteWriter(config, tenantId)] }),
  );

  if (job.status === 'completed') {
    await mapHost(config, defaultSiteHost(tenant.slug, config), tenantId);
    // Connected domains too, so a publish also repairs their mapping.
    const client = await getTenantSupabaseAdmin(tenantId);
    const { data: domains } = client
      ? await client.from('yelly_domains').select('hostname, redirect_to').eq('status', 'active')
      : { data: [] };
    for (const d of domains ?? []) await mapHost(config, d.hostname, tenantId, { redirectTo: d.redirect_to });
  }
  return job;
}
