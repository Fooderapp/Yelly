import { NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import {
  createTenant,
  isPlatformAuthorized,
  listTenants,
  PlatformError,
  setTenantStatus,
} from '@/tenancy/platform';

export const dynamic = 'force-dynamic';

/**
 * Yelly tenant management for the platform operator.
 * Authorization: Bearer <YELLY_PLATFORM_SECRET>
 *
 * GET   → list tenants
 * POST  { slug, name, ownerEmail, redirectTo? } → create a tenant + invite its owner
 * PATCH { id, status: 'active' | 'suspended' }  → suspend or reactivate
 */
async function handle(request: NextRequest, run: () => Promise<unknown>) {
  if (!isPlatformAuthorized(request.headers.get('authorization'))) {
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
  return handle(request, async () => createTenant(await request.json()));
}

export async function PATCH(request: NextRequest) {
  return handle(request, async () => {
    const { id, status } = await request.json();
    await setTenantStatus(id, status);
    return { id, status };
  });
}
