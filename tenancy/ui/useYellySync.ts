'use client';

/**
 * Live editor updates for changes made by AI agents (MCP clients, the
 * comment AI runner). Each server-side change sends a small note on the
 * tenant's `yelly-sync:updates` channel; this refetches what it names into
 * Ycode's own stores, so the canvas, layers and page list update without a
 * reload. Notes are batched briefly, as an agent makes many edits in a row.
 */

import { useEffect } from 'react';

import { createBrowserClient } from '@/lib/supabase-browser';
import { useColorVariablesStore } from '@/stores/useColorVariablesStore';
import { useComponentsStore } from '@/stores/useComponentsStore';
import { useFontsStore } from '@/stores/useFontsStore';
import { useGlobalsStore } from '@/stores/useGlobalsStore';
import { usePagesStore } from '@/stores/usePagesStore';

import { SYNC_CHANNEL, SYNC_EVENT, type SyncNote } from '../sync-channel';

interface Pending {
  pages: boolean;
  pageIds: Set<string>;
  components: boolean;
  componentIds: Set<string>;
  fonts: boolean;
  colors: boolean;
  globals: boolean;
}

const empty = (): Pending => ({
  pages: false, pageIds: new Set(), components: false, componentIds: new Set(), fonts: false, colors: false, globals: false,
});

/** Which parts of the editor a note asks to refresh (exported for tests). */
export function collect(pending: Pending, note: SyncNote): Pending {
  const { channel } = note;
  if (channel.startsWith('page:')) {
    if (note.page_id) pending.pageIds.add(note.page_id);
  } else if (channel === 'pages:updates') {
    pending.pages = true;
    if (note.page_id) pending.pageIds.add(note.page_id);
  } else if (channel === 'components:updates') {
    pending.components = true;
    if (note.component_id) pending.componentIds.add(note.component_id);
  } else if (channel === 'fonts:updates') {
    pending.fonts = true;
  } else if (channel === 'color-variables:updates') {
    pending.colors = true;
  } else if (channel === 'global-variables:updates') {
    pending.globals = true;
  }
  return pending;
}

async function apply(p: Pending): Promise<void> {
  const pages = usePagesStore.getState();
  const tasks: Promise<unknown>[] = [];

  if (p.pages) tasks.push(pages.loadPages(), pages.loadFolders());
  // Only drafts the editor has open; others load fresh when visited.
  for (const id of p.pageIds) if (pages.draftsByPageId[id]) tasks.push(pages.loadDraft(id));
  if (p.fonts) tasks.push(useFontsStore.getState().refreshFonts());
  if (p.colors) tasks.push(useColorVariablesStore.getState().loadColorVariables());
  if (p.globals) tasks.push(useGlobalsStore.getState().loadGlobals());

  if (p.components) {
    const components = useComponentsStore.getState();
    tasks.push(components.loadComponents().then(async () => {
      const drafts = useComponentsStore.getState().componentDrafts ?? {};
      const ids = p.componentIds.size ? [...p.componentIds] : useComponentsStore.getState().components.map((c) => c.id);
      await Promise.all(ids.filter((id) => drafts[id]).map((id) => components.loadComponentDraft(id)));
      // Instances on pages render the component's layers.
      for (const id of ids) usePagesStore.getState().updateComponentOnLayers(id);
    }));
  }

  await Promise.allSettled(tasks);
}

export function useYellySync(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let pending = empty();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cleanup: (() => void) | undefined;
    let cancelled = false;

    const flush = () => {
      timer = null;
      const batch = pending;
      pending = empty();
      apply(batch).catch((e) => console.warn('[yelly-sync]', e));
    };

    (async () => {
      const client = await createBrowserClient();
      if (!client || cancelled) return;
      const channel = client
        .channel(SYNC_CHANNEL)
        .on('broadcast', { event: SYNC_EVENT }, ({ payload }) => {
          pending = collect(pending, payload as SyncNote);
          if (!timer) timer = setTimeout(flush, 300);
        })
        .subscribe();
      cleanup = () => {
        client.removeChannel(channel);
      };
    })();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      cleanup?.();
    };
  }, [enabled]);
}
