import { NextRequest, NextResponse } from 'next/server';

import { isAuthorizedCronRequest } from '@/lib/secret-auth';
import { getHosting } from '@/tenancy/site-status';
import { getPlatformSupabaseAdmin } from '@/tenancy/supabase-server';
import { checkSites } from '@/tenancy/uptime/monitor';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/cron/uptime: checks every site and emails the operators about
 * outages. Called by the sites Worker's cron trigger with
 * `Authorization: Bearer <CRON_SECRET>`.
 */
export async function GET(request: NextRequest) {
  if (!isAuthorizedCronRequest(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const [client, hosting] = await Promise.all([getPlatformSupabaseAdmin(), getHosting()]);
    if (!client || !hosting) return NextResponse.json({ error: 'Hosting is not configured' }, { status: 503 });
    return NextResponse.json({ data: await checkSites(client, hosting) });
  } catch (error) {
    console.error('[cron/uptime]', error);
    return NextResponse.json({ error: 'Check failed' }, { status: 500 });
  }
}
