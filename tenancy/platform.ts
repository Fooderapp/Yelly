/**
 * Platform (operator) operations: creating, listing and suspending tenants.
 *
 * Reached through /ycode/api/platform/*, which is protected by the
 * YELLY_PLATFORM_SECRET bearer token, not by a user session.
 */

import { timingSafeEqual } from 'crypto';

import { getPlatformSupabaseAdmin } from './supabase-server';
import { GLOBAL_TABLES } from './tenancy-sql';
import { tenantIdOfUser } from './tenant-id';

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  status: 'active' | 'suspended';
  created_at: string;
}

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

async function admin() {
  const client = await getPlatformSupabaseAdmin();
  if (!client) throw new PlatformError('Supabase is not configured', 503);
  return client;
}

export async function listTenants(): Promise<Tenant[]> {
  const { data, error } = await (await admin())
    .from('tenants')
    .select('id, slug, name, status, created_at')
    .neq('slug', 'template')
    .order('created_at', { ascending: true });
  if (error) throw new PlatformError(error.message, 500);
  return data as Tenant[];
}

export async function setTenantStatus(id: string, status: Tenant['status']): Promise<void> {
  if (status !== 'active' && status !== 'suspended') throw new PlatformError('Invalid status');
  const { error } = await (await admin())
    .from('tenants')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', id)
    .neq('slug', 'template');
  if (error) throw new PlatformError(error.message, 500);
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
  redirectTo?: string;
}): Promise<{ tenant: Tenant; invited: boolean }> {
  const slug = input.slug?.trim().toLowerCase();
  const name = input.name?.trim();
  const email = input.ownerEmail?.trim().toLowerCase();
  if (!slug || !SLUG_RE.test(slug) || slug === 'template') {
    throw new PlatformError('slug must be 2-63 characters: a-z, 0-9 and -');
  }
  if (!name) throw new PlatformError('name is required');
  if (!email || !EMAIL_RE.test(email)) throw new PlatformError('ownerEmail is invalid');

  const client = await admin();

  // Refuse early if the owner already belongs to another workspace.
  const { data: list, error: listError } = await client.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (listError) throw new PlatformError(listError.message, 500);
  const existing = list.users.find((u) => u.email?.toLowerCase() === email);
  if (existing && tenantIdOfUser(existing)) {
    throw new PlatformError('This email already belongs to a workspace', 409);
  }

  const { data: tenantId, error: createError } = await client.rpc('yelly_create_tenant', {
    p_slug: slug,
    p_name: name,
  });
  if (createError) {
    const taken = createError.code === '23505';
    throw new PlatformError(taken ? 'This slug is taken' : createError.message, taken ? 409 : 500);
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
    app_metadata: { ...(existing?.app_metadata ?? {}), tenant_id: tenantId, role: 'owner' },
  });
  if (linkError) throw new PlatformError(linkError.message, 500);

  const { data: tenant, error: readError } = await client
    .from('tenants')
    .select('id, slug, name, status, created_at')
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
