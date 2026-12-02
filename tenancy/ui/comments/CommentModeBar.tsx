'use client';

/** The bar at the bottom of the editor while comment mode is on. */

import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';

import { AutoAiToggle } from './CommentsList';
import { useComments } from './CommentsContext';
import { SURFACE } from './parts';
import SendToAgent from './SendToAgent';

export default function CommentModeBar() {
  const { commentMode, setCommentMode, openThreads, setListOpen } = useComments();
  if (!commentMode) return null;
  return (
    <div className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-[72] flex items-center gap-3 rounded-xl ${SURFACE} pl-3 pr-1.5 py-1.5 text-xs`}>
      <span className="text-muted-foreground whitespace-nowrap">Click anywhere to comment</span>
      <Button
        type="button" variant="ghost"
        size="xs" onClick={() => setListOpen(true)}
      >
        {openThreads.length} open
      </Button>
      <SendToAgent />
      <AutoAiToggle />
      <Button
        type="button" variant="secondary"
        size="sm" onClick={() => setCommentMode(false)}
        title="Leave comment mode"
      >
        Done <Kbd className="h-4 min-w-4 text-[10px]">Esc</Kbd>
      </Button>
    </div>
  );
}
