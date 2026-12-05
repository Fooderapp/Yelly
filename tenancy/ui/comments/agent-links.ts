/**
 * Opening an AI client with a prompt ready to send. These apps have no API to
 * start an MCP agent from outside, so a link that prefills their composer is
 * the one-click way in; the client then uses the Yelly connector.
 */

export type AgentTarget = 'claude' | 'claude-desktop' | 'chatgpt' | 'cursor';

export const AGENT_TARGETS: Array<{ id: AgentTarget; label: string }> = [
  { id: 'claude', label: 'Claude' },
  { id: 'claude-desktop', label: 'Claude Desktop app' },
  { id: 'chatgpt', label: 'ChatGPT' },
  { id: 'cursor', label: 'Cursor' },
];

export function agentLink(target: AgentTarget, prompt: string): string {
  const q = encodeURIComponent(prompt);
  switch (target) {
    case 'claude':
      return `https://claude.ai/new?q=${q}`;
    case 'claude-desktop':
      return `claude://claude.ai/new?q=${q}`;
    case 'chatgpt':
      return `https://chatgpt.com/?q=${q}`;
    case 'cursor':
      return `https://cursor.com/link/prompt?text=${q}`;
  }
}

const LAST_KEY = 'yelly:agent-target';

export function lastAgentTarget(): AgentTarget {
  try {
    const value = localStorage.getItem(LAST_KEY);
    if (AGENT_TARGETS.some((t) => t.id === value)) return value as AgentTarget;
  } catch {
    // ignore
  }
  return 'claude';
}

export function rememberAgentTarget(target: AgentTarget): void {
  try {
    localStorage.setItem(LAST_KEY, target);
  } catch {
    // ignore
  }
}

/** The message that opens a chat on this site and shows its card. */
export function siteChatPrompt(site: { id: string; name: string } | null, openComments = 0): string {
  const which = site ? `my website "${site.name}"` : 'my website';
  const select = site
    ? ` Call select_site with site_id "${site.id}" first (skip it if the tool isn't there), then`
    : ' Call';
  const comments = openComments
    ? ` It has ${openComments} open comment${openComments === 1 ? '' : 's'}: list them and ask me whether to work through them.`
    : '';
  return `Let's work on ${which} with the Yelly connector.${select} show_site to show me the site.${comments}`;
}
