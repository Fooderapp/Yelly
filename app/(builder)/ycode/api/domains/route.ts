import { NextRequest } from 'next/server';

import { addDomain, listDomains } from '@/tenancy/hosting/domains';
import { runForSiteAdmin as run } from '@/tenancy/hosting/domains-route';

export const dynamic = 'force-dynamic';

/**
 * Custom domains of the current site (owners and admins).
 * GET  → { enabled, cname_target, domains }
 * POST { hostname } → connect a domain (a root adds www + a redirect)
 */
export async function GET() {
  return run(async (tenantId) => listDomains(tenantId));
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  return run((tenantId) => addDomain(tenantId, String(body.hostname ?? '')));
}
