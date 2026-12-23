/**
 * Who can work on which site, kept in the user's Supabase `app_metadata`:
 *
 *   tenant_id    the active site: everything (RLS, the tenant header,
 *                realtime channels) keys on it, exactly as before
 *   role         the user's role on the active site (Ycode reads this)
 *   sites        { [tenantId]: role }: every site the user is a member of
 *   agency_id    the agency the user works for, if any: its staff reach
 *   agency_role  every site of the agency without being listed in `sites`
 *   site_limit   how many sites of their own the person may have, when the
 *                platform console changed it from DEFAULT_SITE_LIMIT
 *
 * Accounts from before agencies have only tenant_id + role; they read as a
 * single membership. These helpers are pure so they can be tested; the
 * writes happen in scope-client.ts (member management) and sites.ts.
 */

import { ALL_ROLES, hasMinRole, type UserRole } from '@/lib/roles';

import { isTenantId } from './tenant-id';

export type Meta = Record<string, unknown>;
export type AgencyRole = 'owner' | 'admin' | 'member';

const isRole = (value: unknown): value is UserRole => ALL_ROLES.includes(value as UserRole);

/**
 * Owners and admins manage a site's domains. (Upstream's canManageSettings
 * also lets designers in.)
 */
export const canManageDomains = (role: UserRole): boolean => hasMinRole(role, 'admin');

/** Every explicit site membership, including a legacy single one. */
export function siteRoles(meta: Meta | null | undefined): Record<string, UserRole> {
  const out: Record<string, UserRole> = {};
  const sites = meta?.sites;
  if (sites && typeof sites === 'object') {
    for (const [id, role] of Object.entries(sites as Record<string, unknown>)) {
      if (isTenantId(id)) out[id] = isRole(role) ? role : 'designer';
    }
  }
  const active = meta?.tenant_id;
  const hasSitesMap = !!sites && typeof sites === 'object';
  // Legacy account: the active tenant is its one membership.
  if (isTenantId(active) && !hasSitesMap) out[active] = isRole(meta?.role) ? (meta!.role as UserRole) : 'designer';
  return out;
}

export function isMember(meta: Meta | null | undefined, tenantId: string): boolean {
  return tenantId in siteRoles(meta);
}

export function agencyOf(meta: Meta | null | undefined): { agencyId: string; role: AgencyRole } | null {
  const id = meta?.agency_id;
  const role = meta?.agency_role;
  if (!isTenantId(id)) return null;
  return { agencyId: id, role: role === 'owner' || role === 'admin' ? role : 'member' };
}

/** The site role agency staff get on the agency's sites. */
export function agencySiteRole(role: AgencyRole): UserRole {
  return role === 'owner' ? 'owner' : role === 'admin' ? 'admin' : 'designer';
}

/** Sites a person may own without an agency, unless the platform console says otherwise. */
export const DEFAULT_SITE_LIMIT = 3;

export const isSiteLimit = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1000;

export interface AccountPlan {
  site_count: number;
  site_limit: number;
  can_create: boolean;
  /** Why no site can be created, when `can_create` is false. */
  blocked: 'limit' | 'suspended' | 'not_invited' | null;
}

/**
 * The plan of someone who is not in an agency (null for agency staff, whose
 * sites count toward the agency). Only sites they own outside an agency
 * count, and deleted ones don't. Creating is refused to
 *   - accounts nobody invited: a bare sign-up has no site and no limit set
 *   - owners of a suspended site, or a suspension could be walked around
 */
export function accountPlan(
  meta: Meta | null | undefined,
  tenants: Array<{ id: string; status: string; agency_id: string | null }>,
): AccountPlan | null {
  if (agencyOf(meta)) return null;
  const roles = siteRoles(meta);
  const own = tenants.filter((t) => roles[t.id] === 'owner' && !t.agency_id && t.status !== 'deleted');
  const custom = isSiteLimit(meta?.site_limit) ? meta.site_limit : null;
  const limit = custom ?? DEFAULT_SITE_LIMIT;
  const blocked = own.some((t) => t.status !== 'active') ? 'suspended'
    : custom === null && Object.keys(roles).length === 0 ? 'not_invited'
      : own.length >= limit ? 'limit' : null;
  return { site_count: own.length, site_limit: limit, can_create: blocked === null, blocked };
}

/** Add or change a membership. The first site becomes the active one. */
export function withMembership(meta: Meta | null | undefined, tenantId: string, role: UserRole): Meta {
  const sites = { ...siteRoles(meta), [tenantId]: role };
  const active = meta?.tenant_id;
  const next: Meta = { ...(meta ?? {}), sites };
  if (!isTenantId(active) || active === tenantId) {
    next.tenant_id = tenantId;
    next.role = role;
  }
  return next;
}

/**
 * Remove a membership. If it was the active site, the next remaining site
 * becomes active, or the account is left without one (null values, as
 * Supabase merges app_metadata keys rather than replacing the object).
 */
export function withoutMembership(meta: Meta | null | undefined, tenantId: string): Meta {
  const sites = siteRoles(meta);
  delete sites[tenantId];
  const next: Meta = { ...(meta ?? {}), sites };
  if (meta?.tenant_id === tenantId) {
    const [nextId, nextRole] = Object.entries(sites)[0] ?? [];
    next.tenant_id = nextId ?? null;
    next.role = nextRole ?? null;
  }
  return next;
}

/** Make a site active with the given role (access is checked by the caller). */
export function activate(meta: Meta | null | undefined, tenantId: string, role: UserRole): Meta {
  return { ...(meta ?? {}), sites: siteRoles(meta), tenant_id: tenantId, role };
}

/** The account as one site sees it: that site active, with its role there. */
export function viewFor(meta: Meta | null | undefined, tenantId: string): Meta {
  const role = siteRoles(meta)[tenantId];
  return { ...(meta ?? {}), tenant_id: tenantId, role: role ?? meta?.role ?? null };
}

/** True when the account has access beyond this one site (keep the account on removal). */
export function hasOtherAccess(meta: Meta | null | undefined, tenantId: string): boolean {
  return Object.keys(siteRoles(meta)).some((id) => id !== tenantId) || !!agencyOf(meta);
}
