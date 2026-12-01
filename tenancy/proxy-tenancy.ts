/**
 * Yelly multi-tenancy hooks for proxy.ts.
 *
 * proxy.ts calls these:
 *   1. `prepareTenancy()` first thing for every request: removes headers a
 *      client could forge and turns away routes that have no tenant yet.
 *   2. `needsTenantSession()` keeps upstream's visitor-facing endpoints
 *      behind the session check.
 *   3. `attachTenantForAuthRoutes()` for member management under /ycode/api/auth/.
 *   4. `attachTenant()` once the session user is known: copies the user's
 *      tenant into the `x-tenant-id` request header, or refuses the request.
 */

import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

import { getSupabaseConfig } from '@/lib/supabase-server';

import { TENANT_HEADER, tenantIdOfUser } from './tenant-id';

/**
 * Routes that would run without a signed-in user and so without a tenant.
 * They stay closed until each one resolves its tenant some other way
 * (API key, MCP token, site domain). Published sites are served from the
 * customers' own hosting, not from here.
 */
const CLOSED_PREFIXES = [
  '/ycode/api/v1/', // public REST API (API keys)
  '/ycode/mcp', // MCP endpoints (tokens)
  '/ycode/api/oauth/', // MCP OAuth
  '/ycode/oauth/',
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

function isSitePage(pathname: string): boolean {
  return !pathname.startsWith('/ycode')
    && !pathname.startsWith('/_next')
    && !pathname.startsWith('/api')
    && !pathname.startsWith('/a/'); // asset proxy, used by the builder canvas
}

export function prepareTenancy(request: NextRequest): NextResponse | null {
  // Only proxy.ts may set these.
  request.headers.delete(TENANT_HEADER);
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
 * Our published sites are static and use the PHP mini API on their own
 * hosting, so here they are only used from the builder's preview and need
 * the signed-in user's tenant.
 */
export function needsTenantSession(request: NextRequest): boolean {
  const { pathname } = request.nextUrl;
  return pathname === '/ycode/api/form-submissions'
    || pathname === '/ycode/api/error-page'
    || (pathname.startsWith('/ycode/api/collections/')
      && (pathname.endsWith('/items/filter') || pathname.endsWith('/items/load-more')));
}

/** Set the tenant header from the signed-in user, or refuse the request. */
export function attachTenant(request: NextRequest, user: { app_metadata?: Record<string, unknown> }): NextResponse | null {
  const tenantId = tenantIdOfUser(user);
  if (!tenantId) {
    return json(403, 'Your account is not linked to a workspace');
  }
  request.headers.set(TENANT_HEADER, tenantId);
  return null;
}

/**
 * Upstream skips the session check for everything under /ycode/api/auth/
 * (sign-in callbacks need that), but member management lives there too.
 * When a user is signed in, give those requests the user's tenant, so the
 * member list, invites and role changes only ever touch that tenant.
 */
export async function attachTenantForAuthRoutes(request: NextRequest): Promise<void> {
  if (!request.nextUrl.pathname.startsWith('/ycode/api/auth/')) return;
  if (!request.cookies.getAll().some((c) => c.name.startsWith('sb-'))) return;

  const config = await getSupabaseConfig();
  if (!config) return;

  const supabase = createServerClient(config.projectUrl, config.anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      // Refreshed cookies are written by the route itself; nothing to do here.
      setAll: () => {},
    },
  });
  const { data: { user } } = await supabase.auth.getUser();
  const tenantId = tenantIdOfUser(user);
  if (tenantId) request.headers.set(TENANT_HEADER, tenantId);
}
