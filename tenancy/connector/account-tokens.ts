/**
 * Account-wide AI connector: one token per person (or agency member) that
 * reaches every site they can open, instead of one connector per site.
 *
 *   https://<builder>/ycode/mcp/yelly_<secret>
 *
 * The token remembers which site the connector is working on. On each MCP
 * request the proxy resolves it to that site (re-checking access, falling
 * back to the first site the person can still open) and sets the tenant
 * header, so every upstream tool works unchanged on that site. The
 * select_site tool switches it.
 */

import { createHash, randomBytes } from 'crypto';

import type { SupabaseClient } from '@supabase/supabase-js';

import { PlatformError } from '../platform';
import { accessTo, listSites } from '../sites';
import { getPlatformSupabaseAdmin } from '../supabase-server';
import { isTenantId } from '../tenant-id';

export const ACCOUNT_TOKEN_PREFIX = 'yelly_';
/** Set by proxy.ts on MCP requests made with an account token (stripped from incoming requests). */
export const ACCOUNT_TOKEN_HEADER = 'x-yelly-account-token';

const TABLE = 'yelly_account_tokens';
// Lower case only: Claude blocks embedded previews for connector URLs with capitals in the path.
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export const isAccountToken = (token: string | null | undefined): token is string =>
  !!token && token.startsWith(ACCOUNT_TOKEN_PREFIX) && token.length > ACCOUNT_TOKEN_PREFIX.length + 20;

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function generateToken(): string {
  const bytes = randomBytes(32);
  let out = '';
  for (const byte of bytes) out += ALPHABET[byte % ALPHABET.length];
  return `${ACCOUNT_TOKEN_PREFIX}${out}`;
}

export interface AccountToken {
  id: string;
  user_id: string;
  name: string;
  token_hint: string;
  active_tenant_id: string | null;
  created_at: string;
  last_used_at: string | null;
}

async function db(): Promise<SupabaseClient> {
  const client = await getPlatformSupabaseAdmin();
  if (!client) throw new PlatformError('Supabase is not configured', 503);
  return client;
}

async function userById(client: SupabaseClient, userId: string) {
  const { data } = await client.auth.admin.getUserById(userId);
  return data?.user ?? null;
}

export async function createAccountToken(userId: string, input: { name?: string; activeTenantId?: string | null }) {
  const client = await db();
  const token = generateToken();
  const { data, error } = await client.from(TABLE).insert({
    user_id: userId,
    name: input.name?.trim().slice(0, 100) || 'AI connector',
    token_hash: hashToken(token),
    token_hint: token.slice(-4),
    active_tenant_id: isTenantId(input.activeTenantId) ? input.activeTenantId : null,
  }).select('id, user_id, name, token_hint, active_tenant_id, created_at, last_used_at').single();
  if (error) throw new PlatformError(error.message, 500);
  return { token, record: data as AccountToken };
}

export async function listAccountTokens(userId: string): Promise<AccountToken[]> {
  const { data, error } = await (await db()).from(TABLE)
    .select('id, user_id, name, token_hint, active_tenant_id, created_at, last_used_at')
    .eq('user_id', userId).is('revoked_at', null).order('created_at', { ascending: false });
  if (error) throw new PlatformError(error.message, 500);
  return (data ?? []) as AccountToken[];
}

export async function revokeAccountToken(userId: string, id: string): Promise<void> {
  if (!isTenantId(id)) throw new PlatformError('Not found', 404);
  const { error } = await (await db()).from(TABLE)
    .update({ revoked_at: new Date().toISOString() }).eq('id', id).eq('user_id', userId);
  if (error) throw new PlatformError(error.message, 500);
  forgetResolved();
}

export interface ResolvedToken {
  id: string;
  userId: string;
  tenantId: string | null;
}

/**
 * Unknown tokens are remembered briefly, so guessing is not free. Known ones
 * are never cached: after select_site the very next request (possibly on
 * another server instance) must already work on the new site.
 */
const unknown = new Map<string, number>();

export function forgetResolved(): void {
  unknown.clear();
}

/**
 * The person and site behind a token, with access checked now: the remembered
 * site if they can still open it, else the first site they can.
 */
export async function resolveAccountToken(token: string): Promise<ResolvedToken | null> {
  if (!isAccountToken(token)) return null;
  const hash = hashToken(token);
  if ((unknown.get(hash) ?? 0) > Date.now()) return null;

  const client = await db();
  const { data: row } = await client.from(TABLE)
    .select('id, user_id, active_tenant_id, last_used_at').eq('token_hash', hash).is('revoked_at', null).maybeSingle();
  let value: ResolvedToken | null = null;
  if (row) {
    const user = await userById(client, row.user_id);
    if (user) {
      let tenantId: string | null = null;
      if (row.active_tenant_id && await accessTo(client, user, row.active_tenant_id)) tenantId = row.active_tenant_id;
      if (!tenantId) {
        const { sites } = await listSites(row.user_id);
        tenantId = sites.find((s) => s.status === 'active')?.id ?? null;
        if (tenantId) await client.from(TABLE).update({ active_tenant_id: tenantId }).eq('id', row.id);
      }
      value = { id: row.id, userId: row.user_id, tenantId };
      const { last_used_at: last } = row as { last_used_at?: string | null };
      if (!last || Date.now() - Date.parse(last) > 60_000) {
        await client.from(TABLE).update({ last_used_at: new Date().toISOString() }).eq('id', row.id);
      }
    }
  }
  if (!value) {
    if (unknown.size > 5000) unknown.clear();
    unknown.set(hash, Date.now() + 5_000);
  }
  return value;
}

/** Point a connector at another site the person can open. */
export async function selectSite(tokenId: string, tenantId: string): Promise<{ id: string; name: string }> {
  if (!isTenantId(tokenId) || !isTenantId(tenantId)) throw new PlatformError('Unknown site', 404);
  const client = await db();
  const { data: row } = await client.from(TABLE).select('user_id').eq('id', tokenId).is('revoked_at', null).maybeSingle();
  if (!row) throw new PlatformError('This connector is no longer valid', 401);
  const user = await userById(client, row.user_id);
  if (!user || !(await accessTo(client, user, tenantId))) throw new PlatformError('You do not have access to this site', 403);
  const { error } = await client.from(TABLE).update({ active_tenant_id: tenantId }).eq('id', tokenId);
  if (error) throw new PlatformError(error.message, 500);
  forgetResolved();
  const { data: tenant } = await client.from('tenants').select('id, name').eq('id', tenantId).single();
  return tenant as { id: string; name: string };
}

/** The account token row id behind a token, for the request it came with. */
export async function tokenIdFor(token: string): Promise<string | null> {
  return (await resolveAccountToken(token))?.id ?? null;
}
