'use client';

/**
 * Yelly's additions to the editor, mounted with one line in
 * app/(builder)/ycode/layout.tsx: the comments panel and the
 * "Build with AI" launcher. Their buttons sit side by side in the
 * bottom-right corner; one panel is open at a time, above the buttons.
 */

import { usePathname } from 'next/navigation';
import { useState } from 'react';

import { useAuthStore } from '@/stores/useAuthStore';

import AgentLauncher from './AgentLauncher';
import CommentsPanel from './CommentsPanel';

const EDITOR_PATHS = ['/ycode/pages/', '/ycode/layers/', '/ycode/components/'];

type Panel = 'comments' | 'ai' | null;

export default function EditorOverlays() {
  const pathname = usePathname() ?? '';
  const signedIn = useAuthStore((state) => !!state.user?.app_metadata?.tenant_id);
  const [panel, setPanel] = useState<Panel>(null);

  const inEditor = signedIn && (pathname === '/ycode' || EDITOR_PATHS.some((p) => pathname.startsWith(p)));
  const toggle = (which: Exclude<Panel, null>) => (open: boolean) => setPanel(open ? which : null);

  return (
    <div className="fixed bottom-4 right-4 z-[60] flex items-end gap-2">
      {/* Each panel opens above its own button; the buttons never move. */}
      {inEditor && (
        <div className="relative">
          <CommentsPanel open={panel === 'comments'} onOpenChange={toggle('comments')} />
        </div>
      )}
      <div className="relative">
        <AgentLauncher open={panel === 'ai'} onOpenChange={toggle('ai')} />
      </div>
    </div>
  );
}
