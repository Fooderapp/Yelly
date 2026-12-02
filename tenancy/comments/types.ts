/** A comment on an element (layer) of a page or component, or a reply to one. */
export interface YellyComment {
  id: string;
  parent_id: string | null;
  page_id: string | null;
  component_id: string | null;
  layer_id: string | null;
  /** What the element looked like when the comment was written. */
  layer_snapshot: LayerSnapshot;
  body: string;
  author_kind: 'user' | 'ai';
  author_id: string | null;
  author_name: string;
  status: 'open' | 'resolved';
  resolved_at: string | null;
  resolved_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface LayerSnapshot {
  name?: string;
  type?: string;
  text?: string;
}

/** A top-level comment with its replies, oldest first. */
export interface CommentThread extends YellyComment {
  replies: YellyComment[];
}

/** Realtime channel for comment changes (namespaced per tenant by the clients). */
export const COMMENTS_CHANNEL = 'yelly-comments:updates';
export const COMMENTS_EVENT = 'comments_changed';
