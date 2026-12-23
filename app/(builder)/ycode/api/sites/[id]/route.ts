import { NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import { getAuthUser } from '@/lib/supabase-auth';
import { PlatformError } from '@/tenancy/platform';
import { deleteSite } from '@/tenancy/sites';

export const dynamic = 'force-dynamic';

/** DELETE { name } → delete a site (its owner only; name = the site's name, typed to confirm). */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await getAuthUser();
    if (!auth) return noCache({ error: 'Not signed in' }, 401);
    const [{ id }, body] = await Promise.all([params, request.json().catch(() => ({}))]);
    await deleteSite(auth.user.id, id, String(body.name ?? ''));
    return noCache({ data: { id } });
  } catch (error) {
    if (error instanceof PlatformError) return noCache({ error: error.message }, error.status);
    console.error('[sites/delete]', error);
    return noCache({ error: 'Unexpected error' }, 500);
  }
}
