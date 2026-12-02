import { NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import { PlatformError } from '@/tenancy/platform';
import { authorizePlatformRequest } from '@/tenancy/platform-auth';
import { createAgency, listAgencies, updateAgency } from '@/tenancy/sites';

export const dynamic = 'force-dynamic';

/**
 * Yelly agencies, for the platform operator (same access as /platform/tenants).
 * GET   → agencies with their site count and owners
 * POST  { name, ownerEmail, slug?, siteLimit? } → create an agency + invite its owner
 * PATCH { id, name?, siteLimit?, status? }
 */
async function handle(request: NextRequest, run: () => Promise<unknown>) {
  if (!(await authorizePlatformRequest(request.headers.get('authorization')))) {
    return noCache({ error: 'Not authorized' }, 401);
  }
  try {
    return noCache({ data: await run() });
  } catch (error) {
    if (error instanceof PlatformError) return noCache({ error: error.message }, error.status);
    console.error('[platform/agencies]', error);
    return noCache({ error: 'Unexpected error' }, 500);
  }
}

export async function GET(request: NextRequest) {
  return handle(request, () => listAgencies());
}

export async function POST(request: NextRequest) {
  return handle(request, async () => {
    const body = await request.json();
    return createAgency({ ...body, redirectTo: body.redirectTo ?? `${request.nextUrl.origin}/ycode/accept-invite` });
  });
}

export async function PATCH(request: NextRequest) {
  return handle(request, async () => {
    const body = await request.json();
    await updateAgency(body);
    return { id: body.id };
  });
}
