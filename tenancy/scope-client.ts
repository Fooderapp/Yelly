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

import { channelPrefix, tenantIdOfUser } from './tenant-id';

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
        return (bucket: string) => scopeFileApi(originalFrom(bucket), tenantId);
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

export function scopeAuthAdmin(client: SupabaseClient, tenantId: string): void {
  const admin: AdminApi = client.auth.admin;
  const belongs = (user: User | null | undefined) => tenantIdOfUser(user) === tenantId;

  const ownedUser = async (id: string): Promise<User | null> => {
    const { data } = await admin.getUserById(id);
    return belongs(data?.user) ? data.user : null;
  };

  const withTenant = (appMetadata: object | undefined) => ({
    ...(appMetadata ?? {}),
    tenant_id: tenantId,
  });

  const scoped = new Proxy(admin, {
    get(target, prop, receiver) {
      switch (prop) {
        case 'listUsers':
          return async (params?: Parameters<AdminApi['listUsers']>[0]) => {
            // Filter a large page; tenants have few members.
            const result = await target.listUsers({ ...params, page: 1, perPage: 1000 });
            if (result.error) return result;
            const users = result.data.users.filter(belongs);
            return { ...result, data: { ...result.data, users, total: users.length } };
          };
        case 'getUserById':
          return async (id: string) => {
            const user = await ownedUser(id);
            return user ? { data: { user }, error: null } : notFound();
          };
        case 'updateUserById':
          return async (id: string, attributes: Parameters<AdminApi['updateUserById']>[1]) => {
            if (!(await ownedUser(id))) return notFound();
            const next = { ...attributes };
            if (next.app_metadata) next.app_metadata = withTenant(next.app_metadata);
            return target.updateUserById(id, next);
          };
        case 'deleteUser':
          return async (id: string, shouldSoftDelete?: boolean) => {
            if (!(await ownedUser(id))) return notFound();
            return target.deleteUser(id, shouldSoftDelete);
          };
        case 'inviteUserByEmail':
          return async (email: string, options?: Parameters<AdminApi['inviteUserByEmail']>[1]) => {
            const result = await target.inviteUserByEmail(email, options);
            if (result.data?.user) {
              const existing = tenantIdOfUser(result.data.user);
              if (existing && existing !== tenantId) {
                return { data: { user: null }, error: { name: 'AuthApiError', message: 'This email belongs to another workspace', status: 409 } };
              }
              await target.updateUserById(result.data.user.id, {
                app_metadata: withTenant(result.data.user.app_metadata),
              });
            }
            return result;
          };
        case 'createUser':
          return async (attributes: Parameters<AdminApi['createUser']>[0]) =>
            target.createUser({ ...attributes, app_metadata: withTenant(attributes.app_metadata) });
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
