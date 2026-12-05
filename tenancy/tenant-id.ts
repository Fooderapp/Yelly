/** Request header carrying the current tenant from proxy.ts to the server code. */
export const TENANT_HEADER = 'x-tenant-id';

/** The inactive tenant that owns the starter content (see tenancy-sql.ts). */
export const TEMPLATE_TENANT_ID = '00000000-0000-0000-0000-000000000000';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A well-formed tenant id. The template tenant never counts as one. */
export function isTenantId(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value) && value !== TEMPLATE_TENANT_ID;
}

/** The tenant a Supabase user belongs to, from their app_metadata. */
export function tenantIdOfUser(user: { app_metadata?: Record<string, unknown> } | null | undefined): string | null {
  const value = user?.app_metadata?.tenant_id;
  return isTenantId(value) ? value : null;
}

/**
 * Realtime channel namespace. Browser (supabase-browser.ts) and server
 * (scope-client.ts) clients must agree, so live updates sent by the server
 * (MCP edits) reach the tenant's open editors. Users without a workspace
 * share nothing.
 */
export function channelPrefix(tenantId: string | null | undefined, userId?: string | null): string {
  if (tenantId) return `t:${tenantId}:`;
  return `u:${userId ?? 'anon'}:`;
}

/**
 * Site addresses (<slug>.<sites domain>) a site may not take: the sites
 * zone's own records and names that look official.
 */
export const RESERVED_SLUGS = new Set([
  'template', 'www', 'app', 'api', 'admin', 'cname', 'fallback', 'files', 'mail', 'smtp', 'ftp',
  'ns1', 'ns2', 'status', 'help', 'support', 'docs', 'blog', 'yelly', 'platform', 'login', 'auth', 'cdn', 'static', 'assets',
]);

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS.has(slug.toLowerCase());
}
