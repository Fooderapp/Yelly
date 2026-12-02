'use client';

/**
 * "Send to Claude ▾": one click opens the chosen AI client with a prompt to
 * work through the open comments over MCP. The menu switches client (the
 * choice is remembered), copies all comments at once, or runs the built-in AI.
 */

import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import Icon from '@/components/ui/icon';
import { usePagesStore } from '@/stores/usePagesStore';

import { allThreadsPrompt, mcpAgentPrompt } from '../../comments/prompt';
import { AGENT_TARGETS, agentLink, lastAgentTarget, rememberAgentTarget, type AgentTarget } from './agent-links';
import { useComments } from './CommentsContext';

export default function SendToAgent({ compact = false }: { compact?: boolean }) {
  const { openThreads, scope, askAi, agentAvailable } = useComments();
  const pages = usePagesStore((s) => s.pages);
  const [target, setTarget] = useState<AgentTarget>('claude');
  const [menuOpen, setMenuOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => setTarget(lastAgentTarget()), []);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menuOpen]);

  if (openThreads.length === 0) return null;

  const flash = (text: string) => {
    setNote(text);
    setTimeout(() => setNote(null), 2500);
  };

  const pageName = scope?.page_id ? pages.find((p) => p.id === scope.page_id)?.name : null;
  const prompt = mcpAgentPrompt({ pageId: scope?.page_id, componentId: scope?.component_id, pageName });
  const label = AGENT_TARGETS.find((t) => t.id === target)?.label ?? 'Claude';

  const send = (to: AgentTarget) => {
    setTarget(to);
    rememberAgentTarget(to);
    setMenuOpen(false);
    window.open(agentLink(to, prompt), '_blank', 'noopener');
  };

  const copyAll = async () => {
    setMenuOpen(false);
    await navigator.clipboard.writeText(allThreadsPrompt(openThreads));
    flash(`Copied ${openThreads.length} comment${openThreads.length === 1 ? '' : 's'}`);
  };

  return (
    <div ref={ref} className="relative inline-flex items-center gap-2">
      <div className="inline-flex items-stretch rounded-full overflow-hidden bg-white text-neutral-900 text-xs font-medium shadow">
        <button
          type="button" onClick={() => send(target)}
          className="flex items-center gap-1.5 pl-3 pr-2.5 py-1.5 hover:bg-neutral-100"
          title="Open the AI with a prompt to work through these comments (needs the Yelly connector)"
        >
          <Icon name="sparkles" className="size-3.5 shrink-0" />
          {compact ? label : `Send ${openThreads.length} to ${label}`}
        </button>
        <button
          type="button" onClick={() => setMenuOpen((o) => !o)}
          aria-label="More AI options"
          className="px-1.5 border-l border-neutral-200 hover:bg-neutral-100"
        >
          <ChevronDown className="size-3.5" />
        </button>
      </div>

      {menuOpen && (
        <div className="absolute bottom-[calc(100%+8px)] left-0 z-[80] w-64 rounded-xl border border-white/10 bg-neutral-900 shadow-2xl p-1 text-xs text-white">
          <div className="px-2.5 pt-2 pb-1 text-[11px] uppercase tracking-wide text-white/40">Open with</div>
          {AGENT_TARGETS.map((t) => (
            <button
              key={t.id} type="button"
              onClick={() => send(t.id)}
              className="w-full flex items-center justify-between rounded-lg px-2.5 py-2 text-left hover:bg-white/10"
            >
              {t.label}
              {t.id === target && <Icon name="check" className="size-3.5 text-white/50" />}
            </button>
          ))}
          <div className="my-1 h-px bg-white/10" />
          <button
            type="button" onClick={copyAll}
            className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-white/10"
          >
            <Icon name="copy" className="size-3.5" /> Copy all {openThreads.length} comments
          </button>
          {agentAvailable && (
            <button
              type="button"
              onClick={async () => {
                setMenuOpen(false);
                const queued = await askAi(openThreads.map((t) => t.id)).catch(() => 0);
                flash(queued ? `Built-in AI started on ${queued}` : 'Nothing to start');
              }}
              className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-white/10"
            >
              <Icon name="sparkles" className="size-3.5" /> Fix here with built-in AI
            </button>
          )}
          <p className="px-2.5 pt-1 pb-2 text-[11px] text-white/40">
            Claude, ChatGPT and Cursor need the Yelly connector once: Build with AI → connector URL.
          </p>
        </div>
      )}
      {note && <span className="text-[11px] text-green-400 whitespace-nowrap">{note}</span>}
    </div>
  );
}
