/**
 * The site card's own rendering of a page, for hosts that won't frame the site.
 *
 * Claude frames embedded sites for custom connectors only in some
 * organizations and conversations, but a view may always show an
 * `<iframe srcdoc>`: it inherits the view's CSP, under which styles, images
 * and fonts load from the domains the card declares (resourceDomains, no
 * approval needed). So the server fetches the page's HTML, drops its scripts
 * (Next's runtime can't run there), makes its addresses absolute, and adds a
 * small script for comments and links. The result is the real page, static.
 */

/** Hosts a rendered page loads styles, images and fonts from, besides the sites domain. */
export const PAGE_RESOURCE_HOSTS = ['https://fonts.googleapis.com', 'https://fonts.gstatic.com'];

export const MAX_PAGE_BYTES = 6_000_000;

/**
 * Claude hands a tool result over ~150,000 characters to its sandbox instead of
 * the view, so a page goes to the card in parts.
 */
export const PAGE_PART_CHARS = 90_000;

export function pagePart(html: string, part: number): { html: string; part: number; parts: number; total: number } {
  const parts = Math.max(1, Math.ceil(html.length / PAGE_PART_CHARS));
  const index = Math.min(Math.max(0, Math.floor(part)), parts - 1);
  return { html: html.slice(index * PAGE_PART_CHARS, (index + 1) * PAGE_PART_CHARS), part: index, parts, total: html.length };
}

const PIN_STYLE = 'position:absolute;z-index:2147483646;width:26px;height:26px;margin-top:-26px;border-radius:11px 11px 11px 2px;'
  + 'background:#3b82f6;color:#fff;border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.35);font:600 11px/22px -apple-system,Inter,sans-serif;'
  + 'text-align:center;cursor:pointer;padding:0;';

/**
 * Talks to the card like the preview's PreviewBridge (source 'yelly-preview'),
 * plus { type: 'navigate', path } for links to the site's pages and { type: 'scroll', y }.
 */
const PICKER = String.raw`(function(){
var path = window.__yellyPath || '/';
var NAMES = {h1:'Heading',h2:'Heading',h3:'Heading',h4:'Heading',h5:'Heading',h6:'Heading',p:'Text',span:'Text',img:'Image',picture:'Image',video:'Video',a:'Link',button:'Button',section:'Section',nav:'Navigation',header:'Header',footer:'Footer',form:'Form',input:'Field',textarea:'Field',ul:'List',ol:'List',li:'List item',svg:'Icon'};
var PIN = '__PIN__';
function post(m){ m.source = 'yelly-preview'; parent.postMessage(m, '*'); }
var mode = false, pins = [], draft = null;
var layer = document.createElement('div');
layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:2147483646;';
var outline = document.createElement('div');
outline.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483645;border:1.5px solid #3b82f6;border-radius:2px;display:none;';
function el(t){ return t && t.closest ? t.closest('[data-layer-id]') : null; }
function byLayer(id){ if (!id) return null; var all = document.querySelectorAll('[data-layer-id]'); for (var i = 0; i < all.length; i++) if (all[i].getAttribute('data-layer-id') === id) return all[i]; return null; }
function render(){
  layer.innerHTML = '';
  var list = pins.slice(); if (draft && draft.layerId) list.push({ id: '', n: 0, layer_id: draft.layerId, anchor: draft.anchor });
  list.forEach(function(p){
    var e = byLayer(p.layer_id); if (!e) return;
    var r = e.getBoundingClientRect(); var a = p.anchor || {};
    var d = document.createElement('button'); d.type = 'button'; d.textContent = p.id ? String(p.n) : '+';
    d.style.cssText = PIN + 'left:' + (r.left + scrollX + r.width * (a.x == null ? .5 : a.x)) + 'px;top:' + (r.top + scrollY + r.height * (a.y == null ? .5 : a.y)) + 'px;' + (p.id ? '' : 'background:#fff;color:#3b82f6;border-color:#3b82f6;');
    if (p.id) d.onclick = function(ev){ ev.preventDefault(); ev.stopPropagation(); post({ type: 'open-thread', id: p.id }); };
    layer.appendChild(d);
  });
}
addEventListener('message', function(ev){
  var m = ev.data; if (ev.source !== parent || !m || m.source !== 'yelly-card') return;
  if (m.type === 'comment-mode') { mode = !!m.on; document.documentElement.style.cursor = mode ? 'crosshair' : ''; if (!mode) outline.style.display = 'none'; }
  else if (m.type === 'pins') { pins = m.pins || []; render(); }
  else if (m.type === 'draft-pin') { draft = m.layerId ? { layerId: m.layerId, anchor: m.anchor } : null; render(); }
});
document.addEventListener('mousemove', function(ev){
  if (!mode) return; var e = el(ev.target);
  if (!e) { outline.style.display = 'none'; return; }
  var r = e.getBoundingClientRect();
  outline.style.display = 'block'; outline.style.left = r.left + 'px'; outline.style.top = r.top + 'px'; outline.style.width = r.width + 'px'; outline.style.height = r.height + 'px';
}, true);
document.addEventListener('click', function(ev){
  var t = ev.target; if (layer.contains(t)) return;
  if (mode) {
    ev.preventDefault(); ev.stopPropagation();
    var e = el(t); if (!e) return;
    var r = e.getBoundingClientRect();
    var text = (e.innerText || e.getAttribute('alt') || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    post({ type: 'pick', layerId: e.getAttribute('data-layer-id'), element: { name: NAMES[e.tagName.toLowerCase()] || 'Block', text: text },
      anchor: { x: r.width ? Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) : .5, y: r.height ? Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)) : .5 }, path: path });
    return;
  }
  var a = t && t.closest ? t.closest('a[href]') : null;
  if (!a) return;
  ev.preventDefault();
  var href = a.getAttribute('href') || '';
  if (href.charAt(0) === '#') { var x = document.getElementById(href.slice(1)); if (x) x.scrollIntoView({ behavior: 'smooth' }); return; }
  var origins = window.__yellyOrigins || []; var u;
  try { u = new URL(href, origins[0]); } catch (e) { return; }
  if (origins.indexOf(u.origin) < 0) { if (/^https?:$/.test(u.protocol)) post({ type: 'open-link', url: u.href }); return; }
  var p = u.pathname.replace(/^\/yp\/[^/]+/, '').replace(/^\/ycode\/preview/, '') || '/';
  if (/^\/(ycode|_next|a|api)(\/|$)/.test(p)) return;
  post({ type: 'navigate', path: p });
}, true);
document.addEventListener('submit', function(ev){ ev.preventDefault(); }, true);
var tm; addEventListener('scroll', function(){ clearTimeout(tm); tm = setTimeout(function(){ post({ type: 'scroll', y: scrollY }); }, 150); }, { passive: true });
addEventListener('resize', render);
function init(){
  document.body.appendChild(layer); document.body.appendChild(outline);
  if (window.__yellyScroll) window.scrollTo(0, window.__yellyScroll);
  if (window.ResizeObserver) new ResizeObserver(render).observe(document.body);
  post({ type: 'ready', path: path, text: (document.body.innerText || '').length });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();`.replace('__PIN__', PIN_STYLE);

function absolute(value: string, origin: string): string {
  return value.startsWith('/') && !value.startsWith('//') ? origin + value : value;
}

/**
 * The page ready for `srcdoc`: no scripts, absolute addresses, the comment and
 * link script added. `origin` is where the page came from.
 */
export function staticPage(html: string, origin: string, options: { path: string; scroll?: number; origins?: string[] } = { path: '/' }): string {
  let out = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\/>/gi, '')
    .replace(/<link\b[^>]*\b(?:as=["']?script|rel=["']?modulepreload)[^>]*>/gi, '')
    .replace(/<meta\b[^>]*http-equiv=["']?(?:refresh|content-security-policy)[^>]*>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, '')
    // Addresses: src="/…", href="/…", poster, action, srcset lists, CSS url(/…).
    .replace(/(\s(?:src|href|poster|action|data-src)\s*=\s*)(["'])\/(?!\/)/gi, `$1$2${origin}/`)
    .replace(/(\s(?:srcset|imagesrcset)\s*=\s*)(["'])([^"']*)\2/gi, (_m, attr: string, quote: string, list: string) =>
      `${attr}${quote}${list.split(',').map((part) => part.trim().replace(/^\S+/, (url) => absolute(url, origin))).join(', ')}${quote}`)
    .replace(/url\(\s*(["']?)\/(?!\/)/gi, `url($1${origin}/`);

  const origins = [origin, ...(options.origins ?? [])];
  const boot = `<script>window.__yellyPath=${JSON.stringify(options.path).replace(/</g, '\\u003c')};window.__yellyOrigins=${JSON.stringify(origins).replace(/</g, '\\u003c')};window.__yellyScroll=${Math.max(0, Math.round(options.scroll ?? 0))};</script>`
    + `<script>${PICKER}</script>`;
  // Animations' starting states ([data-layer-id="…"] { opacity: 0 … }) wait for
  // a script to play them: without scripts, show the elements as designed.
  out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (_m, open: string, css: string, close: string) =>
    open + css.replace(/\[data-layer-id="[^"]+"\]\s*\{[^{}]*\}/g, '') + close);
  out = /<\/body>/i.test(out) ? out.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${boot}</body>`) : out + boot;
  return out;
}
