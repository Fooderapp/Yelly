import { noCache } from '@/lib/api-response';
import { resolveRole } from '@/lib/roles';
import { getAuthUser } from '@/lib/supabase-auth';
import { getTenantIdFromHeaders } from '@/lib/supabase-server';

import { canManageDomains } from '../memberships';
import { PlatformError } from '../platform';

/** Runs a hosting action for the current site's owners and admins. */
export async function runForSiteAdmin(
  fn: (tenantId: string) => Promise<unknown>, denied = 'Only owners and admins can manage domains',
) {
  try {
    const [tenantId, auth] = await Promise.all([getTenantIdFromHeaders(), getAuthUser()]);
    if (!tenantId || !auth) return noCache({ error: 'Not signed in' }, 401);
    if (!canManageDomains(resolveRole(auth.user.app_metadata?.role as string))) {
      return noCache({ error: denied }, 403);
    }
    return noCache({ data: await fn(tenantId) });
  } catch (error) {
    if (error instanceof PlatformError) return noCache({ error: error.message }, error.status);
    console.error('[hosting]', error);
    return noCache({ error: 'Unexpected error' }, 500);
  }
}
