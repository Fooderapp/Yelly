'use client';

/**
 * Settings → Domains: the site's free Yelly address and its own domains.
 * Built like Ycode's other settings pages (Redirects) with its components.
 */

import { useCallback, useEffect, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Field, FieldDescription, FieldLabel, FieldLegend } from '@/components/ui/field';
import Icon from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';

import type { Domain, DomainsOverview } from '../hosting/domains';
import { dnsName, isRootDomain, normalizeHostname, plan } from '../hosting/hostnames';

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.error) throw new Error(result.error || 'Something went wrong');
  return result.data as T;
}

function StatusBadge({ domain }: { domain: Domain }) {
  if (domain.status === 'active') return <Badge variant="green">Connected</Badge>;
  if (domain.status === 'error') return <Badge variant="destructive">Problem</Badge>;
  return <Badge variant="secondary"><Spinner className="size-2.5" /> Waiting for DNS</Badge>;
}

function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
      className="group inline-flex items-center gap-1.5 rounded-md bg-input px-2 py-1 font-mono text-[11px] text-foreground hover:bg-secondary max-w-full"
      title="Copy"
    >
      <span className="truncate">{value}</span>
      <Icon name={copied ? 'check' : 'copy'} className="size-3 shrink-0 opacity-50 group-hover:opacity-100" />
    </button>
  );
}

/** What to set at the domain's DNS provider. */
function DnsInstructions({ domain, target }: { domain: Domain; target: string }) {
  const root = isRootDomain(domain.hostname);
  return (
    <div className="mt-3 flex flex-col gap-3 rounded-lg bg-secondary/30 p-4 text-xs">
      <p className="text-muted-foreground">
        {root
          ? <>At the company where you manage <b className="text-foreground">{domain.hostname}</b>, add this record. If it doesn&rsquo;t accept a CNAME on the root (&ldquo;@&rdquo;), set up a redirect from {domain.hostname} to <b className="text-foreground">https://{domain.redirect_to}</b> there instead.</>
          : <>At the company where you manage the domain, add this DNS record. Changes usually take a few minutes, sometimes a few hours.</>}
      </p>
      <div className="grid grid-cols-[70px_110px_1fr] gap-x-3 gap-y-1.5 items-center">
        <span className="text-muted-foreground">Type</span>
        <span className="text-muted-foreground">Name</span>
        <span className="text-muted-foreground">Value</span>
        <span className="font-mono text-[11px]">{root ? 'CNAME*' : 'CNAME'}</span>
        <CopyValue value={dnsName(domain.hostname)} />
        <CopyValue value={target} />
      </div>
      {root && <p className="text-[11px] text-muted-foreground">* Called ALIAS, ANAME or CNAME flattening by some providers.</p>}
      {domain.verification.txt_name && domain.verification.txt_value && (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer select-none">Moving a live site? Verify first, without downtime</summary>
          <p className="mt-2">Add this TXT record before switching the CNAME; the domain is then ready the moment you switch.</p>
          <div className="mt-2 grid grid-cols-[70px_1fr] gap-x-3 gap-y-1.5 items-center">
            <span>Name</span><CopyValue value={domain.verification.txt_name} />
            <span>Value</span><CopyValue value={domain.verification.txt_value} />
          </div>
        </details>
      )}
      {domain.error && <p className="text-[11px] text-muted-foreground">Last check: {domain.error}</p>}
    </div>
  );
}

export default function DomainsSettings() {
  const [overview, setOverview] = useState<DomainsOverview | null>(null);
  const [freeUrl, setFreeUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [input, setInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setOverview(await api<DomainsOverview>('/ycode/api/domains'));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load domains');
    }
  }, []);

  useEffect(() => {
    load();
    api<{ site: { defaultUrl: string | null } }>('/ycode/api/hosting')
      .then((d) => setFreeUrl(d.site.defaultUrl))
      .catch(() => {});
  }, [load]);

  // While a domain waits for DNS, look again every 15 seconds.
  const waiting = overview?.domains.some((d) => d.status === 'pending');
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [waiting, load]);

  const act = async (id: string, fn: () => Promise<unknown>) => {
    setBusyId(id);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setBusyId(null);
    }
  };

  const add = async () => {
    setSaving(true);
    setAddError(null);
    try {
      const next = await api<DomainsOverview>('/ycode/api/domains', { method: 'POST', body: JSON.stringify({ hostname: input }) });
      setOverview(next);
      const main = plan(normalizeHostname(input) ?? input)[0]?.hostname;
      setOpenId(next.domains.find((d) => d.hostname === main)?.id ?? null);
      setAdding(false);
      setInput('');
    } catch (e) {
      setAddError(e instanceof Error ? e.message : 'Could not add the domain');
    } finally {
      setSaving(false);
    }
  };

  const normalized = normalizeHostname(input);
  const preview = normalized ? plan(normalized) : [];
  const hasPrimary = overview?.domains.some((d) => d.is_primary && d.status === 'active');

  return (
    <div className="p-8">
      <div className="max-w-3xl mx-auto">
        <header className="pt-8 pb-3">
          <span className="text-base font-medium">Domains</span>
        </header>

        <div className="flex flex-col gap-6 bg-secondary/20 p-8 rounded-lg">
          <header className="flex justify-between gap-4">
            <div>
              <FieldLegend>Domains</FieldLegend>
              <FieldDescription>
                Where your published site can be visited. HTTPS certificates are set up automatically.
              </FieldDescription>
            </div>
            {overview?.enabled && (
              <Button
                variant="secondary" size="sm"
                onClick={() => setAdding(true)}
              >
                Add domain
              </Button>
            )}
          </header>

          {error && <div className="bg-destructive/10 text-destructive px-4 py-2 rounded-md text-sm">{error}</div>}

          {!overview && !error ? (
            <div className="border-t pt-8 pb-4 flex justify-center"><Spinner /></div>
          ) : (
            <div className="border-t -mb-4 divide-y">
              {freeUrl && (
                <div className="py-4 flex items-center gap-3">
                  <Icon name="globe" className="size-3.5 opacity-50" />
                  <a
                    href={freeUrl} target="_blank"
                    rel="noreferrer" className="flex-1 text-xs text-foreground hover:underline"
                  >
                    {freeUrl.replace(/^https?:\/\//, '')}
                  </a>
                  <span className="text-[11px] text-muted-foreground">Free address</span>
                  {!hasPrimary && <Badge variant="outline">Main</Badge>}
                </div>
              )}

              {overview?.domains.map((domain) => (
                <div key={domain.id} className="py-4">
                  <div className="flex items-center gap-3">
                    <Icon name="globe" className="size-3.5 opacity-50" />
                    <button
                      type="button" onClick={() => setOpenId(openId === domain.id ? null : domain.id)}
                      className="flex-1 min-w-0 text-left"
                    >
                      <span className="block truncate text-xs text-foreground">{domain.hostname}</span>
                      {domain.redirect_to && (
                        <span className="block text-[11px] text-muted-foreground">Redirects to {domain.redirect_to}</span>
                      )}
                    </button>
                    {domain.is_primary && <Badge variant="outline">Main</Badge>}
                    <StatusBadge domain={domain} />
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="secondary" size="xs"
                          disabled={busyId === domain.id}
                        >
                          {busyId === domain.id ? <Spinner className="size-3" /> : <Icon name="more" />}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {domain.status === 'active' && (
                          <DropdownMenuItem asChild>
                            <a
                              href={`https://${domain.hostname}`} target="_blank"
                              rel="noreferrer"
                            >Visit</a>
                          </DropdownMenuItem>
                        )}
                        {domain.status !== 'active' && (
                          <DropdownMenuItem onClick={() => act(domain.id, () => api(`/ycode/api/domains/${domain.id}`, { method: 'POST' }))}>
                            Check now
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem onClick={() => setOpenId(domain.id)}>DNS settings</DropdownMenuItem>
                        {!domain.is_primary && !domain.redirect_to && (
                          <DropdownMenuItem onClick={() => act(domain.id, () => api(`/ycode/api/domains/${domain.id}`, { method: 'PATCH', body: JSON.stringify({ primary: true }) }))}>
                            Make main address
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => {
                            if (window.confirm(`Disconnect ${domain.hostname}? Visitors will no longer reach your site there.`)) {
                              act(domain.id, () => api(`/ycode/api/domains/${domain.id}`, { method: 'DELETE' }));
                            }
                          }}
                        >
                          Disconnect
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  {overview.cname_target && (openId === domain.id || domain.status !== 'active') && (
                    <DnsInstructions domain={domain} target={overview.cname_target} />
                  )}
                </div>
              ))}

              {overview && !overview.enabled && (
                <div className="py-6 text-center text-muted-foreground text-xs">
                  Custom domains are not set up on this server yet.
                </div>
              )}
              {overview?.enabled && overview.domains.length === 0 && (
                <div className="py-6 text-center text-muted-foreground text-xs">
                  Have your own domain? Click &ldquo;Add domain&rdquo; to connect it.
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <Dialog
        open={adding} onOpenChange={(o) => { if (!saving) { setAdding(o); setAddError(null); } }}
      >
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>Add domain</DialogTitle>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="domain-input">Domain</FieldLabel>
            <FieldDescription>
              The domain you own, e.g. example.hu or shop.example.hu. You&rsquo;ll get the DNS settings to add next.
            </FieldDescription>
            <Input
              id="domain-input" autoFocus
              value={input} placeholder="example.hu"
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && normalized) add(); }}
            />
            {preview.length > 1 && (
              <p className="text-[11px] text-muted-foreground">
                Connects <b className="text-foreground">{preview[0].hostname}</b> as the address and{' '}
                <b className="text-foreground">{preview[1].hostname}</b> as a redirect to it.
              </p>
            )}
            {addError && <p className="text-xs text-destructive">{addError}</p>}
          </Field>
          <DialogFooter>
            <Button
              variant="secondary" onClick={() => setAdding(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button onClick={add} disabled={!normalized || saving}>
              {saving ? <Spinner /> : 'Add domain'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
