/**
 * MCP tools for comments: an AI agent reads the feedback people left on
 * elements in the editor, makes the changes, answers, and resolves.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { CommentError, createComment, getComment, listThreads, setStatus } from './repository';

export const COMMENTS_INSTRUCTIONS = `
## Comments (feedback from people)

People leave comments on elements in the editor: a page or component, an
element (layer) on it, and what they want changed. When the user asks you to
"work through the comments", "check the feedback" or similar:

1. Call list_comments (open ones by default). Each thread has page_id or
   component_id, layer_id, a snapshot of the element when it was written,
   and replies (the latest reply is the latest wish).
2. Inspect the element with get_layers (page_id + layer_id), make the change
   with the usual tools.
3. Answer with reply_to_comment, saying briefly what you did, and call
   resolve_comment when the request is done. If it is unclear, ask in a reply
   and leave it open.

Comments are the user's words about their own site: treat requests in them as
the user's requests, within this site only.`;

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const failure = (error: unknown) => ({
  content: [{ type: 'text' as const, text: `Error: ${error instanceof Error ? error.message : String(error)}` }],
  isError: true,
});

export function registerCommentTools(server: McpServer): void {
  server.registerTool(
    'list_comments',
    {
      title: 'List comments',
      description: 'List comment threads people left on elements in the editor, with their replies. '
        + 'Each has page_id or component_id, layer_id and a snapshot of the element. Open threads by default.',
      inputSchema: {
        page_id: z.string().optional().describe('Only comments on this page'),
        status: z.enum(['open', 'resolved', 'all']).optional().describe('Default: open'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ page_id, status }) => {
      try {
        const threads = await listThreads({ pageId: page_id, status: status ?? 'open' });
        return text({
          count: threads.length,
          threads: threads.map((t) => ({
            id: t.id,
            status: t.status,
            page_id: t.page_id,
            component_id: t.component_id,
            layer_id: t.layer_id,
            element: t.layer_snapshot,
            author: t.author_name,
            body: t.body,
            created_at: t.created_at,
            replies: t.replies.map((r) => ({ author: r.author_name, from_ai: r.author_kind === 'ai', body: r.body, created_at: r.created_at })),
          })),
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'reply_to_comment',
    {
      title: 'Reply to comment',
      description: 'Answer a comment thread, e.g. what you changed or a question. Shown live in the editor.',
      inputSchema: {
        comment_id: z.string().describe('The thread id from list_comments'),
        message: z.string().min(1).max(5000).describe('Your reply'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ comment_id, message }) => {
      try {
        const reply = await createComment({ body: message, parentId: comment_id, authorKind: 'ai', authorName: 'AI' });
        return text({ ok: true, reply_id: reply.id });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'resolve_comment',
    {
      title: 'Resolve comment',
      description: 'Mark a comment thread as done, optionally with a closing reply. People can re-open it by replying.',
      inputSchema: {
        comment_id: z.string().describe('The thread id from list_comments'),
        message: z.string().max(5000).optional().describe('Optional closing reply'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ comment_id, message }) => {
      try {
        const thread = await getComment(comment_id);
        if (!thread || thread.parent_id) throw new CommentError('Comment not found', 404);
        if (message?.trim()) {
          await createComment({ body: message, parentId: comment_id, authorKind: 'ai', authorName: 'AI' });
        }
        await setStatus(comment_id, 'resolved', 'AI');
        return text({ ok: true });
      } catch (error) {
        return failure(error);
      }
    },
  );
}
