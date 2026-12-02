'use client';

/** The hint bar at the top of the editor while comment mode is on. */

import Icon from '@/components/ui/icon';

import { AutoAiToggle } from './CommentsList';
import SendToAgent from './SendToAgent';
import { useComments } from './CommentsContext';

export default function CommentModeBar() {
  const { commentMode, setCommentMode, openThreads, setListOpen } = useComments();
  if (!commentMode) return null;
  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[72] flex items-center gap-3 rounded-full border border-white/10 bg-neutral-900/95 backdrop-blur shadow-2xl pl-4 pr-2 py-1.5 text-xs text-white">
      <span className="text-white/80">Click anywhere on the page to comment</span>
      <button
        type="button" onClick={() => setListOpen(true)}
        className="text-white/50 hover:text-white"
      >
        {openThreads.length} open
      </button>
      <SendToAgent />
      <AutoAiToggle />
      <button
        type="button" onClick={() => setCommentMode(false)}
        className="flex items-center gap-1 rounded-full bg-white/10 hover:bg-white/20 px-2.5 py-1"
        title="Esc"
      >
        Done <Icon name="x" className="size-3" />
      </button>
    </div>
  );
}
