'use client';

/**
 * "Send to Claude ▾": one click opens the chosen AI client with a prompt to
 * work through the open comments over MCP. The menu switches client (the
 * choice is remembered), copies all comments at once, or runs the built-in AI.
 * Built from Ycode's Button, ButtonGroup and DropdownMenu.
 */

import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import Icon, { type IconProps } from '@/components/ui/icon';
import { usePagesStore } from '@/stores/usePagesStore';

import { allThreadsPrompt, mcpAgentPrompt } from '../../comments/prompt';
import { AGENT_TARGETS, agentLink, lastAgentTarget, rememberAgentTarget, type AgentTarget } from './agent-links';
import { useComments } from './CommentsContext';
import { MENU_Z } from './parts';

const TARGET_ICON: Record<AgentTarget, IconProps['name']> = {
  claude: 'claude',
  'claude-desktop': 'claude',
  chatgpt: 'openai',
  cursor: 'code',
};

export default function SendToAgent({ compact = false }: { compact?: boolean }) {
  const { openThreads, scope, askAi, agentAvailable } = useComments();
  const pages = usePagesStore((s) => s.pages);
  const [target, setTarget] = useState<AgentTarget>('claude');
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => setTarget(lastAgentTarget()), []);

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
    window.open(agentLink(to, prompt), '_blank', 'noopener');
  };

  return (
    <div className="inline-flex items-center gap-2">
      <ButtonGroup>
        <Button
          type="button" size="sm"
          onClick={() => send(target)}
          title="Open the AI with a prompt to work through these comments (needs the Yelly connector)"
        >
          <Icon name={TARGET_ICON[target]} />
          {compact ? label : `Send ${openThreads.length} to ${label}`}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button" size="sm"
              aria-label="More AI options" className="px-1.5! border-l border-white/20"
            >
              <Icon name="chevronDown" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start" side="top"
            className={`${MENU_Z} w-60`}
          >
            <DropdownMenuLabel className="text-[11px] text-muted-foreground font-normal">Open with</DropdownMenuLabel>
            {AGENT_TARGETS.map((t) => (
              <DropdownMenuItem key={t.id} onSelect={() => send(t.id)}>
                <Icon name={TARGET_ICON[t.id]} /> {t.label}
                {t.id === target && <Icon name="check" className="ml-auto" />}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={async () => {
                await navigator.clipboard.writeText(allThreadsPrompt(openThreads));
                flash(`Copied ${openThreads.length} comment${openThreads.length === 1 ? '' : 's'}`);
              }}
            >
              <Icon name="copy" /> Copy all {openThreads.length} comments
            </DropdownMenuItem>
            {agentAvailable && (
              <DropdownMenuItem
                onSelect={() => {
                  askAi(openThreads.map((t) => t.id))
                    .then((queued) => flash(queued ? `Built-in AI started on ${queued}` : 'Nothing to start'))
                    .catch(() => flash('Could not start the AI'));
                }}
              >
                <Icon name="sparkles" /> Fix here with built-in AI
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <p className="px-2 py-1.5 text-[11px] leading-4 text-muted-foreground">
              Claude, ChatGPT and Cursor need the Yelly connector once: Build with AI → connector URL.
            </p>
          </DropdownMenuContent>
        </DropdownMenu>
      </ButtonGroup>
      {note && <span className="text-[11px] text-green-400 whitespace-nowrap">{note}</span>}
    </div>
  );
}
