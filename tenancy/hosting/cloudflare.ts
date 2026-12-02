/**
 * Cloudflare for SaaS: customers' own domains as custom hostnames on the
 * sites zone. Cloudflare issues the certificate once the domain points at
 * us (HTTP validation through the CNAME), and the sites Worker, routed on
 * every hostname of the zone, serves them.
 *
 * Env: YELLY_CF_API_TOKEN (zone permission "SSL and Certificates: Edit"),
 * YELLY_CF_ZONE_ID (the sites zone), YELLY_CNAME_TARGET (what customers
 * point their CNAME at; default cname.<YELLY_SITES_DOMAIN>).
 */

export interface SaasConfig {
  apiToken: string;
  zoneId: string;
  cnameTarget: string;
}

export function getSaasConfig(env: Record<string, string | undefined> = process.env): SaasConfig | null {
  const apiToken = env.YELLY_CF_API_TOKEN?.trim() ?? '';
  const zoneId = env.YELLY_CF_ZONE_ID?.trim() ?? '';
  const sitesDomain = env.YELLY_SITES_DOMAIN?.trim().toLowerCase().replace(/^\.+|\/+$/g, '') ?? '';
  const cnameTarget = env.YELLY_CNAME_TARGET?.trim().toLowerCase() || (sitesDomain ? `cname.${sitesDomain}` : '');
  if (!apiToken || !zoneId || !cnameTarget) return null;
  return { apiToken, zoneId, cnameTarget };
}

/** The parts of a Cloudflare custom hostname we use. */
export interface CustomHostname {
  id: string;
  hostname: string;
  status: string;
  ssl?: {
    status?: string;
    validation_errors?: Array<{ message?: string }>;
    validation_records?: Array<{ txt_name?: string; txt_value?: string; http_url?: string; http_body?: string }>;
  };
  ownership_verification?: { type?: string; name?: string; value?: string };
  verification_errors?: string[];
}

export class CloudflareError extends Error {
  constructor(message: string, readonly status = 502, readonly code?: number) {
    super(message);
  }
}

async function call<T>(config: SaasConfig, method: string, path: string, body?: unknown, fetchImpl: typeof fetch = fetch): Promise<T> {
  const response = await fetchImpl(`https://api.cloudflare.com/client/v4/zones/${config.zoneId}${path}`, {
    method,
    headers: { Authorization: `Bearer ${config.apiToken}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json().catch(() => ({})) as { success?: boolean; result?: T; errors?: Array<{ code?: number; message?: string }> };
  if (!response.ok || json.success === false) {
    const first = json.errors?.[0];
    throw new CloudflareError(first?.message || `Cloudflare error (${response.status})`, response.status === 404 ? 404 : 502, first?.code);
  }
  return json.result as T;
}

export function createCustomHostname(config: SaasConfig, hostname: string, fetchImpl?: typeof fetch): Promise<CustomHostname> {
  return call(config, 'POST', '/custom_hostnames', {
    hostname,
    ssl: { method: 'http', type: 'dv', settings: { min_tls_version: '1.2' } },
  }, fetchImpl);
}

export function getCustomHostname(config: SaasConfig, id: string, fetchImpl?: typeof fetch): Promise<CustomHostname> {
  return call(config, 'GET', `/custom_hostnames/${encodeURIComponent(id)}`, undefined, fetchImpl);
}

/** Ask Cloudflare to check again now (it otherwise retries on a backoff). */
export function recheckCustomHostname(config: SaasConfig, id: string, fetchImpl?: typeof fetch): Promise<CustomHostname> {
  return call(config, 'PATCH', `/custom_hostnames/${encodeURIComponent(id)}`, {
    ssl: { method: 'http', type: 'dv' },
  }, fetchImpl);
}

export async function deleteCustomHostname(config: SaasConfig, id: string, fetchImpl?: typeof fetch): Promise<void> {
  try {
    await call(config, 'DELETE', `/custom_hostnames/${encodeURIComponent(id)}`, undefined, fetchImpl);
  } catch (error) {
    if (!(error instanceof CloudflareError && error.status === 404)) throw error;
  }
}

/** Our status for a custom hostname: serving, waiting for DNS, or stuck. */
export function domainStatus(ch: CustomHostname): { status: 'pending' | 'active' | 'error'; error: string | null } {
  if (ch.status === 'active' && ch.ssl?.status === 'active') return { status: 'active', error: null };
  if (['blocked', 'moved', 'deleted'].includes(ch.status)) {
    return { status: 'error', error: ch.status === 'moved' ? 'The domain no longer points to Yelly.' : `Cloudflare: ${ch.status}` };
  }
  const message = ch.verification_errors?.[0] || ch.ssl?.validation_errors?.[0]?.message || null;
  return { status: 'pending', error: message };
}
