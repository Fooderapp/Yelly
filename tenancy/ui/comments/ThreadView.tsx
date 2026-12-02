'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import Icon from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';

import { aiPromptForThread } from '../../comments/prompt';
import type { CommentThread } from '../../comments/types';
import { useComments } from './CommentsContext';

export function timeAgo(iso: string): string {
  const seconds = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return new Date(iso).toLocaleDateString();
}

export function AiStatusBadge({ thread }: { thread: CommentThread }) {
  if (thread.ai_status === 'queued' || thread.ai_status === 'working') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-blue-300">
        <Spinner className="size-3" /> {thread.ai_status === 'queued' ? 'AI queued' : 'AI working…'}
      </span>
    );
  }
  if (thread.ai_status === 'failed') {
    return <span className="text-[11px] text-red-400" title={thread.ai_error ?? undefined}>AI failed</span>;
  }
  return null;
}

/** One thread: the conversation, a reply box and the actions. */
export default function ThreadView({ thread, onSelectElement }: { thread: CommentThread; onSelectElement?: () => void }) {
  const { reply, setStatus, askAi, agentAvailable } = useComments();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button" onClick={onSelectElement}
          disabled={!onSelectElement || !thread.layer_id}
          className="flex items-center gap-1.5 min-w-0 text-[11px] text-white/50 hover:text-white text-left disabled:hover:text-white/50"
          title={thread.layer_id ? 'Select this element' : undefined}
        >
          <Icon name="crosshair" className="size-3.5 shrink-0" />
          <span className="truncate">
            {thread.layer_snapshot?.name || (thread.layer_id ? 'Element' : 'Whole page')}
            {thread.layer_snapshot?.text ? ` · “${thread.layer_snapshot.text.slice(0, 40)}”` : ''}
          </span>
        </button>
        <AiStatusBadge thread={thread} />
      </div>

      {[thread, ...thread.replies].map((c) => (
        <div key={c.id} className="flex flex-col gap-0.5">
          <div className="flex items-baseline gap-2 text-[11px]">
            <span className={c.author_kind === 'ai' ? 'text-blue-400' : 'text-white/70'}>
              {c.author_kind === 'ai' ? '✦ AI' : c.author_name}
            </span>
            <span className="text-white/30">{timeAgo(c.created_at)}</span>
          </div>
          <p className="text-xs text-white/90 whitespace-pre-wrap break-words">{c.body}</p>
        </div>
      ))}

      <textarea
        value={draft} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
        rows={1} placeholder="Reply…"
        className="w-full resize-none rounded-md bg-white/5 border border-white/10 px-2 py-1.5 text-xs outline-none focus:border-white/30"
      />

      <div className="flex flex-wrap items-center gap-1">
        {thread.status === 'open' ? (
          <>
            {agentAvailable && (
              <Button
                size="sm" variant="secondary"
                disabled={busy || aiBusy} onClick={() => run(() => askAi([thread.id]))}
              >
                <Icon name="sparkles" className="size-3.5 shrink-0" /> Ask AI to fix
              </Button>
            )}
            <Button
              size="sm" variant="ghost"
              title="Copy a prompt for Claude, ChatGPT or Cursor"
              onClick={async () => {
                await navigator.clipboard.writeText(aiPromptForThread(thread));
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              <Icon name={copied ? 'check' : 'copy'} className="size-3.5 shrink-0" /> {copied ? 'Copied' : 'Copy for AI'}
            </Button>
            <Button
              size="sm" variant="ghost"
              disabled={busy} onClick={() => run(() => setStatus(thread.id, 'resolved'))}
            >
              <Icon name="check" className="size-3.5 shrink-0" /> Resolve
            </Button>
          </>
        ) : (
          <Button
            size="sm" variant="ghost"
            disabled={busy} onClick={() => run(() => setStatus(thread.id, 'open'))}
          >
            Reopen
          </Button>
        )}
      </div>
      {error && <p className="text-[11px] text-red-400">{error}</p>}
    </div>
  );
}
