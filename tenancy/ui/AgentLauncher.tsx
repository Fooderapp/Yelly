'use client';

/**
 * "Build with AI": a launcher that keeps MCP in front of every user.
 *
 * Opens on its own the first time someone uses the editor, then stays as a
 * button in the corner. It shows the connector URL for Claude.ai and
 * ChatGPT, creates a personal URL for Cursor / Claude Code / Claude Desktop,
 * and suggests first prompts. Everything goes through the workspace's own
 * MCP server, so the AI only ever sees this workspace.
 */

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import Icon from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { SURFACE } from './comments/parts';
import { useAuthStore } from '@/stores/useAuthStore';

const SEEN_KEY = 'yelly:agent-launcher-seen';

/** Editor pages only: not sign-in, setup, invites or the consent screen. */
const HIDDEN_ON = ['/ycode/welcome', '/ycode/accept-invite', '/ycode/oauth', '/ycode/preview', '/ycode/devtools'];

const PROMPTS = [
  'Create a homepage for my business with a hero, three services and a contact form.',
  'Rewrite every heading on the homepage to be shorter and punchier.',
  'Add an English version of the site and translate all pages.',
  'Check the site for broken links and missing alt texts, then fix them.',
];

type Tab = 'all' | 'site';

function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <div className="flex items-center gap-2 rounded-lg bg-input pl-3 pr-1 py-1">
        <code className="flex-1 truncate text-xs text-foreground">{value}</code>
        <Button
          size="xs" variant="ghost"
          onClick={async () => {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          <Icon name={copied ? 'check' : 'copy'} />
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}

export default function AgentLauncher({ open: openProp, onOpenChange, trigger = true }: {
  /** Controlled by the AI toolbar, so only one panel is open at a time. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Render its own "Build with AI" button (the toolbar has its own). */
  trigger?: boolean;
} = {}) {
  const pathname = usePathname() ?? '';
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const setOpen = (value: boolean) => {
    setOpenState(value);
    onOpenChange?.(value);
  };
  const [tab, setTab] = useState<Tab>('all');
  const [connectors, setConnectors] = useState<Array<{ id: string; name: string; token_hint: string; last_used_at: string | null }>>([]);
  const [origin, setOrigin] = useState('');
  const [tokenUrl, setTokenUrl] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signedIn = useAuthStore((state) => !!state.user?.app_metadata?.tenant_id);
  const hidden = !signedIn || HIDDEN_ON.some((p) => pathname.startsWith(p));

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  // First visit to the editor: open once.
  useEffect(() => {
    if (hidden) return;
    try {
      if (!localStorage.getItem(SEEN_KEY)) {
        const timer = setTimeout(() => setOpen(true), 1200);
        return () => clearTimeout(timer);
      }
    } catch {
      // Storage unavailable: just don't auto-open.
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hidden]);

  const close = () => {
    setOpen(false);
    try {
      localStorage.setItem(SEEN_KEY, '1');
    } catch {
      // ignore
    }
  };

  const createTokenUrl = async () => {
    setCreating(true);
    setError(null);
    try {
      const response = await fetch('/ycode/api/sites/connector', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `AI connector ${new Date().toLocaleDateString()}` }),
      });
      const result = await response.json();
      if (!response.ok || !result.data?.mcp_url) throw new Error(result.error || 'Could not create the URL');
      setTokenUrl(result.data.mcp_url);
      loadConnectors();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the URL');
    } finally {
      setCreating(false);
    }
  };

  const loadConnectors = () => {
    fetch('/ycode/api/sites/connector')
      .then((r) => r.json())
      .then((r) => setConnectors(Array.isArray(r.data) ? r.data : []))
      .catch(() => {});
  };

  const revoke = async (id: string) => {
    await fetch(`/ycode/api/sites/connector?id=${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
    loadConnectors();
  };

  useEffect(() => {
    if (open) loadConnectors();
  }, [open]);

  if (hidden) return null;

  const connectorUrl = `${origin}/ycode/mcp`;

  return (
    <>
      {open && (
        <div
          role="dialog" aria-label="Build with AI"
          className={`absolute bottom-[calc(100%+8px)] left-1/2 -translate-x-1/2 w-[380px] max-h-[75vh] overflow-y-auto rounded-xl ${SURFACE}`}
        >
          <div className="p-4 flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <h2 className="text-xs font-medium text-foreground">Build your site with AI</h2>
                <p className="text-xs text-muted-foreground">
                  Connect Claude, ChatGPT or Cursor once. Then &ldquo;Chat in Claude&rdquo; opens a chat on
                  this site with its live preview, comments and publishing, and you see every change here.
                </p>
              </div>
              <Button
                type="button" size="icon-xs"
                variant="ghost" onClick={close}
                aria-label="Close"
              >
                <Icon name="x" />
              </Button>
            </div>

            <div className="grid grid-cols-2 gap-1 rounded-lg bg-input p-1">
              {([['all', 'All my sites'], ['site', 'This site only']] as const).map(([id, label]) => (
                <Button
                  key={id} type="button"
                  size="xs" variant={tab === id ? 'secondary' : 'ghost'}
                  onClick={() => setTab(id)}
                >
                  {label}
                </Button>
              ))}
            </div>

            {tab === 'all' && (
              <div className="flex flex-col gap-3">
                {tokenUrl ? (
                  <>
                    <CopyField label="Your connector URL (shown once)" value={tokenUrl} />
                    <ol className="text-xs text-muted-foreground list-decimal pl-4 flex flex-col gap-1">
                      <li><span className="text-foreground">Claude / ChatGPT:</span> add a custom connector with this URL, no sign-in needed.</li>
                      <li><span className="text-foreground">Cursor / Claude Desktop:</span> add an MCP server with this URL.</li>
                      <li>Ask &ldquo;which sites can you work on?&rdquo;, pick one, and start.</li>
                    </ol>
                    <CopyField label="Claude Code" value={`claude mcp add --transport http yelly ${tokenUrl}`} />
                    <p className="text-xs text-muted-foreground">
                      It reaches every site you can open. Anyone with the URL can too: keep it private.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-xs text-muted-foreground">
                      One connector for every site you work on. In the chat you pick the site, see a live
                      preview and publish, without switching connectors.
                    </p>
                    <Button
                      size="sm" onClick={createTokenUrl}
                      disabled={creating}
                    >
                      {creating ? <Spinner /> : <Icon name="sparkles" />}
                      Create connector URL
                    </Button>
                    {error && <p className="text-xs text-destructive">{error}</p>}
                  </>
                )}
                {connectors.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <span className="text-[11px] text-muted-foreground">Your connectors</span>
                    {connectors.map((c) => (
                      <div key={c.id} className="flex items-center gap-2 rounded-lg bg-secondary/40 px-3 py-1.5 text-xs">
                        <span className="flex-1 truncate text-foreground">{c.name} <span className="text-muted-foreground">…{c.token_hint}</span></span>
                        <Button
                          type="button" size="xs"
                          variant="ghost" onClick={() => revoke(c.id)}
                        >
                          Revoke
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === 'site' && (
              <div className="flex flex-col gap-3">
                <CopyField label="Connector URL" value={connectorUrl} />
                <ol className="text-xs text-muted-foreground list-decimal pl-4 flex flex-col gap-1">
                  <li>In Claude or ChatGPT, add a <span className="text-foreground">custom connector</span> and paste this URL.</li>
                  <li>Sign in here when asked and approve access.</li>
                  <li>It works on the site that is open here.</li>
                </ol>
              </div>
            )}

            <div className="flex flex-col gap-1.5 border-t border-border pt-4">
              <span className="text-[11px] text-muted-foreground">Try asking</span>
              {PROMPTS.map((prompt) => (
                <button
                  key={prompt} type="button"
                  onClick={() => navigator.clipboard.writeText(prompt)}
                  title="Copy prompt"
                  className="text-left text-xs text-muted-foreground hover:text-foreground rounded-lg bg-secondary/40 hover:bg-secondary px-3 py-2 transition-colors"
                >
                  {prompt}
                </button>
              ))}
            </div>

            <Link
              href="/ycode/integrations/mcp" onClick={close}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              Manage AI connections →
            </Link>
          </div>
        </div>
      )}

      {trigger && (
        <Button
          type="button" size="default"
          onClick={() => (open ? close() : setOpen(true))}
          className="shadow-lg"
        >
          <Icon name="sparkles" />
          Build with AI
        </Button>
      )}
    </>
  );
}
