import { after, NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import { getAuthUser } from '@/lib/supabase-auth';
import { getTenantIdFromHeaders } from '@/lib/supabase-server';
import { agentAvailable, runAiOnThreads } from '@/tenancy/comments/ai-runner';
import { CommentError, listThreads, setAiStatus } from '@/tenancy/comments/repository';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * POST { thread_ids?: string[], page_id?: string, component_id?: string }
 *
 * Ask the AI to work through comment threads: the given ones, or every open
 * thread of the page/component. Runs after the response; progress shows on
 * each thread (ai_status) and live in the editor.
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await getAuthUser();
    if (!auth) return noCache({ error: 'Not signed in' }, 401);
    const tenantId = await getTenantIdFromHeaders();
    if (!tenantId) return noCache({ error: 'No workspace' }, 403);
    if (!(await agentAvailable(auth.user.id))) {
      return noCache({ error: 'Add an AI provider key in Settings → AI to let the AI work on comments.' }, 400);
    }

    const body = await request.json().catch(() => ({}));
    let ids: string[] = Array.isArray(body.thread_ids) ? body.thread_ids.filter((id: unknown) => typeof id === 'string') : [];
    if (!ids.length) {
      const threads = await listThreads({ pageId: body.page_id || undefined, status: 'open' });
      ids = threads
        .filter((t) => (body.component_id ? t.component_id === body.component_id : true))
        .filter((t) => t.ai_status !== 'working' && t.ai_status !== 'queued')
        .map((t) => t.id);
    }
    ids = ids.slice(0, 20);
    if (!ids.length) return noCache({ data: { queued: 0 } });

    for (const id of ids) await setAiStatus(id, 'queued');
    after(() => runAiOnThreads(tenantId, ids, auth.user.id));
    return noCache({ data: { queued: ids.length } });
  } catch (error) {
    if (error instanceof CommentError) return noCache({ error: error.message }, error.status);
    console.error('[comments/ai]', error);
    return noCache({ error: 'Unexpected error' }, 500);
  }
}
