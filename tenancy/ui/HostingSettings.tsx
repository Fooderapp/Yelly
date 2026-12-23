'use client';

/**
 * Settings → Hosting: the published versions of the site, with a way back to
 * an earlier one, and deleting the site (its owner only).
 */

import { useCallback, useEffect, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldDescription, FieldLegend } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';

import type { SiteVersion } from '../hosting/versions';
import { api, deleteSite, useSites } from './sites/use-sites';

const VERSIONS = '/ycode/api/hosting/versions';
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export default function HostingSettings() {
  const { data } = useSites();
  const site = data?.sites.find((s) => s.active);
  const [versions, setVersions] = useState<SiteVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<SiteVersion | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<SiteVersion[]>(VERSIONS).then(setVersions)
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load versions'));
  }, []);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setDialogError(null);
    try {
      await fn();
    } catch (e) {
      setDialogError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const restore = () => run(async () => {
    setVersions(await api<SiteVersion[]>(VERSIONS, { method: 'POST', body: JSON.stringify({ id: restoring?.id }) }));
    setRestoring(null);
  });

  const canDelete = !!site && typed.trim() === site.name.trim();

  return (
    <div className="p-8">
      <div className="max-w-3xl mx-auto">
        <header className="pt-8 pb-3">
          <span className="text-base font-medium">Hosting</span>
        </header>

        <div className="flex flex-col gap-6 bg-secondary/20 p-8 rounded-lg">
          <div>
            <FieldLegend>Published versions</FieldLegend>
            <FieldDescription>
              The last 10 publishes. Restoring one changes the live site only: your work in the editor stays as it is, and the next Publish puts that live.
            </FieldDescription>
          </div>
          {error && <div className="bg-destructive/10 text-destructive px-4 py-2 rounded-md text-sm">{error}</div>}
          {!versions && !error && <div className="border-t pt-8 pb-4 flex justify-center"><Spinner /></div>}
          {versions && (
            <div className="border-t -mb-4 divide-y">
              {versions.map((version) => (
                <div key={version.id} className="py-3 flex items-center gap-3 min-h-14">
                  <span className="flex-1 text-xs text-foreground">{when(version.published_at)}</span>
                  {version.current ? <Badge variant="green">Live</Badge> : (
                    <Button
                      variant="secondary" size="sm"
                      onClick={() => { setDialogError(null); setRestoring(version); }}
                    >
                      Restore
                    </Button>
                  )}
                </div>
              ))}
              {versions.length === 0 && (
                <div className="py-6 text-center text-muted-foreground text-xs">
                  No saved versions yet. Every publish from now on is kept here.
                </div>
              )}
            </div>
          )}
        </div>

        {site?.role === 'owner' && (
          <div className="mt-6 flex items-center justify-between gap-4 bg-secondary/20 p-8 rounded-lg">
            <div>
              <FieldLegend>Delete site</FieldLegend>
              <FieldDescription>Takes the site off the web and closes it for everyone who works on it.</FieldDescription>
            </div>
            <Button
              variant="destructive" size="sm"
              onClick={() => { setTyped(''); setDialogError(null); setDeleting(true); }}
            >
              Delete site
            </Button>
          </div>
        )}
      </div>

      <Dialog open={!!restoring} onOpenChange={(o) => { if (!busy && !o) setRestoring(null); }}>
        <DialogContent width="380px">
          <DialogHeader>
            <DialogTitle>Restore this version?</DialogTitle>
            <DialogDescription>
              Visitors will see the site as published on {restoring && when(restoring.published_at)}. You can switch back here at any time.
            </DialogDescription>
          </DialogHeader>
          {dialogError && <p className="text-xs text-destructive">{dialogError}</p>}
          <DialogFooter>
            <Button
              variant="secondary" onClick={() => setRestoring(null)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button onClick={restore} disabled={busy}>{busy ? <Spinner /> : 'Restore'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleting} onOpenChange={(o) => { if (!busy) setDeleting(o); }}>
        <DialogContent width="400px">
          <DialogHeader>
            <DialogTitle>Delete {site?.name}?</DialogTitle>
            <DialogDescription>
              The site goes offline and nobody can open it. You can&rsquo;t undo this yourself; Yelly support can bring it back.
              Its domains stay reserved, so disconnect them first if you want to use them on another site.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <label htmlFor="delete-site-name" className="text-xs text-muted-foreground">
              Type <b className="text-foreground">{site?.name}</b> to confirm
            </label>
            <Input
              id="delete-site-name" autoFocus
              value={typed} onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
            />
          </div>
          {dialogError && <p className="text-xs text-destructive">{dialogError}</p>}
          <DialogFooter>
            <Button
              variant="secondary" onClick={() => setDeleting(false)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              variant="destructive" disabled={!canDelete || busy}
              onClick={() => run(() => deleteSite(site!.id, typed))}
            >
              {busy ? <Spinner /> : 'Delete site'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
