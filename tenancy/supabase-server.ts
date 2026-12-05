/**
 * Yelly multi-tenant overlay for `@/lib/supabase-server`.
 *
 * tsconfig.json maps `@/lib/supabase-server` to this file, the same way
 * Ycode's own cloud edition swaps in its overlay. Upstream code stays
 * untouched and keeps calling `getSupabaseAdmin()` / `getTenantIdFromHeaders()`.
 *
 * - The tenant comes from the `x-tenant-id` request header, which proxy.ts
 *   sets from the signed-in user's `app_metadata.tenant_id` (and strips from
 *   every incoming request), or from `runWithTenantId()` outside requests.
 * - `getSupabaseAdmin()` returns a client that sends that header. Postgres
 *   then demotes the request to the `tenant_scoped` role and RLS limits every
 *   query to the tenant (tenancy/tenancy-sql.ts). Storage paths and Auth
 *   admin calls, which Postgres does not see, are scoped here.
 * - With no tenant, it returns null (callers treat that as "not configured")
 *   except on the platform routes listed in PLATFORM_PATH_PREFIXES, and
 *   during `next build`, where every query returns no rows.
 */

import { headers } from 'next/headers';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import * as base from '../lib/supabase-server';
import { withLimit } from '../lib/supabase-limiter';
import { emptyBuildClient, scopeAuthAdmin, scopeRealtime, scopeStorage, scopeUpserts } from './scope-client';
import { isTenantId, TENANT_HEADER } from './tenant-id';

export {
  tenantStore,
  runWithTenantId,
  getSupabaseConfig,
  testSupabaseConnection,
} from '../lib/supabase-server';

/**
 * Routes that legitimately run without a tenant: first-run setup and the
 * platform's own tenant management. (Member management under
 * /ycode/api/auth/ gets the signed-in user's tenant from proxy.ts.)
 */
const PLATFORM_PATH_PREFIXES = [
  '/ycode/api/setup/',
  '/ycode/api/platform/',
  // RFC 7591 client registration: anonymous, writes only the shared
  // mcp_oauth_clients table.
  '/ycode/api/oauth/register',
];

async function readRequestHeader(name: string): Promise<string | null> {
  try {
    return (await headers()).get(name);
  } catch {
    // Not inside a request (build time, background job).
    return null;
  }
}

export async function getTenantIdFromHeaders(): Promise<string | null> {
  const fromStore = base.tenantStore.getStore();
  if (fromStore) return isTenantId(fromStore) ? fromStore : null;

  const fromHeader = await readRequestHeader(TENANT_HEADER);
  return isTenantId(fromHeader) ? fromHeader : null;
}

async function isPlatformRequest(): Promise<boolean> {
  const pathname = await readRequestHeader('x-pathname');
  return !!pathname && PLATFORM_PATH_PREFIXES.some((p) => pathname.startsWith(p));
}

const globalForTenants = globalThis as unknown as {
  __yellyTenantClients?: Map<string, SupabaseClient>;
};

function clientCache(): Map<string, SupabaseClient> {
  if (!globalForTenants.__yellyTenantClients) {
    globalForTenants.__yellyTenantClients = new Map();
  }
  return globalForTenants.__yellyTenantClients;
}

/** A service client scoped to one tenant (Postgres RLS, storage, auth admin). */
export async function getTenantSupabaseAdmin(tenantId: string): Promise<SupabaseClient | null> {
  if (!isTenantId(tenantId)) return null;

  const creds = await base.getSupabaseConfig();
  if (!creds) return null;

  const cacheKey = `${creds.projectUrl}:${creds.serviceRoleKey}:${tenantId}`;
  const cached = clientCache().get(cacheKey);
  if (cached) return cached;

  const limitedFetch: typeof globalThis.fetch = (input, init) =>
    withLimit(() => globalThis.fetch(input, init));

  const client = createClient(creds.projectUrl, creds.serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: limitedFetch, headers: { [TENANT_HEADER]: tenantId } },
  });

  scopeStorage(client, tenantId);
  scopeAuthAdmin(client, tenantId);
  scopeRealtime(client, tenantId);
  scopeUpserts(client);

  // Bounded: one entry per active tenant per credential set.
  if (clientCache().size > 500) clientCache().clear();
  clientCache().set(cacheKey, client);
  return client;
}

/**
 * The unscoped service client (sees every tenant). Only for platform code:
 * tenant management, setup. Never hand its results to a tenant.
 */
export async function getPlatformSupabaseAdmin(): Promise<SupabaseClient | null> {
  return base.getSupabaseAdmin();
}

export async function getSupabaseAdmin(tenantId?: string): Promise<SupabaseClient | null> {
  const resolved = tenantId ?? (await getTenantIdFromHeaders());
  if (resolved) return getTenantSupabaseAdmin(resolved);

  if (await isPlatformRequest()) return base.getSupabaseAdmin();

  if (process.env.NEXT_PHASE === 'phase-production-build') return emptyBuildClient();

  console.warn('[yelly] getSupabaseAdmin() called without a tenant; refusing unscoped access');
  return null;
}

export async function executeSql(sql: string): Promise<{ success: boolean; error?: string }> {
  if (!(await isPlatformRequest())) {
    return { success: false, error: 'Not available in multi-tenant mode' };
  }
  return base.executeSql(sql);
}
