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
  onContext: () => {},
  host: null,
  context: {},
  callTool: (name, args) => rpc('tools/call', { name, arguments: args || {} }),
  openLink: (url) => rpc('ui/open-link', { url }),
  say: (text) => rpc('ui/message', { role: 'user', content: [{ type: 'text', text }] }),
  requestMode: (mode) => rpc('ui/request-display-mode', { mode }),
  // Origins the host lets this view frame; undefined when it doesn't say.
  allowedFrames: () => { const h = yelly.host; const c = h && h.hostCapabilities && h.hostCapabilities.sandbox && h.hostCapabilities.sandbox.csp; return c ? (c.frameDomains || []) : undefined; },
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
  else if (m.method === 'ui/notifications/host-context-changed') { yelly.context = Object.assign({}, yelly.context, m.params || {}); applyTheme(yelly.context); yelly.onContext(yelly.context); }
  else if (m.id != null && m.method) {
    // Requests from the host: answer the ones we know, refuse the rest.
    const known = m.method === 'ui/resource-teardown' || m.method === 'ping';
    window.parent.postMessage(known ? { jsonrpc: '2.0', id: m.id, result: {} } : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } }, '*');
  }
});
new ResizeObserver(() => notify('ui/notifications/size-changed', { height: Math.ceil(document.documentElement.getBoundingClientRect().height) }))
  .observe(document.documentElement);
rpc('ui/initialize', { appInfo: { name: 'Yelly', version: '1.1.0' }, appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] }, protocolVersion: '2026-01-26' })
  .then((r) => { yelly.host = r || {}; yelly.context = (r && r.hostContext) || {}; applyTheme(yelly.context); notify('ui/notifications/initialized', {}); yelly.onContext(yelly.context); })
  .catch(() => { notify('ui/notifications/initialized', {}); });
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
.stage { position: relative; width: 100%; height: 460px; border: 1px solid var(--line); border-radius: 12px; background: #fff; overflow: hidden; }
body.full .stage { height: calc(100vh - 210px); min-height: 320px; }
.frame { width: 100%; height: 100%; border: 0; display: block; }
.shotscroll { width: 100%; height: 100%; overflow: auto; }
.shotwrap { position: relative; }
.shotwrap img { width: 100%; display: block; }
.shotwrap.picking img { cursor: crosshair; }
.pin { position: absolute; width: 26px; height: 26px; margin: -26px 0 0 0; border-radius: 42% 42% 42% 2px; background: #3b82f6; color: #fff; font: 600 11px/26px sans-serif; text-align: center; box-shadow: 0 2px 6px rgba(0,0,0,.3); cursor: pointer; border: 2px solid #fff; }
.pin.draft { background: #f59e0b; }
.overlay { position: absolute; inset: 0; display: grid; place-items: center; color: #737373; font-size: 12px; background: rgba(255,255,255,.7); }
.err { padding: 10px; border-radius: 10px; background: rgba(239,68,68,.1); color: #b91c1c; font-size: 12px; }
:root[data-theme="dark"] .err { color: #fca5a5; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.chips button { padding: 3px 9px; font-size: 12px; max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.spacer { flex: 1; }
.row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--card); color: var(--muted); }
.badge.warn { background: rgba(234,179,8,.15); color: #b45309; }
.pages { display: flex; gap: 6px; flex-wrap: wrap; }
.pages button { padding: 4px 10px; font-size: 12px; }
.note { font-size: 12px; color: var(--muted); }
.seg { display: inline-flex; background: var(--card); border-radius: 10px; padding: 2px; }
.seg button { background: transparent; padding: 5px 10px; }
.seg button.on, .pages button.on { background: var(--line); }
.panel { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid var(--line); border-radius: 12px; background: var(--card); }
.panel textarea { font: inherit; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 8px; resize: vertical; }
.reply { font-size: 12px; padding-left: 10px; border-left: 2px solid var(--line); }
label.muted { display: inline-flex; gap: 6px; align-items: center; }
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

/**
 * Site card: the site (draft preview or live), its pages, comments,
 * unpublished changes, Publish and Open in editor. Hosts that won't frame the
 * site get a snapshot instead, which takes comments too. It refreshes itself
 * while it is on screen, and opens beside the chat where the host allows.
 */
export const SITE_VIEW_HTML = page(`<div class="wrap" id="root"><div class="muted">Loading…</div></div>`, `
const root = document.getElementById('root');
let state = null; let errorText = null;
let view = 'draft'; let path = '/'; let commenting = false; let pick = null; let openThread = null; let busy = false;
let display = null; // 'frame' | 'shot'
let frameReady = false; let readyTimer = null;
let shot = { key: null, url: null, loading: false, error: null };
let lastNote = '';
const frame = () => document.getElementById('frame');
const toFrame = (msg) => { const f = frame(); if (f && f.contentWindow) f.contentWindow.postMessage(Object.assign({ source: 'yelly-card' }, msg), '*'); };
const pageFor = (p) => (state.pages || []).find((x) => x.path === p) || null;
const commentsOn = (p) => { const pg = pageFor(p); return (state.comments || []).filter((c) => pg && c.page_id === pg.id); };
const frameBase = () => view === 'draft' ? state.preview_url : (state.live_frame_url || state.url);
const frameSrc = () => { const b = frameBase(); return b ? b + (path === '/' ? (view === 'draft' ? '' : '/') : path) : ''; };

function originOf(u) { try { return new URL(u); } catch (e) { return null; } }
function canFrame(u) {
  const allowed = yelly.allowedFrames();
  if (allowed === undefined) return true;
  const o = originOf(u); if (!o) return false;
  return allowed.some((d) => {
    const a = originOf(String(d).replace('*.', 'wild.')); if (!a || a.protocol !== o.protocol || a.port !== o.port) return false;
    if (String(d).indexOf('*.') >= 0) { const suffix = a.hostname.slice(5); return o.hostname.endsWith('.' + suffix); }
    return a.hostname === o.hostname;
  });
}
function chooseDisplay() {
  const base = frameBase();
  if (base && canFrame(base)) return 'frame';
  return state.can_snapshot ? 'shot' : (base ? 'frame' : 'none');
}
function syncFrame() {
  if (display !== 'frame') return;
  toFrame({ type: 'comment-mode', on: commenting && view === 'draft' });
  toFrame({ type: 'pins', pins: view === 'draft' ? commentsOn(path).filter((c) => c.layer_id).map((c) => ({ id: c.id, n: c.n, layer_id: c.layer_id, anchor: c.anchor })) : [] });
  toFrame({ type: 'draft-pin', layerId: pick ? pick.layerId : null, anchor: pick ? pick.anchor : null });
}
function armReadyTimer() {
  clearTimeout(readyTimer); frameReady = false;
  if (view !== 'draft' || !state.can_snapshot) return;
  // The draft preview says "ready"; if it never does, the host blocked it.
  readyTimer = setTimeout(() => { if (!frameReady && display === 'frame') { display = 'shot'; lastNote = 'This chat can\\'t show the page itself, so here is a snapshot. Comments work on it too.'; render(); } }, 9000);
}
function loadShot(force) {
  const key = view + ' ' + path + ' ' + state.version;
  if (!force && shot.key === key && (shot.url || shot.loading)) return;
  shot = { key, url: shot.key && shot.key.split(' ').slice(0, 2).join(' ') === view + ' ' + path ? shot.url : null, loading: true, error: null };
  yelly.callTool('site_snapshot', { path, mode: view }).then((r) => {
    if (shot.key !== key) return;
    if (r && r.isError) throw new Error(textOf(r));
    shot = { key, url: r.structuredContent.image, loading: false, error: null }; renderStage();
  }).catch((e) => { if (shot.key !== key) return; shot = { key, url: null, loading: false, error: (e && e.message) || String(e) }; renderStage(); });
}
function stageHtml() {
  if (display === 'frame') return '<iframe class="frame" id="frame" src="' + esc(frameSrc()) + '"></iframe>';
  if (display === 'shot') {
    const pins = commentsOn(path).filter((c) => !c.layer_id && c.anchor && c.anchor.x != null).map((c) => '<span class="pin" data-thread="' + esc(c.id) + '" style="left:' + (c.anchor.x * 100) + '%;top:' + (c.anchor.y * 100) + '%">' + c.n + '</span>').join('')
      + (pick && !pick.layerId ? '<span class="pin draft" style="left:' + (pick.anchor.x * 100) + '%;top:' + (pick.anchor.y * 100) + '%">+</span>' : '');
    return '<div class="shotscroll" id="shotscroll">' + (shot.url ? '<div class="shotwrap' + (commenting ? ' picking' : '') + '" id="shotwrap"><img id="shot" alt="" src="' + esc(shot.url) + '">' + pins + '</div>' : '')
      + (shot.loading ? '<div class="overlay">' + (shot.url ? 'Updating…' : 'Taking a snapshot…') + '</div>' : '')
      + (shot.error ? '<div class="overlay">Could not take a snapshot: ' + esc(shot.error) + '</div>' : '') + '</div>';
  }
  return '<div class="overlay">Publish once to see the site here.</div>';
}
function renderStage() {
  const st = document.getElementById('stage'); if (!st) return;
  const scroll = document.getElementById('shotscroll'); const top = scroll ? scroll.scrollTop : 0;
  st.innerHTML = stageHtml();
  const sc = document.getElementById('shotscroll'); if (sc) sc.scrollTop = top;
  bindStage();
}
function bindStage() {
  const f = frame(); if (f) f.onload = syncFrame;
  const img = document.getElementById('shot');
  if (img) img.onclick = (e) => {
    if (!commenting || view !== 'draft') return;
    const r = img.getBoundingClientRect();
    const pg = pageFor(path);
    pick = { path, layerId: null, anchor: { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }, element: { name: pg ? pg.name + ' page' : 'Page', text: '' } };
    openThread = null; render();
  };
  root.querySelectorAll('.pin[data-thread]').forEach((el) => el.onclick = (e) => { e.stopPropagation(); openThread = (state.comments || []).find((c) => c.id === el.dataset.thread) || null; pick = null; render(); });
}
function layoutMode() {
  const ctx = yelly.context || {};
  document.body.classList.toggle('full', ctx.displayMode === 'fullscreen');
}
function render() {
  layoutMode();
  if (errorText && !state) {
    root.innerHTML = '<div class="err">' + esc(errorText) + '</div><div class="row"><button id="retry">Try again</button></div>';
    document.getElementById('retry').onclick = refresh; return;
  }
  if (!state) return;
  const s = state; const pending = s.unpublished || 0;
  if (!display) { display = chooseDisplay(); if (display === 'frame') armReadyTimer(); }
  if (display === 'shot') loadShot(false);
  const ctx = yelly.context || {};
  const canExpand = (ctx.availableDisplayModes || []).indexOf('fullscreen') >= 0 && ctx.displayMode !== 'fullscreen';
  const openCount = (s.comments || []).length;
  const pageComments = commentsOn(path);
  const otherShown = display === 'frame' ? !!frameBase() && s.can_snapshot : canFrame(frameBase() || '') && !!frameBase();
  root.innerHTML = '<div class="head"><div><div class="title">' + esc(s.name) + '</div><div class="url">' + esc((s.url || '').replace('https://', '')) + '</div></div>'
    + '<div class="row">' + (pending ? '<span class="badge warn">' + pending + ' unpublished change' + (pending === 1 ? '' : 's') + '</span>' : (s.published ? '<span class="badge">Up to date</span>' : '<span class="badge warn">Not published yet</span>'))
    + (canExpand ? '<button id="expand" title="Open beside the chat">⤢</button>' : '') + '</div></div>'
    + '<div class="row"><div class="seg">' + (s.preview_url ? '<button data-view="draft" class="' + (view === 'draft' ? 'on' : '') + '">Draft</button>' : '') + (s.published && (s.live_frame_url || s.url) ? '<button data-view="live" class="' + (view === 'live' ? 'on' : '') + '">Live</button>' : '') + '</div>'
    + (view === 'draft' ? '<button id="comment" class="' + (commenting ? 'primary' : '') + '">' + (commenting ? 'Click on the page…' : 'Comment') + (openCount ? ' · ' + openCount : '') + '</button>' : '')
    + '<span class="spacer"></span>' + (otherShown ? '<button id="swap" class="muted">' + (display === 'frame' ? 'Snapshot' : 'Interactive') + '</button>' : '') + '</div>'
    + '<div class="stage" id="stage">' + stageHtml() + '</div>'
    + (pageComments.length && !pick && !openThread ? '<div class="chips">' + pageComments.map((c) => '<button data-thread="' + esc(c.id) + '">#' + c.n + ' ' + esc(c.body) + '</button>').join('') + '</div>' : '')
    + (pick ? '<div class="panel"><div class="muted">Comment on ' + esc(pick.element.name) + (pick.element.text ? ' · “' + esc(pick.element.text.slice(0, 60)) + '”' : '') + '</div>'
      + '<textarea id="body" rows="3" placeholder="What should change here?"></textarea>'
      + '<div class="row"><label class="muted"><input type="checkbox" id="toai" checked> Send to the AI now</label><span class="spacer"></span><button id="cancel">Cancel</button><button class="primary" id="send">Comment</button></div></div>' : '')
    + (openThread ? '<div class="panel"><div class="row"><b>#' + openThread.n + '</b><span class="muted">' + esc(openThread.author) + '</span><span class="spacer"></span><button id="closethread">Close</button></div>'
      + '<div>' + esc(openThread.body) + '</div>' + (openThread.replies || []).map((r) => '<div class="reply"><span class="muted">' + esc(r.from_ai ? 'AI' : r.author) + ':</span> ' + esc(r.body) + '</div>').join('')
      + '<div class="row"><button class="primary" id="askai">Ask AI to fix</button></div></div>' : '')
    + (s.pages && s.pages.length > 1 ? '<div class="pages">' + s.pages.map((p) => '<button data-path="' + esc(p.path) + '" class="' + (p.path === path ? 'on' : '') + '">' + esc(p.name) + '</button>').join('') + '</div>' : '')
    + '<div class="row"><button class="primary" id="publish"' + (pending || !s.published ? '' : ' disabled') + '>Publish</button>'
    + '<button id="editor">Open in editor</button>' + (s.url ? '<button id="open">Open site</button>' : '') + '</div><div class="note" id="note">' + esc(lastNote) + '</div>';
  root.querySelectorAll('[data-view]').forEach((el) => el.onclick = () => { if (view === el.dataset.view) return; view = el.dataset.view; commenting = false; pick = null; display = null; render(); });
  root.querySelectorAll('[data-path]').forEach((el) => el.onclick = () => { path = el.dataset.path; pick = null; if (display === 'frame') armReadyTimer(); render(); });
  root.querySelectorAll('.chips [data-thread]').forEach((el) => el.onclick = () => { openThread = (state.comments || []).find((c) => c.id === el.dataset.thread) || null; render(); });
  const ex = document.getElementById('expand'); if (ex) ex.onclick = () => yelly.requestMode('fullscreen').catch(() => {});
  const sw = document.getElementById('swap'); if (sw) sw.onclick = () => { display = display === 'frame' ? 'shot' : 'frame'; lastNote = ''; if (display === 'frame') armReadyTimer(); render(); };
  const c = document.getElementById('comment'); if (c) c.onclick = () => { commenting = !commenting; if (!commenting) pick = null; render(); };
  const cancel = document.getElementById('cancel'); if (cancel) cancel.onclick = () => { pick = null; render(); };
  const send = document.getElementById('send'); if (send) send.onclick = sendComment;
  const body = document.getElementById('body'); if (body) { body.focus(); body.onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) sendComment(); }; }
  const close = document.getElementById('closethread'); if (close) close.onclick = () => { openThread = null; render(); };
  const ask = document.getElementById('askai'); if (ask) ask.onclick = () => askAi(openThread);
  document.getElementById('editor').onclick = () => yelly.openLink(s.editor_url);
  const open = document.getElementById('open'); if (open) open.onclick = () => yelly.openLink(s.url + (path === '/' ? '' : path));
  document.getElementById('publish').onclick = publish;
  bindStage();
}
function note(text) { lastNote = text; const n = document.getElementById('note'); if (n) n.textContent = text; }
function askAi(t) {
  const pg = (state.pages || []).find((p) => p.id === t.page_id);
  yelly.say('Please work on comment #' + t.n + ' (id ' + t.id + ')' + (pg ? ' on the page "' + pg.name + '"' : '') + (t.layer_id ? '' : ' (marked on the page, about ' + Math.round((t.anchor && t.anchor.y || 0) * 100) + '% down)') + ': "' + t.body + '". Make the change, reply to the comment, resolve it, then show the site.');
}
async function sendComment() {
  const text = (document.getElementById('body').value || '').trim();
  if (!text || busy || !pick) return;
  const toAi = document.getElementById('toai').checked;
  const pg = pageFor(pick.path);
  if (!pg) { note('This page can not take comments here; use the editor.'); return; }
  busy = true; note('Saving…');
  try {
    const result = await yelly.callTool('add_comment', { page_id: pg.id, layer_id: pick.layerId || undefined, body: text, anchor: pick.anchor, element: pick.element });
    if (result && result.isError) throw new Error(textOf(result));
    const created = (result && result.structuredContent) || {};
    const thread = { id: created.id, n: (state.comments || []).length + 1, page_id: pg.id, layer_id: pick.layerId, anchor: pick.anchor, body: text, author: created.author || 'You', replies: [] };
    state.comments = (state.comments || []).concat([thread]);
    pick = null; commenting = false; busy = false;
    lastNote = 'Comment saved. It shows in the editor too.'; render(); syncFrame();
    if (toAi) askAi(thread);
  } catch (e) {
    busy = false; note('Could not save: ' + (e && e.message ? e.message : e));
  }
}
async function publish() {
  const btn = document.getElementById('publish'); btn.disabled = true;
  note('Publishing…');
  try {
    const result = await yelly.callTool('publish', {});
    if (result && result.isError) throw new Error(textOf(result));
    lastNote = 'Published. The live site is updated.';
    await refresh();
  } catch (e) {
    btn.disabled = false; note('Could not publish: ' + (e && e.message ? e.message : e));
  }
}

// ---- keeping up with changes while the card is on screen
let onScreen = true; let polling = false; let failures = 0; let seenComments = null;
new IntersectionObserver((entries) => { onScreen = entries.some((e) => e.isIntersecting); }).observe(document.body);
async function refresh() {
  try {
    const r = await yelly.callTool('show_site', {});
    if (r && r.isError) throw new Error(textOf(r));
    apply(r.structuredContent, true);
  } catch (e) { errorText = (e && e.message) || String(e); if (!state) render(); }
}
function apply(next, keepView) {
  if (!next || next.error) { errorText = (next && next.error) || 'Something went wrong'; if (!state || !keepView) { state = null; render(); } return; }
  const changed = !state || state.version !== next.version;
  const siteChanged = !state || state.id !== next.id;
  errorText = null;
  if (next.note && !keepView) lastNote = next.note;
  state = next;
  if (siteChanged) { view = next.preview_url ? 'draft' : 'live'; path = '/'; display = null; pick = null; openThread = null; }
  if (openThread) openThread = (state.comments || []).find((c) => c.id === openThread.id) || null;
  if (keepView && changed && !siteChanged) {
    if (display === 'frame') { const f = frame(); if (f) { f.src = frameSrc(); if (view === 'draft') armReadyTimer(); } }
    if (display === 'shot') loadShot(true);
    if (!pick) { const scroll = document.getElementById('shotscroll'); const top = scroll ? scroll.scrollTop : 0; render(); const sc = document.getElementById('shotscroll'); if (sc) sc.scrollTop = top; }
    return;
  }
  if (!keepView || siteChanged || !pick) render();
  syncFrame();
}
setInterval(async () => {
  if (!state || polling || !onScreen || document.visibilityState !== 'visible' || failures > 5 || pick || busy) return;
  polling = true;
  try {
    const r = await yelly.callTool('site_card_version', {});
    if (r && r.isError) throw new Error(textOf(r));
    const v = r.structuredContent || {};
    failures = 0;
    if (v.site_id !== state.id || v.version !== state.version || (seenComments !== null && v.comments !== seenComments)) await refresh();
    seenComments = v.comments;
  } catch (e) { failures++; } finally { polling = false; }
}, 5000);

window.addEventListener('message', (event) => {
  const m = event.data; const f = frame();
  if (!m || m.source !== 'yelly-preview' || !f || event.source !== f.contentWindow) return;
  if (m.type === 'ready') { frameReady = true; clearTimeout(readyTimer); path = m.path || '/'; syncFrame(); root.querySelectorAll('[data-path]').forEach((el) => el.classList.toggle('on', el.dataset.path === path)); }
  else if (m.type === 'pick') { pick = m; openThread = null; render(); }
  else if (m.type === 'open-thread') { openThread = (state.comments || []).find((c) => c.id === m.id) || null; pick = null; render(); }
  else if (m.type === 'open-link' && m.url) yelly.openLink(m.url);
});
yelly.onContext = () => { if (state || errorText) { layoutMode(); const ex = document.getElementById('expand'); if (state && (!ex) !== ((yelly.context.availableDisplayModes || []).indexOf('fullscreen') < 0 || yelly.context.displayMode === 'fullscreen')) render(); } };
yelly.onResult = (result) => {
  const sc = result && result.structuredContent;
  if (result && result.isError && !(sc && sc.id)) { errorText = (sc && sc.error) || textOf(result) || 'Something went wrong'; state = null; render(); return; }
  apply(sc, false);
  if (sc && sc.just_published) { view = 'live'; display = null; lastNote = 'Published. This is the live site.'; render(); }
};
`);
