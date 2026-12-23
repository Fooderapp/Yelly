/**
 * Overlay of lib/settings-nav-items.ts (mapped in tsconfig "paths"; upstream
 * extracted this list so overlays can change it): adds Yelly's Domains and
 * Hosting pages and hides Updates, which customers cannot act on. Platform admins reach that page
 * from the "Update available" button (see check-updates.ts).
 */

import { SETTINGS_NAV_ITEMS as BASE, type SettingsNavItem } from '../lib/settings-nav-items';

export type { SettingsNavItem };

export const SETTINGS_NAV_ITEMS: SettingsNavItem[] = [
  ...BASE.slice(0, 1),
  { id: 'domains', label: 'Domains', path: '/ycode/settings/domains' },
  { id: 'hosting', label: 'Hosting', path: '/ycode/settings/hosting' },
  ...BASE.slice(1).filter((item) => item.id !== 'updates'),
];
