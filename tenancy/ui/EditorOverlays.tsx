'use client';

/**
 * Yelly's additions to the editor, mounted with one line in
 * app/(builder)/ycode/layout.tsx:
 *  - comments: Figma-style pins on the canvas (C), a list, the AI controls
 *  - the "Build with AI" launcher
 * The buttons sit side by side in the bottom-right corner; one panel is open
 * at a time, above its button.
 */

import { MessageSquare } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useState } from 'react';

import { useAuthStore } from '@/stores/useAuthStore';

import AgentLauncher from './AgentLauncher';
import CanvasCommentLayer from './comments/CanvasCommentLayer';
import CommentModeBar from './comments/CommentModeBar';
import CommentsList from './comments/CommentsList';
import { CommentsProvider, useComments } from './comments/CommentsContext';

const EDITOR_PATHS = ['/ycode/pages/', '/ycode/layers/', '/ycode/components/'];

function CommentsButton({ onOpenList }: { onOpenList: () => void }) {
  const { commentMode, setCommentMode, openThreads, listOpen } = useComments();
  const working = openThreads.some((t) => t.ai_status === 'queued' || t.ai_status === 'working');
  return (
    <div className="relative flex items-center">
      {listOpen && <CommentsList />}
      <div className="flex items-center rounded-full bg-neutral-800 border border-white/10 shadow-lg overflow-hidden h-10">
        <button
          type="button"
          onClick={() => setCommentMode(!commentMode)}
          className={`flex items-center gap-2 whitespace-nowrap pl-3 pr-3 h-full text-sm text-white ${commentMode ? 'bg-blue-500' : 'hover:bg-neutral-700'}`}
          title="Comment on the page (C)"
        >
          <MessageSquare className="size-4" />
          Comment
        </button>
        <button
          type="button" onClick={onOpenList}
          className="relative flex items-center gap-1 h-full pl-2 pr-3 border-l border-white/10 text-sm text-white/70 hover:text-white hover:bg-neutral-700"
          title="All comments"
        >
          {openThreads.length}
          {working && <span className="absolute top-2 right-1.5 size-1.5 rounded-full bg-blue-400 animate-pulse" />}
        </button>
      </div>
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

  return (
    <CommentsProvider enabled={inEditor}>
      <Overlays inEditor={inEditor} />
    </CommentsProvider>
  );
}
