'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';

import AccountsSection from './AccountsSection';
import AgenciesSection, { type AgencyRow, loadAgencies } from './AgenciesSection';
import FilesMigrationSection from './FilesMigrationSection';

interface TenantRow {
  id: string;
  slug: string;
  name: string;
  status: 'active' | 'suspended' | 'deleted';
  created_at: string;
  settings: { site_url?: string; deleted_at?: string };
  uptime?: { up: boolean; reason: string | null; down_since: string | null; checked_at: string } | null;
  agency_id?: string | null;
  owners?: string[];
}

const API = '/ycode/api/platform/tenants';

/** "Kovács Kft." → "kovacs-kft" */
function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

async function call<T>(method: string, body?: unknown): Promise<T> {
  const response = await fetch(API, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Hiba (${response.status})`);
  return result.data as T;
}

export default function PlatformConsole({ adminEmail, hasWorkspace }: { adminEmail: string; hasWorkspace: boolean }) {
  const [tenants, setTenants] = useState<TenantRow[] | null>(null);
  const [agencies, setAgencies] = useState<AgencyRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [ownerEmail, setOwnerEmail] = useState(hasWorkspace ? '' : adminEmail);
  const [siteUrl, setSiteUrl] = useState('');
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [linkedSelf, setLinkedSelf] = useState(hasWorkspace);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editUrl, setEditUrl] = useState('');

  const migrated = useRef(false);

  const load = useCallback(async () => {
    try {
      if (!migrated.current) {
        // Run pending migrations first, as the builder does on load, so a
        // new deployment's database fixes are in place before tenants are made.
        migrated.current = true;
        await fetch('/ycode/api/setup/migrate', { method: 'POST' }).catch(() => null);
      }
      const [tenantList, agencyList] = await Promise.all([call<TenantRow[]>('GET'), loadAgencies().catch(() => [])]);
      setTenants(tenantList);
      setAgencies(agencyList);
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Nem sikerült betölteni');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const effectiveSlug = slugTouched ? slug : slugify(name);
  const isSelf = ownerEmail.trim().toLowerCase() === adminEmail.toLowerCase();

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    setCreating(true);
    setFormError(null);
    setNotice(null);
    try {
      const result = await call<{ tenant: TenantRow; invited: boolean }>('POST', {
        name,
        slug: effectiveSlug,
        ownerEmail,
        siteUrl: siteUrl || undefined,
      });
      setNotice(result.invited
        ? `Létrehozva: ${result.tenant.name}. Meghívó elküldve: ${ownerEmail}.`
        : `Létrehozva: ${result.tenant.name}. ${ownerEmail} fiókja hozzá lett rendelve.`);
      if (isSelf) setLinkedSelf(true);
      setName('');
      setSlug('');
      setSlugTouched(false);
      setOwnerEmail('');
      setSiteUrl('');
      await load();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Nem sikerült létrehozni');
    } finally {
      setCreating(false);
    }
  };

  const patch = async (id: string, body: Record<string, unknown>) => {
    setBusyId(id);
    try {
      await call('PATCH', { id, ...body });
      await load();
      return true;
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Nem sikerült menteni');
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const lastCheck = useMemo(
    () => tenants?.map((t) => t.uptime?.checked_at ?? '').sort().at(-1) || null,
    [tenants],
  );
  const activeCount = useMemo(() => tenants?.filter((t) => t.status === 'active').length ?? 0, [tenants]);

  return (
    <div className="min-h-screen bg-neutral-950 text-white">
      <div className="max-w-5xl mx-auto px-6 py-10 flex flex-col gap-10">
        <header className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-medium">Platform</h1>
            <p className="text-sm text-white/50">Ügyfelek (workspace-ek) és tulajdonosaik · {adminEmail}</p>
          </div>
          {linkedSelf && (
            <Button asChild size="default">
              <Link href="/ycode">Szerkesztő megnyitása</Link>
            </Button>
          )}
        </header>

        {!linkedSelf && (
          <div className="rounded-xl border border-blue-500/30 bg-blue-500/10 p-4 text-sm text-white/80">
            A fiókod még nem tartozik egyetlen ügyfélhez sem, ezért a szerkesztő nem nyílik meg.
            Hozz létre lent egy saját workspace-t a saját e-mail-címeddel, és a fiókod hozzá lesz rendelve.
          </div>
        )}

        <section className="rounded-xl bg-white/[0.03] border border-white/10 p-6 flex flex-col gap-5">
          <h2 className="text-sm font-medium">Új ügyfél</h2>
          <form onSubmit={create} className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="p-name">Név</Label>
              <Input
                id="p-name" value={name}
                onChange={(e) => setName(e.target.value)} placeholder="Express Földmunka Kft."
                required
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="p-slug">Azonosító</Label>
              <Input
                id="p-slug" value={effectiveSlug}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlug(slugify(e.target.value));
                }}
                placeholder="express-foldmunka" required
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="p-owner">Tulajdonos e-mail-címe</Label>
              <Input
                id="p-owner" type="email"
                value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)}
                placeholder="ugyfel@example.hu" required
              />
              <p className="text-xs text-white/40">
                {isSelf
                  ? 'A saját fiókodat rendeli hozzá, meghívó nem megy ki.'
                  : 'Új címre meghívó e-mail megy. Meglévő fiók tulajdonosként kapja meg ezt az oldalt is.'}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="p-site">Weboldal címe (nem kötelező)</Label>
              <Input
                id="p-site" value={siteUrl}
                onChange={(e) => setSiteUrl(e.target.value)} placeholder="expresszfoldmunka.hu"
              />
            </div>
            <div className="md:col-span-2 flex items-center gap-3">
              <Button
                type="submit" size="default"
                disabled={creating || !name || !effectiveSlug || !ownerEmail}
              >
                {creating ? <Spinner /> : null}
                Létrehozás
              </Button>
              {formError && <span className="text-sm text-red-400">{formError}</span>}
              {notice && <span className="text-sm text-green-400">{notice}</span>}
            </div>
          </form>
        </section>

        <AgenciesSection agencies={agencies} onChange={load} />

        <AccountsSection tenants={tenants} />

        <FilesMigrationSection tenants={tenants} />

        <section className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-medium">Ügyfelek</h2>
            {tenants && <span className="text-xs text-white/40">{tenants.length} ügyfél · {activeCount} aktív</span>}
          </div>

          {tenants && (
            <p className="text-xs text-white/40">
              {lastCheck
                ? `Leállásfigyelés: utolsó ellenőrzés ${new Date(lastCheck).toLocaleString('hu-HU')}`
                : 'Leállásfigyelés: még nem futott. Beállítás: cloudflare/sites-worker/README.md'}
            </p>
          )}

          {loadError && <div className="text-sm text-red-400">{loadError}</div>}
          {!tenants && !loadError && <Spinner />}
          {tenants && tenants.length === 0 && (
            <div className="rounded-xl border border-dashed border-white/10 p-8 text-center text-sm text-white/40">
              Még nincs ügyfél.
            </div>
          )}

          {tenants && tenants.length > 0 && (
            <div className="rounded-xl border border-white/10 overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-white/[0.03] text-white/50 text-xs">
                  <tr>
                    <th className="text-left font-normal px-4 py-2">Név</th>
                    <th className="text-left font-normal px-4 py-2">Tulajdonos</th>
                    <th className="text-left font-normal px-4 py-2">Weboldal</th>
                    <th className="text-left font-normal px-4 py-2">Ügynökség</th>
                    <th className="text-left font-normal px-4 py-2">Állapot</th>
                    <th className="px-4 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {tenants.map((t) => (
                    <tr key={t.id} className="border-t border-white/5 align-middle">
                      <td className="px-4 py-3">
                        <div className="text-white">{t.name}</div>
                        <div className="text-xs text-white/40">{t.slug} · {new Date(t.created_at).toLocaleDateString('hu-HU')}</div>
                      </td>
                      <td className="px-4 py-3 text-white/70">{t.owners?.join(', ') || '—'}</td>
                      <td className="px-4 py-3">
                        {editingId === t.id ? (
                          <form
                            className="flex gap-2"
                            onSubmit={async (e) => {
                              e.preventDefault();
                              if (await patch(t.id, { siteUrl: editUrl || null })) setEditingId(null);
                            }}
                          >
                            <Input
                              value={editUrl} onChange={(e) => setEditUrl(e.target.value)}
                              placeholder="example.hu" autoFocus
                            />
                            <Button type="submit" disabled={busyId === t.id}>Mentés</Button>
                            <Button
                              type="button" variant="ghost"
                              onClick={() => setEditingId(null)}
                            >Mégse</Button>
                          </form>
                        ) : (
                          <button
                            type="button"
                            className="text-left text-white/70 hover:text-white"
                            onClick={() => {
                              setEditingId(t.id);
                              setEditUrl(t.settings?.site_url ?? '');
                            }}
                          >
                            {t.settings?.site_url?.replace(/^https?:\/\//, '') || <span className="text-white/30">+ cím megadása</span>}
                          </button>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <select
                          value={t.agency_id ?? ''} disabled={busyId === t.id}
                          onChange={(e) => patch(t.id, { agencyId: e.target.value || null })}
                          className="h-8 rounded-lg bg-white/5 border border-white/10 px-2 text-xs text-white/80"
                        >
                          <option value="">—</option>
                          {(agencies ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                        </select>
                      </td>
                      <td className="px-4 py-3">
                        {t.status === 'active' && (t.uptime && !t.uptime.up
                          ? <Badge variant="destructive" title={t.uptime.reason ?? undefined}>Leállt</Badge>
                          : <Badge variant="green">Aktív</Badge>)}
                        {t.status === 'suspended' && <Badge variant="secondary">Felfüggesztve</Badge>}
                        {t.status === 'deleted' && <Badge variant="secondary">Törölve</Badge>}
                        {t.status === 'active' && t.uptime && !t.uptime.up && (
                          <div className="mt-1 text-xs text-white/40">{t.uptime.reason}</div>
                        )}
                        {t.status === 'deleted' && t.settings?.deleted_at && (
                          <div className="mt-1 text-xs text-white/40">{new Date(t.settings.deleted_at).toLocaleDateString('hu-HU')}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Button
                          variant="ghost" disabled={busyId === t.id}
                          onClick={() => {
                            const suspend = t.status === 'active';
                            if (suspend && !window.confirm(`Felfüggeszted ezt az oldalt: ${t.name}? Azonnal lekerül a netről, és senki sem tudja szerkeszteni.`)) return;
                            patch(t.id, { status: suspend ? 'suspended' : 'active' });
                          }}
                        >
                          {t.status === 'active' ? 'Felfüggesztés' : t.status === 'deleted' ? 'Visszaállítás' : 'Újraaktiválás'}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
