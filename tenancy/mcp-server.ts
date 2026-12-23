/**
 * Yelly overlay for `@/lib/mcp/server`: adds the site and comment tools and their
 * instructions through upstream's own extension points (extraTools,
 * extraInstructions), so the built-in tools are untouched.
 */

import * as base from '../lib/mcp/server';
import { COMMENTS_INSTRUCTIONS, registerCommentTools } from './comments/mcp-tools';
import { DOMAIN_INSTRUCTIONS, registerDomainTools } from './connector/domain-tools';
import { CONNECTOR_INSTRUCTIONS, registerConnectorTools } from './connector/mcp-tools';
import { registerVersionTools } from './connector/version-tools';

export * from '../lib/mcp/server';

export function createMcpServer(options: base.CreateMcpServerOptions = {}) {
  const server = base.createMcpServer({
    ...options,
    extraTools: (server) => {
      registerCommentTools(server);
      registerConnectorTools(server);
      registerDomainTools(server);
      registerVersionTools(server);
      options.extraTools?.(server);
    },
    extraInstructions: [COMMENTS_INSTRUCTIONS, options.extraInstructions].filter(Boolean).join('\n\n'),
  });
  // Clients cut long instructions short, and upstream's design guide is long:
  // the site card rules go first so they are always read.
  const inner = (server as unknown as { server?: { _instructions?: string } }).server;
  if (inner) inner._instructions = `${CONNECTOR_INSTRUCTIONS.trim()}\n\n${DOMAIN_INSTRUCTIONS.trim()}\n\n${inner._instructions ?? ''}`;
  return server;
}
