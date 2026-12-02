/**
 * Yelly overlay for `@/lib/mcp/server`: adds the comment tools and their
 * instructions through upstream's own extension points (extraTools,
 * extraInstructions), so the built-in tools are untouched.
 */

import * as base from '../lib/mcp/server';
import { COMMENTS_INSTRUCTIONS, registerCommentTools } from './comments/mcp-tools';

export * from '../lib/mcp/server';

export function createMcpServer(options: base.CreateMcpServerOptions = {}) {
  return base.createMcpServer({
    ...options,
    extraTools: (server) => {
      registerCommentTools(server);
      options.extraTools?.(server);
    },
    extraInstructions: [COMMENTS_INSTRUCTIONS, options.extraInstructions].filter(Boolean).join('\n\n'),
  });
}
