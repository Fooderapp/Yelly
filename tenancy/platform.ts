/**
 * Platform (operator) operations: creating, listing and suspending tenants.
 *
 * Reached through /ycode/api/platform/* and the /platform page. Allowed
 * for a signed-in user whose email is in YELLY_PLATFORM_ADMINS, or with the
 * YELLY_PLATFORM_SECRET bearer token (scripts, curl).
 */

import { timingSafeEqual } from 'crypto';

import { getPlatformSupabaseAdmin } from './supabase-server';
import { siteRoles, withMembership } from './memberships';
import { changeSiteStatus, type SiteStatus } from './site-status';
import { isReservedSlug } from './tenant-id';
import { GLOBAL_TABLES } from './tenancy-sql';
import type { UptimeRow } from './uptime/monitor';

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  status: SiteStatus;
  created_at: string;
  settings: { site_url?: string; deleted_at?: string };
  agency_id?: string | null;
  /** Emails of the tenant's owners (filled by listTenants). */
  owners?: string[];
  /** Last uptime check, once the site has been seen online (filled by listTenants). */
  uptime?: Pick<UptimeRow, 'up' | 'reason' | 'down_since' | 'checked_at'> | null;
}

const TENANT_COLUMNS = 'id, slug, name, status, created_at, settings, agency_id';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class PlatformError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

/** True when the Authorization header carries the platform secret. */
export function isPlatformAuthorized(authorization: string | null): boolean {
  const secret = process.env.YELLY_PLATFORM_SECRET;
  if (!secret || secret.length < 32 || !authorization?.startsWith('Bearer ')) return false;
  const given = Buffer.from(authorization.slice('Bearer '.length));
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** A site address like "example.hu" or "https://www.example.hu", normalised. */
export function normalizeSiteUrl(value: string | undefined | null): string | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new PlatformError('siteUrl is not a valid address');
  }
  if (!url.hostname.includes('.')) throw new PlatformError('siteUrl is not a valid address');
  return `${url.protocol}//${url.host}`;
}

async function admin() {
  const client = await getPlatformSupabaseAdmin();
  if (!client) throw new PlatformError('Supabase is not configured', 503);
  return client;
}

export async function listTenants(): Promise<Tenant[]> {
  const client = await admin();
  const { data, error } = await client
    .from('tenants')
    .select(TENANT_COLUMNS)
    .neq('slug', 'template')
    .order('created_at', { ascending: true });
  if (error) throw new PlatformError(error.message, 500);

  const { data: list } = await client.auth.admin.listUsers({ page: 1, perPage: 1000 });
  const owners = new Map<string, string[]>();
  for (const user of list?.users ?? []) {
    if (!user.email) continue;
    for (const [tid, role] of Object.entries(siteRoles(user.app_metadata))) {
      if (role === 'owner') owners.set(tid, [...(owners.get(tid) ?? []), user.email]);
    }
  }
  // Empty until the check has run (or its table exists).
  const { data: checks } = await client.from('yelly_uptime').select('tenant_id, up, reason, down_since, checked_at');
  const uptime = new Map((checks ?? []).map(({ tenant_id, ...check }) => [tenant_id as string, check]));
  return (data as Tenant[]).map((t) => ({ ...t, owners: owners.get(t.id) ?? [], uptime: uptime.get(t.id) ?? null }));
}

/** Suspend, delete or re-activate a site; its published pages follow (site-status.ts). */
export async function setTenantStatus(id: string, status: SiteStatus): Promise<void> {
  await changeSiteStatus(await admin(), id, status);
}

/**
 * Create a tenant with the starter content and make `ownerEmail` its owner.
 * A new email gets an invitation; an existing user without a workspace
 * (such as the operator who ran the setup wizard) is linked directly.
 */
export async function createTenant(input: {
  slug: string;
  name: string;
  ownerEmail: string;
  siteUrl?: string;
  redirectTo?: string;
  /** Put the site under this agency. */
  agencyId?: string | null;
}): Promise<{ tenant: Tenant; invited: boolean }> {
  const slug = input.slug?.trim().toLowerCase();
  const name = input.name?.trim();
  const email = input.ownerEmail?.trim().toLowerCase();
  if (!slug || !SLUG_RE.test(slug)) {
    throw new PlatformError('slug must be 2-63 characters: a-z, 0-9 and -');
  }
  if (isReservedSlug(slug)) throw new PlatformError(`"${slug}" is reserved, choose another slug`);
  if (!name) throw new PlatformError('name is required');
  if (!email || !EMAIL_RE.test(email)) throw new PlatformError('ownerEmail is invalid');
  const siteUrl = normalizeSiteUrl(input.siteUrl);

  const client = await admin();

  // An existing account (with or without sites) becomes this site's owner
  // as an extra membership; its current site stays active.
  const { data: list, error: listError } = await client.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (listError) throw new PlatformError(listError.message, 500);
  const existing = list.users.find((u) => u.email?.toLowerCase() === email);

  const { data: tenantId, error: createError } = await client.rpc('yelly_create_tenant', {
    p_slug: slug,
    p_name: name,
  });
  if (createError) {
    const taken = createError.code === '23505';
    throw new PlatformError(taken ? 'This slug is taken' : createError.message, taken ? 409 : 500);
  }

  if (siteUrl || input.agencyId) {
    await client.from('tenants').update({
      ...(siteUrl ? { settings: { site_url: siteUrl } } : {}),
      ...(input.agencyId ? { agency_id: input.agencyId } : {}),
    }).eq('id', tenantId);
  }

  let userId = existing?.id;
  let invited = false;
  if (!userId) {
    const { data, error } = await client.auth.admin.inviteUserByEmail(email, {
      redirectTo: input.redirectTo || undefined,
      data: { invited_at: new Date().toISOString() },
    });
    if (error || !data.user) {
      await client.from('tenants').delete().eq('id', tenantId);
      throw new PlatformError(error?.message ?? 'Invitation failed', 400);
    }
    userId = data.user.id;
    invited = true;
  }

  const { error: linkError } = await client.auth.admin.updateUserById(userId, {
    app_metadata: withMembership(existing?.app_metadata, tenantId, 'owner'),
  });
  if (linkError) throw new PlatformError(linkError.message, 500);

  const { data: tenant, error: readError } = await client
    .from('tenants')
    .select(TENANT_COLUMNS)
    .eq('id', tenantId)
    .single();
  if (readError) throw new PlatformError(readError.message, 500);

  return { tenant: tenant as Tenant, invited };
}

/**
 * Re-run the tenancy setup so tables added by upstream Ycode releases get a
 * tenant_id column and the isolation policy. Run after every upstream merge,
 * once its migrations have run. Returns the number of tenant tables.
 */
export async function applyTenancy(): Promise<{ tables: number }> {
  const { data, error } = await (await admin()).rpc('yelly_apply_tenancy', {
    global_tables: GLOBAL_TABLES,
  });
  if (error) throw new PlatformError(error.message, 500);
  return { tables: data as number };
}

/** Change a tenant's name or site address. */
export async function updateTenant(id: string, input: { name?: string; siteUrl?: string | null }): Promise<void> {
  const client = await admin();
  const { data: current, error: readError } = await client
    .from('tenants').select('settings').eq('id', id).neq('slug', 'template').single();
  if (readError || !current) throw new PlatformError('Tenant not found', 404);

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (input.name !== undefined) {
    if (!input.name.trim()) throw new PlatformError('name is required');
    patch.name = input.name.trim();
  }
  if (input.siteUrl !== undefined) {
    const settings = { ...(current.settings ?? {}) } as Record<string, unknown>;
    const siteUrl = normalizeSiteUrl(input.siteUrl);
    if (siteUrl) settings.site_url = siteUrl;
    else delete settings.site_url;
    patch.settings = settings;
  }
  const { error } = await client.from('tenants').update(patch).eq('id', id);
  if (error) throw new PlatformError(error.message, 500);
}
