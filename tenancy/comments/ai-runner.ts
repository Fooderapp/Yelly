/**
 * The AI agent working through comments on its own, on the server.
 *
 * Uses Ycode's built-in agent (lib/agent): the same tools as the in-editor AI
 * chat and the workspace's own provider keys (Settings → AI), or the
 * platform's ANTHROPIC_API_KEY. Each thread is one agent turn; its answer is
 * posted as a reply, and a thread whose turn changed the site is resolved.
 * People re-open a thread by replying, which can trigger the next run.
 */

import { getAgentProvider } from '@/lib/agent/providers';
import { humanizeProviderError } from '@/lib/agent/providers/errors';
import { runAgent } from '@/lib/agent/runtime';
import { getSettingByKey } from '@/lib/repositories/settingsRepository';
import { runWithTenantId } from '@/lib/supabase-server';

import { aiPromptForThread } from './prompt';
import { createComment, getThreads, setAiStatus, setStatus } from './repository';
import { AUTO_AI_SETTING, type CommentThread } from './types';

/** Is the built-in agent usable for this workspace (a key, and not switched off)? */
export async function agentAvailable(userId?: string | null): Promise<boolean> {
  try {
    await getAgentProvider(undefined, userId);
    return true;
  } catch {
    return false;
  }
}

export async function autoAiEnabled(): Promise<boolean> {
  try {
    const value = await getSettingByKey(AUTO_AI_SETTING);
    return value === true || value === 'true';
  } catch {
    return false;
  }
}

/** What the agent says becomes the reply; keep it readable in the thread. */
export function replyFromAgentText(text: string): string {
  const clean = text.replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return 'Done.';
  return clean.length > 1500 ? `${clean.slice(0, 1500).trimEnd()}…` : clean;
}

async function runThread(thread: CommentThread, userId: string | null): Promise<void> {
  const { provider, model } = await getAgentProvider(undefined, userId);
  await setAiStatus(thread.id, 'working');

  let text = '';
  let changed = false;
  let failure: string | null = null;

  try {
    for await (const event of runAgent({
      provider,
      model,
      messages: [{ role: 'user', content: [{ type: 'text', text: aiPromptForThread(thread, { commentTools: false }) }] }],
      context: {
        pageId: thread.page_id,
        componentId: thread.component_id,
        selectedLayerIds: thread.layer_id ? [thread.layer_id] : [],
        selectedLayers: thread.layer_id ? [{ id: thread.layer_id, name: thread.layer_snapshot?.name }] : [],
      },
    })) {
      if (event.type === 'text') text += event.text;
      else if (event.type === 'page_changed' || event.type === 'component_changed') changed = true;
      else if (event.type === 'error') failure = event.message;
    }
  } catch (error) {
    failure = humanizeProviderError(error);
  }

  if (failure) {
    await createComment({ body: `I couldn't finish this: ${failure}`, parentId: thread.id, authorKind: 'ai', authorName: 'AI' });
    await setAiStatus(thread.id, 'failed', failure);
    return;
  }

  await createComment({ body: replyFromAgentText(text), parentId: thread.id, authorKind: 'ai', authorName: 'AI' });
  if (changed) await setStatus(thread.id, 'resolved', 'AI');
  await setAiStatus(thread.id, 'done');
}

/**
 * Work through the given open threads, one after another (they may touch
 * the same elements). Call inside the tenant's request (after()).
 */
export async function runAiOnThreads(tenantId: string, threadIds: string[], userId: string | null): Promise<void> {
  await runWithTenantId(tenantId, async () => {
    const threads = (await getThreads(threadIds)).filter((t) => t.status === 'open');
    for (const thread of threads) {
      try {
        await runThread(thread, userId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('[yelly comments] AI run failed:', message);
        await setAiStatus(thread.id, 'failed', message).catch(() => {});
      }
    }
  });
}
