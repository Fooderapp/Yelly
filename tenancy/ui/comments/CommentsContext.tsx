'use client';

/**
 * Shared state for the editor's comments: the threads of the open page or
 * component (live), the AI settings, comment mode, and the actions. Used by
 * the canvas pins, the list panel and the buttons.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { createBrowserClient } from '@/lib/supabase-browser';
import { useAuthStore } from '@/stores/useAuthStore';
import { useEditorStore } from '@/stores/useEditorStore';

import {
  COMMENTS_CHANNEL,
  COMMENTS_EVENT,
  type CommentAnchor,
  type CommentThread,
  type LayerSnapshot,
} from '../../comments/types';

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Error (${response.status})`);
  return result.data as T;
}

export interface NewThreadInput {
  body: string;
  layerId: string | null;
  snapshot: LayerSnapshot;
  anchor: CommentAnchor;
}

interface CommentsState {
  scope: { page_id?: string; component_id?: string } | null;
  threads: CommentThread[] | null;
  openThreads: CommentThread[];
  error: string | null;
  autoAi: boolean;
  agentAvailable: boolean;
  commentMode: boolean;
  setCommentMode: (on: boolean) => void;
  activeThreadId: string | null;
  setActiveThreadId: (id: string | null) => void;
  listOpen: boolean;
  setListOpen: (open: boolean) => void;
  createThread: (input: NewThreadInput) => Promise<CommentThread | null>;
  reply: (threadId: string, body: string) => Promise<void>;
  setStatus: (threadId: string, status: 'open' | 'resolved') => Promise<void>;
  moveThread: (threadId: string, to: { layerId: string | null; anchor: CommentAnchor; snapshot?: LayerSnapshot }) => Promise<void>;
  deleteComment: (commentId: string) => Promise<void>;
  me: { id: string | null; name: string };
  askAi: (threadIds?: string[]) => Promise<number>;
  setAutoAi: (on: boolean) => Promise<void>;
  reload: () => Promise<void>;
}

const Ctx = createContext<CommentsState | null>(null);

/** For previews and tests: render comment UI with a fixed state. */
export const CommentsStateProvider = Ctx.Provider;

export function useComments(): CommentsState {
  const value = useContext(Ctx);
  if (!value) throw new Error('useComments outside CommentsProvider');
  return value;
}

export function CommentsProvider({ children, enabled }: { children: ReactNode; enabled: boolean }) {
  const currentPageId = useEditorStore((s) => s.currentPageId);
  const editingComponentId = useEditorStore((s) => s.editingComponentId);

  const scope = useMemo(
    () => (!enabled ? null : editingComponentId ? { component_id: editingComponentId } : currentPageId ? { page_id: currentPageId } : null),
    [enabled, editingComponentId, currentPageId],
  );

  const [threads, setThreads] = useState<CommentThread[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [autoAi, setAutoAiState] = useState(false);
  const [agentAvailable, setAgentAvailable] = useState(false);
  const [commentMode, setCommentMode] = useState(false);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);

  const user = useAuthStore((s) => s.user);
  const me = useMemo(() => ({
    id: user?.id ?? null,
    name: (user?.user_metadata?.full_name as string | undefined) || user?.email || 'You',
  }), [user]);

  // Changes show at once (optimistic); while any is still on its way, a
  // reload (e.g. from a realtime event) is held back so it can't undo them.
  const pending = useRef(0);
  const reloadWanted = useRef(false);

  const reload = useCallback(async () => {
    if (!scope) {
      setThreads(null);
      return;
    }
    if (pending.current > 0) {
      reloadWanted.current = true;
      return;
    }
    try {
      const pageParam = scope.page_id ? `&page_id=${scope.page_id}` : '';
      const list = await api<CommentThread[]>(`/ycode/api/comments?status=all${pageParam}`);
      if (pending.current > 0) {
        reloadWanted.current = true;
        return;
      }
      setThreads(scope.component_id ? list.filter((t) => t.component_id === scope.component_id) : list);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load comments');
    }
  }, [scope]);

  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  useEffect(() => {
    setThreads(null);
    setActiveThreadId(null);
    reload();
  }, [reload]);

  useEffect(() => {
    if (!enabled) return;
    api<{ autoAi: boolean; agentAvailable: boolean }>('/ycode/api/comments/settings')
      .then((s) => {
        setAutoAiState(s.autoAi);
        setAgentAvailable(s.agentAvailable);
      })
      .catch(() => {});
  }, [enabled]);

  // Live: other people, the AI runner and MCP agents.
  useEffect(() => {
    if (!enabled) return;
    let cleanup: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      const client = await createBrowserClient();
      if (!client || cancelled) return;
      const channel = client
        .channel(COMMENTS_CHANNEL)
        .on('broadcast', { event: COMMENTS_EVENT }, () => reloadRef.current())
        .subscribe();
      cleanup = () => {
        client.removeChannel(channel);
      };
    })();
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [enabled]);

  /** Applies a change locally now, sends it, and resyncs (or reverts) after. */
  const mutate = useCallback(async <T,>(local: (threads: CommentThread[]) => CommentThread[], send: () => Promise<T>): Promise<T> => {
    pending.current += 1;
    setThreads((prev) => (prev ? local(prev) : prev));
    try {
      return await send();
    } catch (e) {
      reloadWanted.current = true;
      setError(e instanceof Error ? e.message : 'Something went wrong');
      throw e;
    } finally {
      pending.current -= 1;
      if (pending.current === 0 && reloadWanted.current) {
        reloadWanted.current = false;
        reloadRef.current();
      }
    }
  }, []);

  const createThread = useCallback(async (input: NewThreadInput) => {
    if (!scope) return null;
    const tempId = `temp-${Date.now()}`;
    const now = new Date().toISOString();
    const temp: CommentThread = {
      id: tempId, parent_id: null, page_id: scope.page_id ?? null, component_id: scope.component_id ?? null,
      layer_id: input.layerId, layer_snapshot: input.snapshot, body: input.body,
      author_kind: 'user', author_id: me.id, author_name: me.name, status: 'open', anchor: input.anchor,
      ai_status: null, ai_error: null, resolved_at: null, resolved_by: null, created_at: now, updated_at: now, replies: [],
    };
    setActiveThreadId(tempId);
    const created = await mutate((list) => [...list, temp], () => api<CommentThread>('/ycode/api/comments', {
      method: 'POST',
      body: JSON.stringify({
        ...scope,
        body: input.body,
        layer_id: input.layerId,
        layer_snapshot: input.snapshot,
        anchor: input.anchor,
      }),
    })).catch((e) => {
      setThreads((prev) => prev?.filter((t) => t.id !== tempId) ?? prev);
      setActiveThreadId((id) => (id === tempId ? null : id));
      throw e;
    });
    const real = { ...temp, ...created, replies: [] };
    setThreads((prev) => prev?.map((t) => (t.id === tempId ? real : t)) ?? prev);
    setActiveThreadId((id) => (id === tempId ? real.id : id));
    reloadRef.current();
    return real;
  }, [scope, me, mutate]);

  const reply = useCallback(async (threadId: string, body: string) => {
    const now = new Date().toISOString();
    const temp = {
      id: `temp-${Date.now()}`, parent_id: threadId, page_id: null, component_id: null, layer_id: null, layer_snapshot: {},
      body, author_kind: 'user' as const, author_id: me.id, author_name: me.name, status: 'open' as const, anchor: {},
      ai_status: null, ai_error: null, resolved_at: null, resolved_by: null, created_at: now, updated_at: now,
    };
    reloadWanted.current = true;
    await mutate(
      (list) => list.map((t) => (t.id === threadId ? { ...t, status: 'open', replies: [...t.replies, temp] } : t)),
      () => api('/ycode/api/comments', { method: 'POST', body: JSON.stringify({ parent_id: threadId, body }) }),
    );
  }, [me, mutate]);

  const setStatus = useCallback(async (threadId: string, status: 'open' | 'resolved') => {
    await mutate(
      (list) => list.map((t) => (t.id === threadId ? { ...t, status } : t)),
      () => api(`/ycode/api/comments/${threadId}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
    );
  }, [mutate]);

  const moveThread = useCallback(async (threadId: string, to: { layerId: string | null; anchor: CommentAnchor; snapshot?: LayerSnapshot }) => {
    await mutate(
      (list) => list.map((t) => (t.id === threadId
        ? { ...t, layer_id: to.layerId, anchor: to.anchor, layer_snapshot: to.snapshot ?? t.layer_snapshot } : t)),
      () => api(`/ycode/api/comments/${threadId}`, {
        method: 'PATCH',
        body: JSON.stringify({ layer_id: to.layerId, anchor: to.anchor, layer_snapshot: to.snapshot }),
      }),
    );
  }, [mutate]);

  const deleteComment = useCallback(async (commentId: string) => {
    setActiveThreadId((id) => (id === commentId ? null : id));
    await mutate(
      (list) => list
        .filter((t) => t.id !== commentId)
        .map((t) => (t.replies.some((r) => r.id === commentId) ? { ...t, replies: t.replies.filter((r) => r.id !== commentId) } : t)),
      () => api(`/ycode/api/comments/${commentId}`, { method: 'DELETE' }),
    );
  }, [mutate]);

  const askAi = useCallback(async (threadIds?: string[]) => {
    const ids = new Set(threadIds ?? []);
    reloadWanted.current = true;
    const result = await mutate(
      (list) => list.map((t) => (t.status === 'open' && (!threadIds?.length || ids.has(t.id)) ? { ...t, ai_status: 'queued' } : t)),
      () => api<{ queued: number }>('/ycode/api/comments/ai', {
        method: 'POST',
        body: JSON.stringify(threadIds?.length ? { thread_ids: threadIds } : { ...scope }),
      }),
    );
    return result.queued;
  }, [scope, mutate]);

  const setAutoAi = useCallback(async (on: boolean) => {
    setAutoAiState(on);
    try {
      await api('/ycode/api/comments/settings', { method: 'PUT', body: JSON.stringify({ autoAi: on }) });
    } catch (e) {
      setAutoAiState(!on);
      setError(e instanceof Error ? e.message : 'Could not save');
    }
  }, []);

  // "C" toggles comment mode (as in Figma), Esc leaves it.
  useEffect(() => {
    if (!enabled) return;
    const isTyping = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (e.key === 'c' || e.key === 'C') {
        setCommentMode((on) => !on);
        e.preventDefault();
      } else if (e.key === 'Escape') {
        // First Esc closes the open thread, the next one leaves comment mode.
        setActiveThreadId((open) => {
          if (!open) setCommentMode(false);
          return null;
        });
      }
    };
    const docs = new Set<Document>([document]);
    const attach = () => {
      const iframe = document.querySelector<HTMLIFrameElement>('iframe[title="Canvas Editor"]');
      const doc = iframe?.contentDocument;
      if (doc && !docs.has(doc)) {
        docs.add(doc);
        doc.addEventListener('keydown', onKey);
      }
    };
    document.addEventListener('keydown', onKey);
    attach();
    const timer = setInterval(attach, 2000);
    return () => {
      clearInterval(timer);
      docs.forEach((d) => d.removeEventListener('keydown', onKey));
    };
  }, [enabled]);

  const openThreads = useMemo(() => (threads ?? []).filter((t) => t.status === 'open'), [threads]);

  const value: CommentsState = {
    scope, threads, openThreads, error, autoAi, agentAvailable,
    commentMode, setCommentMode, activeThreadId, setActiveThreadId, listOpen, setListOpen,
    createThread, reply, setStatus, moveThread, deleteComment, me, askAi, setAutoAi, reload,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
