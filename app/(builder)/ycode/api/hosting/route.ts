import { randomUUID } from 'crypto';

import { after, NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import { getLastExportJob } from '@/lib/apps/static-export';
import { getTenantIdFromHeaders } from '@/lib/supabase-server';
import { getSiteInfo, publishTenantSite } from '@/tenancy/hosting/publish';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Yelly hosting for the signed-in user's workspace.
 *
 * GET  → { site: { enabled, url, defaultUrl }, lastJob }
 * POST → publish the site to hosting again (runs after the response; poll GET)
 */
export async function GET() {
  const tenantId = await getTenantIdFromHeaders();
  if (!tenantId) return noCache({ error: 'No workspace' }, 403);
  const [site, lastJob] = await Promise.all([getSiteInfo(tenantId), getLastExportJob().catch(() => null)]);
  return noCache({ data: { site, lastJob } });
}

export async function POST(_request: NextRequest) {
  const tenantId = await getTenantIdFromHeaders();
  if (!tenantId) return noCache({ error: 'No workspace' }, 403);
  const site = await getSiteInfo(tenantId);
  if (!site.enabled) return noCache({ error: 'Hosting is not configured' }, 503);

  const jobId = randomUUID();
  after(async () => {
    try {
      await publishTenantSite(tenantId, jobId);
    } catch (error) {
      console.error('[yelly hosting] publish failed:', error);
    }
  });
  return noCache({ data: { jobId, status: 'running', site } });
}
