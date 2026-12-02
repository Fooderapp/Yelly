/**
 * Yelly overlay for `@/lib/services/webhookService`.
 *
 * Upstream calls dispatchSitePublishedEvent() at the end of every successful
 * Publish. That is the hook for Yelly hosting: after the response is sent,
 * the workspace's site is exported to its hosting folder, so the Publish
 * button needs no change. Everything else is upstream's, unchanged.
 */

import { after } from 'next/server';

import * as base from '../lib/services/webhookService';
import { getHostingConfig } from './hosting/r2';
import { getTenantIdFromHeaders } from './supabase-server';

export * from '../lib/services/webhookService';

export async function dispatchSitePublishedEvent(
  data: Parameters<typeof base.dispatchSitePublishedEvent>[0],
): Promise<void> {
  await base.dispatchSitePublishedEvent(data);

  const tenantId = await getTenantIdFromHeaders();
  if (!tenantId || !getHostingConfig()) return;

  after(async () => {
    try {
      // Imported lazily: the export engine is large and only needed here.
      const { publishTenantSite } = await import('./hosting/publish');
      const job = await publishTenantSite(tenantId);
      if (job.status !== 'completed') console.error('[yelly hosting] publish failed:', job.error);
    } catch (error) {
      console.error('[yelly hosting] publish failed:', error);
    }
  });
}
