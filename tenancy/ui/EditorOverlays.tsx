'use client';

/**
 * Yelly's additions to the editor, mounted with one line in
 * app/(builder)/ycode/layout.tsx:
 *  - comments: Figma-style pins on the canvas (C)
 *  - the AI toolbar, centred at the bottom: comments, "Chat in Claude" (opens
 *    a chat on this site with its MCP App card), connector setup
 *  - live sync of AI agents' edits (useYellySync)
 * One panel is open at a time, above the toolbar.
 */

import { usePathname } from 'next/navigation';

import { useAuthStore } from '@/stores/useAuthStore';

import AiToolbar from './AiToolbar';
import CanvasCommentLayer from './comments/CanvasCommentLayer';
import { CommentsProvider } from './comments/CommentsContext';
import { useYellySync } from './useYellySync';

const EDITOR_PATHS = ['/ycode/pages/', '/ycode/layers/', '/ycode/components/'];
// Builder pages where the toolbar would be in the way.
const HIDDEN_ON = ['/ycode/settings', '/ycode/integrations', '/ycode/welcome', '/ycode/accept-invite', '/ycode/oauth', '/ycode/preview', '/ycode/devtools'];

function Overlays({ inEditor, showToolbar }: { inEditor: boolean; showToolbar: boolean }) {
  return (
    <>
      {inEditor && <CanvasCommentLayer />}
      {showToolbar && <AiToolbar inEditor={inEditor} />}
    </>
  );
}

export default function EditorOverlays() {
  const pathname = usePathname() ?? '';
  const signedIn = useAuthStore((state) => !!state.user?.app_metadata?.tenant_id);
  const inEditor = signedIn && (pathname === '/ycode' || EDITOR_PATHS.some((p) => pathname.startsWith(p)));
  // AI agents' edits (MCP, comment AI) show up live.
  useYellySync(inEditor);

  const showToolbar = signedIn && pathname.startsWith('/ycode') && !HIDDEN_ON.some((p) => pathname.startsWith(p));

  return (
    <CommentsProvider enabled={inEditor}>
      <Overlays inEditor={inEditor} showToolbar={showToolbar} />
    </CommentsProvider>
  );
}
