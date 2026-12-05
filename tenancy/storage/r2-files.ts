/**
 * Uploaded files (Ycode's `assets` storage bucket) in Cloudflare R2.
 *
 * Upstream talks to Supabase Storage through `client.storage.from('assets')`.
 * For a tenant, scope-client hands it this object instead: the same methods
 * and `{ data, error }` results, backed by the sites bucket in R2:
 *
 *   assets/<tenantId>/<path>   a file
 *
 * served publicly by the sites Worker at https://files.<sites domain>/<tenantId>/<path>
 * (egress from R2 is free; Supabase Storage bills it). Files uploaded before
 * the switch stay in Supabase until migrated (migrate.ts): reads and deletes
 * fall back to the Supabase copy.
 *
 * Switched on with YELLY_ASSETS_STORAGE=r2 (plus the R2 hosting variables).
 */

import type { S3Client } from '@aws-sdk/client-s3';

import { createR2Client, getHostingConfig, type HostingConfig } from '../hosting/r2';

export interface FilesConfig extends HostingConfig {
  filesHost: string;
}

export function getFilesConfig(env: Record<string, string | undefined> = process.env): FilesConfig | null {
  if (env.YELLY_ASSETS_STORAGE?.trim().toLowerCase() !== 'r2') return null;
  const hosting = getHostingConfig(env);
  if (!hosting?.sitesDomain) return null;
  const filesHost = env.YELLY_FILES_HOST?.trim().toLowerCase() || `files.${hosting.sitesDomain}`;
  return { ...hosting, filesHost };
}

export function fileKey(tenantId: string, path: string): string {
  const clean = path.replace(/^\/+/, '');
  if (!clean || clean.split('/').some((segment) => segment === '..' || segment === '.')) throw new Error(`Invalid path: ${path}`);
  return `assets/${tenantId}/${clean}`;
}

export function publicFileUrl(config: FilesConfig, tenantId: string, path: string): string {
  const encoded = path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
  return `https://${config.filesHost}/${tenantId}/${encoded}`;
}

type Result<T> = { data: T; error: null } | { data: null; error: { message: string; statusCode?: string } };

const ok = <T>(data: T): Result<T> => ({ data, error: null });
const fail = (error: unknown, statusCode?: string): Result<never> => ({
  data: null,
  error: { message: error instanceof Error ? error.message : String(error), statusCode },
});

/** The Supabase file API for this tenant, for files not moved to R2 yet. */
export interface LegacyFileApi {
  download(path: string): Promise<{ data: Blob | null; error: unknown }>;
  remove(paths: string[]): Promise<{ data: unknown; error: unknown }>;
}

interface UploadOptions {
  contentType?: string;
  cacheControl?: string;
  upsert?: boolean;
}

async function toBody(body: unknown): Promise<Uint8Array | string> {
  if (typeof body === 'string') return body;
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (typeof Blob !== 'undefined' && body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  if (body && typeof (body as { arrayBuffer?: unknown }).arrayBuffer === 'function') {
    return new Uint8Array(await (body as Blob).arrayBuffer());
  }
  throw new Error('Unsupported upload body');
}

/** Cache-Control for a stored file: Supabase-style seconds ("3600") or a full header. */
export function cacheHeader(cacheControl: string | undefined): string {
  if (!cacheControl) return 'public, max-age=3600';
  return /^\d+$/.test(cacheControl) ? `public, max-age=${cacheControl}` : cacheControl;
}

export function createR2FileApi(tenantId: string, config: FilesConfig, legacy?: LegacyFileApi, clientFactory = createR2Client) {
  let clientPromise: Promise<S3Client> | null = null;
  const client = () => (clientPromise ??= clientFactory(config));
  const s3 = () => import('@aws-sdk/client-s3');

  const exists = async (path: string): Promise<boolean> => {
    const { HeadObjectCommand } = await s3();
    try {
      await (await client()).send(new HeadObjectCommand({ Bucket: config.bucket, Key: fileKey(tenantId, path) }));
      return true;
    } catch {
      return false;
    }
  };

  const put = async (path: string, body: unknown, options: UploadOptions = {}, allowOverwrite = false) => {
    try {
      if (!allowOverwrite && !options.upsert && await exists(path)) return fail('The resource already exists', '409');
      const { PutObjectCommand } = await s3();
      await (await client()).send(new PutObjectCommand({
        Bucket: config.bucket,
        Key: fileKey(tenantId, path),
        Body: await toBody(body),
        ContentType: options.contentType || 'application/octet-stream',
        CacheControl: cacheHeader(options.cacheControl),
      }));
      return ok({ id: fileKey(tenantId, path), path, fullPath: `assets/${path}` });
    } catch (error) {
      return fail(error);
    }
  };

  return {
    upload: (path: string, body: unknown, options?: UploadOptions) => put(path, body, options),
    update: (path: string, body: unknown, options?: UploadOptions) => put(path, body, options, true),

    getPublicUrl: (path: string) => ({ data: { publicUrl: publicFileUrl(config, tenantId, path) } }),

    /** Browser uploads of large files go straight to R2 (needs CORS on the bucket). */
    async createSignedUploadUrl(path: string) {
      try {
        const [{ PutObjectCommand }, { getSignedUrl }] = await Promise.all([s3(), import('@aws-sdk/s3-request-presigner')]);
        const signedUrl = await getSignedUrl(await client(), new PutObjectCommand({
          Bucket: config.bucket, Key: fileKey(tenantId, path), CacheControl: cacheHeader(undefined),
        }), { expiresIn: 3600, signableHeaders: new Set(['host']) });
        return ok({ signedUrl, token: '', path });
      } catch (error) {
        return fail(error);
      }
    },

    async createSignedUrl(path: string) {
      return ok({ signedUrl: publicFileUrl(config, tenantId, path) });
    },

    async createSignedUrls(paths: string[]) {
      return ok(paths.map((path) => ({ path, signedUrl: publicFileUrl(config, tenantId, path), error: null })));
    },

    async download(path: string) {
      try {
        const { GetObjectCommand } = await s3();
        const res = await (await client()).send(new GetObjectCommand({ Bucket: config.bucket, Key: fileKey(tenantId, path) }));
        const bytes = await res.Body!.transformToByteArray();
        return ok(new Blob([bytes as BlobPart], { type: res.ContentType || 'application/octet-stream' }));
      } catch (error) {
        if (legacy) {
          const fallback = await legacy.download(path);
          if (!fallback.error && fallback.data) return ok(fallback.data);
        }
        return fail(error, '404');
      }
    },

    async exists(path: string) {
      return ok(await exists(path));
    },

    async remove(paths: string[]) {
      try {
        if (paths.length) {
          const { DeleteObjectsCommand } = await s3();
          for (let i = 0; i < paths.length; i += 1000) {
            await (await client()).send(new DeleteObjectsCommand({
              Bucket: config.bucket,
              Delete: { Objects: paths.slice(i, i + 1000).map((p) => ({ Key: fileKey(tenantId, p) })), Quiet: true },
            }));
          }
        }
        // Copies still in Supabase (not migrated) go too.
        if (legacy) await legacy.remove(paths).catch(() => {});
        return ok(paths.map((name) => ({ name })));
      } catch (error) {
        return fail(error);
      }
    },

    async list(prefix = '', options: { limit?: number; offset?: number } = {}) {
      try {
        const { ListObjectsV2Command } = await s3();
        const base = fileKey(tenantId, prefix ? `${prefix.replace(/\/+$/, '')}/` : '');
        const res = await (await client()).send(new ListObjectsV2Command({ Bucket: config.bucket, Prefix: base, MaxKeys: 1000 }));
        const items = (res.Contents ?? []).map((o) => ({
          name: o.Key!.slice(base.length),
          id: o.Key!,
          updated_at: o.LastModified?.toISOString() ?? null,
          metadata: { size: o.Size ?? 0 },
        })).filter((o) => o.name);
        const offset = options.offset ?? 0;
        return ok(items.slice(offset, offset + (options.limit ?? 100)));
      } catch (error) {
        return fail(error);
      }
    },

    async copy(from: string, to: string) {
      try {
        const { CopyObjectCommand } = await s3();
        await (await client()).send(new CopyObjectCommand({
          Bucket: config.bucket,
          CopySource: `${config.bucket}/${fileKey(tenantId, from).split('/').map(encodeURIComponent).join('/')}`,
          Key: fileKey(tenantId, to),
        }));
        return ok({ path: to });
      } catch (error) {
        return fail(error);
      }
    },

    async move(from: string, to: string) {
      const copied = await this.copy(from, to);
      if (copied.error) return copied;
      await this.remove([from]);
      return ok({ message: 'Successfully moved' });
    },
  };
}
