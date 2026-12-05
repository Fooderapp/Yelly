/**
 * Tenant resolution for MCP requests, which come from AI clients (Claude,
 * ChatGPT, Cursor) without a browser session.
 *
 * The credential itself says which tenant it belongs to: proxy.ts looks it
 * up with the platform client and sets the `x-tenant-id` header. The route
 * then validates the credential again with the tenant-scoped client, so a
 * credential only ever works inside its own tenant.
 *
 *   /ycode/mcp/<token>            MCP token in the URL (Cursor, Claude Code)
 *   /ycode/mcp + Bearer <token>   OAuth access token (Claude.ai, ChatGPT)
 *   POST /ycode/api/oauth/token   authorization code or refresh token
 */

import { createHash } from 'crypto';
import type { NextRequest } from 'next/server';

import { ACCOUNT_TOKEN_HEADER, isAccountToken, resolveAccountToken } from './connector/account-tokens';
import { getPlatformSupabaseAdmin } from './supabase-server';
import { TENANT_HEADER, isTenantId } from './tenant-id';

type Lookup = { table: 'mcp_tokens' | 'mcp_oauth_codes'; column: string; value: string };

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { tenantId: string | null; expires: number }>();

async function lookupTenant({ table, column, value }: Lookup): Promise<string | null> {
  const key = `${table}:${column}:${value}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.tenantId;

  const client = await getPlatformSupabaseAdmin();
  if (!client) return null;
  const { data } = await client.from(table).select('tenant_id').eq(column, value).maybeSingle();
  const tenantId = isTenantId(data?.tenant_id) ? data.tenant_id : null;

  if (cache.size > 5000) cache.clear();
  // Unknown credentials are remembered briefly too, so guessing is not free.
  cache.set(key, { tenantId, expires: Date.now() + (tenantId ? CACHE_TTL_MS : 5_000) });
  return tenantId;
}

function bearer(request: NextRequest): string | null {
  const match = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

async function oauthTokenBody(request: NextRequest): Promise<{ code?: string; refresh_token?: string } | null> {
  try {
    const type = request.headers.get('content-type') ?? '';
    // Read a copy, so the route still gets the original body.
    const copy = request.clone();
    if (type.includes('application/x-www-form-urlencoded')) {
      const params = new URLSearchParams(await copy.text());
      return { code: params.get('code') ?? undefined, refresh_token: params.get('refresh_token') ?? undefined };
    }
    if (type.includes('application/json')) return await copy.json();
  } catch {
    // Unreadable body: the route answers with its own error.
  }
  return null;
}

/** Which credential lookup a request needs, if any. Exported for tests. */
export async function credentialLookup(request: NextRequest): Promise<Lookup | null> {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith('/ycode/mcp/')) {
    const token = decodeURIComponent(pathname.slice('/ycode/mcp/'.length).split('/')[0] ?? '');
    return token ? { table: 'mcp_tokens', column: 'token', value: token } : null;
  }

  if (pathname === '/ycode/mcp') {
    const token = bearer(request);
    return token ? { table: 'mcp_tokens', column: 'token', value: token } : null;
  }

  if (pathname === '/ycode/api/oauth/token' && request.method === 'POST') {
    const body = await oauthTokenBody(request);
    if (body?.code) return { table: 'mcp_oauth_codes', column: 'code', value: body.code };
    if (body?.refresh_token) {
      // Stored hashed, as lib/repositories/mcpTokenRepository.ts does.
      const hash = createHash('sha256').update(body.refresh_token).digest('hex');
      return { table: 'mcp_tokens', column: 'refresh_token_hash', value: hash };
    }
  }

  return null;
}

/** The raw MCP token of a request: in the URL path or as a Bearer token. */
export function mcpTokenOf(request: NextRequest): string | null {
  const { pathname } = request.nextUrl;
  if (pathname.startsWith('/ycode/mcp/')) {
    return decodeURIComponent(pathname.slice('/ycode/mcp/'.length).split('/')[0] ?? '') || null;
  }
  if (pathname === '/ycode/mcp') return bearer(request);
  return null;
}

/** Sets the tenant header for MCP and OAuth token requests. */
export async function attachCredentialTenant(request: NextRequest): Promise<void> {
  // Account-wide connector: the person's currently selected site.
  const raw = mcpTokenOf(request);
  if (isAccountToken(raw)) {
    const resolved = await resolveAccountToken(raw);
    if (resolved?.tenantId) {
      request.headers.set(TENANT_HEADER, resolved.tenantId);
      request.headers.set(ACCOUNT_TOKEN_HEADER, resolved.id);
    }
    return;
  }
  const lookup = await credentialLookup(request);
  if (!lookup) return;
  const tenantId = await lookupTenant(lookup);
  if (tenantId) request.headers.set(TENANT_HEADER, tenantId);
}
