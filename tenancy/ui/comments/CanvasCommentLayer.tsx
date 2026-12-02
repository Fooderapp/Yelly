'use client';

/**
 * Figma-style comments on the canvas. In comment mode the cursor becomes a
 * comment pin: hover highlights the element under it, a click drops a pin
 * there and opens a composer. Pins stay on their element (as fractions of
 * its box), follow scrolling, zoom and layout changes, and open the thread.
 *
 * The canvas is an iframe; this layer sits above it in the editor window and
 * reads element positions from the iframe's DOM ([data-layer-id]).
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { getLayerName } from '@/lib/layer-display-utils';
import { findLayerById } from '@/lib/layer-utils';
import { useComponentsStore } from '@/stores/useComponentsStore';
import { useEditorStore } from '@/stores/useEditorStore';
import { usePagesStore } from '@/stores/usePagesStore';
import type { Layer } from '@/types';

import { layerText } from '../../comments/prompt';
import type { CommentThread } from '../../comments/types';
import { useComments } from './CommentsContext';
import { anchorOn, canvasScale, pinPosition, placePopover, toCanvasPoint, type Rect } from './geometry';
import ThreadView from './ThreadView';

const CANVAS_SELECTOR = 'iframe[title="Canvas Editor"]';

// A rounded-square comment cursor, its sharp corner at the bottom-left (hotspot 2 22).
const COMMENT_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M2.5 21.5V7.5a5 5 0 0 1 5-5h9a5 5 0 0 1 5 5v9a5 5 0 0 1-5 5z" fill="#3b82f6" stroke="white" stroke-width="1.5"/></svg>',
)}") 2 22, crosshair`;

interface Draft {
  point: { x: number; y: number };
  layerId: string | null;
  anchor: { x: number; y: number };
}

function getCanvas(): HTMLIFrameElement | null {
  return document.querySelector<HTMLIFrameElement>(CANVAS_SELECTOR);
}

/** The scroll container the canvas sits in (or the canvas document itself). */
function scrollCanvas(dx: number, dy: number) {
  const iframe = getCanvas();
  let el: HTMLElement | null = iframe?.parentElement ?? null;
  while (el) {
    const style = getComputedStyle(el);
    if (/(auto|scroll)/.test(style.overflowY + style.overflowX) && (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)) {
      el.scrollBy({ top: dy, left: dx });
      return;
    }
    el = el.parentElement;
  }
  iframe?.contentWindow?.scrollBy({ top: dy, left: dx });
}

function layerElement(doc: Document, layerId: string): HTMLElement | null {
  return doc.querySelector<HTMLElement>(`[data-layer-id="${CSS.escape(layerId)}"]`);
}

/** The layer under a window point, with where on it the point is. */
function hitTest(clientX: number, clientY: number) {
  const iframe = getCanvas();
  const doc = iframe?.contentDocument;
  if (!iframe || !doc) return null;
  const frameRect = iframe.getBoundingClientRect();
  const scale = canvasScale(frameRect, iframe.clientWidth);
  const point = toCanvasPoint(clientX, clientY, frameRect, scale);
  const el = doc.elementFromPoint(point.x, point.y)?.closest<HTMLElement>('[data-layer-id]') ?? null;
  if (!el) return { layerId: null, anchor: { x: 0.5, y: 0.5 }, box: null };
  const rect = el.getBoundingClientRect();
  const box: Rect = {
    left: frameRect.left + rect.left * scale,
    top: frameRect.top + rect.top * scale,
    width: rect.width * scale,
    height: rect.height * scale,
  };
  return { layerId: el.getAttribute('data-layer-id'), anchor: anchorOn(point, rect), box };
}

function usePinPositions(threads: CommentThread[], active: boolean) {
  const [frame, setFrame] = useState<Rect | null>(null);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});

  useEffect(() => {
    if (!active) return;
    const update = () => {
      const iframe = getCanvas();
      const doc = iframe?.contentDocument;
      if (!iframe || !doc) {
        setFrame(null);
        return;
      }
      const frameRect = iframe.getBoundingClientRect();
      const scale = canvasScale(frameRect, iframe.clientWidth);
      const next: Record<string, { x: number; y: number }> = {};
      for (const t of threads) {
        const el = t.layer_id ? layerElement(doc, t.layer_id) : doc.body;
        if (!el) continue;
        const pos = pinPosition(t.anchor ?? {}, el.getBoundingClientRect(), frameRect, scale);
        if (pos) next[t.id] = { x: Math.round(pos.x), y: Math.round(pos.y) };
      }
      setFrame((prev) => (prev && prev.left === frameRect.left && prev.top === frameRect.top
        && prev.width === frameRect.width && prev.height === frameRect.height ? prev
        : { left: frameRect.left, top: frameRect.top, width: frameRect.width, height: frameRect.height }));
      setPositions((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    update();
    const timer = setInterval(update, 100);
    return () => clearInterval(timer);
  }, [threads, active]);

  return { frame, positions };
}

function Popover({ point, width = 320, children }: { point: { x: number; y: number }; width?: number; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: point.x + 18, top: point.y - 12 });
  useEffect(() => {
    const height = ref.current?.offsetHeight ?? 200;
    setPos(placePopover(point, { width, height }, { width: window.innerWidth, height: window.innerHeight }));
  }, [point, width, children]);
  return (
    <div
      ref={ref}
      style={{ left: pos.left, top: pos.top, width }}
      className="fixed z-[71] max-h-[70vh] overflow-y-auto rounded-xl border border-white/10 bg-neutral-900/95 backdrop-blur shadow-2xl p-3 text-white"
      onMouseDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  );
}

export default function CanvasCommentLayer() {
  const {
    commentMode, setCommentMode, openThreads, activeThreadId, setActiveThreadId, createThread, threads,
  } = useComments();
  const currentPageId = useEditorStore((s) => s.currentPageId);
  const editingComponentId = useEditorStore((s) => s.editingComponentId);
  const setSelectedLayerId = useEditorStore((s) => s.setSelectedLayerId);
  const draftsByPageId = usePagesStore((s) => s.draftsByPageId);
  const getComponentById = useComponentsStore((s) => s.getComponentById);

  const activeThread = threads?.find((t) => t.id === activeThreadId) ?? null;
  // Pins of open threads in comment mode; an opened (even resolved) thread keeps its pin.
  const pinned = commentMode
    ? [...openThreads, ...(activeThread && activeThread.status !== 'open' ? [activeThread] : [])]
    : activeThread ? [activeThread] : [];
  const { frame, positions } = usePinPositions(pinned, commentMode || !!activeThread);

  const [hover, setHover] = useState<Rect | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!commentMode) {
      setDraft(null);
      setHover(null);
    }
  }, [commentMode]);

  const layers = useCallback((): Layer[] => {
    if (editingComponentId) return getComponentById(editingComponentId)?.layers ?? [];
    if (currentPageId) return draftsByPageId[currentPageId]?.layers ?? [];
    return [];
  }, [editingComponentId, currentPageId, draftsByPageId, getComponentById]);

  const submit = async () => {
    if (!draft || !text.trim()) return;
    setSending(true);
    setError(null);
    try {
      const layer = draft.layerId ? findLayerById(layers(), draft.layerId) : null;
      const created = await createThread({
        body: text.trim(),
        layerId: draft.layerId && draft.layerId !== 'body' ? draft.layerId : null,
        snapshot: layer ? { name: getLayerName(layer), type: layer.name, text: layerText(layer) } : {},
        anchor: draft.anchor,
      });
      setDraft(null);
      setText('');
      if (created) setActiveThreadId(created.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send');
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      {/* Click catcher over the canvas, only in comment mode. */}
      {commentMode && frame && (
        <div
          className="fixed z-[69]"
          style={{ left: frame.left, top: frame.top, width: frame.width, height: frame.height, cursor: COMMENT_CURSOR }}
          onMouseMove={(e) => setHover(hitTest(e.clientX, e.clientY)?.box ?? null)}
          onMouseLeave={() => setHover(null)}
          onWheel={(e) => scrollCanvas(e.deltaX, e.deltaY)}
          onMouseDown={(e) => {
            e.preventDefault();
            if (activeThreadId) {
              setActiveThreadId(null);
              return;
            }
            const hit = hitTest(e.clientX, e.clientY);
            setDraft({ point: { x: e.clientX, y: e.clientY }, layerId: hit?.layerId ?? null, anchor: hit?.anchor ?? { x: 0.5, y: 0.5 } });
            setText('');
          }}
        />
      )}

      {commentMode && hover && !draft && (
        <div
          className="fixed z-[69] pointer-events-none rounded-sm border-2 border-blue-500/70"
          style={{ left: hover.left, top: hover.top, width: hover.width, height: hover.height }}
        />
      )}

      {/* Pins */}
      {pinned.map((t, i) => {
        const pos = positions[t.id];
        if (!pos) return null;
        const working = t.ai_status === 'queued' || t.ai_status === 'working';
        const initial = (t.author_name || '?').trim().charAt(0).toUpperCase();
        return (
          <button
            key={t.id} type="button"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => setActiveThreadId(activeThreadId === t.id ? null : t.id)}
            title={t.body}
            style={{ left: pos.x, top: pos.y }}
            className={`fixed z-[70] -translate-y-full flex items-center justify-center size-7 rounded-[9px] rounded-bl-[3px] border-2 border-white text-[11px] font-semibold text-white shadow-lg
              ${t.status === 'resolved' ? 'bg-neutral-500' : 'bg-blue-500'} ${activeThreadId === t.id ? 'ring-2 ring-blue-300' : ''} ${working ? 'animate-pulse' : ''}`}
          >
            {t.replies.length ? t.replies.length + 1 : initial || i + 1}
          </button>
        );
      })}

      {/* New comment */}
      {draft && (
        <>
          <div
            className="fixed z-[70] -translate-y-full size-7 rounded-[9px] rounded-bl-[3px] border-2 border-white bg-blue-500 shadow-lg pointer-events-none"
            style={{ left: draft.point.x, top: draft.point.y }}
          />
          <Popover point={draft.point} width={300}>
            <textarea
              autoFocus value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                } else if (e.key === 'Escape') {
                  setDraft(null);
                }
              }}
              rows={3} placeholder="What should change here?"
              className="w-full resize-none rounded-lg bg-white/5 border border-white/10 px-3 py-2 text-xs outline-none focus:border-white/30"
            />
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-[11px] text-white/40">Enter to send · Esc to cancel</span>
              <Button
                size="sm" onClick={submit}
                disabled={sending || !text.trim()}
              >
                {sending ? <Spinner /> : null} Comment
              </Button>
            </div>
            {error && <p className="mt-1 text-[11px] text-red-400">{error}</p>}
          </Popover>
        </>
      )}

      {/* Open thread */}
      {activeThread && positions[activeThread.id] && !draft && (
        <Popover point={positions[activeThread.id]}>
          <ThreadView
            thread={activeThread}
            onSelectElement={activeThread.layer_id ? () => {
              setSelectedLayerId(activeThread.layer_id);
              setCommentMode(false);
            } : undefined}
          />
        </Popover>
      )}
    </>
  );
}
