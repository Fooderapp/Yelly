/**
 * Tenant resolution for the asset proxy (/a/<hash>/<name>), which upstream
 * serves outside /ycode: the builder canvas, link previews and anyone with
 * the URL request it, with or without a session. The hash is the asset's
 * UUID, unique across tenants, so its row says whose file it is; proxy.ts
 * sets the tenant header from that, and the route then reads the asset with
 * that tenant's client. Asset files are public anyway (files host).
 */

import type { NextRequest } from 'next/server';

import { base62ToUuid } from '@/lib/convertion-utils';

import { getPlatformSupabaseAdmin } from './supabase-server';
import { TENANT_HEADER, isTenantId } from './tenant-id';

const CACHE_TTL_MS = 5 * 60_000;
const cache = new Map<string, { tenantId: string | null; expires: number }>();

/** The asset id in an /a/<hash>/... path, or null. */
export function assetIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/a\/([A-Za-z0-9]{22})\//);
  if (!match) return null;
  try {
    const id = base62ToUuid(match[1]);
    return isTenantId(id) ? id : null;
  } catch {
    return null;
  }
}

async function tenantOfAsset(assetId: string): Promise<string | null> {
  const hit = cache.get(assetId);
  if (hit && hit.expires > Date.now()) return hit.tenantId;
  const client = await getPlatformSupabaseAdmin();
  if (!client) return null;
  // Draft and published copies share the id (and the tenant).
  const { data } = await client.from('assets').select('tenant_id').eq('id', assetId).limit(1);
  const tenantId = isTenantId(data?.[0]?.tenant_id) ? data![0].tenant_id as string : null;
  if (cache.size > 10_000) cache.clear();
  cache.set(assetId, { tenantId, expires: Date.now() + (tenantId ? CACHE_TTL_MS : 10_000) });
  return tenantId;
}

/** Sets the tenant header for asset proxy requests. */
export async function attachAssetTenant(request: NextRequest): Promise<void> {
  const assetId = assetIdFromPath(request.nextUrl.pathname);
  if (!assetId) return;
  const tenantId = await tenantOfAsset(assetId);
  if (tenantId) request.headers.set(TENANT_HEADER, tenantId);
}
