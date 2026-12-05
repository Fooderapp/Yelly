/**
 * Snapshots of a site for the site card, when the host won't frame the site.
 *
 * Claude frames embedded sites for custom connectors only in some
 * organizations and conversations, so the card falls back to a picture of the
 * page: Cloudflare Browser Rendering takes it, R2 keeps it (served by the
 * files host, which the card may load images from), keyed by the site's
 * version so an unchanged page is not shot twice.
 *
 * Needs an API token with "Browser Rendering - Edit" (YELLY_CF_BROWSER_TOKEN,
 * else YELLY_CF_API_TOKEN) and the account id (YELLY_CF_ACCOUNT_ID, else the
 * R2 one).
 */

import { createHash } from 'node:crypto';

import { createR2Client } from '../hosting/r2';
import { fileKey, getFilesConfig, publicFileUrl, type FilesConfig } from '../storage/r2-files';

export interface BrowserConfig {
  accountId: string;
  token: string;
}

export function getBrowserConfig(env: Record<string, string | undefined> = process.env): BrowserConfig | null {
  const accountId = (env.YELLY_CF_ACCOUNT_ID || env.YELLY_R2_ACCOUNT_ID || '').trim();
  const token = (env.YELLY_CF_BROWSER_TOKEN || env.YELLY_CF_API_TOKEN || '').trim();
  return accountId && token ? { accountId, token } : null;
}

export const SHOT_WIDTH = 1280;

/** Where a snapshot is kept: one file per site, view, page and version. */
export function snapshotPath(mode: 'draft' | 'live', path: string, version: string): string {
  const id = createHash('sha256').update(`${mode}\n${path}\n${version}`).digest('hex').slice(0, 24);
  return `_yelly/snapshots/${id}.jpg`;
}

type Fetch = typeof fetch;

/** A full-page JPEG of the address. */
export async function takeScreenshot(config: BrowserConfig, url: string, fetchImpl: Fetch = fetch): Promise<Uint8Array> {
  const body = JSON.stringify({
    url,
    viewport: { width: SHOT_WIDTH, height: 800 },
    screenshotOptions: { fullPage: true, type: 'jpeg', quality: 70 },
    gotoOptions: { waitUntil: 'networkidle0', timeout: 30000 },
  });
  let last = '';
  // The API was renamed; try the documented path first, then the new one.
  for (const endpoint of ['browser-rendering', 'browser-run']) {
    const res = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${config.accountId}/${endpoint}/screenshot`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
      body,
    });
    if (res.ok && (res.headers.get('content-type') ?? '').startsWith('image/')) {
      return new Uint8Array(await res.arrayBuffer());
    }
    last = `${res.status} ${(await res.text().catch(() => '')).slice(0, 300)}`;
    if (res.status !== 404) break;
  }
  throw new Error(`Snapshot failed: ${last}`);
}

async function stored(config: FilesConfig, key: string): Promise<boolean> {
  const { HeadObjectCommand } = await import('@aws-sdk/client-s3');
  const client = await createR2Client(config);
  try {
    await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
    return true;
  } catch {
    return false;
  }
}

/**
 * The snapshot's address: a file on the files host when R2 files are set up
 * (reused while the version is the same), else a data URL.
 */
export async function siteSnapshot(input: {
  tenantId: string;
  mode: 'draft' | 'live';
  path: string;
  version: string;
  url: string;
}, deps: { browser?: BrowserConfig | null; files?: FilesConfig | null; fetchImpl?: Fetch } = {}): Promise<string> {
  const browser = deps.browser === undefined ? getBrowserConfig() : deps.browser;
  if (!browser) throw new Error('Snapshots are not set up (YELLY_CF_BROWSER_TOKEN)');
  const files = deps.files === undefined ? getFilesConfig() : deps.files;
  const path = snapshotPath(input.mode, input.path, input.version);

  if (files && await stored(files, fileKey(input.tenantId, path))) return publicFileUrl(files, input.tenantId, path);

  const image = await takeScreenshot(browser, input.url, deps.fetchImpl);
  if (!files) return `data:image/jpeg;base64,${Buffer.from(image).toString('base64')}`;

  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  const client = await createR2Client(files);
  await client.send(new PutObjectCommand({
    Bucket: files.bucket,
    Key: fileKey(input.tenantId, path),
    Body: image,
    ContentType: 'image/jpeg',
    CacheControl: 'public, max-age=31536000, immutable',
  }));
  return publicFileUrl(files, input.tenantId, path);
}
