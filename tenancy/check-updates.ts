/**
 * Overlay of lib/updates/check-updates.ts (mapped in tsconfig "paths").
 *
 * Customers share this installation and cannot update it, so only platform
 * admins (YELLY_PLATFORM_ADMINS) hear about new Ycode releases.
 */

import { checkForUpdates as checkUpstream, type CheckUpdatesResult } from '../lib/updates/check-updates';

import { getPlatformAdmin } from './platform-auth';

export type { CheckUpdatesResult };

export async function checkForUpdates(currentVersion: string): Promise<CheckUpdatesResult> {
  const admin = await getPlatformAdmin().catch(() => null);
  if (!admin) return { available: false, currentVersion };
  return checkUpstream(currentVersion);
}
