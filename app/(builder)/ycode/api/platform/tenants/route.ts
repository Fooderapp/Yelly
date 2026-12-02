import { NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import {
  createTenant,
  listTenants,
  PlatformError,
  setTenantStatus,
  updateTenant,
} from '@/tenancy/platform';
import { authorizePlatformRequest } from '@/tenancy/platform-auth';
import { setSiteAgency } from '@/tenancy/sites';

export const dynamic = 'force-dynamic';

/**
 * Yelly tenant management for the platform operator.
 * Signed in as a YELLY_PLATFORM_ADMINS user, or
 * Authorization: Bearer <YELLY_PLATFORM_SECRET>
 *
 * GET   → list tenants
 * POST  { slug, name, ownerEmail, siteUrl?, redirectTo?, agencyId? } → create a tenant + invite its owner
 * PATCH { id, status?, name?, siteUrl?, agencyId? } → suspend/reactivate, rename, change site address, move to an agency
 */
async function handle(request: NextRequest, run: () => Promise<unknown>) {
  if (!(await authorizePlatformRequest(request.headers.get('authorization')))) {
    return noCache({ error: 'Not authorized' }, 401);
  }
  try {
    return noCache({ data: await run() });
  } catch (error) {
    if (error instanceof PlatformError) return noCache({ error: error.message }, error.status);
    console.error('[platform/tenants]', error);
    return noCache({ error: 'Unexpected error' }, 500);
  }
}

export async function GET(request: NextRequest) {
  return handle(request, () => listTenants());
}

export async function POST(request: NextRequest) {
  return handle(request, async () => {
    const body = await request.json();
    return createTenant({ ...body, redirectTo: body.redirectTo ?? `${request.nextUrl.origin}/ycode/accept-invite` });
  });
}

export async function PATCH(request: NextRequest) {
  return handle(request, async () => {
    const { id, status, name, siteUrl, agencyId } = await request.json();
    if (typeof id !== 'string') throw new PlatformError('id is required');
    if (status !== undefined) await setTenantStatus(id, status);
    if (agencyId !== undefined) await setSiteAgency(id, agencyId || null);
    if (name !== undefined || siteUrl !== undefined) await updateTenant(id, { name, siteUrl });
    return { id };
  });
}
