/**
 * Must be imported before `lib/mcp/broadcast` (see mcp-broadcast.ts).
 *
 * Upstream caches one subscribed (websocket) Realtime channel per name in
 * `globalThis.__mcpBroadcastChannels` and sends on it. That suits a
 * long-running server, but on Vercel each request runs in a short-lived
 * function: a cached socket goes stale between invocations and its messages
 * are dropped silently, so the open editor never hears about MCP edits.
 *
 * This puts a Map there that, for any channel name, hands upstream a stand-in
 * whose send() posts the message over Realtime's HTTP broadcast endpoint
 * (no socket, no subscribe), on the tenant's own channel: the scoped admin
 * client puts `t:<tenantId>:` in front of the name, as the browser does.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import { getTenantSupabaseAdmin } from './supabase-server';

export const broadcastTenant = new AsyncLocalStorage<string>();

interface BroadcastMessage {
  type?: string;
  event: string;
  payload: Record<string, unknown>;
}

/** Where the tenant's client comes from (swappable in tests). */
export const broadcastClient = { get: getTenantSupabaseAdmin };

/** What upstream's broadcast() uses of a channel: send(). */
function httpChannel(tenantId: string, name: string) {
  return {
    async send(message: BroadcastMessage) {
      const client = await broadcastClient.get(tenantId);
      if (!client) throw new Error('No tenant client for broadcast');
      await client.channel(name).httpSend(message.event, message.payload);
      return 'ok';
    },
  };
}

class HttpChannelMap extends Map<string, unknown> {
  get(name: string) {
    const tenantId = broadcastTenant.getStore();
    // Without a tenant there is no channel to send on: upstream then logs and moves on.
    if (!tenantId || tenantId === 'none') return Promise.reject(new Error('No tenant for broadcast'));
    return Promise.resolve(httpChannel(tenantId, name));
  }
  set(_name: string, _value: unknown) {
    return this;
  }
  has(_name: string) {
    return true;
  }
  delete(_name: string) {
    return true;
  }
}

const g = globalThis as unknown as { __mcpBroadcastChannels?: Map<string, unknown> };
if (!(g.__mcpBroadcastChannels instanceof HttpChannelMap)) {
  g.__mcpBroadcastChannels = new HttpChannelMap();
}
