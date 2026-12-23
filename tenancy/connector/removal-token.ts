/**
 * Confirmation codes for disconnecting a domain from an AI chat.
 *
 * The first remove_domain call changes nothing: it lists what would be
 * disconnected and returns a code. Only a second call with that code
 * disconnects. The code is signed and tied to the site, to exactly those
 * domains and to ten minutes, so it can't be guessed or reused for another
 * domain, and nothing needs to be stored.
 */

import { createHmac, timingSafeEqual } from 'crypto';

const TTL_SECONDS = 10 * 60;

function sign(tenantId: string, domainIds: string[], expires: number, secret: string): string {
  return createHmac('sha256', secret)
    .update(['yelly-remove-domain', tenantId, [...domainIds].sort().join(','), expires].join('|'))
    .digest('hex').slice(0, 32);
}

export function createRemovalCode(tenantId: string, domainIds: string[], secret: string, now = Date.now()): string {
  const expires = Math.floor(now / 1000) + TTL_SECONDS;
  return `${expires}-${sign(tenantId, domainIds, expires, secret)}`;
}

export function verifyRemovalCode(
  code: string, tenantId: string, domainIds: string[], secret: string, now = Date.now(),
): boolean {
  const match = /^(\d{10})-([0-9a-f]{32})$/.exec(code.trim());
  if (!match || Number(match[1]) < now / 1000) return false;
  return timingSafeEqual(Buffer.from(match[2]), Buffer.from(sign(tenantId, domainIds, Number(match[1]), secret)));
}
