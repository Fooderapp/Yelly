'use client';

/**
 * The editor's AI toolbar, centred at the bottom (like Figma's):
 *
 *   [ Comment | 3 ]  [ ✦ Chat in Claude ▾ ]  [ ⚙ ]
 *
 * - Comment: comment mode (C); the count opens the list.
 * - Chat: opens the chosen AI client with a message that selects this site
 *   over the Yelly connector and shows its card (MCP App): live draft,
 *   comments, publish. The menu picks the client, hands over the open
 *   comments, copies them, or runs the built-in AI. Before a connector is
 *   set up, it opens the setup panel instead.
 * - ⚙: connector setup (AgentLauncher's panel).
 *
 * In comment mode the same bar shows the comment controls instead.
 */

import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import Icon, { type IconProps } from '@/components/ui/icon';
import { Kbd } from '@/components/ui/kbd';

import { allThreadsPrompt, mcpAgentPrompt } from '../comments/prompt';
import AgentLauncher from './AgentLauncher';
import { AGENT_TARGETS, agentLink, lastAgentTarget, rememberAgentTarget, siteChatPrompt, type AgentTarget } from './comments/agent-links';
import CommentsList, { AutoAiToggle } from './comments/CommentsList';
import { useComments } from './comments/CommentsContext';
import { MENU_Z, SURFACE } from './comments/parts';
import { useSites } from './sites/use-sites';

const TARGET_ICON: Record<AgentTarget, IconProps['name']> = {
  claude: 'claude',
  'claude-desktop': 'claude',
  chatgpt: 'openai',
  cursor: 'code',
};

const READY_KEY = 'yelly:connector-ready';

function CommentIcon() {
  return (
    <svg
      viewBox="0 0 16 16" className="size-4"
      fill="none" aria-hidden
    >
      <path
        d="M2 14V7.5A5.5 5.5 0 0 1 7.5 2h1A5.5 5.5 0 0 1 14 7.5v1A5.5 5.5 0 0 1 8.5 14z" stroke="currentColor"
        strokeWidth="1.4" strokeLinejoin="round"
      />
    </svg>
  );
}

function useConnectorReady(): [boolean, () => void] {
  const [ready, setReady] = useState(true);
  useEffect(() => {
    let flagged = false;
    try {
      flagged = localStorage.getItem(READY_KEY) === '1';
    } catch {
      // ignore
    }
    if (flagged) return;
    fetch('/ycode/api/sites/connector')
      .then((r) => r.json())
      .then((r) => setReady(Array.isArray(r.data) && r.data.length > 0))
      .catch(() => setReady(true));
  }, []);
  const markReady = () => {
    try {
      localStorage.setItem(READY_KEY, '1');
    } catch {
      // ignore
    }
    setReady(true);
  };
  return [ready, markReady];
}

export default function AiToolbar({ inEditor }: { inEditor: boolean }) {
  const { commentMode, setCommentMode, openThreads, listOpen, setListOpen, askAi, agentAvailable, scope } = useComments();
  const { data: sitesData } = useSites();
  const [setupOpen, setSetupOpen] = useState(false);
  const [target, setTarget] = useState<AgentTarget>('claude');
  const [note, setNote] = useState<string | null>(null);
  const [ready, markReady] = useConnectorReady();

  useEffect(() => setTarget(lastAgentTarget()), []);

  const site = sitesData?.sites.find((s) => s.active) ?? null;
  const label = AGENT_TARGETS.find((t) => t.id === target)?.label ?? 'Claude';
  const working = openThreads.some((t) => t.ai_status === 'queued' || t.ai_status === 'working');

  const flash = (text: string) => {
    setNote(text);
    setTimeout(() => setNote(null), 2500);
  };

  const openSetup = (open: boolean) => {
    setSetupOpen(open);
    if (open) setListOpen(false);
  };

  const openChat = (to: AgentTarget, prompt = siteChatPrompt(site, openThreads.length)) => {
    setTarget(to);
    rememberAgentTarget(to);
    if (!ready) {
      openSetup(true);
      return;
    }
    window.open(agentLink(to, prompt), '_blank', 'noopener');
  };

  // Comment mode: the bar shows the comment controls.
  if (inEditor && commentMode) {
    return (
      <div className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-[72] flex items-center gap-2 rounded-xl ${SURFACE} pl-3 pr-1.5 py-1.5 text-xs`}>
        {listOpen && <CommentsList />}
        <span className="text-muted-foreground whitespace-nowrap">Click anywhere to comment</span>
        <Button
          type="button" variant="ghost"
          size="xs" onClick={() => setListOpen(!listOpen)}
        >
          {openThreads.length} open
        </Button>
        {openThreads.length > 0 && (
          <Button
            type="button" size="sm"
            onClick={() => openChat(target, mcpAgentPrompt({ pageId: scope?.page_id, componentId: scope?.component_id }))}
            title="Open the AI with a prompt to work through the open comments"
          >
            <Icon name={TARGET_ICON[target]} /> Send {openThreads.length} to {label}
          </Button>
        )}
        <AutoAiToggle />
        <Button
          type="button" variant="secondary"
          size="sm" onClick={() => setCommentMode(false)}
          title="Leave comment mode"
        >
          Done <Kbd className="h-4 min-w-4 text-[10px]">Esc</Kbd>
        </Button>
      </div>
    );
  }

  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[72] flex items-center gap-1.5">
      {inEditor && listOpen && <CommentsList />}
      <AgentLauncher
        open={setupOpen} onOpenChange={openSetup}
        trigger={false}
      />

      <div className={`flex items-center gap-1 rounded-xl ${SURFACE} p-1`}>
        {inEditor && (
          <ButtonGroup>
            <Button
              type="button" size="sm"
              variant="ghost" onClick={() => setCommentMode(true)}
              title="Comment on the page (C)"
            >
              <CommentIcon />
              Comment
            </Button>
            <Button
              type="button" size="sm"
              variant="ghost" onClick={() => { setSetupOpen(false); setListOpen(!listOpen); }}
              title="All comments" className="relative px-2.5!"
            >
              {openThreads.length}
              {working && <span className="absolute top-1.5 right-1 size-1.5 rounded-full bg-purple-400 animate-pulse" />}
            </Button>
          </ButtonGroup>
        )}

        {inEditor && <span className="mx-0.5 h-5 w-px bg-border" />}

        <ButtonGroup>
          <Button
            type="button" size="sm"
            onClick={() => openChat(target)}
            title={ready ? `Open ${label} on this site: live preview, comments and publishing` : 'Connect an AI first'}
          >
            <Icon name="sparkles" />
            Chat in {label}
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
              align="center" side="top"
              className={`${MENU_Z} w-64`}
            >
              <DropdownMenuLabel className="text-[11px] text-muted-foreground font-normal">Open with</DropdownMenuLabel>
              {AGENT_TARGETS.map((t) => (
                <DropdownMenuItem key={t.id} onSelect={() => openChat(t.id)}>
                  <Icon name={TARGET_ICON[t.id]} /> {t.label}
                  {t.id === target && <Icon name="check" className="ml-auto" />}
                </DropdownMenuItem>
              ))}
              {inEditor && openThreads.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => openChat(target, mcpAgentPrompt({ pageId: scope?.page_id, componentId: scope?.component_id }))}>
                    <Icon name="sparkles" /> Work through {openThreads.length} comment{openThreads.length === 1 ? '' : 's'}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={async () => {
                      await navigator.clipboard.writeText(allThreadsPrompt(openThreads));
                      flash(`Copied ${openThreads.length} comment${openThreads.length === 1 ? '' : 's'}`);
                    }}
                  >
                    <Icon name="copy" /> Copy all comments
                  </DropdownMenuItem>
                  {agentAvailable && (
                    <DropdownMenuItem
                      onSelect={() => {
                        askAi(openThreads.map((t) => t.id))
                          .then((n) => flash(n ? `Built-in AI started on ${n}` : 'Nothing to start'))
                          .catch(() => flash('Could not start the AI'));
                      }}
                    >
                      <Icon name="sparkles" /> Fix here with built-in AI
                    </DropdownMenuItem>
                  )}
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => openSetup(true)}>
                <Icon name="settings" /> Connect an AI…
              </DropdownMenuItem>
              {!ready && (
                <DropdownMenuItem onSelect={markReady}>
                  <Icon name="check" /> I&rsquo;ve connected one already
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </ButtonGroup>

        <Button
          type="button" size="icon-sm"
          variant="ghost" onClick={() => openSetup(!setupOpen)}
          title="Connect an AI" aria-label="Connect an AI"
        >
          <Icon name="settings" />
        </Button>
      </div>

      {note && (
        <span className={`absolute left-1/2 -translate-x-1/2 -top-8 whitespace-nowrap rounded-md ${SURFACE} px-2 py-1 text-[11px] text-green-400`}>
          {note}
        </span>
      )}
    </div>
  );
}
