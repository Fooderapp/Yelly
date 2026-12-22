'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { createBrowserClient } from '@/lib/supabase-browser';

import NewSiteDialog from './sites/NewSiteDialog';
import { blockedText, openSite, useSites } from './sites/use-sites';

/**
 * Shown to a signed-in user without an active site: pick one of their sites,
 * create one (within the agency's or their account's limit), or sign out.
 */
export default function NoWorkspace() {
  const { data, error } = useSites();
  const [signingOut, setSigningOut] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  const signOut = async () => {
    setSigningOut(true);
    const client = await createBrowserClient();
    await client?.auth.signOut();
    window.location.href = '/ycode';
  };

  const open = async (id: string) => {
    setOpening(id);
    setOpenError(null);
    try {
      await openSite(id);
    } catch (e) {
      setOpenError(e instanceof Error ? e.message : 'Could not open the site');
      setOpening(null);
    }
  };

  const sites = data?.sites.filter((s) => s.status === 'active') ?? [];
  const agency = data?.agency;
  const account = data?.account;
  const plan = agency ?? account;

  return (
    <div className="dark min-h-screen flex items-center justify-center bg-background p-6 text-foreground">
      <div className="w-full max-w-sm flex flex-col gap-5">
        {!data && !error && <Spinner />}

        {data && (sites.length > 0 || agency || (account && account.blocked !== 'not_invited')) ? (
          <>
            <div className="flex flex-col gap-1">
              <h1 className="text-sm font-medium">{agency ? agency.name : 'Your sites'}</h1>
              <p className="text-xs text-muted-foreground">
                {sites.length ? 'Choose a site to open.'
                  : agency ? 'Create your first client site to get started.'
                    : account?.can_create ? 'Create a site to get started.' : 'You have no site to open.'}
              </p>
            </div>
            {sites.length > 0 && (
              <div className="flex flex-col gap-1 rounded-xl bg-popover p-1">
                {sites.map((site) => (
                  <button
                    key={site.id} type="button"
                    onClick={() => open(site.id)} disabled={!!opening}
                    className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-secondary transition-colors"
                  >
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-secondary text-xs font-medium">
                      {site.name.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium">{site.name}</span>
                      {site.site_url && <span className="block truncate text-[11px] text-muted-foreground">{site.site_url.replace(/^https?:\/\//, '')}</span>}
                    </span>
                    {opening === site.id && <Spinner className="size-3" />}
                  </button>
                ))}
              </div>
            )}
            {plan?.can_create && (
              <Button onClick={() => setCreating(true)}>{agency ? 'New client site' : 'New site'}</Button>
            )}
            {account && !account.can_create && (
              <p className="text-xs text-muted-foreground">{blockedText(account)}</p>
            )}
            {openError && <p className="text-xs text-destructive">{openError}</p>}
            {plan && (
              <NewSiteDialog
                open={creating} onOpenChange={setCreating}
                remaining={plan.site_limit - (plan.site_count ?? 0)} client={!!agency}
              />
            )}
          </>
        ) : data ? (
          <div className="flex flex-col gap-2 text-center">
            <h1 className="text-sm font-medium">Your account has no site yet</h1>
            <p className="text-xs text-muted-foreground">
              Ask the person who invited you to send a new invitation, then open the link in that email.
            </p>
          </div>
        ) : null}

        {error && <p className="text-xs text-destructive">{error}</p>}

        <Button
          variant="ghost" size="sm"
          onClick={signOut} disabled={signingOut}
          className="self-center"
        >
          Sign out
        </Button>
      </div>
    </div>
  );
}
