import { NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import { getAuthUser } from '@/lib/supabase-auth';
import { PlatformError } from '@/tenancy/platform';
import { createSite, listSites } from '@/tenancy/sites';

export const dynamic = 'force-dynamic';

/**
 * The signed-in user's sites (works without an active site, so a new agency
 * owner can create the first one).
 * GET  → { sites, agency, account }
 * POST { name, slug?, siteUrl? } → a new site, opened: in the user's
 * agency, or their own within the account's limit
 */
export async function GET() {
  return run(async (userId) => listSites(userId));
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  return run((userId) => createSite(userId, body));
}

async function run(fn: (userId: string) => Promise<unknown>) {
  try {
    const auth = await getAuthUser();
    if (!auth) return noCache({ error: 'Not signed in' }, 401);
    return noCache({ data: await fn(auth.user.id) });
  } catch (error) {
    if (error instanceof PlatformError) return noCache({ error: error.message }, error.status);
    console.error('[sites]', error);
    return noCache({ error: 'Unexpected error' }, 500);
  }
}
