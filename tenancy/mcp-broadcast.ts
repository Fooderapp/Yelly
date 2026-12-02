/**
 * Yelly multi-tenant overlay for `@/lib/mcp/broadcast`.
 *
 * MCP edits are broadcast to the open editors over Realtime. The server
 * client already namespaces channel names by tenant (scope-client.ts); this
 * overlay makes upstream's channel cache per tenant too, by running every
 * broadcast inside the current request's tenant context.
 */

import './mcp-broadcast-cache';

import * as base from '../lib/mcp/broadcast';
import { broadcastTenant } from './mcp-broadcast-cache';
import { getTenantIdFromHeaders } from './supabase-server';
 
function inTenant<F extends (...args: any[]) => Promise<void>>(fn: F): F {
  return (async (...args: Parameters<F>) => {
    const tenantId = await getTenantIdFromHeaders();
    // Without a tenant the scoped client is unavailable and upstream just logs.
    return broadcastTenant.run(tenantId ?? 'none', () => fn(...args));
  }) as F;
}

export const broadcastLayersChanged = inTenant(base.broadcastLayersChanged);
export const broadcastPageCreated = inTenant(base.broadcastPageCreated);
export const broadcastPageUpdated = inTenant(base.broadcastPageUpdated);
export const broadcastPageDeleted = inTenant(base.broadcastPageDeleted);
export const broadcastComponentCreated = inTenant(base.broadcastComponentCreated);
export const broadcastComponentUpdated = inTenant(base.broadcastComponentUpdated);
export const broadcastComponentDeleted = inTenant(base.broadcastComponentDeleted);
export const broadcastComponentLayersUpdated = inTenant(base.broadcastComponentLayersUpdated);
export const broadcastFontsChanged = inTenant(base.broadcastFontsChanged);
export const broadcastColorVariablesChanged = inTenant(base.broadcastColorVariablesChanged);
export const broadcastGlobalVariablesChanged = inTenant(base.broadcastGlobalVariablesChanged);
