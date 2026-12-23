/**
 * Yelly hosting on Cloudflare: published sites live in one R2 bucket and a
 * Worker (cloudflare/sites-worker) serves them by hostname.
 *
 * Bucket layout:
 *   sites/<tenantId>/<path>          the site's files (index.html, a/..., ...)
 *   sites/<tenantId>/_manifest.json  keys of the last publish, to remove stale files
 *   hosts/<hostname>                 {"tenantId": "...", "redirectTo"?: "www.example.hu"}:
 *                                    which site a hostname serves, or where it redirects;
 *                                    {"suspended": true} while the site is offline (availability.ts)
 *   versions/<tenantId>/...          earlier publishes (versions.ts)
 */

import type { S3Client } from '@aws-sdk/client-s3';

import type { OutputFile, Writer } from '@/lib/apps/static-export/writers/types';

export interface HostingConfig {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** Domain whose subdomains the Worker serves, e.g. "yellysites.hu". */
  sitesDomain: string;
}

/** Hosting settings from the environment, or null when hosting is not set up. */
export function getHostingConfig(env: Record<string, string | undefined> = process.env): HostingConfig | null {
  const config = {
    accountId: env.YELLY_R2_ACCOUNT_ID?.trim() ?? '',
    accessKeyId: env.YELLY_R2_ACCESS_KEY_ID?.trim() ?? '',
    secretAccessKey: env.YELLY_R2_SECRET_ACCESS_KEY?.trim() ?? '',
    bucket: env.YELLY_R2_BUCKET?.trim() || 'yelly-sites',
    sitesDomain: env.YELLY_SITES_DOMAIN?.trim().toLowerCase().replace(/^\.+|\/+$/g, '') ?? '',
  };
  if (!config.accountId || !config.accessKeyId || !config.secretAccessKey || !config.sitesDomain) return null;
  return config;
}

/** The free address every workspace gets: https://<slug>.<sitesDomain> */
export function defaultSiteHost(slug: string, config: HostingConfig): string {
  return `${slug}.${config.sitesDomain}`;
}

export function siteKey(tenantId: string, key: string): string {
  const clean = key.replace(/^\/+/, '');
  if (clean.split('/').some((segment) => segment === '..')) throw new Error(`Invalid key: ${key}`);
  return `sites/${tenantId}/${clean}`;
}

/** HTML must revalidate so a publish shows at once; everything else can be cached. */
export function cacheControlFor(key: string): string {
  return /\.html?$/.test(key) || key.endsWith('.xml') || key.endsWith('.txt')
    ? 'public, max-age=0, must-revalidate'
    : 'public, max-age=86400';
}

export async function createR2Client(config: HostingConfig): Promise<S3Client> {
  const { S3Client } = await import('@aws-sdk/client-s3');
  return new S3Client({
    region: 'auto',
    endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  });
}

async function readManifest(client: S3Client, config: HostingConfig, tenantId: string): Promise<string[]> {
  const { GetObjectCommand } = await import('@aws-sdk/client-s3');
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: siteKey(tenantId, '_manifest.json') }));
    const parsed = JSON.parse((await res.Body?.transformToString()) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

/** Keys in the previous publish that the new one no longer has. */
export function staleKeys(previous: string[], current: string[]): string[] {
  const keep = new Set(current);
  return previous.filter((key) => !keep.has(key));
}

/**
 * A static-export Writer that uploads into the tenant's folder, then removes
 * files the new publish no longer has.
 */
export function createR2SiteWriter(config: HostingConfig, tenantId: string): Writer {
  return {
    // The engine only uses the name in log and error messages.
    name: 's3',
    async flush(files: OutputFile[]) {
      const { PutObjectCommand, DeleteObjectsCommand } = await import('@aws-sdk/client-s3');
      const client = await createR2Client(config);
      const previous = await readManifest(client, config, tenantId);

      let written = 0;
      const queue = [...files];
      const workers = Array.from({ length: Math.min(8, queue.length) }, async () => {
        for (let file = queue.shift(); file; file = queue.shift()) {
          await client.send(new PutObjectCommand({
            Bucket: config.bucket,
            Key: siteKey(tenantId, file.key),
            Body: file.body,
            ContentType: file.contentType,
            CacheControl: cacheControlFor(file.key),
          }));
          written++;
        }
      });
      await Promise.all(workers);

      const current = files.map((f) => f.key);
      const stale = staleKeys(previous, current);
      for (let i = 0; i < stale.length; i += 1000) {
        await client.send(new DeleteObjectsCommand({
          Bucket: config.bucket,
          Delete: { Objects: stale.slice(i, i + 1000).map((key) => ({ Key: siteKey(tenantId, key) })) },
        }));
      }

      await client.send(new PutObjectCommand({
        Bucket: config.bucket,
        Key: siteKey(tenantId, '_manifest.json'),
        Body: JSON.stringify(current),
        ContentType: 'application/json',
      }));

      return written;
    },
  };
}

/**
 * Point a hostname at a tenant's site. With redirectTo, the Worker sends
 * visitors on to that hostname instead (e.g. example.hu → www.example.hu).
 */
export async function mapHost(
  config: HostingConfig, hostname: string, tenantId: string, options: { redirectTo?: string | null } = {},
): Promise<void> {
  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  const client = await createR2Client(config);
  await client.send(new PutObjectCommand({
    Bucket: config.bucket,
    Key: `hosts/${hostname.toLowerCase()}`,
    Body: JSON.stringify(options.redirectTo ? { tenantId, redirectTo: options.redirectTo } : { tenantId }),
    ContentType: 'application/json',
  }));
}

/** Stop serving a hostname. */
export async function unmapHost(config: HostingConfig, hostname: string): Promise<void> {
  const { DeleteObjectCommand } = await import('@aws-sdk/client-s3');
  const client = await createR2Client(config);
  await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: `hosts/${hostname.toLowerCase()}` }));
}
