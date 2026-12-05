/**
 * Overlay of lib/repositories/mcpTokenRepository.ts (mapped in tsconfig
 * "paths"): account-wide connector tokens (`yelly_…`, see
 * connector/account-tokens.ts) are validated by Yelly; every other token by
 * upstream, unchanged.
 */

import * as base from '../lib/repositories/mcpTokenRepository';
import { isAccountToken, resolveAccountToken } from './connector/account-tokens';
import { getTenantIdFromHeaders } from './supabase-server';

export * from '../lib/repositories/mcpTokenRepository';

export async function validateToken(token: string): Promise<base.McpToken | null> {
  if (!isAccountToken(token)) return base.validateToken(token);
  const resolved = await resolveAccountToken(token);
  // The proxy picked the site for this request; it must still be the token's site.
  const tenantId = await getTenantIdFromHeaders();
  if (!resolved?.tenantId || resolved.tenantId !== tenantId) return null;
  const now = new Date().toISOString();
  return {
    id: resolved.id,
    name: 'Yelly account connector',
    token_prefix: token.slice(0, 10),
    is_active: true,
    last_used_at: now,
    created_at: now,
    updated_at: now,
    oauth_client_id: null,
    expires_at: null,
    refresh_expires_at: null,
    user_id: resolved.userId,
  };
}
