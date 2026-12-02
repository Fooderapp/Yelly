import { NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import { getAuthUser } from '@/lib/supabase-auth';
import { PlatformError } from '@/tenancy/platform';
import { switchSite } from '@/tenancy/sites';

export const dynamic = 'force-dynamic';

/**
 * POST { tenant_id } → make that site the active one. The browser then
 * refreshes its session (so its token carries the new site) and reloads.
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await getAuthUser();
    if (!auth) return noCache({ error: 'Not signed in' }, 401);
    const { tenant_id: tenantId } = await request.json();
    await switchSite(auth.user.id, String(tenantId ?? ''));
    return noCache({ data: { tenant_id: tenantId } });
  } catch (error) {
    if (error instanceof PlatformError) return noCache({ error: error.message }, error.status);
    console.error('[sites/switch]', error);
    return noCache({ error: 'Unexpected error' }, 500);
  }
}
