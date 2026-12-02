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

type Tab = 'chat' | 'code';

function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[11px] uppercase tracking-wide text-white/40">{label}</span>
      <div className="flex items-center gap-2 rounded-lg bg-white/5 border border-white/10 pl-3 pr-1 py-1">
        <code className="flex-1 truncate text-xs text-white/80">{value}</code>
        <Button
          size="sm" variant="ghost"
          onClick={async () => {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          <Icon name={copied ? 'check' : 'copy'} className="size-3.5 shrink-0" />
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}

export default function AgentLauncher({ open: openProp, onOpenChange }: {
  /** Controlled by EditorOverlays, so only one panel is open at a time. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
} = {}) {
  const pathname = usePathname() ?? '';
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const setOpen = (value: boolean) => {
    setOpenState(value);
    onOpenChange?.(value);
  };
  const [tab, setTab] = useState<Tab>('chat');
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
      const response = await fetch('/ycode/api/mcp-tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `AI connection ${new Date().toLocaleDateString()}` }),
      });
      const result = await response.json();
      if (!response.ok || !result.data?.mcp_url) throw new Error(result.error || 'Could not create the URL');
      setTokenUrl(result.data.mcp_url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the URL');
    } finally {
      setCreating(false);
    }
  };

  if (hidden) return null;

  const connectorUrl = `${origin}/ycode/mcp`;

  return (
    <>
      {open && (
        <div
          role="dialog" aria-label="Build with AI"
          className="absolute bottom-[calc(100%+12px)] right-0 w-[380px] max-h-[80vh] overflow-y-auto rounded-2xl border border-white/10 bg-neutral-900/95 backdrop-blur shadow-2xl text-white"
        >
          <div className="p-5 flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <h2 className="text-sm font-medium">Build your site with AI</h2>
                <p className="text-xs text-white/50">
                  Connect Claude, ChatGPT or Cursor. They can create pages, write content and edit your
                  design directly, and you see every change live here.
                </p>
              </div>
              <button
                type="button" onClick={close}
                className="text-white/40 hover:text-white" aria-label="Close"
              >
                <Icon name="x" className="size-3.5 shrink-0" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1 rounded-lg bg-white/5 p-1 text-xs">
              {([['chat', 'Claude / ChatGPT'], ['code', 'Cursor / Claude Code']] as const).map(([id, label]) => (
                <button
                  key={id} type="button"
                  onClick={() => setTab(id)}
                  className={`rounded-md py-1.5 ${tab === id ? 'bg-white/10 text-white' : 'text-white/50 hover:text-white'}`}
                >
                  {label}
                </button>
              ))}
            </div>

            {tab === 'chat' && (
              <div className="flex flex-col gap-3">
                <CopyField label="Connector URL" value={connectorUrl} />
                <ol className="text-xs text-white/60 list-decimal pl-4 flex flex-col gap-1">
                  <li>In Claude or ChatGPT, add a <span className="text-white/80">custom connector</span> and paste this URL.</li>
                  <li>Sign in here when asked and approve access.</li>
                  <li>Ask it to work on your site. Changes appear here live.</li>
                </ol>
              </div>
            )}

            {tab === 'code' && (
              <div className="flex flex-col gap-3">
                {tokenUrl ? (
                  <>
                    <CopyField label="Your private MCP URL (shown once)" value={tokenUrl} />
                    <CopyField label="Claude Code" value={`claude mcp add --transport http my-site ${tokenUrl}`} />
                    <p className="text-xs text-white/50">
                      In Cursor or Claude Desktop, add an MCP server with this URL. Anyone with the URL can
                      edit your site: keep it private, and revoke it under Integrations → MCP.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-xs text-white/60">
                      Desktop and coding tools connect with a private URL that already contains the key.
                    </p>
                    <Button
                      size="sm" onClick={createTokenUrl}
                      disabled={creating}
                    >
                      {creating ? <Spinner /> : <Icon name="sparkles" className="size-3.5 shrink-0" />}
                      Create private URL
                    </Button>
                    {error && <p className="text-xs text-red-400">{error}</p>}
                  </>
                )}
              </div>
            )}

            <div className="flex flex-col gap-2 border-t border-white/10 pt-4">
              <span className="text-[11px] uppercase tracking-wide text-white/40">Try asking</span>
              {PROMPTS.map((prompt) => (
                <button
                  key={prompt} type="button"
                  onClick={() => navigator.clipboard.writeText(prompt)}
                  title="Copy prompt"
                  className="text-left text-xs text-white/70 hover:text-white rounded-lg bg-white/[0.03] hover:bg-white/[0.06] px-3 py-2"
                >
                  {prompt}
                </button>
              ))}
            </div>

            <Link
              href="/ycode/integrations/mcp" onClick={close}
              className="text-xs text-white/50 hover:text-white"
            >
              Manage AI connections →
            </Link>
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => (open ? close() : setOpen(true))}
        className="flex items-center gap-2 whitespace-nowrap rounded-full bg-blue-500 hover:bg-blue-400 text-white text-sm font-medium pl-3 pr-4 h-10 shadow-lg shadow-blue-500/30"
      >
        <Icon name="sparkles" className="size-3.5 shrink-0" />
        Build with AI
      </button>
    </>
  );
}
