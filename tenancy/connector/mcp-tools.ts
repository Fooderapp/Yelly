/**
 * Yelly's MCP tools for working across sites and seeing the result:
 *
 *   list_sites   the sites this connection can work on (site picker view)
 *   select_site  switch an account-wide connector to another site
 *   show_site    the current site: live preview, pages, unpublished changes,
 *                Publish and Open in editor (site card view)
 *
 * and upstream's `publish`, wrapped so publishing from an AI also puts the
 * site live on Yelly hosting (the builder's Publish button does that through
 * the site-published webhook, which upstream's MCP tool doesn't call).
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { headers } from 'next/headers';
import { z } from 'zod';

import { getUnpublishedComponentsCount } from '@/lib/repositories/componentRepository';
import { getUnpublishedLayerStylesCount } from '@/lib/repositories/layerStyleRepository';
import { getUnpublishedPageChanges } from '@/lib/repositories/pageRepository';
import { getSettingByKey } from '@/lib/repositories/settingsRepository';

import { getSupabaseConfig } from '@/lib/supabase-server';

import { createComment, listThreads } from '../comments/repository';
import { getHostingConfig } from '../hosting/r2';
import { listSites } from '../sites';
import { getPlatformSupabaseAdmin, getTenantIdFromHeaders, getTenantSupabaseAdmin } from '../supabase-server';
import { ACCOUNT_TOKEN_HEADER, selectSite } from './account-tokens';
import { APP_MIME_TYPE, SITE_VIEW_HTML, SITE_VIEW_URI, SITES_VIEW_HTML, SITES_VIEW_URI } from './app-views';
import { createPreviewToken, PREVIEW_PREFIX, previewSecret } from './preview-link';

export const CONNECTOR_INSTRUCTIONS = `
## Sites (Yelly)

This connection works on one site at a time. Call list_sites to see which
sites you can work on and which is selected; with an account connector,
select_site switches (always confirm the site with the user before editing
if they named a client). After visible changes, call show_site so the user
sees the site with its unpublished changes and can publish or open the
editor. publish puts the site live on its address.`;

const failure = (error: unknown) => ({
  content: [{ type: 'text' as const, text: `Error: ${error instanceof Error ? error.message : String(error)}` }],
  isError: true,
});

async function requestContext() {
  const h = await headers();
  const host = h.get('host') ?? '';
  const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
  return {
    tenantId: await getTenantIdFromHeaders(),
    accountTokenId: h.get(ACCOUNT_TOKEN_HEADER),
    baseUrl: `${proto}://${host}`,
  };
}

/** Where a site is live: its main domain, else its free address. */
export function siteUrl(tenant: { slug: string; settings?: { site_url?: string } | null }, sitesDomain?: string | null): string | null {
  if (tenant.settings?.site_url) return tenant.settings.site_url.replace(/\/+$/, '');
  return sitesDomain ? `https://${tenant.slug}.${sitesDomain}` : null;
}

async function tenantRow(tenantId: string) {
  const client = await getPlatformSupabaseAdmin();
  const { data } = client
    ? await client.from('tenants').select('id, slug, name, settings').eq('id', tenantId).maybeSingle()
    : { data: null };
  return data as { id: string; slug: string; name: string; settings: { site_url?: string } | null } | null;
}

async function userOfToken(tokenId: string): Promise<string | null> {
  const client = await getPlatformSupabaseAdmin();
  const { data } = client
    ? await client.from('yelly_account_tokens').select('user_id').eq('id', tokenId).is('revoked_at', null).maybeSingle()
    : { data: null };
  return (data?.user_id as string | undefined) ?? null;
}

async function previewUrl(tenantId: string, baseUrl: string): Promise<string | null> {
  const config = await getSupabaseConfig().catch(() => null);
  const secret = previewSecret(process.env, config?.serviceRoleKey ?? null);
  return secret ? `${baseUrl}${PREVIEW_PREFIX}${createPreviewToken(tenantId, secret)}` : null;
}

/** Root-level pages of the current site with their paths, for the preview. */
async function sitePages(tenantId: string): Promise<Array<{ id: string; name: string; path: string }>> {
  const client = await getTenantSupabaseAdmin(tenantId);
  if (!client) return [];
  const { data } = await client.from('pages')
    .select('id, name, slug, is_index, page_folder_id, error_page, is_dynamic, order')
    .eq('is_published', false).is('deleted_at', null).is('error_page', null).eq('is_dynamic', false)
    .is('page_folder_id', null).order('order');
  return (data ?? [])
    .map((p) => ({ id: p.id as string, name: p.name as string, path: p.is_index ? '/' : `/${p.slug}` }))
    .sort((a, b) => (a.path === '/' ? -1 : b.path === '/' ? 1 : 0))
    .slice(0, 12);
}

export function registerConnectorTools(server: McpServer): void {
  const sitesDomain = getHostingConfig()?.sitesDomain ?? null;

  // ------------------------------------------------------------- views

  server.registerResource('Yelly site picker', SITES_VIEW_URI, { mimeType: APP_MIME_TYPE }, async () => ({
    contents: [{ uri: SITES_VIEW_URI, mimeType: APP_MIME_TYPE, text: SITES_VIEW_HTML, _meta: { ui: { prefersBorder: false } } }],
  }));

  server.registerResource('Yelly site card', SITE_VIEW_URI, { mimeType: APP_MIME_TYPE }, async () => {
    // The card frames the draft preview (builder) or the live site (sites domain, own domain).
    const { tenantId, baseUrl } = await requestContext();
    const tenant = tenantId ? await tenantRow(tenantId) : null;
    const frameDomains = [baseUrl, sitesDomain ? `https://*.${sitesDomain}` : null, tenant?.settings?.site_url ?? null]
      .filter((d): d is string => !!d)
      .map((d) => d.replace(/\/+$/, ''));
    return {
      contents: [{
        uri: SITE_VIEW_URI, mimeType: APP_MIME_TYPE, text: SITE_VIEW_HTML,
        _meta: { ui: { csp: { frameDomains }, prefersBorder: false } },
      }],
    };
  });

  // ------------------------------------------------------------- tools

  server.registerTool(
    'list_sites',
    {
      title: 'List sites',
      description: 'The sites (websites) this connection can work on, and which one is selected. '
        + 'With an account connector, switch with select_site. Shows a site picker where supported.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: SITES_VIEW_URI } },
    },
    async () => {
      try {
        const { tenantId, accountTokenId } = await requestContext();
        const userId = accountTokenId ? await userOfToken(accountTokenId) : null;
        let sites: Array<{ id: string; name: string; url: string | null; selected: boolean; role?: string }>;
        let agency: string | null = null;
        if (userId) {
          const overview = await listSites(userId);
          agency = overview.agency?.name ?? null;
          sites = overview.sites.filter((s) => s.status === 'active').map((s) => ({
            id: s.id, name: s.name, role: s.role, selected: s.id === tenantId,
            url: siteUrl({ slug: s.slug, settings: { site_url: s.site_url ?? undefined } }, sitesDomain),
          }));
        } else {
          const tenant = tenantId ? await tenantRow(tenantId) : null;
          sites = tenant ? [{ id: tenant.id, name: tenant.name, url: siteUrl(tenant, sitesDomain), selected: true }] : [];
        }
        const mode = userId ? 'account' : 'site';
        const selected = sites.find((s) => s.selected);
        const lines = sites.map((s) => `${s.selected ? '→' : ' '} ${s.name} (id: ${s.id})${s.url ? ` ${s.url}` : ''}`);
        return {
          content: [{
            type: 'text' as const,
            text: `${selected ? `Working on: ${selected.name}` : 'No site selected'}\n${lines.join('\n')}`
              + (mode === 'site' ? '\n\nThis connection is for one site. The account connector (Build with AI in the editor) reaches all of them.' : ''),
          }],
          structuredContent: { mode, agency, sites },
        };
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'select_site',
    {
      title: 'Select site',
      description: 'Switch this connection to another site (account connector only). '
        + 'All following tool calls work on that site. Get ids from list_sites.',
      inputSchema: { site_id: z.string().describe('Site id from list_sites') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ site_id }) => {
      try {
        const { accountTokenId } = await requestContext();
        if (!accountTokenId) {
          return failure(new Error('This connection is for one site. Add the account connector from "Build with AI" in the editor to switch sites.'));
        }
        const site = await selectSite(accountTokenId, site_id);
        return { content: [{ type: 'text' as const, text: `Now working on "${site.name}" (${site.id}).` }] };
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'show_site',
    {
      title: 'Show site',
      description: 'Show the current site: live preview, its pages, unpublished changes, and buttons to publish or '
        + 'open the editor. Use after making visible changes.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: SITE_VIEW_URI } },
    },
    async () => {
      try {
        const { tenantId, baseUrl } = await requestContext();
        if (!tenantId) return failure(new Error('No site selected'));
        const tenant = await tenantRow(tenantId);
        if (!tenant) return failure(new Error('Site not found'));
        const [publishedAt, pageChanges, components, styles, pages, threads, preview] = await Promise.all([
          getSettingByKey('published_at').catch(() => null),
          getUnpublishedPageChanges().catch(() => []),
          getUnpublishedComponentsCount().catch(() => 0),
          getUnpublishedLayerStylesCount().catch(() => 0),
          sitePages(tenantId),
          listThreads({ status: 'open' }).catch(() => []),
          previewUrl(tenantId, baseUrl),
        ]);
        const comments = threads.filter((t) => t.page_id).map((t, i) => ({
          id: t.id, n: i + 1, page_id: t.page_id, layer_id: t.layer_id, anchor: t.anchor ?? {},
          body: t.body, author: t.author_name,
          replies: t.replies.map((r) => ({ author: r.author_name, from_ai: r.author_kind === 'ai', body: r.body })),
        }));
        const unpublished = pageChanges.length + components + styles;
        const url = siteUrl(tenant, sitesDomain);
        const editorUrl = `${baseUrl}/ycode?site=${tenant.id}`;
        const published = !!publishedAt;
        return {
          content: [{
            type: 'text' as const,
            text: `${tenant.name}: ${url ?? 'no address yet'}. `
              + (published ? `${unpublished} unpublished change(s).` : 'Not published yet.')
              + ` ${comments.length} open comment(s).`
              + ` Editor: ${editorUrl}`,
          }],
          structuredContent: {
            id: tenant.id, name: tenant.name, url, editor_url: editorUrl, preview_url: preview,
            published, unpublished, pages, comments,
          },
        };
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'add_comment',
    {
      title: 'Add comment',
      description: 'Leave a comment on an element of a page (used by the site card when the person clicks an element). '
        + 'It shows in the editor and in list_comments.',
      inputSchema: {
        page_id: z.string().describe('The page the element is on'),
        layer_id: z.string().optional().describe('The element (layer id); omit for the whole page'),
        body: z.string().min(1).max(5000).describe('What should change'),
        anchor: z.object({ x: z.number().min(0).max(1).optional(), y: z.number().min(0).max(1).optional() }).optional(),
        element: z.object({ name: z.string().max(200).optional(), text: z.string().max(500).optional() }).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      // Only the site card calls this; the model works on comments with list/reply/resolve.
      _meta: { ui: { visibility: ['app'] } },
    },
    async ({ page_id, layer_id, body, anchor, element }) => {
      try {
        const { accountTokenId } = await requestContext();
        const userId = accountTokenId ? await userOfToken(accountTokenId) : null;
        let author = 'Chat';
        if (userId) {
          const client = await getPlatformSupabaseAdmin();
          const { data } = client ? await client.auth.admin.getUserById(userId) : { data: null };
          author = data?.user?.email ?? author;
        }
        const comment = await createComment({
          body,
          pageId: page_id,
          layerId: layer_id ?? null,
          anchor: anchor ?? {},
          layerSnapshot: { name: element?.name, text: element?.text },
          authorKind: 'user',
          authorId: userId,
          authorName: author,
        });
        return {
          content: [{ type: 'text' as const, text: `Comment ${comment.id} saved.` }],
          structuredContent: { id: comment.id, author },
        };
      } catch (error) {
        return failure(error);
      }
    },
  );

  wrapPublish(server);
}

type Handler = (...args: unknown[]) => Promise<{ content?: Array<{ type: string; text?: string }>; isError?: boolean }>;

/** After upstream's publish succeeds, also export the site to Yelly hosting and say where it is live. */
function wrapPublish(server: McpServer): void {
  const tools = (server as unknown as { _registeredTools?: Record<string, { handler: Handler }> })._registeredTools;
  const publish = tools?.publish;
  if (!publish || !getHostingConfig()) return;
  const original = publish.handler;
  publish.handler = async (...args: unknown[]) => {
    const result = await original(...args);
    if (result?.isError) return result;
    const tenantId = await getTenantIdFromHeaders();
    if (!tenantId) return result;
    try {
      const { publishTenantSite } = await import('../hosting/publish');
      const job = await publishTenantSite(tenantId);
      const tenant = await tenantRow(tenantId);
      const url = tenant ? siteUrl(tenant, getHostingConfig()?.sitesDomain) : null;
      const note = job.status === 'completed'
        ? `The site is live${url ? ` at ${url}` : ''}.`
        : `Publishing to hosting failed: ${job.error ?? 'unknown error'}`;
      return { ...result, content: [...(result.content ?? []), { type: 'text', text: note }] };
    } catch (error) {
      return { ...result, content: [...(result.content ?? []), { type: 'text', text: `Publishing to hosting failed: ${error instanceof Error ? error.message : error}` }] };
    }
  };
}
