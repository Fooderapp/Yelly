/**
 * Published versions of a site, so an earlier one can be put back live.
 *
 *   versions/<tenantId>/blobs/<sha256>   file contents, each stored once
 *   versions/<tenantId>/v/<id>.json      a version: which file has which contents
 *   versions/<tenantId>/current.json     the version that is live now
 *
 * The id is the time of publishing (UTC), so ids sort by age. Restoring
 * changes only the live site: the editor keeps its content, and the next
 * Publish puts that live again.
 */

import { createHash } from 'crypto';

import type { OutputFile } from '@/lib/apps/static-export/writers/types';

import { PlatformError } from '../platform';
import { cacheControlFor, siteKey, staleKeys } from './r2';
import { eachLimit, type SiteStore } from './store';

export const KEEP_VERSIONS = 10;
const ID_RE = /^\d{8}T\d{9}Z$/;

interface VersionFile { key: string; hash: string; type: string }

export interface SiteVersion {
  id: string;
  published_at: string;
  current: boolean;
}

const root = (tenantId: string) => `versions/${tenantId}/`;
const blobKey = (tenantId: string, hash: string) => `${root(tenantId)}blobs/${hash}`;
const versionKey = (tenantId: string, id: string) => `${root(tenantId)}v/${id}.json`;

export const versionId = (now: Date): string => now.toISOString().replace(/[-:.]/g, '');
const timeOf = (id: string) => id.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z$/, '$1-$2-$3T$4:$5:$6.$7Z');

async function readFiles(store: SiteStore, tenantId: string, id: string): Promise<VersionFile[] | null> {
  const raw = await store.get(versionKey(tenantId, id));
  return raw === null ? null : (JSON.parse(raw) as { files: VersionFile[] }).files;
}

async function ids(store: SiteStore, tenantId: string): Promise<string[]> {
  const prefix = `${root(tenantId)}v/`;
  return (await store.list(prefix))
    .map((key) => key.slice(prefix.length).replace(/\.json$/, ''))
    .filter((id) => ID_RE.test(id)).sort().reverse();
}

async function currentId(store: SiteStore, tenantId: string): Promise<string | null> {
  const raw = await store.get(`${root(tenantId)}current.json`);
  return raw === null ? null : (JSON.parse(raw) as { id: string }).id;
}

const setCurrent = (store: SiteStore, tenantId: string, id: string) =>
  store.put(`${root(tenantId)}current.json`, JSON.stringify({ id }), 'application/json');

/** Keep what was just published, and drop the oldest versions beyond KEEP_VERSIONS. */
export async function saveVersion(store: SiteStore, tenantId: string, files: OutputFile[], now = new Date()): Promise<string> {
  const id = versionId(now);
  const before = await ids(store, tenantId);
  const known = new Set<string>();
  const kept = new Map<string, VersionFile[]>();
  for (const old of before) {
    const list = await readFiles(store, tenantId, old) ?? [];
    kept.set(old, list);
    for (const f of list) known.add(f.hash);
  }

  const hashed = files.map((file) => ({ file, hash: createHash('sha256').update(file.body).digest('hex') }));
  const fresh = [...new Map(hashed.filter(({ hash }) => !known.has(hash)).map((h) => [h.hash, h.file])).entries()];
  await eachLimit(fresh, 8, ([hash, file]) => store.put(blobKey(tenantId, hash), file.body, file.contentType));

  // Written last: a version is listed only once all of its files are there.
  const own = hashed.map(({ file, hash }) => ({ key: file.key, hash, type: file.contentType }));
  await store.put(versionKey(tenantId, id), JSON.stringify({ files: own }), 'application/json');
  await setCurrent(store, tenantId, id);

  const dropped = before.filter((old) => old !== id).slice(KEEP_VERSIONS - 1);
  if (dropped.length) {
    const used = new Set(own.map((f) => f.hash));
    for (const [old, list] of kept) if (!dropped.includes(old)) for (const f of list) used.add(f.hash);
    const unused = new Set(dropped.flatMap((old) => (kept.get(old) ?? []).map((f) => f.hash)).filter((h) => !used.has(h)));
    await store.remove(dropped.map((old) => versionKey(tenantId, old)));
    await store.remove([...unused].map((hash) => blobKey(tenantId, hash)));
  }
  return id;
}

export async function listVersions(store: SiteStore, tenantId: string): Promise<SiteVersion[]> {
  const [all, current] = await Promise.all([ids(store, tenantId), currentId(store, tenantId)]);
  return all.map((id) => ({ id, published_at: timeOf(id), current: id === current }));
}

/** Put an earlier version live again. */
export async function restoreVersion(store: SiteStore, tenantId: string, id: string): Promise<SiteVersion[]> {
  const files = ID_RE.test(id) ? await readFiles(store, tenantId, id) : null;
  if (!files) throw new PlatformError('This version is no longer available', 404);

  const manifest = siteKey(tenantId, '_manifest.json');
  const previous = JSON.parse(await store.get(manifest) ?? '[]') as string[];
  const put = (f: VersionFile) => store.copy(blobKey(tenantId, f.hash), siteKey(tenantId, f.key), f.type, cacheControlFor(f.key));
  // Styles and images first, so no page is live before what it needs.
  const isPage = (f: VersionFile) => /\.html?$/.test(f.key);
  const current = files.map((f) => f.key);
  // Until this finishes, the manifest covers both, so an interrupted restore leaves nothing behind.
  await store.put(manifest, JSON.stringify([...new Set([...previous, ...current])]), 'application/json');
  await eachLimit(files.filter((f) => !isPage(f)), 8, put);
  await eachLimit(files.filter(isPage), 8, put);
  await store.remove(staleKeys(previous, current).map((key) => siteKey(tenantId, key)));
  await store.put(manifest, JSON.stringify(current), 'application/json');
  await setCurrent(store, tenantId, id);
  return listVersions(store, tenantId);
}
