'use client';

/**
 * One thread, laid out like a Figma comment card: actions in the header,
 * the conversation with avatars, and a reply composer at the bottom.
 */

import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import Icon from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';

import { aiPromptForThread } from '../../comments/prompt';
import type { CommentThread } from '../../comments/types';
import { useComments } from './CommentsContext';
import { Avatar, Composer, MENU_Z } from './parts';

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
      <span className="inline-flex items-center gap-1 text-[11px] text-purple-300">
        <Spinner className="size-3" /> {thread.ai_status === 'queued' ? 'AI queued' : 'AI working…'}
      </span>
    );
  }
  if (thread.ai_status === 'failed') {
    return <span className="text-[11px] text-destructive" title={thread.ai_error ?? undefined}>AI failed</span>;
  }
  return null;
}

function HeaderButton({ label, onClick, disabled, active, children }: {
  label: string; onClick: () => void; disabled?: boolean; active?: boolean; children: React.ReactNode;
}) {
  return (
    <Button
      type="button" variant="ghost"
      size="icon-xs" onClick={onClick}
      disabled={disabled} title={label}
      aria-label={label} className={active ? 'text-green-400 hover:text-green-300' : undefined}
    >
      {children}
    </Button>
  );
}

export default function ThreadView({ thread, onSelectElement, onClose }: {
  thread: CommentThread;
  onSelectElement?: () => void;
  onClose?: () => void;
}) {
  const { reply, setStatus, askAi, agentAvailable, deleteComment, me } = useComments();
  const [draft, setDraft] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [thread.replies.length]);

  // Changes show at once; the request runs in the background.
  const run = (fn: () => Promise<unknown>) => {
    setError(null);
    fn().catch((e) => setError(e instanceof Error ? e.message : 'Something went wrong'));
  };

  const send = () => {
    const body = draft.trim();
    if (!body || thread.id.startsWith('temp-')) return;
    setDraft('');
    run(() => reply(thread.id, body));
  };

  const aiBusy = thread.ai_status === 'queued' || thread.ai_status === 'working';
  const resolved = thread.status === 'resolved';
  const mine = !!me.id && thread.author_id === me.id;
  const saving = thread.id.startsWith('temp-');

  return (
    <div className="flex flex-col">
      {/* Header */}
      <div className="flex items-center gap-0.5 px-2 pt-2 pb-1">
        <Button
          type="button" variant="ghost"
          size="xs" onClick={onSelectElement}
          disabled={!onSelectElement || !thread.layer_id}
          className="min-w-0 flex-1 justify-start disabled:opacity-100"
          title={thread.layer_id ? 'Select this element' : undefined}
        >
          <Icon name="crosshair" />
          <span className="truncate">
            {thread.layer_snapshot?.name || (thread.layer_id ? 'Element' : 'Whole page')}
            {thread.layer_snapshot?.text ? ` · “${thread.layer_snapshot.text.slice(0, 32)}”` : ''}
          </span>
        </Button>
        {agentAvailable && !resolved && (
          <HeaderButton
            label="Ask AI to fix this" disabled={aiBusy || saving}
            onClick={() => run(() => askAi([thread.id]))}
          >
            {aiBusy ? <Spinner className="size-3" /> : <Icon name="sparkles" />}
          </HeaderButton>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button" variant="ghost"
              size="icon-xs" aria-label="More"
              title="More"
            >
              <Icon name="dotsHorizontal" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className={`${MENU_Z} w-44`}>
            <DropdownMenuItem
              onSelect={async () => {
                await navigator.clipboard.writeText(aiPromptForThread(thread));
                setNote('Copied for AI');
                setTimeout(() => setNote(null), 1500);
              }}
            >
              <Icon name="copy" /> Copy for AI
            </DropdownMenuItem>
            {resolved && (
              <DropdownMenuItem onSelect={() => run(() => setStatus(thread.id, 'open'))}>
                <Icon name="refresh" /> Reopen
              </DropdownMenuItem>
            )}
            {mine && !saving && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => { onClose?.(); run(() => deleteComment(thread.id)); }}>
                  <Icon name="trash" /> Delete thread
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <HeaderButton
          label={resolved ? 'Reopen' : 'Resolve'} active={resolved}
          disabled={saving}
          onClick={() => {
            if (!resolved) onClose?.();
            run(() => setStatus(thread.id, resolved ? 'open' : 'resolved'));
          }}
        >
          <Icon name={resolved ? 'check-circle' : 'check'} />
        </HeaderButton>
        {onClose && (
          <HeaderButton label="Close" onClick={onClose}>
            <Icon name="x" />
          </HeaderButton>
        )}
      </div>

      {/* Conversation */}
      <div className="flex flex-col gap-3 px-3 py-2 max-h-[45vh] overflow-y-auto">
        {[thread, ...thread.replies].map((c) => (
          <div key={c.id} className={`flex gap-2.5 ${c.id.startsWith('temp-') ? 'opacity-60' : ''}`}>
            <Avatar name={c.author_name} ai={c.author_kind === 'ai'} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="truncate text-xs font-medium text-foreground">
                  {c.author_kind === 'ai' ? 'AI' : c.author_name.split('@')[0]}
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {c.id.startsWith('temp-') ? 'Sending…' : timeAgo(c.created_at)}
                </span>
              </div>
              <p className="mt-0.5 text-xs leading-5 text-foreground/90 whitespace-pre-wrap break-words">{c.body}</p>
            </div>
          </div>
        ))}
        <AiStatusBadge thread={thread} />
        <div ref={endRef} />
      </div>

      {/* Reply */}
      <div className="flex items-end gap-2 border-t border-border px-3 py-2.5">
        <Avatar name={me.name} />
        <Composer
          value={draft} onChange={setDraft}
          onSubmit={send} placeholder="Reply"
          className="flex-1"
        />
      </div>
      {(error || note) && (
        <p className={`px-3 pb-2 text-[11px] ${error ? 'text-destructive' : 'text-green-400'}`}>{error ?? note}</p>
      )}
    </div>
  );
}
