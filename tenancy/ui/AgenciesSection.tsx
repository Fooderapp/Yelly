'use client';

/** Platform console: agencies (one account, many client sites). */

import { useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';

export interface AgencyRow {
  id: string;
  slug: string;
  name: string;
  status: 'active' | 'suspended';
  site_limit: number;
  site_count?: number;
  owners?: string[];
}

export const AGENCIES_API = '/ycode/api/platform/agencies';

async function call<T>(method: string, body?: unknown): Promise<T> {
  const response = await fetch(AGENCIES_API, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Hiba (${response.status})`);
  return result.data as T;
}

export async function loadAgencies(): Promise<AgencyRow[]> {
  return call<AgencyRow[]>('GET');
}

export default function AgenciesSection({ agencies, onChange }: { agencies: AgencyRow[] | null; onChange: () => Promise<void> }) {
  const [name, setName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [siteLimit, setSiteLimit] = useState('10');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const result = await call<{ agency: AgencyRow; invited: boolean }>('POST', {
        name, ownerEmail, siteLimit: Number(siteLimit),
      });
      setNotice(result.invited
        ? `Létrehozva: ${result.agency.name}. Meghívó elküldve: ${ownerEmail}.`
        : `Létrehozva: ${result.agency.name}. ${ownerEmail} lett a tulajdonos.`);
      setName('');
      setOwnerEmail('');
      await onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nem sikerült létrehozni');
    } finally {
      setCreating(false);
    }
  };

  const patch = async (id: string, body: Record<string, unknown>) => {
    setBusyId(id);
    setError(null);
    try {
      await call('PATCH', { id, ...body });
      await onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nem sikerült menteni');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">Ügynökségek</h2>
        <p className="text-xs text-white/40">
          Egy fiók, egy előfizetés, sok ügyféloldal. A tulajdonos és az adminok a szerkesztőben maguk hoznak létre
          új oldalakat a limitig, és minden oldalukat elérik.
        </p>
      </div>

      <form onSubmit={create} className="grid grid-cols-1 md:grid-cols-[1fr_1fr_120px_auto] gap-3 items-end rounded-xl bg-white/[0.03] border border-white/10 p-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="a-name">Név</Label>
          <Input
            id="a-name" value={name}
            onChange={(e) => setName(e.target.value)} placeholder="Pixel Ügynökség"
            required
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="a-owner">Tulajdonos e-mail-címe</Label>
          <Input
            id="a-owner" type="email"
            value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)}
            placeholder="hello@ugynokseg.hu" required
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="a-limit">Oldal-limit</Label>
          <Input
            id="a-limit" type="number"
            min={0} value={siteLimit}
            onChange={(e) => setSiteLimit(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={creating || !name || !ownerEmail}>
          {creating ? <Spinner /> : null}
          Létrehozás
        </Button>
        {(error || notice) && (
          <p className={`md:col-span-4 text-sm ${error ? 'text-red-400' : 'text-green-400'}`}>{error ?? notice}</p>
        )}
      </form>

      {agencies && agencies.length > 0 && (
        <div className="rounded-xl border border-white/10 overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-white/[0.03] text-white/50 text-xs">
              <tr>
                <th className="text-left font-normal px-4 py-2">Név</th>
                <th className="text-left font-normal px-4 py-2">Tulajdonos</th>
                <th className="text-left font-normal px-4 py-2">Oldalak</th>
                <th className="text-left font-normal px-4 py-2">Állapot</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {agencies.map((a) => (
                <tr key={a.id} className="border-t border-white/5 align-middle">
                  <td className="px-4 py-3">
                    <div className="text-white">{a.name}</div>
                    <div className="text-xs text-white/40">{a.slug}</div>
                  </td>
                  <td className="px-4 py-3 text-white/70">{a.owners?.join(', ') || '—'}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2 text-white/70">
                      {a.site_count ?? 0} /
                      <Input
                        type="number" min={0}
                        defaultValue={a.site_limit} className="w-20"
                        disabled={busyId === a.id}
                        onBlur={(e) => {
                          const value = Number(e.target.value);
                          if (Number.isInteger(value) && value !== a.site_limit) patch(a.id, { siteLimit: value });
                        }}
                      />
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {a.status === 'active'
                      ? <Badge variant="green">Aktív</Badge>
                      : <Badge variant="secondary">Felfüggesztve</Badge>}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Button
                      variant="ghost" disabled={busyId === a.id}
                      onClick={() => patch(a.id, { status: a.status === 'active' ? 'suspended' : 'active' })}
                    >
                      {a.status === 'active' ? 'Felfüggesztés' : 'Újraaktiválás'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
