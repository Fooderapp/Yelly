/**
 * Yelly multi-tenant overlay for `@/lib/supabase-browser`.
 *
 * Ycode's live-collaboration hooks use Realtime broadcast channels with
 * fixed names ('fonts:updates', `page:${id}:updates`, ...). With many
 * tenants on one Supabase project, two tenants' editors would join the same
 * channel and receive each other's changes. This overlay puts the signed-in
 * user's tenant id in front of every channel name.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import * as base from '../lib/supabase-browser';

export { resetBrowserClient } from '../lib/supabase-browser';

const scoped = new WeakMap<SupabaseClient, SupabaseClient>();

/** Channel namespace for a user; users without a workspace share nothing. */
export function channelPrefix(tenantId: string | null | undefined, userId: string | null | undefined): string {
  if (tenantId) return `t:${tenantId}:`;
  return `u:${userId ?? 'anon'}:`;
}

async function scope(client: SupabaseClient | null): Promise<SupabaseClient | null> {
  if (!client) return null;
  const existing = scoped.get(client);
  if (existing) return existing;

  type SessionUser = { id?: string; app_metadata?: Record<string, unknown> } | undefined;
  const prefixFor = (user: SessionUser) =>
    channelPrefix(user?.app_metadata?.tenant_id as string | undefined, user?.id);

  const { data } = await client.auth.getSession();
  let prefix = prefixFor(data.session?.user);
  // Follow sign-in / sign-out, so a client created on the login page does
  // not keep the signed-out namespace.
  client.auth.onAuthStateChange((_event, session) => {
    prefix = prefixFor(session?.user);
  });

  const wrapped = new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === 'channel') {
        return (name: string, opts?: Parameters<SupabaseClient['channel']>[1]) =>
          target.channel(`${prefix}${name}`, opts);
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  scoped.set(client, wrapped);
  return wrapped;
}

export async function createBrowserClient(): Promise<SupabaseClient | null> {
  return scope(await base.createBrowserClient());
}

export async function createClient(): Promise<SupabaseClient> {
  const client = await scope(await base.createClient());
  if (!client) throw new Error('Supabase is not configured');
  return client;
}
