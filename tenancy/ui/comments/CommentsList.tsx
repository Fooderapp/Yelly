'use client';

/** All comments of the open page or component, with the AI controls. */

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import Icon from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { useEditorStore } from '@/stores/useEditorStore';

import type { CommentThread } from '../../comments/types';
import { useComments } from './CommentsContext';
import { Avatar, SURFACE } from './parts';
import SendToAgent from './SendToAgent';
import { AiStatusBadge, timeAgo } from './ThreadView';

export function AutoAiToggle() {
  const { autoAi, setAutoAi, agentAvailable } = useComments();
  if (!agentAvailable) return null;
  return (
    <label className="flex items-center gap-2 text-[11px] text-muted-foreground cursor-pointer select-none whitespace-nowrap" title="Every new comment goes to the AI right away">
      <Switch
        size="sm" checked={autoAi}
        onCheckedChange={(on) => setAutoAi(on)}
      />
      AI works on new comments
    </label>
  );
}

/** One row, as in Figma's comment sidebar: click opens the thread on the canvas. */
function ThreadPreview({ thread, onOpen }: { thread: CommentThread; onOpen: () => void }) {
  const { setStatus } = useComments();
  const resolved = thread.status === 'resolved';
  return (
    <div
      role="button" tabIndex={0}
      onClick={onOpen} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(); }}
      className="group relative flex gap-2.5 rounded-lg px-2.5 py-2.5 cursor-pointer hover:bg-secondary/60 transition-colors"
    >
      <Avatar name={thread.author_name} ai={thread.author_kind === 'ai'} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2 pr-7">
          <span className="truncate text-xs font-medium text-foreground">{thread.author_name.split('@')[0]}</span>
          <span className="shrink-0 text-[11px] text-muted-foreground">{timeAgo(thread.created_at)}</span>
        </div>
        <p className="mt-0.5 text-xs leading-[18px] text-foreground/90 line-clamp-2 break-words">{thread.body}</p>
        <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
          <span className="truncate">{thread.layer_snapshot?.name || (thread.layer_id ? 'Element' : 'Whole page')}</span>
          {thread.replies.length > 0 && <span className="shrink-0">· {thread.replies.length} {thread.replies.length === 1 ? 'reply' : 'replies'}</span>}
          <AiStatusBadge thread={thread} />
        </div>
      </div>
      <Button
        type="button" size="icon-xs"
        variant="ghost" title={resolved ? 'Reopen' : 'Resolve'}
        aria-label={resolved ? 'Reopen' : 'Resolve'}
        className={`absolute right-1.5 top-1.5 ${resolved ? 'text-green-400' : 'opacity-0 group-hover:opacity-100'}`}
        onClick={(e) => {
          e.stopPropagation();
          setStatus(thread.id, resolved ? 'open' : 'resolved').catch(() => {});
        }}
      >
        <Icon name={resolved ? 'check-circle' : 'check'} />
      </Button>
    </div>
  );
}

export default function CommentsList() {
  const { threads, openThreads, error, setListOpen, setActiveThreadId, setCommentMode, agentAvailable } = useComments();
  const setSelectedLayerId = useEditorStore((s) => s.setSelectedLayerId);
  const [filter, setFilter] = useState<'open' | 'resolved'>('open');

  const shown = (threads ?? []).filter((t) => t.status === filter);

  return (
    <div
      role="dialog" aria-label="Comments"
      className={`absolute bottom-[calc(100%+8px)] left-1/2 -translate-x-1/2 w-[380px] max-h-[70vh] flex flex-col rounded-xl ${SURFACE}`}
    >
      <div className="flex items-center justify-between gap-2 pl-4 pr-2 py-2 border-b border-border">
        <h2 className="text-xs font-medium text-foreground">Comments</h2>
        <div className="flex items-center gap-0.5">
          {(['open', 'resolved'] as const).map((f) => (
            <Button
              key={f} type="button"
              size="xs" variant={filter === f ? 'secondary' : 'ghost'}
              onClick={() => setFilter(f)}
            >
              {f === 'open' ? `Open${openThreads.length ? ` (${openThreads.length})` : ''}` : 'Resolved'}
            </Button>
          ))}
          <Button
            type="button" size="icon-xs"
            variant="ghost" onClick={() => setListOpen(false)}
            aria-label="Close"
          >
            <Icon name="x" />
          </Button>
        </div>
      </div>

      {(agentAvailable || openThreads.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-border">
          <SendToAgent />
          <AutoAiToggle />
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-2 py-2 flex flex-col gap-0.5">
        {!threads && !error && <Spinner />}
        {error && <p className="text-xs text-destructive">{error}</p>}
        {threads && shown.length === 0 && (
          <div className="flex flex-col gap-2 items-start px-2 py-1 text-xs text-muted-foreground">
            {filter === 'open' ? (
              <>
                <p>No open comments on this page.</p>
                <Button
                  size="sm" variant="secondary"
                  onClick={() => {
                    setListOpen(false);
                    setCommentMode(true);
                  }}
                >
                  Add a comment (C)
                </Button>
              </>
            ) : <p>No resolved comments yet.</p>}
          </div>
        )}
        {shown.map((thread) => (
          <ThreadPreview
            key={thread.id} thread={thread}
            onOpen={() => {
              if (thread.layer_id) setSelectedLayerId(thread.layer_id);
              setCommentMode(true);
              setActiveThreadId(thread.id);
            }}
          />
        ))}
      </div>

      {!agentAvailable && (
        <p className="px-4 pb-3 text-[11px] text-muted-foreground">
          To let the AI fix comments by itself, add an AI provider key in Settings → AI. Or connect Claude/ChatGPT
          (Build with AI) and ask it to work through your comments.
        </p>
      )}
    </div>
  );
}
