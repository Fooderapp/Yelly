/**
 * Yelly multi-tenancy hooks for proxy.ts.
 *
 * proxy.ts calls these:
 *   1. `prepareTenancy()` first thing for every request: removes headers a
 *      client could forge and turns away routes that have no tenant yet.
 *   2. `needsTenantSession()` keeps upstream's visitor-facing endpoints
 *      behind the session check.
 *   3. `applySessionTenancy()` for member management under /ycode/api/auth/
 *      and for signed-in users without a workspace.
 *   4. `attachTenant()` once the session user is known: copies the user's
 *      tenant into the `x-tenant-id` request header, or refuses the request.
 */

import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

import { getSupabaseConfig } from '@/lib/supabase-server';

import { ACCOUNT_TOKEN_HEADER } from './connector/account-tokens';
import { PREVIEW_PREFIX, parsePreviewPath, previewSecret, verifyPreviewToken } from './connector/preview-link';
import { attachAssetTenant } from './proxy-assets';
import { attachCredentialTenant } from './proxy-mcp';

import { TENANT_HEADER, tenantIdOfUser } from './tenant-id';

/**
 * Routes that would run without a signed-in user and so without a tenant.
 * They stay closed until each one resolves its tenant some other way
 * (API key, MCP token, site domain). Published sites are served from the
 * customers' own hosting, not from here.
 */
const CLOSED_PREFIXES = [
  '/ycode/api/v1/', // public REST API (API keys)
  '/api/airtable-webhook',
  '/dynamic',
  '/_dynamic',
  // Whole-database operations: they TRUNCATE every table, i.e. every tenant.
  '/ycode/api/project/', // .ycode project import/export
  '/ycode/api/devtools/', // reset-db, run-migrations
];

const CLOSED_EXACT_PUBLIC = [
  '/ycode/api/revalidate',
];

function json(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

/** Yelly's own pages outside the builder. */
const YELLY_PAGES = ['/platform', '/no-workspace'];

function isSitePage(pathname: string): boolean {
  return !pathname.startsWith('/ycode')
    && !YELLY_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`))
    && !pathname.startsWith('/_next')
    && !pathname.startsWith('/api')
    && !pathname.startsWith('/a/') // asset proxy, used by the builder canvas
    && !pathname.startsWith('/.well-known/') // MCP OAuth discovery
    && !pathname.startsWith(PREVIEW_PREFIX); // signed draft previews for the AI chat
}

export function prepareTenancy(request: NextRequest): NextResponse | null {
  // Only proxy.ts may set these.
  request.headers.delete(TENANT_HEADER);
  request.headers.delete(ACCOUNT_TOKEN_HEADER);
  request.headers.delete('x-pathname');

  const { pathname } = request.nextUrl;

  if (CLOSED_PREFIXES.some((p) => pathname.startsWith(p)) || CLOSED_EXACT_PUBLIC.includes(pathname)) {
    return json(404, 'Not available');
  }

  // Template apply TRUNCATEs every content table (all tenants), so only the
  // read-only gallery list stays open; "Start from scratch" works as usual.
  if (pathname.startsWith('/api/templates') && !(pathname === '/api/templates' && request.method === 'GET')) {
    return json(403, 'Templates are not available yet. Choose "Start from scratch" instead.');
  }

  // The central app has no public site of its own.
  if (isSitePage(pathname)) {
    return NextResponse.redirect(new URL('/ycode', request.url));
  }

  return null;
}

/**
 * Upstream treats these as public because published Ycode pages call them.
 * Our published sites are static and send forms to /ycode/api/site-forms
 * instead, so here they are only used from the builder's preview and need
 * the signed-in user's tenant.
 */
export function needsTenantSession(request: NextRequest): boolean {
  const { pathname } = request.nextUrl;
  return pathname === '/ycode/api/form-submissions'
    || pathname === '/ycode/api/error-page'
    || (pathname.startsWith('/ycode/api/collections/')
      && (pathname.endsWith('/items/filter') || pathname.endsWith('/items/load-more')));
}

export function isSitesApi(pathname: string): boolean {
  return pathname === '/ycode/api/sites' || pathname.startsWith('/ycode/api/sites/');
}

async function previewSecretFromConfig(): Promise<string | null> {
  const config = await getSupabaseConfig().catch(() => null);
  return previewSecret(process.env, config?.serviceRoleKey ?? null);
}

/**
 * /yp/<token>/<path> → the draft preview of the token's site. Only GET, only
 * preview pages; the rewritten request skips the session check because the
 * token already proves which site it may show.
 */
export async function previewRewrite(request: NextRequest, secretSource = previewSecretFromConfig): Promise<NextResponse | null> {
  const parsed = parsePreviewPath(request.nextUrl.pathname);
  if (!parsed) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return json(405, 'Method not allowed');
  const secret = await secretSource();
  const tenantId = secret ? verifyPreviewToken(parsed.token, secret) : null;
  if (!tenantId) {
    return new NextResponse('This preview link has expired. Ask the AI to show the site again.', {
      status: 401, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
  request.headers.set(TENANT_HEADER, tenantId);
  const url = request.nextUrl.clone();
  url.pathname = parsed.previewPath;
  const response = NextResponse.rewrite(url, { request: { headers: request.headers } });
  response.headers.set('cache-control', 'no-store');
  response.headers.set('referrer-policy', 'no-referrer');
  response.headers.set('x-robots-tag', 'noindex');
  return response;
}

/** Set the tenant header from the signed-in user, or refuse the request. */
export function attachTenant(request: NextRequest, user: { app_metadata?: Record<string, unknown> }): NextResponse | null {
  const tenantId = tenantIdOfUser(user);
  if (!tenantId) {
    // The site list works without an active site: a new agency owner creates
    // the first one there. Those routes act on the user, never on a tenant.
    if (isSitesApi(request.nextUrl.pathname)) return null;
    return json(403, 'Your account is not linked to a workspace');
  }
  request.headers.set(TENANT_HEADER, tenantId);
  return null;
}

async function getSessionUser(request: NextRequest) {
  if (!request.cookies.getAll().some((c) => c.name.startsWith('sb-'))) return null;
  const config = await getSupabaseConfig();
  if (!config) return null;
  const supabase = createServerClient(config.projectUrl, config.anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      // Refreshed cookies are written by the route itself; nothing to do here.
      setAll: () => {},
    },
  });
  const { data: { user } } = await supabase.auth.getUser();
  return user;
}

/** Builder pages that work without a workspace. */
const NO_WORKSPACE_OK = ['/ycode/welcome', '/ycode/accept-invite', '/ycode/oauth', '/ycode/devtools'];

/** The MCP OAuth consent page reads the tenant's settings. */
function isOAuthConsentPage(pathname: string): boolean {
  return pathname.startsWith('/ycode/oauth/');
}

function isBuilderPage(request: NextRequest): boolean {
  const { pathname } = request.nextUrl;
  return request.method === 'GET'
    && (pathname === '/ycode' || pathname.startsWith('/ycode/'))
    && !pathname.startsWith('/ycode/api/')
    && !NO_WORKSPACE_OK.some((p) => pathname.startsWith(p))
    && request.headers.get('accept')?.includes('text/html') === true;
}

/**
 * Session-dependent tenancy steps, run once per request after
 * `prepareTenancy()`:
 *
 * - MCP and OAuth token requests get the tenant of their credential
 *   (proxy-mcp.ts).
 * - Member management lives under /ycode/api/auth/, which upstream exempts
 *   from the session check (sign-in callbacks need that). A signed-in user's
 *   tenant is attached there, so the member list, invites and role changes
 *   only ever touch that tenant.
 * - A signed-in user without a workspace who opens the builder is sent to
 *   the platform console (operators) or a short explanation (everyone else)
 *   instead of an editor whose every request would be refused.
 */
export async function applySessionTenancy(
  request: NextRequest,
  isPlatformAdmin: (email: string | undefined) => boolean,
): Promise<NextResponse | null> {
  // Signed draft preview (AI chat's site card): rewrite to the site's preview.
  const preview = await previewRewrite(request);
  if (preview) return preview;

  // MCP and OAuth token requests carry a credential, not a session.
  await attachCredentialTenant(request);
  // Asset proxy URLs carry the asset id, which says whose file it is.
  await attachAssetTenant(request);

  const isAuthRoute = request.nextUrl.pathname.startsWith('/ycode/api/auth/')
    || isOAuthConsentPage(request.nextUrl.pathname);
  if (!isAuthRoute && !isBuilderPage(request)) return null;

  const user = await getSessionUser(request);
  if (!user) return null;
  const tenantId = tenantIdOfUser(user);

  if (isAuthRoute) {
    if (tenantId) request.headers.set(TENANT_HEADER, tenantId);
    return null;
  }

  if (!tenantId) {
    const target = isPlatformAdmin(user.email) ? '/platform' : '/no-workspace';
    return NextResponse.redirect(new URL(target, request.url));
  }
  return null;
}
