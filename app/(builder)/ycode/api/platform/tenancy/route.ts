import { NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import { applyTenancy, PlatformError } from '@/tenancy/platform';
import { authorizePlatformRequest } from '@/tenancy/platform-auth';

export const dynamic = 'force-dynamic';

/**
 * POST /ycode/api/platform/tenancy
 * Authorization: Bearer <YELLY_PLATFORM_SECRET>
 *
 * Re-applies tenant isolation to every table. Run after merging an upstream
 * Ycode release and running its migrations (POST /ycode/api/setup/migrate).
 */
export async function POST(request: NextRequest) {
  if (!(await authorizePlatformRequest(request.headers.get('authorization')))) {
    return noCache({ error: 'Not authorized' }, 401);
  }
  try {
    return noCache({ data: await applyTenancy() });
  } catch (error) {
    if (error instanceof PlatformError) return noCache({ error: error.message }, error.status);
    console.error('[platform/tenancy]', error);
    return noCache({ error: 'Unexpected error' }, 500);
  }
}
