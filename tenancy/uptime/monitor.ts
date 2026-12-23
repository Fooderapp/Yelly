/**
 * Checks every active site from the outside and emails the operators
 * (YELLY_PLATFORM_ADMINS) when one goes down or comes back.
 *
 * Runs on GET /api/cron/uptime, called every five minutes by the sites
 * Worker's cron trigger. A site is watched from its first successful check, so
 * one that was never published raises no alarm; it counts as down after two
 * failed runs in a row. The same run makes sure suspended and deleted sites
 * really are off the web, should that have failed earlier.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import nodemailer from 'nodemailer';

import { getPlatformMailer } from '../forms/notify';
import { hostsOf, isServed, takeOffline } from '../hosting/availability';
import { eachLimit } from '../hosting/store';
import { platformAdminEmails } from '../platform-admins';
import type { Hosting } from '../site-status';

const FAILURES_BEFORE_ALERT = 2;

export interface UptimeRow {
  tenant_id: string;
  url: string;
  up: boolean;
  failures: number;
  reason: string | null;
  down_since: string | null;
  alerted: boolean;
  checked_at: string;
}

/** null when the page answers, otherwise what went wrong. */
export type Probe = (url: string) => Promise<string | null>;

export const probe: Probe = async (url) => {
  try {
    const res = await fetch(url, {
      redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(8000),
      headers: { 'user-agent': 'Yelly uptime check', accept: 'text/html' },
    });
    await res.body?.cancel();
    // Refusing a robot is still an answer.
    return res.status < 400 || [401, 403, 429].includes(res.status) ? null : `HTTP ${res.status}`;
  } catch (error) {
    return (error as Error).name === 'TimeoutError' ? 'nem válaszolt 8 másodpercen belül' : 'nem érhető el';
  }
};

export type Change = 'down' | 'recovered' | null;

/** The next stored state; null while a site has never been seen online. */
export function nextState(
  prev: UptimeRow | undefined, site: { tenant_id: string; url: string }, problem: string | null, now: string,
): { row: UptimeRow; change: Change } | null {
  if (problem === null) {
    return {
      row: { ...site, up: true, failures: 0, reason: null, down_since: null, alerted: false, checked_at: now },
      change: prev?.alerted ? 'recovered' : null,
    };
  }
  if (!prev) return null;
  const failures = prev.failures + 1;
  const up = failures < FAILURES_BEFORE_ALERT;
  return {
    row: { ...site, up, failures, reason: problem, down_since: prev.down_since ?? now, alerted: prev.alerted, checked_at: now },
    change: !up && !prev.alerted ? 'down' : null,
  };
}

export interface Alert { name: string; url: string; change: 'down' | 'recovered'; reason: string | null; since: string | null }

export function alertMail(alerts: Alert[]): { subject: string; text: string } {
  const down = alerts.filter((a) => a.change === 'down');
  const back = alerts.filter((a) => a.change === 'recovered');
  const time = (iso: string | null) => iso
    ? new Date(iso).toLocaleString('hu-HU', { timeZone: 'Europe/Budapest', dateStyle: 'short', timeStyle: 'short' }) : '?';
  const subject = down.length === 1 && !back.length ? `Leállt: ${down[0].name}`
    : back.length === 1 && !down.length ? `Újra elérhető: ${back[0].name}`
      : [down.length ? `${down.length} oldal leállt` : '', back.length ? `${back.length} oldal újra elérhető` : ''].filter(Boolean).join(', ');
  const text = [
    ...down.map((a) => `LEÁLLT: ${a.name}\n${a.url}\nHiba: ${a.reason}\nElső hiba: ${time(a.since)}\n`),
    ...back.map((a) => `ÚJRA ELÉRHETŐ: ${a.name}\n${a.url}\nA leállás kezdete: ${time(a.since)}\n`),
  ].join('\n');
  return { subject: subject.replace(/[\r\n]+/g, ' '), text };
}

/** False when no email could go out; the alert is then tried again next time. */
async function sendMail(mail: { subject: string; text: string }): Promise<boolean> {
  const mailer = getPlatformMailer();
  const to = platformAdminEmails();
  if (!mailer || !to.length) return false;
  await nodemailer.createTransport({
    host: mailer.host, port: mailer.port, secure: mailer.port === 465, auth: { user: mailer.user, pass: mailer.password },
  }).sendMail({ from: mailer.from, to: to.join(', '), ...mail });
  return true;
}

export interface UptimeResult { checked: number; down: number; taken_offline: number; emailed: boolean }

export async function checkSites(
  client: SupabaseClient, hosting: Hosting, deps: { probe?: Probe; send?: typeof sendMail; now?: Date; retryMs?: number } = {},
): Promise<UptimeResult> {
  const now = (deps.now ?? new Date()).toISOString();
  const [tenants, domains, states] = await Promise.all([
    client.from('tenants').select('id, slug, name, status').neq('slug', 'template'),
    client.from('yelly_domains').select('tenant_id, hostname').eq('is_primary', true).eq('status', 'active'),
    client.from('yelly_uptime').select('*'),
  ]);
  const failed = tenants.error ?? domains.error ?? states.error;
  if (failed) throw new Error(failed.message);
  const all = tenants.data as Array<{ id: string; slug: string; name: string; status: string }>;
  const main = new Map((domains.data ?? []).map((d) => [d.tenant_id as string, d.hostname as string]));
  const known = new Map((states.data as UptimeRow[]).map((s) => [s.tenant_id, s]));

  const rows: UptimeRow[] = [];
  const alerts: Alert[] = [];
  const active = all.filter((t) => t.status === 'active');
  const check = deps.probe ?? probe;
  await eachLimit(active, 20, async (t) => {
    const url = `https://${main.get(t.id) ?? `${t.slug}.${hosting.config.sitesDomain}`}/`;
    const prev = known.get(t.id);
    let problem = await check(url);
    if (problem !== null && prev) {
      // One lost connection is not an outage.
      await new Promise((resolve) => setTimeout(resolve, deps.retryMs ?? 2000));
      problem = await check(url);
    }
    const next = nextState(prev, { tenant_id: t.id, url }, problem, now);
    if (!next) return;
    rows.push(next.row);
    if (next.change) {
      alerts.push({ name: t.name, url, change: next.change, reason: problem, since: next.row.down_since ?? prev?.down_since ?? null });
    }
  });

  let emailed = false;
  if (alerts.length) {
    emailed = await (deps.send ?? sendMail)(alertMail(alerts)).catch((error) => {
      console.error('[yelly uptime] email failed:', error);
      return false;
    });
    for (const row of rows) {
      const change = alerts.find((a) => a.url === row.url)?.change;
      if (change === 'down') row.alerted = emailed;
      // Not told yet: stay "alerted", so the good news is sent next time.
      if (change === 'recovered' && !emailed) Object.assign(row, { alerted: true, down_since: known.get(row.tenant_id)?.down_since ?? null });
    }
  }
  if (rows.length) {
    const { error } = await client.from('yelly_uptime').upsert(rows, { onConflict: 'tenant_id' });
    if (error) throw new Error(error.message);
  }

  let takenOffline = 0;
  const closed = all.filter((t) => t.status !== 'active');
  if (closed.some((t) => known.has(t.id))) {
    await client.from('yelly_uptime').delete().in('tenant_id', closed.map((t) => t.id));
  }
  await eachLimit(closed, 8, async (t) => {
    try {
      const hosts = await hostsOf(client, t, hosting.config);
      if (!await isServed(hosting.store, hosts)) return;
      // It may have been re-activated since the list was read.
      const { data } = await client.from('tenants').select('status').eq('id', t.id).maybeSingle();
      if (!data || data.status === 'active') return;
      await takeOffline(hosting.store, t.id, hosts);
      takenOffline++;
    } catch (error) {
      console.error('[yelly uptime] could not take a site offline:', error);
    }
  });
  return { checked: active.length, down: rows.filter((r) => !r.up).length, taken_offline: takenOffline, emailed };
}
