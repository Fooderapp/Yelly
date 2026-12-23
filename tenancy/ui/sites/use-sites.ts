'use client';

import { useCallback, useEffect, useState } from 'react';

import { createBrowserClient } from '@/lib/supabase-browser';

import type { AccountPlan } from '../../memberships';
import type { SitesOverview } from '../../sites';

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.error) throw new Error(result.error || 'Something went wrong');
  return result.data as T;
}

/**
 * Open another site: the server makes it active, the browser refreshes its
 * session (so its token and realtime channels carry the new site), and the
 * editor reloads from scratch.
 */
export async function openSite(tenantId: string): Promise<void> {
  await api('/ycode/api/sites/switch', { method: 'POST', body: JSON.stringify({ tenant_id: tenantId }) });
  await refreshAndReload();
}

export async function createSite(input: { name: string }): Promise<void> {
  await api('/ycode/api/sites', { method: 'POST', body: JSON.stringify(input) });
  await refreshAndReload();
}

/** Delete the site; the account is then on another of its sites, or on the site list. */
export async function deleteSite(tenantId: string, name: string): Promise<void> {
  await api(`/ycode/api/sites/${tenantId}`, { method: 'DELETE', body: JSON.stringify({ name }) });
  await refreshAndReload();
}

async function refreshAndReload() {
  const client = await createBrowserClient();
  await client?.auth.refreshSession().catch(() => {});
  window.location.href = '/ycode';
}

/** Why the person can't create another site. */
export function blockedText(plan: AccountPlan): string {
  if (plan.blocked === 'suspended') return 'One of your sites is suspended. Contact Yelly to add new sites.';
  if (plan.blocked === 'limit') {
    return plan.site_limit === 0
      ? 'Your account can’t create sites of its own. Contact Yelly to add one.'
      : `You are using all ${plan.site_limit} sites of your account. Contact Yelly to add more.`;
  }
  return 'Your account needs an invitation to create a site.';
}

export function useSites(enabled = true) {
  const [data, setData] = useState<SitesOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    api<SitesOverview>('/ycode/api/sites')
      .then((d) => { setData(d); setError(null); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load sites'));
  }, []);

  useEffect(() => {
    if (enabled) reload();
  }, [enabled, reload]);

  return { data, error, reload };
}
