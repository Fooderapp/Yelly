/**
 * Comments storage. Runs on the tenant-scoped client, so every query is
 * limited to the current workspace by Postgres (tenancy-sql.ts).
 */

import { getSupabaseAdmin } from '@/lib/supabase-server';

import {
  COMMENTS_CHANNEL,
  COMMENTS_EVENT,
  type CommentAnchor,
  type CommentThread,
  type LayerSnapshot,
  type YellyComment,
} from './types';

const TABLE = 'yelly_comments';

export class CommentError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

async function db() {
  const client = await getSupabaseAdmin();
  if (!client) throw new CommentError('No workspace', 403);
  return client;
}

/** Let open editors refresh. Best effort: a missed broadcast only delays the list. */
async function announce(pageId: string | null): Promise<void> {
  try {
    const client = await db();
    await client.channel(COMMENTS_CHANNEL).httpSend(COMMENTS_EVENT, { page_id: pageId, at: Date.now() });
  } catch {
    // ignore
  }
}

export function groupThreads(rows: YellyComment[]): CommentThread[] {
  const threads = new Map<string, CommentThread>();
  for (const row of rows) if (!row.parent_id) threads.set(row.id, { ...row, replies: [] });
  for (const row of rows) {
    if (row.parent_id) threads.get(row.parent_id)?.replies.push(row);
  }
  return [...threads.values()];
}

export async function listThreads(filter: { pageId?: string; status?: 'open' | 'resolved' | 'all' } = {}): Promise<CommentThread[]> {
  const client = await db();
  let query = client.from(TABLE).select('*').is('parent_id', null).order('created_at', { ascending: true });
  if (filter.pageId) query = query.eq('page_id', filter.pageId);
  if (filter.status && filter.status !== 'all') query = query.eq('status', filter.status);
  const { data: roots, error } = await query.limit(500);
  if (error) throw new CommentError(error.message, 500);
  if (!roots?.length) return [];

  const { data: replies, error: replyError } = await client
    .from(TABLE).select('*')
    .in('parent_id', roots.map((r) => r.id))
    .order('created_at', { ascending: true });
  if (replyError) throw new CommentError(replyError.message, 500);
  return groupThreads([...(roots as YellyComment[]), ...((replies ?? []) as YellyComment[])]);
}

export async function getComment(id: string): Promise<YellyComment | null> {
  const { data } = await (await db()).from(TABLE).select('*').eq('id', id).maybeSingle();
  return (data as YellyComment) ?? null;
}

export interface NewComment {
  body: string;
  parentId?: string | null;
  pageId?: string | null;
  componentId?: string | null;
  layerId?: string | null;
  layerSnapshot?: LayerSnapshot;
  anchor?: CommentAnchor;
  authorKind: 'user' | 'ai';
  authorId?: string | null;
  authorName: string;
}

/** Keep pin positions as two fractions in 0..1 (or nothing). */
export function clampAnchor(anchor: CommentAnchor | undefined): CommentAnchor {
  const clamp = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : undefined);
  const x = clamp(anchor?.x);
  const y = clamp(anchor?.y);
  return x === undefined || y === undefined ? {} : { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
}

export async function createComment(input: NewComment): Promise<YellyComment> {
  const body = input.body?.trim();
  if (!body) throw new CommentError('The comment is empty');
  if (body.length > 5000) throw new CommentError('The comment is too long (max 5000 characters)');

  let { pageId = null, componentId = null, layerId = null } = input;
  let parent: YellyComment | null = null;
  if (input.parentId) {
    // A reply belongs where its thread is.
    parent = await getComment(input.parentId);
    if (!parent || parent.parent_id) throw new CommentError('Comment not found', 404);
    ({ page_id: pageId, component_id: componentId, layer_id: layerId } = parent);
  } else if (!pageId && !componentId) {
    throw new CommentError('A comment needs a page or a component');
  }

  const snapshot = input.layerSnapshot ?? {};
  const { data, error } = await (await db()).from(TABLE).insert({
    parent_id: input.parentId ?? null,
    page_id: pageId,
    component_id: componentId,
    layer_id: layerId,
    layer_snapshot: {
      name: snapshot.name?.slice(0, 200),
      type: snapshot.type?.slice(0, 50),
      text: snapshot.text?.slice(0, 500),
    },
    anchor: clampAnchor(input.anchor),
    body,
    author_kind: input.authorKind,
    author_id: input.authorId ?? null,
    author_name: input.authorName.slice(0, 200),
  }).select('*').single();
  if (error) throw new CommentError(error.message, 500);

  // A person answering a resolved thread means it is not done after all.
  if (parent?.status === 'resolved' && input.authorKind === 'user') {
    await (await db()).from(TABLE)
      .update({ status: 'open', resolved_at: null, resolved_by: null, updated_at: new Date().toISOString() })
      .eq('id', parent.id);
  }

  await announce(pageId);
  return data as YellyComment;
}

export async function setStatus(id: string, status: 'open' | 'resolved', by: string): Promise<YellyComment> {
  const comment = await getComment(id);
  if (!comment || comment.parent_id) throw new CommentError('Comment not found', 404);
  const resolved = status === 'resolved';
  const { data, error } = await (await db()).from(TABLE).update({
    status,
    resolved_at: resolved ? new Date().toISOString() : null,
    resolved_by: resolved ? by.slice(0, 200) : null,
    updated_at: new Date().toISOString(),
  }).eq('id', id).select('*').single();
  if (error) throw new CommentError(error.message, 500);
  await announce(comment.page_id);
  return data as YellyComment;
}

/** Moves a thread's pin (Figma-style drag): its own author, or owners/admins. */
export async function moveComment(
  id: string,
  to: { layerId: string | null; anchor: CommentAnchor; snapshot?: LayerSnapshot },
  requester: { userId: string; canManage: boolean },
): Promise<YellyComment> {
  const comment = await getComment(id);
  if (!comment || comment.parent_id) throw new CommentError('Comment not found', 404);
  if (!requester.canManage && comment.author_id !== requester.userId) {
    throw new CommentError('You can only move your own comments', 403);
  }
  const { data, error } = await (await db()).from(TABLE).update({
    layer_id: to.layerId ? String(to.layerId).slice(0, 200) : null,
    anchor: clampAnchor(to.anchor),
    ...(to.snapshot ? { layer_snapshot: to.snapshot } : {}),
    updated_at: new Date().toISOString(),
  }).eq('id', id).select('*').single();
  if (error) throw new CommentError(error.message, 500);
  await announce(comment.page_id);
  return data as YellyComment;
}

export async function deleteComment(id: string, requester: { userId: string; canManage: boolean }): Promise<void> {
  const comment = await getComment(id);
  if (!comment) throw new CommentError('Comment not found', 404);
  if (!requester.canManage && comment.author_id !== requester.userId) {
    throw new CommentError('You can only delete your own comments', 403);
  }
  const { error } = await (await db()).from(TABLE).delete().eq('id', id);
  if (error) throw new CommentError(error.message, 500);
  await announce(comment.page_id);
}

export async function setAiStatus(id: string, aiStatus: YellyComment['ai_status'], aiError: string | null = null): Promise<void> {
  const comment = await getComment(id);
  if (!comment) return;
  await (await db()).from(TABLE)
    .update({ ai_status: aiStatus, ai_error: aiError?.slice(0, 1000) ?? null, updated_at: new Date().toISOString() })
    .eq('id', id);
  await announce(comment.page_id);
}

/** Threads by id, with replies (for the AI runner). */
export async function getThreads(ids: string[]): Promise<CommentThread[]> {
  if (!ids.length) return [];
  const client = await db();
  const { data: roots, error } = await client.from(TABLE).select('*').in('id', ids).is('parent_id', null);
  if (error) throw new CommentError(error.message, 500);
  if (!roots?.length) return [];
  const { data: replies } = await client.from(TABLE).select('*').in('parent_id', roots.map((r) => r.id)).order('created_at', { ascending: true });
  return groupThreads([...(roots as YellyComment[]), ...((replies ?? []) as YellyComment[])]);
}
