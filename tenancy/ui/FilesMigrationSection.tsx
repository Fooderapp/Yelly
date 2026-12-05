'use client';

/** Platform console: move uploaded files from Supabase Storage to R2. */

import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

const API = '/ycode/api/platform/files';

interface Progress {
  tenant: string;
  moved: number;
  failed: number;
}

export default function FilesMigrationSection({ tenants }: { tenants: Array<{ id: string; name: string }> | null }) {
  const [status, setStatus] = useState<{ enabled: boolean; filesHost: string | null } | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Progress[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(API).then((r) => r.json()).then((r) => setStatus(r.data ?? null)).catch(() => setStatus(null));
  }, []);

  const run = async () => {
    if (!tenants?.length) return;
    setRunning(true);
    setError(null);
    setProgress([]);
    try {
      for (const tenant of tenants) {
        setCurrent(tenant.name);
        let moved = 0;
        let failed = 0;
        for (let round = 0; round < 50; round++) {
          const response = await fetch(API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tenantId: tenant.id }),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || `Hiba (${response.status})`);
          moved += result.data.moved;
          failed += result.data.failed.length;
          if (result.data.remaining === 0 || result.data.moved === 0) break;
        }
        setProgress((p) => [...p, { tenant: tenant.name, moved, failed }]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nem sikerült');
    } finally {
      setRunning(false);
      setCurrent(null);
    }
  };

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">Fájlok</h2>
        <p className="text-xs text-white/40">
          {status?.enabled
            ? <>Az új feltöltések az R2-be kerülnek, és a <b className="text-white/70">{status.filesHost}</b> címről töltődnek be. A korábbi fájlokat egyszer át kell helyezni a Supabase-ből.</>
            : <>A feltöltések még a Supabase-ben vannak. Az R2 bekapcsolásához állítsd be a <code>YELLY_ASSETS_STORAGE=r2</code> változót a Vercelben.</>}
        </p>
      </div>
      {status?.enabled && (
        <div className="flex flex-col gap-3 rounded-xl bg-white/[0.03] border border-white/10 p-4">
          <div className="flex items-center gap-3">
            <Button onClick={run} disabled={running || !tenants?.length}>
              {running && <Spinner />}
              Korábbi fájlok áthelyezése az R2-be
            </Button>
            {current && <span className="text-xs text-white/50">Folyamatban: {current}</span>}
          </div>
          {progress.length > 0 && (
            <ul className="text-xs text-white/60 flex flex-col gap-1">
              {progress.map((p) => (
                <li key={p.tenant}>
                  {p.tenant}: {p.moved} fájl áthelyezve{p.failed ? `, ${p.failed} nem sikerült (újrafuttatható)` : ''}
                </li>
              ))}
            </ul>
          )}
          {!running && progress.length > 0 && !error && (
            <p className="text-xs text-green-400">Kész. Bármikor újrafuttatható, a már áthelyezett fájlokat kihagyja.</p>
          )}
          {error && <p className="text-xs text-red-400">{error}</p>}
        </div>
      )}
    </section>
  );
}
