import { NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import { PlatformError } from '@/tenancy/platform';
import { authorizePlatformRequest } from '@/tenancy/platform-auth';
import { migrateTenantFiles } from '@/tenancy/storage/migrate';
import { getFilesConfig } from '@/tenancy/storage/r2-files';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Moving uploaded files from Supabase Storage to R2 (platform operator).
 * GET  → { enabled, filesHost }
 * POST { tenantId } → one batch: { moved, failed, remaining } (repeat until remaining is 0)
 */
export async function GET(request: NextRequest) {
  if (!(await authorizePlatformRequest(request.headers.get('authorization')))) {
    return noCache({ error: 'Not authorized' }, 401);
  }
  const config = getFilesConfig();
  return noCache({ data: { enabled: !!config, filesHost: config?.filesHost ?? null } });
}

export async function POST(request: NextRequest) {
  if (!(await authorizePlatformRequest(request.headers.get('authorization')))) {
    return noCache({ error: 'Not authorized' }, 401);
  }
  try {
    const { tenantId } = await request.json();
    return noCache({ data: await migrateTenantFiles(String(tenantId ?? ''), { budgetMs: 45_000 }) });
  } catch (error) {
    if (error instanceof PlatformError) return noCache({ error: error.message }, error.status);
    console.error('[platform/files]', error);
    return noCache({ error: 'Unexpected error' }, 500);
  }
}
