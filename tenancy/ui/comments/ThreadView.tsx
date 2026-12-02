'use client';

/**
 * One thread, laid out like a Figma comment card: actions in the header,
 * the conversation with avatars, and a reply composer at the bottom.
 */

import { Check, CheckCircle2, Copy, Crosshair, MoreHorizontal, RotateCcw, Sparkles, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Spinner } from '@/components/ui/spinner';

import { aiPromptForThread } from '../../comments/prompt';
import type { CommentThread } from '../../comments/types';
import { useComments } from './CommentsContext';
import { Avatar, Composer } from './parts';

export function timeAgo(iso: string): string {
  const seconds = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function AiStatusBadge({ thread }: { thread: CommentThread }) {
  if (thread.ai_status === 'queued' || thread.ai_status === 'working') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-violet-300">
        <Spinner className="size-3" /> {thread.ai_status === 'queued' ? 'AI queued' : 'AI working…'}
      </span>
    );
  }
  if (thread.ai_status === 'failed') {
    return <span className="text-[11px] text-red-400" title={thread.ai_error ?? undefined}>AI failed</span>;
  }
  return null;
}

function IconButton({ label, onClick, disabled, active, children }: {
  label: string; onClick: () => void; disabled?: boolean; active?: boolean; children: React.ReactNode;
}) {
  return (
    <button
      type="button" onClick={onClick}
      disabled={disabled} title={label}
      aria-label={label}
      className={`flex size-7 items-center justify-center rounded-md transition hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent ${active ? 'text-green-400' : 'text-white/60 hover:text-white'}`}
    >
      {children}
    </button>
  );
}

export default function ThreadView({ thread, onSelectElement, onClose }: {
  thread: CommentThread;
  onSelectElement?: () => void;
  onClose?: () => void;
}) {
  const { reply, setStatus, askAi, agentAvailable, deleteComment, me } = useComments();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [thread.replies.length]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menuOpen]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const send = () => draft.trim() && run(async () => {
    await reply(thread.id, draft.trim());
    setDraft('');
  });

  const aiBusy = thread.ai_status === 'queued' || thread.ai_status === 'working';
  const resolved = thread.status === 'resolved';
  const mine = !!me.id && thread.author_id === me.id;

  return (
    <div className="flex flex-col">
      {/* Header */}
      <div className="flex items-center gap-1 px-2 pt-2 pb-1">
        <button
          type="button" onClick={onSelectElement}
          disabled={!onSelectElement || !thread.layer_id}
          className="flex items-center gap-1.5 min-w-0 flex-1 rounded-md px-1.5 py-1 text-[11px] text-white/50 hover:bg-white/5 hover:text-white text-left disabled:hover:bg-transparent disabled:hover:text-white/50"
          title={thread.layer_id ? 'Select this element' : undefined}
        >
          <Crosshair className="size-3.5 shrink-0" />
          <span className="truncate">
            {thread.layer_snapshot?.name || (thread.layer_id ? 'Element' : 'Whole page')}
            {thread.layer_snapshot?.text ? ` · “${thread.layer_snapshot.text.slice(0, 32)}”` : ''}
          </span>
        </button>
        {agentAvailable && !resolved && (
          <IconButton
            label="Ask AI to fix this" disabled={busy || aiBusy}
            onClick={() => run(() => askAi([thread.id]))}
          >
            {aiBusy ? <Spinner className="size-3.5" /> : <Sparkles className="size-4" />}
          </IconButton>
        )}
        <div ref={menuRef} className="relative">
          <IconButton label="More" onClick={() => setMenuOpen((o) => !o)}>
            <MoreHorizontal className="size-4" />
          </IconButton>
          {menuOpen && (
            <div className="absolute right-0 top-8 z-10 w-48 rounded-lg border border-white/10 bg-neutral-800 p-1 text-xs shadow-xl">
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-white/10"
                onClick={async () => {
                  setMenuOpen(false);
                  await navigator.clipboard.writeText(aiPromptForThread(thread));
                  setNote('Copied for AI');
                  setTimeout(() => setNote(null), 1500);
                }}
              >
                <Copy className="size-3.5" /> Copy for AI
              </button>
              {resolved && (
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-white/10"
                  onClick={() => { setMenuOpen(false); run(() => setStatus(thread.id, 'open')); }}
                >
                  <RotateCcw className="size-3.5" /> Reopen
                </button>
              )}
              {mine && (
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-red-400 hover:bg-red-500/10"
                  onClick={() => { setMenuOpen(false); run(async () => { await deleteComment(thread.id); onClose?.(); }); }}
                >
                  <Trash2 className="size-3.5" /> Delete thread
                </button>
              )}
            </div>
          )}
        </div>
        <IconButton
          label={resolved ? 'Reopen' : 'Resolve'} active={resolved}
          disabled={busy}
          onClick={() => run(async () => {
            await setStatus(thread.id, resolved ? 'open' : 'resolved');
            if (!resolved) onClose?.();
          })}
        >
          {resolved ? <CheckCircle2 className="size-4" /> : <Check className="size-4" />}
        </IconButton>
        {onClose && (
          <IconButton label="Close" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        )}
      </div>

      {/* Conversation */}
      <div className="flex flex-col gap-3 px-3 py-2 max-h-[45vh] overflow-y-auto">
        {[thread, ...thread.replies].map((c) => (
          <div key={c.id} className="flex gap-2.5">
            <Avatar name={c.author_name} ai={c.author_kind === 'ai'} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="truncate text-[12px] font-semibold text-white">
                  {c.author_kind === 'ai' ? 'AI' : c.author_name.split('@')[0]}
                </span>
                <span className="shrink-0 text-[11px] text-white/35">{timeAgo(c.created_at)}</span>
              </div>
              <p className="mt-0.5 text-[13px] leading-5 text-white/90 whitespace-pre-wrap break-words">{c.body}</p>
            </div>
          </div>
        ))}
        <AiStatusBadge thread={thread} />
        <div ref={endRef} />
      </div>

      {/* Reply */}
      <div className="flex items-end gap-2 border-t border-white/10 px-3 py-2.5">
        <Avatar name={me.name} />
        <div className="flex-1">
          <Composer
            value={draft} onChange={setDraft}
            onSubmit={send} placeholder="Reply"
            sending={busy && !!draft.trim()}
          />
        </div>
      </div>
      {(error || note) && (
        <p className={`px-3 pb-2 text-[11px] ${error ? 'text-red-400' : 'text-green-400'}`}>{error ?? note}</p>
      )}
    </div>
  );
}
