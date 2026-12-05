/**
 * Yelly overlay for `@/lib/mcp/server`: adds the site and comment tools and their
 * instructions through upstream's own extension points (extraTools,
 * extraInstructions), so the built-in tools are untouched.
 */

import * as base from '../lib/mcp/server';
import { COMMENTS_INSTRUCTIONS, registerCommentTools } from './comments/mcp-tools';
import { CONNECTOR_INSTRUCTIONS, registerConnectorTools } from './connector/mcp-tools';

export * from '../lib/mcp/server';

export function createMcpServer(options: base.CreateMcpServerOptions = {}) {
  return base.createMcpServer({
    ...options,
    extraTools: (server) => {
      registerCommentTools(server);
      registerConnectorTools(server);
      options.extraTools?.(server);
    },
    extraInstructions: [CONNECTOR_INSTRUCTIONS, COMMENTS_INSTRUCTIONS, options.extraInstructions].filter(Boolean).join('\n\n'),
  });
}
