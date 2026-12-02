import { NextRequest } from 'next/server';

import { checkDomain, removeDomain, setPrimary } from '@/tenancy/hosting/domains';
import { runForSiteAdmin as run } from '@/tenancy/hosting/domains-route';

export const dynamic = 'force-dynamic';

/**
 * POST   → check again now (asks Cloudflare to validate)
 * PATCH  { primary: true } → make this the site's main address
 * DELETE → disconnect
 */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return run((tenantId) => checkDomain(tenantId, id));
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  return run(async (tenantId) => {
    if (body.primary === true) return setPrimary(tenantId, id);
    return null;
  });
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return run((tenantId) => removeDomain(tenantId, id));
}
