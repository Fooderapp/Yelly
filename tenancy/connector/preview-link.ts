/**
 * Signed draft-preview links for the AI chat's site card.
 *
 *   https://<builder>/yp/<token>/<page path>
 *
 * Ycode's own draft preview (/ycode/preview/...) needs a builder session,
 * which an iframe inside Claude or ChatGPT doesn't have. A token carries the
 * site and an expiry, signed with a server secret (YELLY_PREVIEW_SECRET, or
 * derived from the Supabase service key). proxy.ts verifies it and rewrites
 * the request to the preview for that site: read-only pages of one site, for
 * an hour, nothing else.
 */

import { createHash, createHmac, timingSafeEqual } from 'crypto';

import { isTenantId } from '../tenant-id';

export const PREVIEW_PREFIX = '/yp/';
const TTL_SECONDS = 60 * 60;

const b64url = (input: Buffer | string) => Buffer.from(input).toString('base64url');

export function previewSecret(env: Record<string, string | undefined>, serviceKey?: string | null): string | null {
  if (env.YELLY_PREVIEW_SECRET?.trim()) return env.YELLY_PREVIEW_SECRET.trim();
  return serviceKey ? createHash('sha256').update(`yelly-preview|${serviceKey}`).digest('hex') : null;
}

function sign(payload: string, secret: string): string {
  return b64url(createHmac('sha256', secret).update(payload).digest());
}

export function createPreviewToken(tenantId: string, secret: string, now = Date.now()): string {
  // Rounded up to 10 minutes: the same link (and page HTML) for a while, valid at least TTL_SECONDS.
  const payload = b64url(`${tenantId}.${Math.ceil((now / 1000 + TTL_SECONDS) / 600) * 600}`);
  return `${payload}.${sign(payload, secret)}`;
}

/** The site a token is valid for, or null (bad signature, expired, malformed). */
export function verifyPreviewToken(token: string, secret: string, now = Date.now()): string | null {
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra !== undefined) return null;
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const [tenantId, exp] = Buffer.from(payload, 'base64url').toString().split('.');
  if (!isTenantId(tenantId) || !/^\d+$/.test(exp ?? '') || Number(exp) * 1000 < now) return null;
  return tenantId;
}

/** /yp/<token>/<rest> → { token, previewPath } where previewPath is the /ycode/preview URL path. */
export function parsePreviewPath(pathname: string): { token: string; previewPath: string } | null {
  if (!pathname.startsWith(PREVIEW_PREFIX)) return null;
  const [token, ...rest] = pathname.slice(PREVIEW_PREFIX.length).split('/');
  if (!token) return null;
  const tail = rest.filter(Boolean).join('/');
  return { token, previewPath: tail ? `/ycode/preview/${tail}` : '/ycode/preview' };
}
