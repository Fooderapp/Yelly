'use client';

/**
 * Runs inside the draft preview when it is shown in the AI chat's site card
 * (/yp/<token>/..., framed by the card). It talks only to its parent frame:
 *
 *   → parent  { source: 'yelly-preview', type: 'ready', path }
 *             { type: 'pick', layerId, element, anchor, point, path }  (comment mode click)
 *             { type: 'open-thread', id }                                (pin click)
 *             { type: 'open-link', url }                                 (external link)
 *   ← parent  { source: 'yelly-card', type: 'comment-mode', on }
 *             { type: 'pins', pins: [{ id, n, layer_id, anchor }] }
 *             { type: 'draft-pin', layerId, anchor } | { type: 'draft-pin' } to clear
 *
 * It also keeps navigation inside the signed preview (links to other pages
 * get the /yp/<token>/ prefix). Elsewhere it renders nothing.
 */

import { useEffect } from 'react';

interface Pin {
  id: string;
  n: number;
  layer_id: string | null;
  anchor?: { x?: number; y?: number };
}

const PIN_STYLE = 'position:absolute;z-index:2147483646;width:26px;height:26px;margin-top:-26px;border-radius:11px 11px 11px 2px;'
  + 'background:#3b82f6;color:#fff;border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.35);font:600 11px/22px -apple-system,Inter,sans-serif;'
  + 'text-align:center;cursor:pointer;';

const ELEMENT_NAMES: Record<string, string> = {
  h1: 'Heading', h2: 'Heading', h3: 'Heading', h4: 'Heading', h5: 'Heading', h6: 'Heading',
  p: 'Text', span: 'Text', img: 'Image', video: 'Video', a: 'Link', button: 'Button',
  section: 'Section', nav: 'Navigation', header: 'Header', footer: 'Footer', form: 'Form',
  input: 'Field', textarea: 'Field', ul: 'List', ol: 'List', li: 'List item', svg: 'Icon',
};

/** A readable name for an element: "Heading", "Image"... ("Block" for the rest). */
export function elementName(tag: string): string {
  return ELEMENT_NAMES[tag.toLowerCase()] ?? 'Block';
}

export function previewPrefix(pathname: string): { prefix: string; path: string } | null {
  const match = pathname.match(/^(\/yp\/[^/]+)(\/.*)?$/);
  return match ? { prefix: match[1], path: match[2] || '/' } : null;
}

/** Where a link inside the preview should go: null to leave it alone. */
export function previewHref(href: string, prefix: string, origin: string): { internal: string } | { external: string } | null {
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return /^https?:$/.test(url.protocol) ? { external: url.href } : null;
  if (url.pathname.startsWith('/yp/')) return null;
  const path = url.pathname.replace(/^\/ycode\/preview/, '') || '/';
  if (path.startsWith('/ycode') || path.startsWith('/_next') || path.startsWith('/a/')) return null;
  return { internal: `${prefix}${path === '/' ? '' : path}${url.search}${url.hash}` };
}

export default function PreviewBridge() {
  useEffect(() => {
    const info = previewPrefix(window.location.pathname);
    if (!info || window.parent === window) return;
    const post = (message: Record<string, unknown>) => window.parent.postMessage({ source: 'yelly-preview', ...message }, '*');

    let commentMode = false;
    let pins: Pin[] = [];
    let draft: { layerId?: string; anchor?: { x?: number; y?: number } } | null = null;
    const layer = document.createElement('div');
    layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:2147483646;';
    document.body.appendChild(layer);
    const outline = document.createElement('div');
    outline.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483645;border:1.5px solid #3b82f6;border-radius:2px;display:none;';
    document.body.appendChild(outline);

    const elementOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>('[data-layer-id]') : null);
    const byLayer = (id: string | null | undefined) => (id ? document.querySelector<HTMLElement>(`[data-layer-id="${CSS.escape(id)}"]`) : null);

    const place = (el: HTMLElement, anchor?: { x?: number; y?: number }) => {
      const target = el.getBoundingClientRect();
      return {
        left: target.left + window.scrollX + target.width * (anchor?.x ?? 0.5),
        top: target.top + window.scrollY + target.height * (anchor?.y ?? 0.5),
      };
    };

    const renderPins = () => {
      layer.innerHTML = '';
      const all = [...pins, ...(draft?.layerId ? [{ id: '', n: 0, layer_id: draft.layerId, anchor: draft.anchor }] : [])];
      for (const pin of all) {
        const el = byLayer(pin.layer_id);
        if (!el) continue;
        const { left, top } = place(el, pin.anchor);
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.textContent = pin.id ? String(pin.n) : '+';
        dot.style.cssText = `${PIN_STYLE}left:${left}px;top:${top}px;${pin.id ? '' : 'background:#fff;color:#3b82f6;border-color:#3b82f6;'}`;
        if (pin.id) {
          dot.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            post({ type: 'open-thread', id: pin.id });
          });
        }
        layer.appendChild(dot);
      }
    };

    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const data = event.data as { source?: string; type?: string; on?: boolean; pins?: Pin[]; layerId?: string; anchor?: { x?: number; y?: number } };
      if (data?.source !== 'yelly-card') return;
      if (data.type === 'comment-mode') {
        commentMode = !!data.on;
        document.documentElement.style.cursor = commentMode ? 'crosshair' : '';
        if (!commentMode) outline.style.display = 'none';
      } else if (data.type === 'pins') {
        pins = Array.isArray(data.pins) ? data.pins : [];
        renderPins();
      } else if (data.type === 'draft-pin') {
        draft = data.layerId ? { layerId: data.layerId, anchor: data.anchor } : null;
        renderPins();
      }
    };

    const onMove = (event: MouseEvent) => {
      if (!commentMode) return;
      const el = elementOf(event.target);
      if (!el) {
        outline.style.display = 'none';
        return;
      }
      const r = el.getBoundingClientRect();
      Object.assign(outline.style, { display: 'block', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    };

    const onClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target && layer.contains(target)) return;
      if (commentMode) {
        event.preventDefault();
        event.stopPropagation();
        const el = elementOf(target);
        if (!el) return;
        const r = el.getBoundingClientRect();
        const anchor = {
          x: r.width ? Math.min(1, Math.max(0, (event.clientX - r.left) / r.width)) : 0.5,
          y: r.height ? Math.min(1, Math.max(0, (event.clientY - r.top) / r.height)) : 0.5,
        };
        const text = (el.innerText || el.getAttribute('alt') || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        post({
          type: 'pick',
          layerId: el.getAttribute('data-layer-id'),
          element: { name: elementName(el.tagName), text },
          anchor,
          point: { x: event.clientX, y: event.clientY },
          path: info.path,
        });
        return;
      }
      const link = target?.closest('a[href]') as HTMLAnchorElement | null;
      if (!link) return;
      const next = previewHref(link.getAttribute('href') ?? '', info.prefix, window.location.origin);
      if (!next) return;
      event.preventDefault();
      if ('internal' in next) window.location.assign(next.internal);
      else post({ type: 'open-link', url: next.external });
    };

    let raf = 0;
    const onLayout = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(renderPins);
    };

    window.addEventListener('message', onMessage);
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    window.addEventListener('resize', onLayout);
    const observer = new ResizeObserver(onLayout);
    observer.observe(document.body);
    post({ type: 'ready', path: info.path });

    return () => {
      window.removeEventListener('message', onMessage);
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('resize', onLayout);
      observer.disconnect();
      layer.remove();
      outline.remove();
    };
  }, []);

  return null;
}
