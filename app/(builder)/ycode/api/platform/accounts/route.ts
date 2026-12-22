import { NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import { PlatformError } from '@/tenancy/platform';
import { authorizePlatformRequest } from '@/tenancy/platform-auth';
import { listAccounts, setAccountSiteLimit } from '@/tenancy/sites';

export const dynamic = 'force-dynamic';

/**
 * Accounts outside agencies, for the platform operator (same access as /platform/tenants).
 * GET   → accounts with the sites they own and their limit
 * PATCH { id, siteLimit }
 */
async function handle(request: NextRequest, run: () => Promise<unknown>) {
  if (!(await authorizePlatformRequest(request.headers.get('authorization')))) {
    return noCache({ error: 'Not authorized' }, 401);
  }
  try {
    return noCache({ data: await run() });
  } catch (error) {
    if (error instanceof PlatformError) return noCache({ error: error.message }, error.status);
    console.error('[platform/accounts]', error);
    return noCache({ error: 'Unexpected error' }, 500);
  }
}

export async function GET(request: NextRequest) {
  return handle(request, () => listAccounts());
}

export async function PATCH(request: NextRequest) {
  return handle(request, async () => {
    const body = await request.json().catch(() => ({}));
    await setAccountSiteLimit(body.id, body.siteLimit);
    return { id: body.id };
  });
}
