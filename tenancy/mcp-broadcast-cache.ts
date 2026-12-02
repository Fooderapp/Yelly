/**
 * Must be imported before `lib/mcp/broadcast` (see mcp-broadcast.ts).
 *
 * Upstream caches one Realtime channel per channel name in
 * `globalThis.__mcpBroadcastChannels`. Names like 'pages:updates' are the
 * same for every tenant, so a shared cache would hand tenant B the channel
 * opened for tenant A. This puts a Map there that keys every entry by the
 * tenant of the broadcast in progress.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

export const broadcastTenant = new AsyncLocalStorage<string>();

class TenantKeyedMap<V> extends Map<string, V> {
  private key(name: string): string {
    return `${broadcastTenant.getStore() ?? 'none'}|${name}`;
  }
  get(name: string) {
    return super.get(this.key(name));
  }
  set(name: string, value: V) {
    return super.set(this.key(name), value);
  }
  has(name: string) {
    return super.has(this.key(name));
  }
  delete(name: string) {
    return super.delete(this.key(name));
  }
}

const g = globalThis as unknown as { __mcpBroadcastChannels?: Map<string, unknown> };
if (!(g.__mcpBroadcastChannels instanceof TenantKeyedMap)) {
  g.__mcpBroadcastChannels = new TenantKeyedMap();
}
