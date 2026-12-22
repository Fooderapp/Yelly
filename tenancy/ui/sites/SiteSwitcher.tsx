'use client';

/**
 * The site switcher in the editor header: the current site's name; the menu
 * lists every site this account can open (its own memberships and, for
 * agency staff, all of the agency's client sites) and creates new ones, or
 * says why it can't.
 */

import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import Icon from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';

import NewSiteDialog from './NewSiteDialog';
import { blockedText, openSite, useSites } from './use-sites';

export default function SiteSwitcher() {
  const { data } = useSites();
  const [switching, setSwitching] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Links from the AI's site card open the editor on that site: /ycode?site=<id>.
  useEffect(() => {
    if (!data) return;
    const params = new URLSearchParams(window.location.search);
    const wanted = params.get('site');
    if (!wanted) return;
    const target = data.sites.find((s) => s.id === wanted && s.status === 'active');
    if (target && !target.active) {
      setSwitching(target.id);
      openSite(target.id).catch((e) => {
        setError(e instanceof Error ? e.message : 'Could not open the site');
        setSwitching(null);
      });
      return;
    }
    params.delete('site');
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  }, [data]);

  if (!data) return null;
  const { sites, agency, account } = data;
  const plan = agency ?? account;
  const current = sites.find((s) => s.active);

  const open = async (id: string) => {
    setSwitching(id);
    setError(null);
    try {
      await openSite(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open the site');
      setSwitching(null);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost" size="sm"
            className="max-w-[180px] gap-1.5" title="Switch site"
          >
            {switching ? <Spinner className="size-3" /> : null}
            <span className="truncate">{current?.name ?? 'Choose a site'}</span>
            <Icon name="chevronCombo" className="size-3 shrink-0 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64 max-h-[60vh]">
          {agency && (
            <DropdownMenuLabel className="flex items-center justify-between text-[11px] font-normal text-muted-foreground">
              <span className="truncate">{agency.name}</span>
              <span className="shrink-0">{agency.site_count}/{agency.site_limit} sites</span>
            </DropdownMenuLabel>
          )}
          {account && (
            <DropdownMenuLabel className="flex items-center justify-between text-[11px] font-normal text-muted-foreground">
              <span className="truncate">Your sites</span>
              <span className="shrink-0">{account.site_count}/{account.site_limit} sites</span>
            </DropdownMenuLabel>
          )}
          {sites.map((site) => (
            <DropdownMenuItem
              key={site.id} disabled={site.status !== 'active'}
              onSelect={() => { if (!site.active) open(site.id); }}
            >
              <span className="flex size-5 shrink-0 items-center justify-center rounded bg-secondary text-[10px] font-medium text-foreground">
                {site.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-foreground">{site.name}</span>
                {site.site_url && <span className="block truncate text-[11px] text-muted-foreground">{site.site_url.replace(/^https?:\/\//, '')}</span>}
              </span>
              {site.active && <Icon name="check" />}
              {site.status !== 'active' && <span className="text-[10px] text-muted-foreground">Suspended</span>}
            </DropdownMenuItem>
          ))}
          {plan?.can_create && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setCreating(true)}>
                <Icon name="plus" /> {agency ? 'New client site' : 'New site'}
              </DropdownMenuItem>
            </>
          )}
          {agency && !agency.can_create && agency.role !== 'member' && (
            <p className="px-2 py-1.5 text-[11px] text-muted-foreground">
              All {agency.site_limit} sites of your plan are in use.
            </p>
          )}
          {account && !account.can_create && (
            <p className="px-2 py-1.5 text-[11px] text-muted-foreground">{blockedText(account)}</p>
          )}
          {error && <p className="px-2 py-1.5 text-[11px] text-destructive">{error}</p>}
        </DropdownMenuContent>
      </DropdownMenu>
      <NewSiteDialog
        open={creating} onOpenChange={setCreating}
        remaining={plan ? plan.site_limit - (plan.site_count ?? 0) : undefined} client={!!agency}
      />
    </>
  );
}
