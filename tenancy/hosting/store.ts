/**
 * The few object-storage calls hosting makes, so versions and suspension can
 * be tested without R2. A missing object is null; any other failure throws,
 * because "could not read" must never look like "nothing there".
 */

import { createR2Client, type HostingConfig } from './r2';

export interface SiteStore {
  get(key: string): Promise<string | null>;
  put(key: string, body: string | Buffer, contentType: string, cacheControl?: string): Promise<void>;
  copy(from: string, to: string, contentType: string, cacheControl: string): Promise<void>;
  remove(keys: string[]): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

export async function createR2Store(config: HostingConfig): Promise<SiteStore> {
  const s3 = await import('@aws-sdk/client-s3');
  const client = await createR2Client(config);
  const Bucket = config.bucket;
  return {
    async get(key) {
      try {
        const res = await client.send(new s3.GetObjectCommand({ Bucket, Key: key }));
        return (await res.Body?.transformToString()) ?? '';
      } catch (error) {
        if ((error as { name?: string }).name === 'NoSuchKey') return null;
        throw error;
      }
    },
    async put(key, body, contentType, cacheControl) {
      await client.send(new s3.PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType, CacheControl: cacheControl }));
    },
    async copy(from, to, contentType, cacheControl) {
      await client.send(new s3.CopyObjectCommand({
        Bucket, Key: to, CopySource: `${Bucket}/${from.split('/').map(encodeURIComponent).join('/')}`,
        MetadataDirective: 'REPLACE', ContentType: contentType, CacheControl: cacheControl,
      }));
    },
    async remove(keys) {
      for (let i = 0; i < keys.length; i += 1000) {
        const res = await client.send(new s3.DeleteObjectsCommand({
          Bucket, Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })) },
        }));
        if (res.Errors?.length) throw new Error(`Could not delete ${res.Errors.length} file(s)`);
      }
    },
    async list(prefix) {
      const keys: string[] = [];
      let ContinuationToken: string | undefined;
      do {
        const res = await client.send(new s3.ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken }));
        for (const o of res.Contents ?? []) if (o.Key) keys.push(o.Key);
        ContinuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
      } while (ContinuationToken);
      return keys;
    },
  };
}

/** Run a job for every item, a few at a time. */
export async function eachLimit<T>(items: T[], limit: number, job: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await job(queue.shift() as T);
  }));
}
