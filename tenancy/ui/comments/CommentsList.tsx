'use client';

/** All comments of the open page or component, with the AI controls. */

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import Icon from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { useEditorStore } from '@/stores/useEditorStore';

import { useComments } from './CommentsContext';
import ThreadView from './ThreadView';

export function AutoAiToggle() {
  const { autoAi, setAutoAi, agentAvailable } = useComments();
  if (!agentAvailable) return null;
  return (
    <label className="flex items-center gap-2 text-[11px] text-white/60 cursor-pointer select-none" title="Every new comment goes to the AI right away">
      <button
        type="button" role="switch"
        aria-checked={autoAi} onClick={() => setAutoAi(!autoAi)}
        className={`relative h-4 w-7 rounded-full transition-colors ${autoAi ? 'bg-blue-500' : 'bg-white/20'}`}
      >
        <span className={`absolute top-0.5 size-3 rounded-full bg-white transition-all ${autoAi ? 'left-3.5' : 'left-0.5'}`} />
      </button>
      AI works on new comments
    </label>
  );
}

export function AskAiAllButton({ size = 'sm' }: { size?: 'sm' | 'default' }) {
  const { openThreads, askAi, agentAvailable } = useComments();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const waiting = openThreads.filter((t) => t.ai_status !== 'queued' && t.ai_status !== 'working');
  if (!agentAvailable || waiting.length === 0) return null;
  return (
    <span className="inline-flex items-center gap-2">
      <Button
        size={size} disabled={busy}
        onClick={async () => {
          setBusy(true);
          setMessage(null);
          try {
            await askAi(waiting.map((t) => t.id));
          } catch (e) {
            setMessage(e instanceof Error ? e.message : 'Could not start');
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? <Spinner /> : <Icon name="sparkles" className="size-3.5 shrink-0" />}
        AI: fix {waiting.length === 1 ? 'this comment' : `all ${waiting.length}`}
      </Button>
      {message && <span className="text-[11px] text-red-400">{message}</span>}
    </span>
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
              {f === 'open' ? `Open${openThreads.length ? ` (${openThreads.length})` : ''}` : 'Resolved'}
            </button>
          ))}
          <button
            type="button" onClick={() => setListOpen(false)}
            className="ml-1 text-white/40 hover:text-white" aria-label="Close"
          >
            <Icon name="x" className="size-3.5" />
          </button>
        </div>
      </div>

      {(agentAvailable || openThreads.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-white/10">
          <AskAiAllButton />
          <AutoAiToggle />
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-4 py-3 flex flex-col gap-3">
        {!threads && !error && <Spinner />}
        {error && <p className="text-xs text-red-400">{error}</p>}
        {threads && shown.length === 0 && (
          <div className="flex flex-col gap-2 items-start text-xs text-white/50">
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
          <div key={thread.id} className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
            <ThreadView
              thread={thread}
              onSelectElement={thread.layer_id ? () => {
                setSelectedLayerId(thread.layer_id);
                setActiveThreadId(thread.id);
              } : undefined}
            />
          </div>
        ))}
      </div>

      {!agentAvailable && (
        <p className="px-4 pb-3 text-[11px] text-white/40">
          To let the AI fix comments by itself, add an AI provider key in Settings → AI. Or connect Claude/ChatGPT
          (Build with AI) and ask it to work through your comments.
        </p>
      )}
    </div>
  );
}
