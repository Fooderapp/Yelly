'use client';

/**
 * Yelly's additions to the editor, mounted with one line in
 * app/(builder)/ycode/layout.tsx:
 *  - comments: Figma-style pins on the canvas (C), a list, the AI controls
 *  - the "Build with AI" launcher
 *  - live sync of AI agents' edits (useYellySync)
 * The buttons sit side by side in the bottom-right corner; one panel is open
 * at a time, above its button.
 */

import { usePathname } from 'next/navigation';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { useAuthStore } from '@/stores/useAuthStore';

import AgentLauncher from './AgentLauncher';
import CanvasCommentLayer from './comments/CanvasCommentLayer';
import CommentModeBar from './comments/CommentModeBar';
import CommentsList from './comments/CommentsList';
import { CommentsProvider, useComments } from './comments/CommentsContext';
import { useYellySync } from './useYellySync';

/** The comment bubble (the same shape as the pins and the cursor). */
function CommentIcon() {
  return (
    <svg
      viewBox="0 0 16 16" className="size-4"
      fill="none" aria-hidden
    >
      <path
        d="M2 14V7.5A5.5 5.5 0 0 1 7.5 2h1A5.5 5.5 0 0 1 14 7.5v1A5.5 5.5 0 0 1 8.5 14z" stroke="currentColor"
        strokeWidth="1.4" strokeLinejoin="round"
      />
    </svg>
  );
}

const EDITOR_PATHS = ['/ycode/pages/', '/ycode/layers/', '/ycode/components/'];

function CommentsButton({ onOpenList }: { onOpenList: () => void }) {
  const { commentMode, setCommentMode, openThreads, listOpen } = useComments();
  const working = openThreads.some((t) => t.ai_status === 'queued' || t.ai_status === 'working');
  return (
    <div className="relative flex items-center">
      {listOpen && <CommentsList />}
      <ButtonGroup className="rounded-xl bg-popover shadow-lg border border-border">
        <Button
          type="button" size="default"
          variant={commentMode ? 'default' : 'ghost'}
          onClick={() => setCommentMode(!commentMode)}
          title="Comment on the page (C)"
          className={commentMode ? '' : 'text-foreground'}
        >
          <CommentIcon />
          Comment
        </Button>
        <Button
          type="button" size="default"
          variant="ghost" onClick={onOpenList}
          title="All comments" className="relative px-3! border-l border-border"
        >
          {openThreads.length}
          {working && <span className="absolute top-2 right-1.5 size-1.5 rounded-full bg-purple-400 animate-pulse" />}
        </Button>
      </ButtonGroup>
    </div>
  );
}

function Overlays({ inEditor }: { inEditor: boolean }) {
  const { listOpen, setListOpen } = useComments();
  const [aiOpen, setAiOpen] = useState(false);

  return (
    <>
      {inEditor && <CanvasCommentLayer />}
      {inEditor && <CommentModeBar />}
      <div className="fixed bottom-4 right-4 z-[60] flex items-end gap-2">
        {inEditor && (
          <CommentsButton
            onOpenList={() => {
              setAiOpen(false);
              setListOpen(!listOpen);
            }}
          />
        )}
        <div className="relative">
          <AgentLauncher
            open={aiOpen}
            onOpenChange={(open) => {
              setAiOpen(open);
              if (open) setListOpen(false);
            }}
          />
        </div>
      </div>
    </>
  );
}

export default function EditorOverlays() {
  const pathname = usePathname() ?? '';
  const signedIn = useAuthStore((state) => !!state.user?.app_metadata?.tenant_id);
  const inEditor = signedIn && (pathname === '/ycode' || EDITOR_PATHS.some((p) => pathname.startsWith(p)));
  // AI agents' edits (MCP, comment AI) show up live.
  useYellySync(inEditor);

  return (
    <CommentsProvider enabled={inEditor}>
      <Overlays inEditor={inEditor} />
    </CommentsProvider>
  );
}
