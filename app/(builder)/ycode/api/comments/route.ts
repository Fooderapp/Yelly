import { after, NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import { getAuthUser } from '@/lib/supabase-auth';
import { getTenantIdFromHeaders } from '@/lib/supabase-server';
import { agentAvailable, autoAiEnabled, runAiOnThreads } from '@/tenancy/comments/ai-runner';
import { CommentError, createComment, listThreads, setAiStatus } from '@/tenancy/comments/repository';

export const dynamic = 'force-dynamic';
// A new comment may start an AI run (automation), which continues after the response.
export const maxDuration = 300;

/**
 * Yelly comments on elements.
 * GET  ?page_id=&status=open|resolved|all → threads with replies
 * POST { body, page_id?, component_id?, layer_id?, layer_snapshot?, anchor?, parent_id? }
 */
export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const status = params.get('status');
    const threads = await listThreads({
      pageId: params.get('page_id') || undefined,
      status: status === 'resolved' || status === 'all' ? status : 'open',
    });
    return noCache({ data: threads });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await getAuthUser();
    if (!auth) return noCache({ error: 'Not signed in' }, 401);
    const user = auth.user;
    const name = (user.user_metadata?.full_name as string | undefined) || user.email || 'User';
    const body = await request.json();
    const comment = await createComment({
      body: body.body,
      parentId: body.parent_id ?? null,
      pageId: body.page_id ?? null,
      componentId: body.component_id ?? null,
      layerId: body.layer_id ?? null,
      layerSnapshot: body.layer_snapshot ?? {},
      anchor: body.anchor ?? {},
      authorKind: 'user',
      authorId: user.id,
      authorName: name,
    });

    // Automation: with "AI works on new comments" on, start on this thread.
    const threadId = comment.parent_id ?? comment.id;
    const tenantId = await getTenantIdFromHeaders();
    if (tenantId && (await autoAiEnabled()) && (await agentAvailable(user.id))) {
      await setAiStatus(threadId, 'queued');
      after(() => runAiOnThreads(tenantId, [threadId], user.id));
    }

    return noCache({ data: comment }, 201);
  } catch (error) {
    return failure(error);
  }
}

function failure(error: unknown) {
  if (error instanceof CommentError) return noCache({ error: error.message }, error.status);
  console.error('[comments]', error);
  return noCache({ error: 'Unexpected error' }, 500);
}
