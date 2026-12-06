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
import { getFilesConfig } from '../storage/r2-files';
import { getHostingConfig } from '../hosting/r2';
import { listSites } from '../sites';
import { getPlatformSupabaseAdmin, getTenantIdFromHeaders, getTenantSupabaseAdmin, runWithTenantId } from '../supabase-server';
import { ACCOUNT_TOKEN_HEADER, selectSite } from './account-tokens';
import { APP_MIME_TYPE, SITE_VIEW_HTML, SITE_VIEW_URI, SITES_VIEW_HTML, SITES_VIEW_URI } from './app-views';
import { createPreviewToken, PREVIEW_PREFIX, previewSecret } from './preview-link';
import { cardFrameDomains } from './card-domains';
import { MAX_PAGE_BYTES, PAGE_RESOURCE_HOSTS, pagePart, staticPage } from './page-html';
import { getBrowserConfig, siteSnapshot } from './screenshot';

export const CONNECTOR_INSTRUCTIONS = `
## Sites (Yelly): the site card is the interface

The person works with their website through the Yelly site card: a live
preview with comments, the pages, unpublished changes, Publish and Open in
editor. Show it; don't describe the site in text instead.

- Start of a conversation about a site: call show_site first. If the person
  names another site (or a message gives a site_id), call select_site with
  that id; it switches and shows the card in one step. list_sites shows a
  picker when it is unclear which site they mean.
- After each batch of visible edits, call show_site again so the card shows
  the result. The card also refreshes itself while it is open.
- Comments left on the card arrive as messages naming the comment id: make
  the change, reply_to_comment, resolve_comment, then show_site.
- publish puts the site live on its address and shows the card.`;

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

/** Rendered pages for the card, between the calls that fetch their parts (per server instance). */
const pageCache = new Map<string, { html: string; at: number }>();

/** Changes whenever the draft changes: the newest edit across the site's design tables. */
async function siteVersion(tenantId: string): Promise<string> {
  const client = await getTenantSupabaseAdmin(tenantId);
  if (!client) return '0';
  const newest = async (table: string) => {
    const { data } = await client.from(table).select('updated_at').order('updated_at', { ascending: false }).limit(1);
    return (data?.[0]?.updated_at as string | undefined) ?? '';
  };
  const stamps = await Promise.all(['page_layers', 'pages', 'components', 'settings'].map((t) => newest(t).catch(() => '')));
  return stamps.sort().at(-1) || '0';
}

const failureCard = (error: unknown) => ({
  ...failure(error),
  structuredContent: { error: error instanceof Error ? error.message : String(error) },
});

/** Everything the site card shows, plus its text for hosts without MCP Apps. */
async function siteCard(sitesDomain: string | null, note?: string) {
  const { tenantId, baseUrl } = await requestContext();
  if (!tenantId) return failureCard(new Error('No site selected. Call list_sites, then select_site.'));
  const tenant = await tenantRow(tenantId);
  if (!tenant) return failureCard(new Error('Site not found'));
  const [publishedAt, pageChanges, components, styles, pages, threads, preview, version] = await Promise.all([
    getSettingByKey('published_at').catch(() => null),
    getUnpublishedPageChanges().catch(() => []),
    getUnpublishedComponentsCount().catch(() => 0),
    getUnpublishedLayerStylesCount().catch(() => 0),
    sitePages(tenantId),
    listThreads({ status: 'open' }).catch(() => []),
    previewUrl(tenantId, baseUrl),
    siteVersion(tenantId),
  ]);
  const comments = threads.filter((t) => t.page_id).map((t, i) => ({
    id: t.id, n: i + 1, page_id: t.page_id, layer_id: t.layer_id, anchor: t.anchor ?? {},
    body: t.body, author: t.author_name,
    replies: t.replies.map((r) => ({ author: r.author_name, from_ai: r.author_kind === 'ai', body: r.body })),
  }));
  const unpublished = pageChanges.length + components + styles;
  const url = siteUrl(tenant, sitesDomain);
  // The card frames the free address: it is on the domain the card may frame.
  const liveFrameUrl = sitesDomain ? `https://${tenant.slug}.${sitesDomain}` : url;
  const editorUrl = `${baseUrl}/ycode?site=${tenant.id}`;
  const published = !!publishedAt;
  return {
    content: [{
      type: 'text' as const,
      text: (note ? `${note}\n` : '')
        + `${tenant.name}: ${url ?? 'no address yet'}. `
        + (published ? `${unpublished} unpublished change(s).` : 'Not published yet.')
        + ` ${comments.length} open comment(s).`
        + ` Editor: ${editorUrl}`
        + (comments.length ? `\nOpen comments:\n${comments.map((c) => `#${c.n} (id ${c.id}): ${c.body}`).join('\n')}` : ''),
    }],
    structuredContent: {
      id: tenant.id, name: tenant.name, url, live_frame_url: liveFrameUrl, editor_url: editorUrl, preview_url: preview,
      published, unpublished, pages, comments, version, can_snapshot: !!getBrowserConfig(), note: note ?? null,
    },
  };
}

export function registerConnectorTools(server: McpServer): void {
  const sitesDomain = getHostingConfig()?.sitesDomain ?? null;

  // ------------------------------------------------------------- views

  server.registerResource('Yelly site picker', SITES_VIEW_URI, { mimeType: APP_MIME_TYPE }, async () => ({
    contents: [{ uri: SITES_VIEW_URI, mimeType: APP_MIME_TYPE, text: SITES_VIEW_HTML, _meta: { ui: { prefersBorder: false } } }],
  }));

  server.registerResource('Yelly site card', SITE_VIEW_URI, { mimeType: APP_MIME_TYPE }, async () => {
    const { baseUrl } = await requestContext();
    const files = getFilesConfig();
    return {
      contents: [{
        uri: SITE_VIEW_URI, mimeType: APP_MIME_TYPE, text: SITE_VIEW_HTML,
        _meta: {
          ui: {
            csp: {
              frameDomains: cardFrameDomains(baseUrl, sitesDomain),
              // The card renders pages itself (srcdoc) where it can't frame them: their
              // styles, images and fonts come from the sites domain, the builder and Google Fonts.
              resourceDomains: [...new Set([
                ...cardFrameDomains(baseUrl, sitesDomain),
                ...(files ? [`https://${files.filesHost}`] : []),
                ...PAGE_RESOURCE_HOSTS,
              ])],
            },
            prefersBorder: false,
            // Claude: open beside the chat (side panel) instead of inline.
            preferredDisplayMode: 'fullscreen',
          },
        },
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
      description: 'Switch to a site and show its card (live preview, comments, publish). '
        + 'All following tool calls work on that site. Get ids from list_sites.',
      inputSchema: { site_id: z.string().describe('Site id from list_sites') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: SITE_VIEW_URI } },
    },
    async ({ site_id }) => {
      try {
        const { accountTokenId, tenantId } = await requestContext();
        if (!accountTokenId) {
          // A one-site connection: fine when it is this site.
          if (site_id === tenantId) return await siteCard(sitesDomain);
          return failureCard(new Error('This connection is for one site. Add the account connector from "Chat in Claude" in the editor to switch sites.'));
        }
        const site = await selectSite(accountTokenId, site_id);
        // The proxy resolved this request to the previous site: build the card for the new one.
        return await runWithTenantId(site.id, () => siteCard(sitesDomain, `Now working on "${site.name}" (${site.id}).`));
      } catch (error) {
        return failureCard(error);
      }
    },
  );

  server.registerTool(
    'show_site',
    {
      title: 'Open site',
      description: 'Open the Yelly site card for the current site: live preview with comments, pages, unpublished '
        + 'changes, Publish and Open in editor. Call it first, and again after visible changes.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      // The card can also be opened from Claude's apps list, without asking.
      _meta: { ui: { resourceUri: SITE_VIEW_URI }, 'openai/ui': { entrypoints: [{ type: 'global' }] } },
    },
    async () => {
      try {
        return await siteCard(sitesDomain);
      } catch (error) {
        return failureCard(error);
      }
    },
  );

  server.registerTool(
    'site_card_version',
    {
      title: 'Site card version',
      description: 'Used by the site card to notice changes and refresh itself.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { visibility: ['app'] } },
    },
    async () => {
      try {
        const { tenantId } = await requestContext();
        if (!tenantId) return failure(new Error('No site selected'));
        const [version, threads] = await Promise.all([siteVersion(tenantId), listThreads({ status: 'open' }).catch(() => [])]);
        const comments = threads.reduce((n, t) => n + 1 + t.replies.length, 0);
        return {
          content: [{ type: 'text' as const, text: `${version} ${comments}` }],
          structuredContent: { version, site_id: tenantId, comments },
        };
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'site_page',
    {
      title: 'Site page',
      description: 'Used by the site card: a page of the site, ready to show inside the card, in parts.',
      inputSchema: {
        path: z.string().max(500).regex(/^\//).default('/'),
        mode: z.enum(['draft', 'live']).default('draft'),
        part: z.number().int().min(0).max(200).default(0),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { visibility: ['app'] } },
    },
    async ({ path, mode, part }) => {
      try {
        const { tenantId, baseUrl } = await requestContext();
        if (!tenantId) return failure(new Error('No site selected'));
        const clean = path.split(/[?#]/)[0] || '/';
        const key = `${tenantId}|${mode}|${clean}`;
        let cached = pageCache.get(key);
        // Part 0 always renders afresh; later parts reuse it (a minute at most).
        if (part === 0 || !cached || Date.now() - cached.at > 60_000) {
          const tenant = await tenantRow(tenantId);
          if (!tenant) return failure(new Error('Site not found'));
          const preview = await previewUrl(tenantId, baseUrl);
          const live = sitesDomain ? `https://${tenant.slug}.${sitesDomain}` : siteUrl(tenant, sitesDomain);
          const target = mode === 'draft'
            ? (preview ? preview + (clean === '/' ? '' : clean) : null)
            : (live ? live + clean : null);
          if (!target) return failure(new Error(mode === 'draft' ? 'The draft preview is not set up' : 'Not published yet'));
          const res = await fetch(target, { headers: { accept: 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(20000), cache: 'no-store' });
          if (!res.ok) return failure(new Error(res.status === 404 ? 'This page does not exist' : `The page answered ${res.status}`));
          const raw = await res.text();
          if (raw.length > MAX_PAGE_BYTES) return failure(new Error('This page is too large to show here; open it instead'));
          const origin = new URL(res.url || target).origin;
          const origins = [baseUrl, preview, live, siteUrl(tenant, sitesDomain)]
            .filter((u): u is string => !!u).map((u) => new URL(u).origin);
          cached = { html: staticPage(raw, origin, { path: clean, origins }), at: Date.now() };
          pageCache.set(key, cached);
          if (pageCache.size > 50) pageCache.delete(pageCache.keys().next().value as string);
        }
        const slice = pagePart(cached.html, part);
        return {
          content: [{ type: 'text' as const, text: `Page ${clean}, part ${slice.part + 1} of ${slice.parts}.` }],
          structuredContent: { ...slice, path: clean, mode },
        };
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'site_snapshot',
    {
      title: 'Site snapshot',
      description: 'Used by the site card: a picture of a page, where the chat cannot show the site itself.',
      inputSchema: {
        path: z.string().max(500).regex(/^\//).default('/'),
        mode: z.enum(['draft', 'live']).default('draft'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      _meta: { ui: { visibility: ['app'] } },
    },
    async ({ path, mode }) => {
      try {
        const { tenantId, baseUrl } = await requestContext();
        if (!tenantId) return failure(new Error('No site selected'));
        const tenant = await tenantRow(tenantId);
        if (!tenant) return failure(new Error('Site not found'));
        const clean = path.split(/[?#]/)[0] || '/';
        let target: string | null;
        let version: string;
        if (mode === 'draft') {
          target = await previewUrl(tenantId, baseUrl);
          version = await siteVersion(tenantId);
          if (target) target += clean === '/' ? '' : clean;
        } else {
          const live = sitesDomain ? `https://${tenant.slug}.${sitesDomain}` : siteUrl(tenant, sitesDomain);
          target = live ? live + clean : null;
          version = `live:${(await getSettingByKey('published_at').catch(() => null)) ?? ''}`;
        }
        if (!target) return failure(new Error('Nothing to show yet'));
        const image = await siteSnapshot({ tenantId, mode, path: clean, version, url: target });
        return {
          content: [{ type: 'text' as const, text: 'Snapshot ready.' }],
          structuredContent: { image, path: clean, mode, version },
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
  // Publishing shows the card, with the live site.
  const registered = publish as unknown as { _meta?: Record<string, unknown> };
  registered._meta = { ...(registered._meta ?? {}), ui: { resourceUri: SITE_VIEW_URI } };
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
      const card = await siteCard(getHostingConfig()?.sitesDomain ?? null, note).catch(() => null);
      return {
        ...result,
        content: [...(result.content ?? []), { type: 'text', text: note }],
        ...(card && 'structuredContent' in card ? { structuredContent: { ...card.structuredContent, just_published: job.status === 'completed' } } : {}),
      };
    } catch (error) {
      return { ...result, content: [...(result.content ?? []), { type: 'text', text: `Publishing to hosting failed: ${error instanceof Error ? error.message : error}` }] };
    }
  };
}
