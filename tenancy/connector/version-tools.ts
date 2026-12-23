/**
 * MCP tools for the published versions of the current site, on the same code
 * as Settings → Hosting: list_versions and restore_version. The same people
 * may restore as may change domains; a one-site connection can only list.
 * Deleting a site is deliberately not offered to an AI.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { listVersions, restoreVersion, type SiteVersion } from '../hosting/versions';
import { PlatformError } from '../platform';
import { getHosting } from '../site-status';
import { siteContext, type SiteContext } from './domain-tools';

export interface VersionToolDeps {
  context(): Promise<SiteContext>;
  list(tenantId: string): Promise<SiteVersion[]>;
  restore(tenantId: string, id: string): Promise<SiteVersion[]>;
}

async function store() {
  const hosting = await getHosting();
  if (!hosting) throw new PlatformError('Hosting is not set up on this server yet', 503);
  return hosting.store;
}

const defaultDeps: VersionToolDeps = {
  context: siteContext,
  list: async (tenantId) => listVersions(await store(), tenantId),
  restore: async (tenantId, id) => restoreVersion(await store(), tenantId, id),
};

const failure = (error: unknown) => {
  if (!(error instanceof PlatformError)) console.error('[yelly versions mcp]', error);
  const text = error instanceof PlatformError ? error.message : 'Something went wrong. Please try again.';
  return { content: [{ type: 'text' as const, text: `Error: ${text}` }], isError: true };
};

function result(site: string, versions: SiteVersion[], note?: string) {
  const lines = versions.map((v) => `${v.id}: published ${v.published_at}${v.current ? ' (live now)' : ''}`);
  const text = [note, `Published versions of "${site}" (times in UTC):`, ...(lines.length ? lines : ['none saved yet'])].filter(Boolean).join('\n');
  return { content: [{ type: 'text' as const, text }], structuredContent: { site, versions } };
}

export function registerVersionTools(server: McpServer, deps: VersionToolDeps = defaultDeps): void {
  server.registerTool(
    'list_versions',
    {
      title: 'List published versions',
      description: 'The last publishes of the current site, newest first, and which one is live. Use an id with restore_version.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const { tenantId, siteName } = await deps.context();
        return result(siteName, await deps.list(tenantId));
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'restore_version',
    {
      title: 'Restore published version',
      description: 'Put an earlier published version of the current site live again. Visitors see it at once, so call it only when '
        + 'the person asked for that version. The editor keeps its content: the next publish replaces the restored version. '
        + 'Reversible by restoring another version. Owners and admins only.',
      inputSchema: { version_id: z.string().max(40).describe('Version id from list_versions') },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ version_id }) => {
      try {
        const { tenantId, siteName, access } = await deps.context();
        if (access === 'one-site') {
          throw new PlatformError('This connection is for one site and can only list versions. Use the account connector '
            + '(Build with AI in the editor) or Settings → Hosting in the editor.', 403);
        }
        if (access !== 'manage') throw new PlatformError('Only owners and admins can restore a version', 403);
        return result(siteName, await deps.restore(tenantId, version_id),
          'Restored: visitors see this version now. The editor still has the newer content, and the next publish puts that live.');
      } catch (error) {
        return failure(error);
      }
    },
  );
}
