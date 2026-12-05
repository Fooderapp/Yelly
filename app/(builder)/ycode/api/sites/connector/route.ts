import { NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import { getAuthUser } from '@/lib/supabase-auth';
import { getTenantIdFromHeaders } from '@/lib/supabase-server';
import { createAccountToken, listAccountTokens, revokeAccountToken } from '@/tenancy/connector/account-tokens';
import { PlatformError } from '@/tenancy/platform';

export const dynamic = 'force-dynamic';

/**
 * The signed-in person's account-wide AI connectors (reach all their sites).
 * GET    → connectors (without secrets)
 * POST   { name? } → { mcp_url } (the secret is shown once)
 * DELETE ?id=… → revoke
 */
async function run(fn: (userId: string) => Promise<unknown>) {
  try {
    const auth = await getAuthUser();
    if (!auth) return noCache({ error: 'Not signed in' }, 401);
    return noCache({ data: await fn(auth.user.id) });
  } catch (error) {
    if (error instanceof PlatformError) return noCache({ error: error.message }, error.status);
    console.error('[sites/connector]', error);
    return noCache({ error: 'Unexpected error' }, 500);
  }
}

export async function GET() {
  return run((userId) => listAccountTokens(userId));
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const activeTenantId = await getTenantIdFromHeaders();
  return run(async (userId) => {
    const { token, record } = await createAccountToken(userId, { name: body.name, activeTenantId });
    return { ...record, mcp_url: `${request.nextUrl.origin}/ycode/mcp/${token}` };
  });
}

export async function DELETE(request: NextRequest) {
  const id = request.nextUrl.searchParams.get('id') ?? '';
  return run(async (userId) => {
    await revokeAccountToken(userId, id);
    return { id };
  });
}
