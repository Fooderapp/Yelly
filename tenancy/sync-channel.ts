/** Shared by the server (mcp-broadcast-cache.ts) and the editor (ui/useYellySync.ts). */
export const SYNC_CHANNEL = 'yelly-sync:updates';
export const SYNC_EVENT = 'changed';

export interface SyncNote {
  channel: string;
  event: string;
  page_id?: string;
  component_id?: string;
  at: number;
}
