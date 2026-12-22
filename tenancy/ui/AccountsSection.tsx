'use client';

/** Platform console: how many sites each person outside an agency may own. */

import { useCallback, useEffect, useState } from 'react';

import { Input } from '@/components/ui/input';

import type { AccountRow } from '../sites';

async function call<T>(method: string, body?: unknown): Promise<T> {
  const response = await fetch('/ycode/api/platform/accounts', {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Hiba (${response.status})`);
  return result.data as T;
}

/** `tenants` only triggers a reload: the counts change when sites do. */
export default function AccountsSection({ tenants }: { tenants: unknown }) {
  const [accounts, setAccounts] = useState<AccountRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(() => call<AccountRow[]>('GET').then(setAccounts), []);

  useEffect(() => {
    if (!tenants) return;
    load().catch((e) => setError(e instanceof Error ? e.message : 'Nem sikerült betölteni'));
  }, [tenants, load]);

  const save = async (id: string, siteLimit: number) => {
    setBusyId(id);
    setError(null);
    try {
      await call('PATCH', { id, siteLimit });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nem sikerült menteni');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">Felhasználók</h2>
        <p className="text-xs text-white/40">
          Ennyi saját oldalt hozhat létre egy felhasználó a szerkesztőben. Az ügynökségek tagjaira az ügynökség limitje érvényes.
        </p>
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}
      {accounts && accounts.length > 0 && (
        <div className="rounded-xl border border-white/10 overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-white/[0.03] text-white/50 text-xs">
              <tr>
                <th className="text-left font-normal px-4 py-2">E-mail-cím</th>
                <th className="text-left font-normal px-4 py-2">Saját oldalak</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.id} className="border-t border-white/5 align-middle">
                  <td className="px-4 py-3 text-white/70">{a.email}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2 text-white/70">
                      {a.site_count} /
                      <Input
                        key={a.site_limit} type="number"
                        min={0} max={1000}
                        defaultValue={a.site_limit} className="w-20"
                        aria-label={`Oldal-limit: ${a.email}`} disabled={busyId === a.id}
                        onBlur={(e) => {
                          const value = Number(e.target.value);
                          if (e.target.value === '' || !Number.isInteger(value)) e.target.value = String(a.site_limit);
                          else if (value !== a.site_limit) save(a.id, value);
                        }}
                      />
                    </div>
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
