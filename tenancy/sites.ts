/**
 * Sites and agencies.
 *
 * A site is a tenant: its own isolated workspace. An agency groups sites;
 * its staff (agency_id in app_metadata) can open all of them, and its owner
 * and admins create new client sites up to the agency's site limit. Anyone
 * else creates sites of their own up to their account's limit, and reaches
 * other sites by being invited from their Users settings. Switching sites makes another site the account's active
 * tenant, which everything else (RLS, headers, realtime) already keys on.
 */

import type { SupabaseClient, User } from '@supabase/supabase-js';

import type { UserRole } from '@/lib/roles';

import {
  accountPlan, activate, agencyOf, agencySiteRole, isSiteLimit, siteRoles, withMembership, type AccountPlan, type AgencyRole,
} from './memberships';
import { PlatformError } from './platform';
import { changeSiteStatus, type Hosting } from './site-status';
import { getPlatformSupabaseAdmin } from './supabase-server';
import { isReservedSlug, isTenantId, tenantIdOfUser } from './tenant-id';

export interface SiteSummary {
  id: string;
  slug: string;
  name: string;
  status: 'active' | 'suspended';
  agency_id: string | null;
  site_url: string | null;
  role: UserRole;
  active: boolean;
}

export interface Agency {
  id: string;
  slug: string;
  name: string;
  status: 'active' | 'suspended';
  site_limit: number;
  created_at: string;
  site_count?: number;
  owners?: string[];
}

export interface SitesOverview {
  sites: SiteSummary[];
  agency: (Agency & { role: AgencyRole; can_create: boolean }) | null;
  /** The person's own plan; null for agency staff. */
  account: AccountPlan | null;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const AGENCY_COLUMNS = 'id, slug, name, status, site_limit, created_at';

async function db(): Promise<SupabaseClient> {
  const client = await getPlatformSupabaseAdmin();
  if (!client) throw new PlatformError('Supabase is not configured', 503);
  return client;
}

async function freshUser(client: SupabaseClient, userId: string): Promise<User> {
  const { data, error } = await client.auth.admin.getUserById(userId);
  if (error || !data.user) throw new PlatformError('Account not found', 404);
  return data.user;
}

/** A readable slug from a name, made unique with a short suffix when needed. */
export function slugify(name: string): string {
  const base = name
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 50);
  return base.length >= 2 ? base : `site-${base}`.replace(/-$/, '');
}

// ------------------------------------------------------------------ users

export async function listSites(userId: string, client?: SupabaseClient): Promise<SitesOverview> {
  client ??= await db();
  const user = await freshUser(client, userId);
  const meta = user.app_metadata;
  const roles = siteRoles(meta);
  const agencyLink = agencyOf(meta);
  const active = tenantIdOfUser(user);

  let agency: SitesOverview['agency'] = null;
  if (agencyLink) {
    const { data } = await client.from('agencies').select(AGENCY_COLUMNS).eq('id', agencyLink.agencyId).maybeSingle();
    if (data) agency = { ...(data as Agency), role: agencyLink.role, can_create: false };
  }

  const ids = Object.keys(roles);
  const filters = [ids.length ? `id.in.(${ids.join(',')})` : null, agency ? `agency_id.eq.${agency.id}` : null].filter(Boolean);
  let rows: Array<{ id: string; slug: string; name: string; status: 'active' | 'suspended'; agency_id: string | null; settings: { site_url?: string } }> = [];
  if (filters.length) {
    const { data, error } = await client
      .from('tenants')
      .select('id, slug, name, status, agency_id, settings')
      .or(filters.join(','))
      .neq('slug', 'template')
      .order('name');
    if (error) throw new PlatformError(error.message, 500);
    rows = (data ?? []).filter((t) => t.status !== 'deleted');
  }

  const sites = rows.map((t) => ({
    id: t.id,
    slug: t.slug,
    name: t.name,
    status: t.status,
    agency_id: t.agency_id,
    site_url: t.settings?.site_url ?? null,
    // An explicit membership wins; otherwise the role agency staff get.
    role: roles[t.id] ?? agencySiteRole(agencyLink?.role ?? 'member'),
    active: t.id === active,
  }));

  if (agency) {
    const count = rows.filter((t) => t.agency_id === agency!.id).length;
    agency.site_count = count;
    agency.can_create = agency.status === 'active' && agency.role !== 'member' && count < agency.site_limit;
  }
  return { sites, agency, account: accountPlan(meta, rows) };
}

/** The role the user has on a site, or null if they can't open it. */
export async function accessTo(client: SupabaseClient, user: User, tenantId: string): Promise<UserRole | null> {
  const { data: tenant } = await client.from('tenants').select('id, status, agency_id').eq('id', tenantId).maybeSingle();
  if (!tenant || tenant.status !== 'active') return null;
  const explicit = siteRoles(user.app_metadata)[tenantId];
  if (explicit) return explicit;
  const agencyLink = agencyOf(user.app_metadata);
  if (agencyLink && tenant.agency_id === agencyLink.agencyId) {
    const { data: agency } = await client.from('agencies').select('status').eq('id', agencyLink.agencyId).maybeSingle();
    if (agency?.status === 'active') return agencySiteRole(agencyLink.role);
  }
  return null;
}

export async function switchSite(userId: string, tenantId: string): Promise<void> {
  if (!isTenantId(tenantId)) throw new PlatformError('Unknown site', 404);
  const client = await db();
  const user = await freshUser(client, userId);
  const role = await accessTo(client, user, tenantId);
  if (!role) throw new PlatformError('You do not have access to this site', 403);
  const { error } = await client.auth.admin.updateUserById(userId, {
    app_metadata: activate(user.app_metadata, tenantId, role),
  });
  if (error) throw new PlatformError(error.message, 500);
}

/** Refuse unless the agency may have one more site; returns its id. */
async function agencyForNewSite(client: SupabaseClient, agencyLink: { agencyId: string; role: AgencyRole }): Promise<string> {
  if (agencyLink.role === 'member') {
    throw new PlatformError('Only agency owners and admins can create sites', 403);
  }
  const { data: agency } = await client.from('agencies').select(AGENCY_COLUMNS).eq('id', agencyLink.agencyId).maybeSingle();
  if (!agency || agency.status !== 'active') throw new PlatformError('Your agency is not active', 403);
  const { count } = await client.from('tenants').select('id', { count: 'exact', head: true }).eq('agency_id', agency.id).neq('status', 'deleted');
  if ((count ?? 0) >= agency.site_limit) {
    throw new PlatformError(`Your plan includes ${agency.site_limit} sites. Remove one or upgrade to add more.`, 402);
  }
  return agency.id;
}

/** Refuse unless the person may have one more site of their own. */
async function checkAccountPlan(client: SupabaseClient, user: User): Promise<void> {
  const ids = Object.keys(siteRoles(user.app_metadata));
  let rows: Array<{ id: string; status: string; agency_id: string | null }> = [];
  if (ids.length) {
    const { data, error } = await client.from('tenants').select('id, status, agency_id').in('id', ids);
    if (error) throw new PlatformError(error.message, 500);
    rows = data ?? [];
  }
  const plan = accountPlan(user.app_metadata, rows);
  if (plan?.blocked === 'suspended') {
    throw new PlatformError('One of your sites is suspended. Contact Yelly to add new sites.', 403);
  }
  if (plan?.blocked === 'not_invited') throw new PlatformError('Your account needs an invitation first', 403);
  if (plan?.blocked === 'limit') {
    throw new PlatformError(`You are using all ${plan.site_limit} sites of your account. Contact Yelly to add more.`, 402);
  }
}

/**
 * A new site, opened right away: in the agency for its owners and admins,
 * otherwise the person's own, within their account's limit.
 */
export async function createSite(
  userId: string,
  input: { name: string; slug?: string; siteUrl?: string },
  client?: SupabaseClient,
): Promise<SiteSummary> {
  client ??= await db();
  const user = await freshUser(client, userId);
  const agencyLink = agencyOf(user.app_metadata);
  const agencyId = agencyLink ? await agencyForNewSite(client, agencyLink) : null;
  if (!agencyLink) await checkAccountPlan(client, user);

  const name = input.name?.trim();
  if (!name) throw new PlatformError('Give the site a name');
  let slug = (input.slug?.trim().toLowerCase() || slugify(name));
  if (!input.slug && isReservedSlug(slug)) slug = `${slug}-site`;
  if (!SLUG_RE.test(slug)) throw new PlatformError('The address may use a-z, 0-9 and -');
  if (isReservedSlug(slug)) throw new PlatformError(`"${slug}" is reserved, choose another address`);

  let tenantId: string | null = null;
  for (let attempt = 0; attempt < 4 && !tenantId; attempt++) {
    const { data, error } = await client.rpc('yelly_create_tenant', { p_slug: slug, p_name: name });
    if (!error) tenantId = data as string;
    else if (error.code === '23505' && !input.slug) slug = `${slugify(name).slice(0, 44)}-${Math.random().toString(36).slice(2, 6)}`;
    else throw new PlatformError(error.code === '23505' ? 'This address is taken' : error.message, error.code === '23505' ? 409 : 500);
  }
  if (!tenantId) throw new PlatformError('Could not pick a free address, try another name', 409);

  const settings = input.siteUrl ? { site_url: input.siteUrl } : {};
  const { error: updateError } = await client.from('tenants').update({ agency_id: agencyId, settings }).eq('id', tenantId);

  // The creator becomes the site's owner, and the new site opens.
  const meta = activate(withMembership(user.app_metadata, tenantId, 'owner'), tenantId, 'owner');
  const failed = updateError ?? (await client.auth.admin.updateUserById(userId, { app_metadata: meta })).error;
  if (failed) {
    // Nobody could open it: take the new, empty site back.
    await client.from('tenants').delete().eq('id', tenantId);
    throw new PlatformError(failed.message, 500);
  }

  return {
    id: tenantId, slug, name, status: 'active', agency_id: agencyId,
    site_url: input.siteUrl ?? null, role: 'owner', active: true,
  };
}

/**
 * Delete a site: off the web and closed for everyone at once. Its content is
 * kept, so the operator can bring it back. Only its owner (or its agency's)
 * may, and only by typing the site's name.
 */
export async function deleteSite(
  userId: string, tenantId: string, typedName: string, client?: SupabaseClient, hosting?: Hosting | null,
): Promise<void> {
  if (!isTenantId(tenantId)) throw new PlatformError('Unknown site', 404);
  client ??= await db();
  const user = await freshUser(client, userId);
  if (await accessTo(client, user, tenantId) !== 'owner') throw new PlatformError('Only the owner can delete a site', 403);
  const { data: tenant } = await client.from('tenants').select('name').eq('id', tenantId).maybeSingle();
  if (!tenant || typedName.trim() !== (tenant.name as string).trim()) throw new PlatformError('Type the site\u2019s name exactly to delete it');
  await changeSiteStatus(client, tenantId, 'deleted', hosting);
}

// --------------------------------------------------------------- platform

export async function listAgencies(): Promise<Agency[]> {
  const client = await db();
  const { data, error } = await client.from('agencies').select(AGENCY_COLUMNS).order('created_at');
  if (error) throw new PlatformError(error.message, 500);
  const { data: tenants } = await client.from('tenants').select('agency_id').not('agency_id', 'is', null).neq('status', 'deleted');
  const { data: users } = await client.auth.admin.listUsers({ page: 1, perPage: 1000 });
  return (data as Agency[]).map((a) => ({
    ...a,
    site_count: (tenants ?? []).filter((t) => t.agency_id === a.id).length,
    owners: (users?.users ?? [])
      .filter((u) => u.app_metadata?.agency_id === a.id && u.app_metadata?.agency_role === 'owner')
      .map((u) => u.email ?? '')
      .filter(Boolean),
  }));
}

/**
 * A new agency with its owner. A new email gets an invitation; an existing
 * account (e.g. someone who already has a site) becomes the owner, keeping
 * its sites.
 */
export async function createAgency(input: {
  name: string; slug?: string; ownerEmail: string; siteLimit?: number; redirectTo?: string;
}): Promise<{ agency: Agency; invited: boolean }> {
  const name = input.name?.trim();
  const email = input.ownerEmail?.trim().toLowerCase();
  const slug = input.slug?.trim().toLowerCase() || slugify(name ?? '');
  if (!name) throw new PlatformError('name is required');
  if (!email || !EMAIL_RE.test(email)) throw new PlatformError('ownerEmail is invalid');
  if (!SLUG_RE.test(slug)) throw new PlatformError('slug must be 2-63 characters: a-z, 0-9 and -');
  const siteLimit = Number.isInteger(input.siteLimit) && input.siteLimit! >= 0 ? input.siteLimit! : 10;

  const client = await db();
  const { data: list } = await client.auth.admin.listUsers({ page: 1, perPage: 1000 });
  const existing = list?.users.find((u) => u.email?.toLowerCase() === email);
  if (existing && agencyOf(existing.app_metadata)) throw new PlatformError('This account already belongs to an agency', 409);

  const { data: agency, error } = await client
    .from('agencies').insert({ name, slug, site_limit: siteLimit }).select(AGENCY_COLUMNS).single();
  if (error) {
    const taken = error.code === '23505';
    throw new PlatformError(taken ? 'This slug is taken' : error.message, taken ? 409 : 500);
  }

  let user = existing;
  let invited = false;
  if (!user) {
    const { data, error: inviteError } = await client.auth.admin.inviteUserByEmail(email, {
      redirectTo: input.redirectTo || undefined,
      data: { invited_at: new Date().toISOString() },
    });
    if (inviteError || !data.user) {
      await client.from('agencies').delete().eq('id', agency.id);
      throw new PlatformError(inviteError?.message ?? 'Invitation failed', 400);
    }
    user = data.user;
    invited = true;
  }
  const { error: linkError } = await client.auth.admin.updateUserById(user.id, {
    app_metadata: { ...(user.app_metadata ?? {}), agency_id: agency.id, agency_role: 'owner' },
  });
  if (linkError) throw new PlatformError(linkError.message, 500);

  // Sites the owner already has join the agency.
  const own = Object.entries(siteRoles(user.app_metadata)).filter(([, role]) => role === 'owner').map(([id]) => id);
  if (own.length) await client.from('tenants').update({ agency_id: agency.id }).in('id', own).is('agency_id', null);

  return { agency: agency as Agency, invited };
}

export async function updateAgency(input: { id: string; name?: string; siteLimit?: number; status?: Agency['status'] }): Promise<void> {
  if (!isTenantId(input.id)) throw new PlatformError('Unknown agency', 404);
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (input.name?.trim()) patch.name = input.name.trim();
  if (input.siteLimit !== undefined) {
    if (!Number.isInteger(input.siteLimit) || input.siteLimit < 0) throw new PlatformError('siteLimit must be 0 or more');
    patch.site_limit = input.siteLimit;
  }
  if (input.status) {
    if (input.status !== 'active' && input.status !== 'suspended') throw new PlatformError('Invalid status');
    patch.status = input.status;
  }
  const { error } = await (await db()).from('agencies').update(patch).eq('id', input.id);
  if (error) throw new PlatformError(error.message, 500);
}

/** Move a site into an agency (or out of it, with null). */
export async function setSiteAgency(tenantId: string, agencyId: string | null): Promise<void> {
  if (!isTenantId(tenantId) || (agencyId !== null && !isTenantId(agencyId))) throw new PlatformError('Unknown site or agency', 404);
  const { error } = await (await db()).from('tenants').update({ agency_id: agencyId }).eq('id', tenantId).neq('slug', 'template');
  if (error) throw new PlatformError(error.message, 500);
}

export interface AccountRow extends AccountPlan {
  id: string;
  email: string;
}

/** Everyone outside an agency, with how many sites they own and may own. */
export async function listAccounts(client?: SupabaseClient): Promise<AccountRow[]> {
  client ??= await db();
  const { data: tenants, error } = await client.from('tenants').select('id, status, agency_id');
  if (error) throw new PlatformError(error.message, 500);
  const { data: users, error: usersError } = await client.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (usersError) throw new PlatformError(usersError.message, 500);
  return users.users
    .flatMap((u) => {
      const plan = accountPlan(u.app_metadata, tenants ?? []);
      return plan && u.email ? [{ id: u.id, email: u.email, ...plan }] : [];
    })
    .sort((a, b) => a.email.localeCompare(b.email));
}

/** Change how many sites a person may own. Supabase merges app_metadata, so only this key changes. */
export async function setAccountSiteLimit(userId: string, siteLimit: unknown, client?: SupabaseClient): Promise<void> {
  if (!isTenantId(userId)) throw new PlatformError('Unknown account', 404);
  if (!isSiteLimit(siteLimit)) throw new PlatformError('siteLimit must be a whole number from 0 to 1000');
  client ??= await db();
  const { error } = await client.auth.admin.updateUserById(userId, { app_metadata: { site_limit: siteLimit } });
  if (error) throw new PlatformError(error.message, 500);
}
