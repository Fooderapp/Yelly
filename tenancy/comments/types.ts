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
  /** Where the pin sits on the element, as fractions of its width and height. */
  anchor: CommentAnchor;
  /** State of an AI run working on this thread (top-level comments only). */
  ai_status: 'queued' | 'working' | 'done' | 'failed' | null;
  ai_error: string | null;
  resolved_at: string | null;
  resolved_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CommentAnchor {
  x?: number;
  y?: number;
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

/** Tenant setting: run the AI on every new comment. */
export const AUTO_AI_SETTING = 'yelly_comments_auto_ai';
