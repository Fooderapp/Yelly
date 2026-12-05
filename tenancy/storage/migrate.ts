/**
 * Move a site's files from Supabase Storage to R2: assets, custom fonts and
 * component thumbnails. Each file is fetched from its current public URL,
 * written to R2 under the same path, and its row(s) point at the files host
 * afterwards. Runs in batches within a time budget; call again until
 * `remaining` is 0. Files already on the files host are skipped, so it is
 * safe to repeat. The Supabase copies stay (delete them once all is well).
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { PlatformError } from '../platform';
import { getTenantSupabaseAdmin } from '../supabase-server';
import { createR2FileApi, getFilesConfig, publicFileUrl, type FilesConfig } from './r2-files';

interface Job {
  table: 'assets' | 'fonts' | 'components';
  urlColumn: 'public_url' | 'url' | 'thumbnail_url';
  /** Rows sharing this value are updated together (draft + published copies). */
  matchColumn: 'storage_path' | 'id';
  matchValue: string;
  path: string;
  url: string;
  contentType: string | null;
  cacheControl: string;
}

export interface MigrateResult {
  moved: number;
  failed: Array<{ path: string; error: string }>;
  remaining: number;
}

const LONG_CACHE = 'public, max-age=31536000, immutable';

/** The storage path inside the tenant from a Supabase public URL, if it is one. */
export function pathFromSupabaseUrl(url: string, tenantId: string): string | null {
  const match = url.match(/\/storage\/v1\/object\/public\/assets\/(.+?)(?:\?.*)?$/);
  if (!match) return null;
  const path = decodeURIComponent(match[1]);
  return path.startsWith(`${tenantId}/`) ? path.slice(tenantId.length + 1) : path;
}

async function pendingJobs(client: SupabaseClient, tenantId: string, config: FilesConfig): Promise<Job[]> {
  const onFilesHost = (url: string | null) => !!url && url.startsWith(`https://${config.filesHost}/`);
  const jobs: Job[] = [];
  const seen = new Set<string>();

  const { data: assets } = await client.from('assets').select('storage_path, public_url, mime_type').not('storage_path', 'is', null);
  for (const a of assets ?? []) {
    if (!a.public_url || onFilesHost(a.public_url) || seen.has(`a:${a.storage_path}`)) continue;
    seen.add(`a:${a.storage_path}`);
    jobs.push({
      table: 'assets', urlColumn: 'public_url', matchColumn: 'storage_path', matchValue: a.storage_path,
      path: a.storage_path, url: a.public_url, contentType: a.mime_type, cacheControl: LONG_CACHE,
    });
  }

  const { data: fonts } = await client.from('fonts').select('storage_path, url').not('storage_path', 'is', null);
  for (const f of fonts ?? []) {
    if (!f.url || onFilesHost(f.url) || seen.has(`f:${f.storage_path}`)) continue;
    seen.add(`f:${f.storage_path}`);
    jobs.push({
      table: 'fonts', urlColumn: 'url', matchColumn: 'storage_path', matchValue: f.storage_path,
      path: f.storage_path, url: f.url, contentType: null, cacheControl: LONG_CACHE,
    });
  }

  const { data: components } = await client.from('components').select('id, thumbnail_url').not('thumbnail_url', 'is', null);
  for (const c of components ?? []) {
    if (onFilesHost(c.thumbnail_url) || seen.has(`c:${c.id}`)) continue;
    const path = pathFromSupabaseUrl(c.thumbnail_url, tenantId);
    if (!path) continue;
    seen.add(`c:${c.id}`);
    jobs.push({
      table: 'components', urlColumn: 'thumbnail_url', matchColumn: 'id', matchValue: c.id,
      path, url: c.thumbnail_url, contentType: 'image/webp', cacheControl: '3600',
    });
  }
  return jobs;
}

export async function migrateTenantFiles(tenantId: string, options: { budgetMs?: number; fetchImpl?: typeof fetch } = {}): Promise<MigrateResult> {
  const config = getFilesConfig();
  if (!config) throw new PlatformError('R2 file storage is not switched on (YELLY_ASSETS_STORAGE=r2)', 503);
  const client = await getTenantSupabaseAdmin(tenantId);
  if (!client) throw new PlatformError('Supabase is not configured', 503);

  const fetchImpl = options.fetchImpl ?? fetch;
  const deadline = Date.now() + (options.budgetMs ?? 45_000);
  const files = createR2FileApi(tenantId, config);
  const jobs = await pendingJobs(client, tenantId, config);
  const result: MigrateResult = { moved: 0, failed: [], remaining: 0 };

  let index = 0;
  for (; index < jobs.length && Date.now() < deadline; index++) {
    const job = jobs[index];
    try {
      const response = await fetchImpl(job.url);
      if (!response.ok) throw new Error(`download failed (${response.status})`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const contentType = job.contentType || response.headers.get('content-type') || 'application/octet-stream';
      const put = await files.update(job.path, bytes, { contentType, cacheControl: job.cacheControl });
      if (put.error) throw new Error(put.error.message);
      const { error } = await client.from(job.table)
        .update({ [job.urlColumn]: publicFileUrl(config, tenantId, job.path) })
        .eq(job.matchColumn, job.matchValue);
      if (error) throw new Error(error.message);
      result.moved++;
    } catch (error) {
      result.failed.push({ path: job.path, error: error instanceof Error ? error.message : String(error) });
    }
  }
  result.remaining = jobs.length - index;
  return result;
}
