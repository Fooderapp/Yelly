import { NextRequest } from 'next/server';

import { runForSiteAdmin } from '@/tenancy/hosting/domains-route';
import { restoreVersion, listVersions } from '@/tenancy/hosting/versions';
import { PlatformError } from '@/tenancy/platform';
import { getHosting } from '@/tenancy/site-status';

export const dynamic = 'force-dynamic';

const DENIED = 'Only owners and admins can manage published versions';

async function store() {
  const hosting = await getHosting();
  if (!hosting) throw new PlatformError('Hosting is not configured', 503);
  return hosting.store;
}

/**
 * Published versions of the current site (owners and admins).
 * GET  → [{ id, published_at, current }], newest first
 * POST { id } → put that version live again
 */
export async function GET() {
  return runForSiteAdmin(async (tenantId) => listVersions(await store(), tenantId), DENIED);
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  return runForSiteAdmin(async (tenantId) => restoreVersion(await store(), tenantId, String(body.id ?? '')), DENIED);
}
