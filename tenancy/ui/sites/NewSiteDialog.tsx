'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';

import { createSite } from './use-sites';

/** A new site, in the agency or the person's own; it opens when created. */
export default function NewSiteDialog({ open, onOpenChange, remaining, client }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Sites left on the agency's or the account's plan. */
  remaining?: number;
  /** A client site of an agency (changes the wording). */
  client?: boolean;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await createSite({ name: name.trim() });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the site');
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent width="360px" className="gap-0">
        <DialogHeader>
          <DialogTitle>{client ? 'New client site' : 'New site'}</DialogTitle>
          <DialogDescription>
            A separate site with its own pages, CMS, assets and members.
            {remaining !== undefined && ` ${remaining} left on your plan.`}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Input
            autoFocus value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
            placeholder={client ? 'Client or site name, e.g. Kovács Bakery' : 'Site name, e.g. Kovács Bakery'}
            autoComplete="off"
          />
          {error && <p className="text-xs text-destructive">{error}</p>}
          <DialogFooter className="grid grid-cols-2 mt-1">
            <Button
              variant="secondary" onClick={() => onOpenChange(false)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button onClick={submit} disabled={!name.trim() || busy}>
              {busy ? <Spinner /> : 'Create site'}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
