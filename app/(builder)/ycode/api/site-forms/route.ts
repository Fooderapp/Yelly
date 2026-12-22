import { after, NextRequest, NextResponse } from 'next/server';

import { processAppIntegrations } from '@/lib/apps/integration-service';
import { screenFormSubmission, stripHoneypotField } from '@/lib/form-spam-protection';
import { createFormSubmission } from '@/lib/repositories/formSubmissionRepository';
import { getClientIp } from '@/lib/request-utils';
import { dispatchFormSubmittedEvent } from '@/lib/services/webhookService';
import { runWithTenantId } from '@/lib/supabase-server';
import { notifyOwner } from '@/tenancy/forms/notify';
import { siteOfOrigin, type OriginSite } from '@/tenancy/forms/site-origin';
import {
  DAILY_EMAIL_LIMIT, DAILY_MESSAGE_LIMIT, MAX_BODY_BYTES, parseSiteFormBody, screeningHeaders,
} from '@/tenancy/forms/submission';
import { getHostingConfig } from '@/tenancy/hosting/r2';
import { getPlatformSupabaseAdmin, getTenantSupabaseAdmin } from '@/tenancy/supabase-server';

export const dynamic = 'force-dynamic';

/**
 * Form messages from published sites (tenancy/forms/runtime.ts sends them).
 *
 * Public: there is no session. The site is taken from the Origin header only,
 * never from the body, and everything after that runs in that site's tenant.
 */
function reply(origin: string | null, status: number, body: Record<string, unknown>) {
  const headers: Record<string, string> = { 'cache-control': 'no-store', vary: 'Origin' };
  if (origin) headers['access-control-allow-origin'] = origin;
  return NextResponse.json(body, { status, headers });
}

export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': request.headers.get('origin') ?? 'null',
      'access-control-allow-methods': 'POST',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '86400',
      vary: 'Origin',
    },
  });
}

async function messagesToday(tenantId: string): Promise<number> {
  const client = await getTenantSupabaseAdmin(tenantId);
  if (!client) throw new Error('Supabase is not configured');
  const { count, error } = await client
    .from('form_submissions')
    .select('id', { count: 'exact', head: true })
    .gte('created_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
  if (error) throw new Error(`Counting messages failed: ${error.message}`);
  return count ?? 0;
}

async function receive(request: NextRequest, origin: string, site: OriginSite, raw: string) {
  const body = parseSiteFormBody(raw);
  if (!body) return reply(origin, 400, { error: 'Invalid form message' });

  const verdict = await screenFormSubmission(screeningHeaders(request.headers, site.host), body.payload);
  if (verdict.outcome === 'reject') return reply(origin, verdict.status, { error: verdict.error });

  const today = await messagesToday(site.tenantId);
  if (today >= DAILY_MESSAGE_LIMIT) return reply(origin, 429, { error: 'Too many messages. Please try again later.' });

  const payload = stripHoneypotField(body.payload);
  const metadata = {
    page_url: body.pageUrl,
    ip: getClientIp(request.headers) || undefined,
    user_agent: request.headers.get('user-agent') || undefined,
    referrer: request.headers.get('referer') || undefined,
  };
  const isSpam = verdict.outcome === 'spam';
  const submission = await createFormSubmission({
    form_id: body.formId, payload, metadata, status: isSpam ? 'spam' : 'new',
  });

  // Spam is kept for review but tells nobody; bots still see a success.
  if (!isSpam) {
    after(() => runWithTenantId(site.tenantId, async () => {
      const results = await Promise.allSettled([
        notifyOwner({
          tenantId: site.tenantId,
          siteHost: site.host,
          formId: body.formId,
          pageId: body.pageId,
          layerId: body.layerId,
          submissionId: submission.id,
          payload,
          metadata: { ...metadata, submitted_at: submission.created_at },
          platformAllowed: today < DAILY_EMAIL_LIMIT,
        }).then((sent) => {
          if (sent !== 'site' && sent !== 'yelly') console.warn(`[yelly forms] ${site.host}: not emailed (${sent})`);
        }),
        dispatchFormSubmittedEvent({ form_id: body.formId, submission_id: submission.id, fields: payload, metadata }),
        processAppIntegrations(body.formId, submission.id, payload),
      ]);
      for (const r of results) if (r.status === 'rejected') console.error('[yelly forms] after submit:', r.reason);
    }));
  }
  return reply(origin, 201, { ok: true });
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get('origin');
  try {
    if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
      return reply(origin, 413, { error: 'Message is too large' });
    }
    const platform = await getPlatformSupabaseAdmin();
    if (!platform) return reply(origin, 503, { error: 'Not available' });
    const site = await siteOfOrigin(platform, origin, getHostingConfig()?.sitesDomain ?? '');
    if (!origin || !site) return reply(null, 403, { error: 'Unknown site' });

    const raw = await request.text();
    if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return reply(origin, 413, { error: 'Message is too large' });
    return await runWithTenantId(site.tenantId, () => receive(request, origin, site, raw));
  } catch (error) {
    // Details stay in the log: this answer goes to anonymous visitors.
    console.error('[yelly forms] submit failed:', error);
    return reply(origin, 500, { error: 'The message could not be saved' });
  }
}
