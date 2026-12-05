/**
 * MCP Apps views (interactive cards shown inside Claude, ChatGPT, Cursor...).
 *
 * A tool names a `ui://` resource in `_meta.ui.resourceUri`; the host renders
 * that HTML in a sandboxed iframe and talks to it with JSON-RPC over
 * postMessage (MCP Apps, protocol 2026-01-26): the view initializes, gets the
 * tool's result, and can call tools, open links and send chat messages. A
 * small bridge is inlined instead of the 500 KB SDK bundle. Hosts without
 * MCP Apps just show the tool's text.
 */

export const APP_MIME_TYPE = 'text/html;profile=mcp-app';
export const SITES_VIEW_URI = 'ui://yelly/sites.html';
export const SITE_VIEW_URI = 'ui://yelly/site.html';

const BRIDGE = `
const pending = new Map(); let nextId = 1;
function rpc(method, params) {
  const id = nextId++;
  window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
function notify(method, params) { window.parent.postMessage({ jsonrpc: '2.0', method, params }, '*'); }
const yelly = {
  onResult: () => {},
  callTool: (name, args) => rpc('tools/call', { name, arguments: args || {} }),
  openLink: (url) => rpc('ui/open-link', { url }),
  say: (text) => rpc('ui/message', { role: 'user', content: [{ type: 'text', text }] }),
};
function applyTheme(ctx) {
  const theme = ctx && ctx.theme;
  if (theme) document.documentElement.dataset.theme = theme;
}
window.addEventListener('message', (event) => {
  const m = event.data;
  if (!m || m.jsonrpc !== '2.0') return;
  if (m.id != null && pending.has(m.id) && (m.result !== undefined || m.error)) {
    const p = pending.get(m.id); pending.delete(m.id);
    m.error ? p.reject(m.error) : p.resolve(m.result);
    return;
  }
  if (m.method === 'ui/notifications/tool-result') yelly.onResult(m.params || {});
  else if (m.method === 'ui/notifications/host-context-changed') applyTheme(m.params);
  else if (m.method === 'ui/resource-teardown' && m.id != null) window.parent.postMessage({ jsonrpc: '2.0', id: m.id, result: {} }, '*');
});
new ResizeObserver(() => notify('ui/notifications/size-changed', { height: Math.ceil(document.documentElement.getBoundingClientRect().height) }))
  .observe(document.documentElement);
rpc('ui/initialize', { appInfo: { name: 'Yelly', version: '1.0.0' }, appCapabilities: {}, protocolVersion: '2026-01-26' })
  .then((r) => { applyTheme(r && r.hostContext); notify('ui/notifications/initialized', {}); })
  .catch(() => {});
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const textOf = (result) => ((result && result.content) || []).filter((c) => c.type === 'text').map((c) => c.text).join('\\n');
`;

const STYLE = `
:root { color-scheme: light dark; --bg: #ffffff; --fg: #171717; --muted: #737373; --line: rgba(0,0,0,.08); --card: rgba(0,0,0,.03); --accent: #3b82f6; }
:root[data-theme="dark"], :root:not([data-theme="light"]) { }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg: #1e1e1e; --fg: #f5f5f5; --muted: #a3a3a3; --line: rgba(255,255,255,.08); --card: rgba(255,255,255,.04); } }
:root[data-theme="dark"] { --bg: #1e1e1e; --fg: #f5f5f5; --muted: #a3a3a3; --line: rgba(255,255,255,.08); --card: rgba(255,255,255,.04); }
* { box-sizing: border-box; }
body { margin: 0; font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif; color: var(--fg); background: transparent; }
.wrap { padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.title { font-weight: 600; font-size: 14px; }
.muted { color: var(--muted); font-size: 12px; }
button { font: inherit; border: 0; border-radius: 10px; padding: 7px 12px; cursor: pointer; background: var(--card); color: var(--fg); }
button.primary { background: var(--accent); color: #fff; }
button:disabled { opacity: .5; cursor: default; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 8px; }
.site { text-align: left; display: flex; flex-direction: column; gap: 4px; padding: 10px; border: 1px solid var(--line); border-radius: 12px; background: var(--card); }
.site.selected { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent) inset; cursor: default; }
.site:not(.selected):hover { border-color: var(--muted); }
.mark { width: 26px; height: 26px; border-radius: 8px; display: grid; place-items: center; font-weight: 600; font-size: 12px; background: var(--line); }
.name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.url { color: var(--muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.frame { width: 100%; height: 420px; border: 1px solid var(--line); border-radius: 12px; background: #fff; }
.row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--card); color: var(--muted); }
.badge.warn { background: rgba(234,179,8,.15); color: #b45309; }
.pages { display: flex; gap: 6px; flex-wrap: wrap; }
.pages button { padding: 4px 10px; font-size: 12px; }
.note { font-size: 12px; color: var(--muted); }
`;

function page(body: string, script: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${STYLE}</style></head><body>${body}<script>${BRIDGE}\n${script}</script></body></html>`;
}

/** Site picker: cards for every site; a click switches the connector. */
export const SITES_VIEW_HTML = page(`<div class="wrap" id="root"><div class="muted">Loading sites…</div></div>`, `
const root = document.getElementById('root');
let state = null;
function render() {
  if (!state) return;
  const { sites, mode, agency } = state;
  root.innerHTML = '<div class="head"><div><div class="title">' + esc(agency ? agency : 'Your sites') + '</div>'
    + '<div class="muted">' + (mode === 'account' ? 'Choose the site to work on.' : 'This connection works on one site.') + '</div></div></div>'
    + '<div class="grid">' + sites.map((s) => '<button class="site' + (s.selected ? ' selected' : '') + '" data-id="' + esc(s.id) + '"' + (mode !== 'account' ? ' disabled' : '') + '>'
      + '<div class="row"><span class="mark">' + esc(s.name.slice(0, 1).toUpperCase()) + '</span>' + (s.selected ? '<span class="badge">Selected</span>' : '') + '</div>'
      + '<div class="name">' + esc(s.name) + '</div><div class="url">' + esc((s.url || '').replace(/^https?:\\/\\//, '')) + '</div></button>').join('') + '</div>'
    + '<div class="note" id="note"></div>';
  root.querySelectorAll('.site[data-id]').forEach((el) => el.addEventListener('click', () => {
    const site = state.sites.find((s) => s.id === el.dataset.id);
    if (site && !site.selected) pick(site.id);
  }));
}
async function pick(id) {
  const site = state.sites.find((s) => s.id === id);
  document.getElementById('note').textContent = 'Switching to ' + site.name + '…';
  try {
    const result = await yelly.callTool('select_site', { site_id: id });
    if (result && result.isError) throw new Error(textOf(result));
    state.sites.forEach((s) => { s.selected = s.id === id; });
    render();
    document.getElementById('note').textContent = 'Now working on ' + site.name + '.';
    yelly.say('I switched to the site "' + site.name + '". Continue there.');
  } catch (e) {
    document.getElementById('note').textContent = 'Could not switch: ' + (e && e.message ? e.message : e);
  }
}
yelly.onResult = (result) => { state = result.structuredContent || null; render(); };
`);

/** Site card: live preview, pages, unpublished changes, Publish and Open editor. */
export const SITE_VIEW_HTML = page(`<div class="wrap" id="root"><div class="muted">Loading…</div></div>`, `
const root = document.getElementById('root');
let state = null; let path = '/';
function render() {
  if (!state) return;
  const s = state;
  const pending = s.unpublished || 0;
  root.innerHTML = '<div class="head"><div><div class="title">' + esc(s.name) + '</div><div class="url">' + esc((s.url || '').replace(/^https?:\\/\\//, '')) + '</div></div>'
    + '<div class="row">' + (pending ? '<span class="badge warn">' + pending + ' unpublished change' + (pending === 1 ? '' : 's') + '</span>' : (s.published ? '<span class="badge">Up to date</span>' : '<span class="badge warn">Not published yet</span>')) + '</div></div>'
    + (s.published && s.url ? '<iframe class="frame" id="frame" src="' + esc(s.url + path) + '"></iframe>' : '<div class="note">Publish once to see the live site here.</div>')
    + (s.pages && s.pages.length > 1 ? '<div class="pages">' + s.pages.map((p) => '<button data-path="' + esc(p.path) + '">' + esc(p.name) + '</button>').join('') + '</div>' : '')
    + '<div class="row"><button class="primary" id="publish"' + (pending || !s.published ? '' : ' disabled') + '>Publish</button>'
    + '<button id="editor">Open in editor</button>' + (s.url ? '<button id="open">Open site</button>' : '') + '</div><div class="note" id="note"></div>';
  root.querySelectorAll('[data-path]').forEach((el) => el.addEventListener('click', () => { path = el.dataset.path; const f = document.getElementById('frame'); if (f) f.src = s.url + path; }));
  document.getElementById('editor').onclick = () => yelly.openLink(s.editor_url);
  const open = document.getElementById('open'); if (open) open.onclick = () => yelly.openLink(s.url + path);
  document.getElementById('publish').onclick = publish;
}
async function publish() {
  const btn = document.getElementById('publish'); btn.disabled = true;
  document.getElementById('note').textContent = 'Publishing…';
  try {
    const result = await yelly.callTool('publish', {});
    if (result && result.isError) throw new Error(textOf(result));
    state.unpublished = 0; state.published = true;
    render();
    document.getElementById('note').textContent = 'Published. The live site is updated.';
    const f = document.getElementById('frame'); if (f) f.src = state.url + path + (path.includes('?') ? '&' : '?') + 'v=' + Date.now();
  } catch (e) {
    btn.disabled = false;
    document.getElementById('note').textContent = 'Could not publish: ' + (e && e.message ? e.message : e);
  }
}
yelly.onResult = (result) => { state = result.structuredContent || null; render(); };
`);
