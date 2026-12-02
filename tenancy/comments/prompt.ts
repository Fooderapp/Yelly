/** Turning comment threads into instructions for an AI agent. */

import type { Layer } from '@/types';

import type { CommentThread } from './types';

/** A short plain-text excerpt of what a layer says, for the comment's snapshot. */
export function layerText(layer: Layer, max = 160): string | undefined {
  const found: string[] = [];
  // Only strings under these keys are words; others are types, ids and styles.
  const TEXT_KEYS = new Set(['text', 'content', 'value', 'label', 'placeholder']);
  const walk = (value: unknown, key: string, depth: number) => {
    if (found.join(' ').length > max || depth > 10 || value == null) return;
    if (typeof value === 'string') {
      if (!TEXT_KEYS.has(key)) return;
      const clean = value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      // Skip identifiers such as "dynamic_rich_text" and links.
      if (!clean || /^[a-z0-9_.-]+$/.test(clean) || /^(https?:|mailto:|tel:|#|\/)/.test(clean)) return;
      found.push(clean);
      return;
    }
    if (Array.isArray(value)) value.forEach((v) => walk(v, key, depth + 1));
    else if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(v, k, depth + 1);
    }
  };
  walk((layer as { variables?: unknown }).variables, '', 0);
  const text = found.join(' ').trim();
  return text ? text.slice(0, max) : undefined;
}

/**
 * The message copied for Claude/ChatGPT/Cursor (which have the comment tools
 * over MCP), or sent to the built-in agent ("Fix with AI"), which does not:
 * the person resolves the thread once they are happy.
 */
export function aiPromptForThread(thread: CommentThread, { commentTools = true } = {}): string {
  const where = thread.component_id
    ? `component ${thread.component_id}`
    : `page ${thread.page_id}`;
  const element = thread.layer_id
    ? `the element ${thread.layer_id}${thread.layer_snapshot?.name ? ` (${thread.layer_snapshot.name}` + (thread.layer_snapshot.text ? `: “${thread.layer_snapshot.text}”` : '') + ')' : ''}`
    : 'the whole page';
  const conversation = [thread, ...thread.replies]
    .map((c) => `${c.author_kind === 'ai' ? 'AI' : c.author_name}: ${c.body}`)
    .join('\n');
  return [
    `Work on this comment (id ${thread.id}) on ${element} of ${where}.`,
    '',
    conversation,
    '',
    commentTools
      ? 'Make the change. Then reply to the comment with what you did and resolve it '
        + '(reply_to_comment, resolve_comment). If something is unclear, ask in a reply instead.'
      : 'Make the change, then tell me briefly what you did.',
  ].join('\n');
}
