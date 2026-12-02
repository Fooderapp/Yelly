'use client';

/**
 * Comments on elements: people mark an element in the editor and say what
 * they want; AI agents (over MCP, or the built-in agent) read the threads,
 * make the changes, answer and resolve. Everything updates live.
 *
 * Targeting reuses the editor's own selection: select an element on the
 * canvas or in the layer tree, then comment. Clicking a thread selects its
 * element again.
 */

import { MessageSquare } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import Icon from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { getLayerName } from '@/lib/layer-display-utils';
import { findLayerById } from '@/lib/layer-utils';
import { createBrowserClient } from '@/lib/supabase-browser';
import { useAgentSettingsStore } from '@/stores/useAgentSettingsStore';
import { useAiChatStore } from '@/stores/useAiChatStore';
import { useComponentsStore } from '@/stores/useComponentsStore';
import { useEditorStore } from '@/stores/useEditorStore';
import { usePagesStore } from '@/stores/usePagesStore';
import type { Layer } from '@/types';

import { COMMENTS_CHANNEL, COMMENTS_EVENT, type CommentThread, type LayerSnapshot } from '../comments/types';
import { aiPromptForThread, layerText } from '../comments/prompt';

type Filter = 'open' | 'resolved';

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Error (${response.status})`);
  return result.data as T;
}

function timeAgo(iso: string): string {
  const seconds = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return new Date(iso).toLocaleDateString();
}

export default function CommentsPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const currentPageId = useEditorStore((s) => s.currentPageId);
  const editingComponentId = useEditorStore((s) => s.editingComponentId);
  const selectedLayerId = useEditorStore((s) => s.selectedLayerId);
  const setSelectedLayerId = useEditorStore((s) => s.setSelectedLayerId);
  const draftsByPageId = usePagesStore((s) => s.draftsByPageId);
  const getComponentById = useComponentsStore((s) => s.getComponentById);
  const agentStatus = useAgentSettingsStore((s) => s.status);
  const loadAgentStatus = useAgentSettingsStore((s) => s.loadStatus);

  const [filter, setFilter] = useState<Filter>('open');
  const [threads, setThreads] = useState<CommentThread[] | null>(null);
  const [openCount, setOpenCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const scope = editingComponentId
    ? { component_id: editingComponentId }
    : currentPageId ? { page_id: currentPageId } : null;

  const layers: Layer[] = useMemo(() => {
    if (editingComponentId) return getComponentById(editingComponentId)?.layers ?? [];
    if (currentPageId) return draftsByPageId[currentPageId]?.layers ?? [];
    return [];
  }, [editingComponentId, currentPageId, draftsByPageId, getComponentById]);

  const selectedLayer = selectedLayerId ? findLayerById(layers, selectedLayerId) : null;

  const load = useCallback(async () => {
    if (!scope) return;
    try {
      const pageParam = scope.page_id ? `&page_id=${scope.page_id}` : '';
      const [list, openList] = await Promise.all([
        api<CommentThread[]>(`/ycode/api/comments?status=${filter}${pageParam}`),
        filter === 'open' ? Promise.resolve(null) : api<CommentThread[]>(`/ycode/api/comments?status=open${pageParam}`),
      ]);
      const inScope = (t: CommentThread) => (scope.component_id ? t.component_id === scope.component_id : true);
      setThreads(list.filter(inScope));
      setOpenCount((openList ?? list).filter(inScope).length);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load comments');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, scope?.page_id, scope?.component_id]);

  useEffect(() => {
    setThreads(null);
    load();
  }, [load]);

  // Live updates from other people and from AI agents.
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    (async () => {
      const client = await createBrowserClient();
      if (!client) return;
      const channel = client
        .channel(COMMENTS_CHANNEL)
        .on('broadcast', { event: COMMENTS_EVENT }, () => loadRef.current())
        .subscribe();
      cleanup = () => {
        client.removeChannel(channel);
      };
    })();
    return () => cleanup?.();
  }, []);

  useEffect(() => {
    if (open && !agentStatus) loadAgentStatus();
  }, [open, agentStatus, loadAgentStatus]);

  const snapshotOf = (layer: Layer): LayerSnapshot => ({
    name: getLayerName(layer),
    type: layer.name,
    text: layerText(layer),
  });

  const send = async () => {
    if (!scope || !draft.trim()) return;
    setSending(true);
    try {
      await api('/ycode/api/comments', {
        method: 'POST',
        body: JSON.stringify({
          ...scope,
          body: draft,
          layer_id: selectedLayer?.id ?? null,
          layer_snapshot: selectedLayer ? snapshotOf(selectedLayer) : {},
        }),
      });
      setDraft('');
      if (filter !== 'open') setFilter('open');
      else await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send');
    } finally {
      setSending(false);
    }
  };

  const reply = async (thread: CommentThread) => {
    const body = replyDrafts[thread.id]?.trim();
    if (!body) return;
    setBusy(thread.id);
    try {
      await api('/ycode/api/comments', { method: 'POST', body: JSON.stringify({ parent_id: thread.id, body }) });
      setReplyDrafts((d) => ({ ...d, [thread.id]: '' }));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reply');
    } finally {
      setBusy(null);
    }
  };

  const setStatus = async (thread: CommentThread, status: 'open' | 'resolved') => {
    setBusy(thread.id);
    try {
      await api(`/ycode/api/comments/${thread.id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update');
    } finally {
      setBusy(null);
    }
  };

  const fixWithAi = (thread: CommentThread) => {
    const chat = useAiChatStore.getState();
    chat.open();
    chat.sendMessage(aiPromptForThread(thread, { commentTools: false }));
  };

  const copyPrompt = async (thread: CommentThread) => {
    await navigator.clipboard.writeText(aiPromptForThread(thread));
    setCopiedId(thread.id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const agentReady = !!agentStatus?.configured && agentStatus?.agentEnabled !== false;

  return (
    <>
      {open && (
        <div
          role="dialog" aria-label="Comments"
          className="absolute bottom-[calc(100%+12px)] right-0 w-[380px] max-h-[75vh] flex flex-col rounded-2xl border border-white/10 bg-neutral-900/95 backdrop-blur shadow-2xl text-white"
        >
          <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-3 border-b border-white/10">
            <h2 className="text-sm font-medium">Comments</h2>
            <div className="flex items-center gap-1 text-xs">
              {(['open', 'resolved'] as const).map((f) => (
                <button
                  key={f} type="button"
                  onClick={() => setFilter(f)}
                  className={`rounded-md px-2 py-1 ${filter === f ? 'bg-white/10 text-white' : 'text-white/50 hover:text-white'}`}
                >
                  {f === 'open' ? `Open${openCount ? ` (${openCount})` : ''}` : 'Resolved'}
                </button>
              ))}
              <button
                type="button" onClick={() => onOpenChange(false)}
                className="ml-1 text-white/40 hover:text-white" aria-label="Close"
              >
                <Icon name="x" className="size-3.5 shrink-0" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-3 flex flex-col gap-3">
            {!scope && <p className="text-xs text-white/50">Open a page to see its comments.</p>}
            {scope && !threads && !error && <Spinner />}
            {error && <p className="text-xs text-red-400">{error}</p>}
            {threads && threads.length === 0 && (
              <p className="text-xs text-white/40">
                {filter === 'open'
                  ? 'No open comments. Select an element and write what should change: you or an AI agent can then work through them.'
                  : 'No resolved comments yet.'}
              </p>
            )}
            {threads?.map((thread) => {
              const isSelected = !!thread.layer_id && thread.layer_id === selectedLayerId;
              return (
                <div
                  key={thread.id}
                  className={`rounded-xl border p-3 flex flex-col gap-2 ${isSelected ? 'border-blue-500/60 bg-blue-500/5' : 'border-white/10 bg-white/[0.02]'}`}
                >
                  <button
                    type="button"
                    disabled={!thread.layer_id}
                    onClick={() => thread.layer_id && setSelectedLayerId(thread.layer_id)}
                    className="flex items-center gap-1.5 text-[11px] text-white/50 hover:text-white text-left disabled:hover:text-white/50"
                    title={thread.layer_id ? 'Select this element' : undefined}
                  >
                    <Icon name="crosshair" className="size-3.5 shrink-0" />
                    <span className="truncate">
                      {thread.layer_snapshot?.name || (thread.layer_id ? 'Element' : 'Whole page')}
                      {thread.layer_snapshot?.text ? ` · “${thread.layer_snapshot.text.slice(0, 40)}”` : ''}
                    </span>
                  </button>

                  {[thread, ...thread.replies].map((c) => (
                    <div key={c.id} className="flex flex-col gap-0.5">
                      <div className="flex items-baseline gap-2 text-[11px]">
                        <span className={c.author_kind === 'ai' ? 'text-blue-400' : 'text-white/70'}>
                          {c.author_kind === 'ai' ? '✦ AI' : c.author_name}
                        </span>
                        <span className="text-white/30">{timeAgo(c.created_at)}</span>
                      </div>
                      <p className="text-xs text-white/90 whitespace-pre-wrap">{c.body}</p>
                    </div>
                  ))}

                  <div className="flex gap-2">
                    <input
                      value={replyDrafts[thread.id] ?? ''}
                      onChange={(e) => setReplyDrafts((d) => ({ ...d, [thread.id]: e.target.value }))}
                      onKeyDown={(e) => e.key === 'Enter' && reply(thread)}
                      placeholder="Reply…"
                      className="flex-1 min-w-0 rounded-md bg-white/5 border border-white/10 px-2 py-1 text-xs outline-none focus:border-white/30"
                    />
                  </div>

                  <div className="flex flex-wrap gap-1">
                    {thread.status === 'open' ? (
                      <>
                        {agentReady && (
                          <Button
                            size="sm" variant="secondary"
                            onClick={() => fixWithAi(thread)}
                          >
                            <Icon name="sparkles" className="size-3.5 shrink-0" /> Fix with AI
                          </Button>
                        )}
                        <Button
                          size="sm" variant="ghost"
                          onClick={() => copyPrompt(thread)} title="Copy a prompt for Claude, ChatGPT or Cursor"
                        >
                          <Icon name={copiedId === thread.id ? 'check' : 'copy'} className="size-3.5 shrink-0" />
                          {copiedId === thread.id ? 'Copied' : 'Copy for AI'}
                        </Button>
                        <Button
                          size="sm" variant="ghost"
                          disabled={busy === thread.id} onClick={() => setStatus(thread, 'resolved')}
                        >
                          <Icon name="check" className="size-3.5 shrink-0" /> Resolve
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm" variant="ghost"
                        disabled={busy === thread.id} onClick={() => setStatus(thread, 'open')}
                      >
                        Reopen
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {scope && (
            <div className="border-t border-white/10 p-3 flex flex-col gap-2">
              <div className="text-[11px] text-white/50 truncate">
                {selectedLayer
                  ? <>On: <span className="text-white/80">{getLayerName(selectedLayer)}</span></>
                  : 'Select an element to comment on it, or comment on the whole page.'}
              </div>
              <textarea
                value={draft} onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send();
                }}
                rows={2} placeholder="What should change?"
                className="w-full resize-none rounded-lg bg-white/5 border border-white/10 px-3 py-2 text-xs outline-none focus:border-white/30"
              />
              <div className="flex justify-end">
                <Button
                  size="sm" onClick={send}
                  disabled={sending || !draft.trim()}
                >
                  {sending ? <Spinner /> : null} Comment
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        className="relative flex items-center gap-2 whitespace-nowrap rounded-full bg-neutral-800 hover:bg-neutral-700 border border-white/10 text-white text-sm pl-3 pr-4 h-10 shadow-lg"
      >
        <MessageSquare className="size-4" />
        Comments
        {openCount > 0 && (
          <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-blue-500 text-[11px] leading-5 text-center">
            {openCount}
          </span>
        )}
      </button>
    </>
  );
}
