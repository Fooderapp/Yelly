/**
 * Publishing a workspace's site to Yelly hosting (Cloudflare R2 + Worker).
 *
 * Reuses upstream's static export engine with our own writer, inside the
 * tenant's context, so every query and asset download stays in the tenant.
 */

import { randomUUID } from 'crypto';

import { headers } from 'next/headers';

import { exportSite } from '@/lib/apps/static-export';
import type { ExportJob } from '@/lib/apps/static-export/types';

import { resolveAppOrigin, withFormRuntime } from '../forms/runtime';
import { getPlatformSupabaseAdmin, getTenantSupabaseAdmin, runWithTenantId } from '../supabase-server';
import { isTenantId } from '../tenant-id';
import { createR2SiteWriter, defaultSiteHost, getHostingConfig, mapHost } from './r2';
import { createR2Store } from './store';
import { saveVersion } from './versions';

export interface SiteInfo {
  /** Hosting is configured on this deployment. */
  enabled: boolean;
  /** Where the published site is reachable (custom domain first). */
  url: string | null;
  /** The free <slug>.<sitesDomain> address. */
  defaultUrl: string | null;
}

interface TenantInfo { slug: string; status: string; settings: { site_url?: string } }

async function readTenant(tenantId: string): Promise<TenantInfo | null> {
  const client = await getPlatformSupabaseAdmin();
  if (!client) return null;
  const { data } = await client.from('tenants').select('slug, status, settings').eq('id', tenantId).maybeSingle();
  return data as TenantInfo | null;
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

/** The address Publish was requested on, or null outside a request. */
async function requestHost(): Promise<string | null> {
  try {
    const h = await headers();
    return h.get('x-forwarded-host') ?? h.get('host');
  } catch {
    return null;
  }
}

/** Export every published page of the tenant to its hosting folder. */
export async function publishTenantSite(tenantId: string, jobId: string = randomUUID()): Promise<ExportJob> {
  const config = getHostingConfig();
  if (!config) throw new Error('Yelly hosting is not configured (YELLY_R2_* and YELLY_SITES_DOMAIN)');
  if (!isTenantId(tenantId)) throw new Error('Invalid tenant');

  const tenant = await readTenant(tenantId);
  if (!tenant) throw new Error('Tenant not found');
  if (tenant.status !== 'active') throw new Error('This site is not active');

  // Pages with a form get the script that sends it to this builder.
  const appOrigin = resolveAppOrigin(await requestHost());
  const writer = createR2SiteWriter(config, tenantId);
  if (!appOrigin) console.warn('[yelly hosting] no builder address known: forms on the site will not work (set YELLY_APP_URL)');

  const job = await runWithTenantId(tenantId, () =>
    exportSite(jobId, {
      writers: [{
        ...writer,
        async flush(files) {
          const live = appOrigin ? withFormRuntime(files, appOrigin) : files;
          const written = await writer.flush(live);
          // The site is live already: without a saved version it only can't be restored later.
          await createR2Store(config).then((store) => saveVersion(store, tenantId, live))
            .catch((error) => console.error('[yelly hosting] version not saved:', error));
          return written;
        },
      }],
    }),
  );

  // Suspended or deleted while the export ran: leave it offline.
  if (job.status === 'completed' && (await readTenant(tenantId))?.status === 'active') {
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
