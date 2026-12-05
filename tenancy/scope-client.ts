/**
 * Scoping for the parts of a Supabase service client that Postgres RLS does
 * not cover: Storage objects and the Auth admin API.
 *
 * - Storage: every object path gets the tenant id as its first folder.
 *   Callers keep using and storing unprefixed paths; results are returned
 *   unprefixed, so `storage_path` columns stay as upstream Ycode writes them.
 * - Auth admin: users belong to the tenant in `app_metadata.tenant_id`.
 *   Listing shows only them, changes to anyone else are refused, and
 *   invited users are put into the tenant.
 */

import type { SupabaseClient, User } from '@supabase/supabase-js';

import { STORAGE_BUCKET } from '@/lib/asset-constants';
import { ALL_ROLES, type UserRole } from '@/lib/roles';

import { hasOtherAccess, isMember, siteRoles, viewFor, withMembership, withoutMembership } from './memberships';
import { createR2FileApi, getFilesConfig } from './storage/r2-files';
import { channelPrefix } from './tenant-id';

// ---------------------------------------------------------------- storage

export function tenantPath(tenantId: string, path: string): string {
  const clean = path.replace(/^\/+/, '');
  if (clean.split('/').some((segment) => segment === '..')) {
    throw new Error('Invalid storage path');
  }
  return `${tenantId}/${clean}`;
}

export function stripTenantPath(tenantId: string, path: string): string {
  const prefix = `${tenantId}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** Which arguments of each StorageFileApi method are object paths. */
const PATH_ARGS: Record<string, Array<number | 'array'>> = {
  upload: [0],
  update: [0],
  uploadToSignedUrl: [0],
  createSignedUploadUrl: [0],
  download: [0],
  info: [0],
  exists: [0],
  getPublicUrl: [0],
  createSignedUrl: [0],
  createSignedUrls: ['array'],
  remove: ['array'],
  list: [0],
  move: [0, 1],
  copy: [0, 1],
};

function unprefixResult(tenantId: string, value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => unprefixResult(tenantId, v));
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  for (const key of ['path', 'name']) {
    if (typeof out[key] === 'string') out[key] = stripTenantPath(tenantId, out[key] as string);
  }
  if (out.data !== undefined) out.data = unprefixResult(tenantId, out.data);
  return out;
}

function scopeFileApi<T extends object>(api: T, tenantId: string): T {
  return new Proxy(api, {
    get(target, prop, receiver) {
      const original = Reflect.get(target, prop, receiver);
      if (typeof prop !== 'string' || typeof original !== 'function') return original;
      const spec = PATH_ARGS[prop];
      if (!spec) {
        // Unknown method: refuse rather than reach outside the tenant folder.
        return () => {
          throw new Error(`Storage method "${prop}" is not available for tenants`);
        };
      }
      return (...args: unknown[]) => {
        const next = [...args];
        for (const pos of spec) {
          if (pos === 'array') {
            next[0] = (next[0] as string[]).map((p) => tenantPath(tenantId, p));
          } else if (prop === 'list' && (next[pos] === undefined || next[pos] === '')) {
            next[pos] = tenantId;
          } else {
            next[pos] = tenantPath(tenantId, next[pos] as string);
          }
        }
        const result = original.apply(target, next);
        return result instanceof Promise
          ? result.then((r) => unprefixResult(tenantId, r))
          : unprefixResult(tenantId, result);
      };
    },
  });
}

export function scopeStorage(client: SupabaseClient, tenantId: string): void {
  const storage = client.storage;
  const originalFrom = storage.from.bind(storage);
  const scoped = new Proxy(storage, {
    get(target, prop, receiver) {
      if (prop === 'from') {
        return (bucket: string) => {
          const supabaseFiles = scopeFileApi(originalFrom(bucket), tenantId);
          // Uploaded files live in R2 when it is switched on (storage/r2-files.ts);
          // the Supabase copy answers for files from before the switch.
          const r2 = bucket === STORAGE_BUCKET ? getFilesConfig() : null;
          return r2 ? createR2FileApi(tenantId, r2, supabaseFiles as never) : supabaseFiles;
        };
      }
      // Bucket management (create/delete/empty bucket) is platform-only.
      const value = Reflect.get(target, prop, receiver);
      if (typeof value === 'function') {
        return () => {
          throw new Error(`Storage "${String(prop)}" is not available for tenants`);
        };
      }
      return value;
    },
  });
  Object.defineProperty(client, 'storage', { value: scoped, configurable: true });
}

// ---------------------------------------------------------------- realtime

/** Server-side broadcasts (MCP edits) use the same channel names as the browser. */
export function scopeRealtime(client: SupabaseClient, tenantId: string): void {
  const original = client.channel.bind(client);
  const prefix = channelPrefix(tenantId);
  Object.defineProperty(client, 'channel', {
    value: (name: string, opts?: Parameters<SupabaseClient['channel']>[1]) => original(`${prefix}${name}`, opts),
    configurable: true,
  });
}

// -------------------------------------------------------------- auth admin

type AdminApi = SupabaseClient['auth']['admin'];

const notFound = () => ({
  data: { user: null },
  error: { name: 'AuthApiError', message: 'User not found', status: 404 },
});

/**
 * Member management for one site (Ycode's Users settings). A person can be a
 * member of several sites (agencies, see memberships.ts), so here:
 * - only explicit members of this site are listed, each as this site sees
 *   them (its role here, this site active);
 * - a role change or invite touches only the membership on this site;
 * - "delete" removes the membership; the account itself is deleted only
 *   when it has no other site or agency.
 */
export function scopeAuthAdmin(client: SupabaseClient, tenantId: string): void {
  const admin: AdminApi = client.auth.admin;
  const belongs = (user: User | null | undefined) => isMember(user?.app_metadata, tenantId);
  const asSeenHere = (user: User): User => ({ ...user, app_metadata: viewFor(user.app_metadata, tenantId) });

  const ownedUser = async (id: string): Promise<User | null> => {
    const { data } = await admin.getUserById(id);
    return belongs(data?.user) ? data.user : null;
  };

  const roleFrom = (appMetadata: object | undefined, fallback: UserRole): UserRole => {
    const role = (appMetadata as { role?: unknown } | undefined)?.role;
    return ALL_ROLES.includes(role as UserRole) ? (role as UserRole) : fallback;
  };

  /** Only the role is ever written from a site; tenant fields are ours. */
  const membershipUpdate = (current: User, appMetadata: object | undefined) => {
    const role = roleFrom(appMetadata, siteRoles(current.app_metadata)[tenantId] ?? 'designer');
    return withMembership(current.app_metadata, tenantId, role);
  };

  const findByEmail = async (email: string): Promise<User | null> => {
    const { data } = await admin.listUsers({ page: 1, perPage: 1000 });
    return data?.users.find((u) => u.email?.toLowerCase() === email.toLowerCase()) ?? null;
  };

  const scoped = new Proxy(admin, {
    get(target, prop, receiver) {
      switch (prop) {
        case 'listUsers':
          return async (params?: Parameters<AdminApi['listUsers']>[0]) => {
            // Filter a large page; sites have few members.
            const result = await target.listUsers({ ...params, page: 1, perPage: 1000 });
            if (result.error) return result;
            const users = result.data.users.filter(belongs).map(asSeenHere);
            return { ...result, data: { ...result.data, users, total: users.length } };
          };
        case 'getUserById':
          return async (id: string) => {
            const user = await ownedUser(id);
            return user ? { data: { user: asSeenHere(user) }, error: null } : notFound();
          };
        case 'updateUserById':
          return async (id: string, attributes: Parameters<AdminApi['updateUserById']>[1]) => {
            const user = await ownedUser(id);
            if (!user) return notFound();
            const next = { ...attributes };
            if (next.app_metadata) next.app_metadata = membershipUpdate(user, next.app_metadata);
            return target.updateUserById(id, next);
          };
        case 'deleteUser':
          return async (id: string, shouldSoftDelete?: boolean) => {
            const user = await ownedUser(id);
            if (!user) return notFound();
            if (hasOtherAccess(user.app_metadata, tenantId)) {
              return target.updateUserById(id, { app_metadata: withoutMembership(user.app_metadata, tenantId) });
            }
            return target.deleteUser(id, shouldSoftDelete);
          };
        case 'inviteUserByEmail':
          return async (email: string, options?: Parameters<AdminApi['inviteUserByEmail']>[1]) => {
            // An existing account (e.g. someone from another site) is added
            // as a member here instead of being invited again.
            const existing = await findByEmail(email);
            if (existing) {
              const meta = withMembership(existing.app_metadata, tenantId, siteRoles(existing.app_metadata)[tenantId] ?? 'designer');
              const updated = await target.updateUserById(existing.id, { app_metadata: meta });
              if (updated.error) return { data: { user: null }, error: updated.error };
              return { data: { user: updated.data.user }, error: null };
            }
            const result = await target.inviteUserByEmail(email, options);
            if (result.data?.user) {
              await target.updateUserById(result.data.user.id, {
                app_metadata: withMembership(result.data.user.app_metadata, tenantId, 'designer'),
              });
            }
            return result;
          };
        case 'createUser':
          return async (attributes: Parameters<AdminApi['createUser']>[0]) =>
            target.createUser({
              ...attributes,
              app_metadata: withMembership(attributes.app_metadata as Record<string, unknown> | undefined, tenantId, roleFrom(attributes.app_metadata, 'designer')),
            });
        default: {
          // Anything else (MFA, OAuth apps, link generation, ...) can reach
          // users of other tenants, so it is closed to tenants.
          const value = Reflect.get(target, prop, receiver);
          if (typeof value === 'function' || (value && typeof value === 'object')) {
            return () => {
              throw new Error(`Auth admin "${String(prop)}" is not available for tenants`);
            };
          }
          return value;
        }
      }
    },
  });

  Object.defineProperty(client.auth, 'admin', { value: scoped, configurable: true });
}

// -------------------------------------------------------------- upserts

/**
 * Upsert targets upstream uses that tenancy made unique per tenant (see
 * PER_TENANT_UNIQUE_INDEXES): `ON CONFLICT (key)` no longer matches any
 * constraint, so Postgres rejects the write ("no unique or exclusion
 * constraint matching the ON CONFLICT specification"). For these, the
 * conflict target gets tenant_id in front; the row's tenant_id comes from
 * the column default, as for every insert.
 */
export const PER_TENANT_UPSERT_TARGETS: Record<string, string[]> = {
  settings: ['key'],
  app_settings: ['app_id,key'],
  locales: ['code,is_published'],
  translations: ['locale_id,source_type,source_id,content_key,is_published'],
};

const normalizeTarget = (target: string) => target.split(',').map((c) => c.trim()).filter(Boolean).join(',');

/** The conflict target to send for a table, given the one upstream asked for. */
export function tenantConflictTarget(table: string, onConflict: string | undefined): string | undefined {
  if (!onConflict) return onConflict;
  const target = normalizeTarget(onConflict);
  return PER_TENANT_UPSERT_TARGETS[table]?.includes(target) ? `tenant_id,${target}` : onConflict;
}

export function scopeUpserts(client: SupabaseClient): void {
  const from = client.from.bind(client);
  const scopedFrom = (table: string) => {
    const builder = from(table);
    if (!PER_TENANT_UPSERT_TARGETS[table]) return builder;
    const upsert = builder.upsert.bind(builder);
    (builder as { upsert: unknown }).upsert = (values: unknown, options?: { onConflict?: string } & Record<string, unknown>) =>
      upsert(values as never, options ? { ...options, onConflict: tenantConflictTarget(table, options.onConflict) } : options);
    return builder;
  };
  Object.defineProperty(client, 'from', { value: scopedFrom, configurable: true });
}

// ----------------------------------------------------------- build time

/**
 * A stand-in client for `next build`, where there is no request and so no
 * tenant. Every query resolves to "no rows", so pages that Next tries to
 * pre-render at build time render as empty instead of failing the build or
 * reading every tenant's data. Real pages are rendered per request.
 */
export function emptyBuildClient(): SupabaseClient {
  const make = (single: boolean, root = false): unknown =>
    new Proxy(function () {}, {
      get(_target, prop) {
        // The client itself must not look like a promise, or `await` unwraps it.
        if (prop === 'then' && root) return undefined;
        if (prop === 'then') {
          const result = { data: single ? null : [], error: null, count: 0, status: 200, statusText: 'OK' };
          return (resolve: (v: unknown) => unknown) => resolve(result);
        }
        const isSingle = single || prop === 'single' || prop === 'maybeSingle';
        return () => make(isSingle);
      },
      apply() {
        return make(single);
      },
    });
  return make(false, true) as SupabaseClient;
}
