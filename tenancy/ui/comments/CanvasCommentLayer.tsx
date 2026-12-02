'use client';

/**
 * Figma-style comments on the canvas. In comment mode the cursor becomes a
 * comment bubble; a click drops a pin there with a composer beside it. Pins
 * show the author, expand into a preview on hover, open the thread on click
 * and can be dragged to another spot. They stay on their element (as
 * fractions of its box) and follow scrolling, zoom and layout changes.
 *
 * The canvas is an iframe; this layer sits above it in the editor window and
 * reads element positions from the iframe's DOM ([data-layer-id]).
 */

import { useCallback, useEffect, useRef, useState } from 'react';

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
import { Avatar, COMMENT_CURSOR, Composer, PIN_RADIUS, PIN_SIZE } from './parts';
import ThreadView, { timeAgo } from './ThreadView';

const CANVAS_SELECTOR = 'iframe[title="Canvas Editor"]';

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
  const [pos, setPos] = useState({ left: point.x + PIN_SIZE + 8, top: point.y - PIN_SIZE });
  useEffect(() => {
    const height = ref.current?.offsetHeight ?? 200;
    setPos(placePopover(point, { width, height }, { width: window.innerWidth, height: window.innerHeight }));
  }, [point, width, children]);
  return (
    <div
      ref={ref}
      style={{ left: pos.left, top: pos.top, width }}
      className="fixed z-[71] rounded-2xl border border-white/10 bg-neutral-900/95 backdrop-blur shadow-2xl text-white animate-in fade-in zoom-in-95 duration-100"
      onMouseDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  );
}

function snapshotOf(layers: Layer[], layerId: string | null) {
  const layer = layerId ? findLayerById(layers, layerId) : null;
  return layer ? { name: getLayerName(layer), type: layer.name, text: layerText(layer) } : {};
}

/**
 * A pin: the author's avatar in the comment bubble. Hover expands it into a
 * preview, a click opens the thread, and dragging moves it (own comments).
 */
function Pin({ thread, pos, active, canMove, onOpen, onDrop }: {
  thread: CommentThread;
  pos: { x: number; y: number };
  active: boolean;
  canMove: boolean;
  onOpen: () => void;
  onDrop: (clientX: number, clientY: number) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const start = useRef<{ x: number; y: number; moved: boolean } | null>(null);

  const working = thread.ai_status === 'queued' || thread.ai_status === 'working';
  const resolved = thread.status === 'resolved';
  const at = drag ?? pos;
  const expanded = hovered && !active && !drag;
  const lastReply = thread.replies[thread.replies.length - 1];

  return (
    <div
      role="button" tabIndex={0}
      aria-label={`Comment by ${thread.author_name}`}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        start.current = { x: e.clientX, y: e.clientY, moved: false };
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const s = start.current;
        if (!s || !canMove) return;
        if (!s.moved && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 4) return;
        s.moved = true;
        setDrag({ x: e.clientX, y: e.clientY });
      }}
      onPointerUp={(e) => {
        const s = start.current;
        start.current = null;
        if (s?.moved) {
          setDrag(null);
          onDrop(e.clientX, e.clientY);
        } else {
          onOpen();
        }
      }}
      onPointerCancel={() => { start.current = null; setDrag(null); }}
      onKeyDown={(e) => { if (e.key === 'Enter') onOpen(); }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{ left: at.x, top: at.y, borderRadius: expanded ? '16px 16px 16px 2px' : PIN_RADIUS }}
      className={`fixed -translate-y-full select-none bg-white shadow-[0_2px_10px_rgba(0,0,0,0.35)] transition-[border-radius,box-shadow] duration-150
        ${expanded ? 'z-[72] w-64 p-2.5' : 'z-[70] p-1'}
        ${active ? 'ring-2 ring-blue-500' : ''} ${drag ? 'cursor-grabbing shadow-xl' : canMove ? 'cursor-pointer' : 'cursor-pointer'}
        ${resolved && !expanded ? 'opacity-60' : ''}`}
    >
      {expanded ? (
        <div className="flex gap-2.5 animate-in fade-in duration-100">
          <Avatar name={thread.author_name} ai={thread.author_kind === 'ai'} />
          <div className="min-w-0 flex-1 text-neutral-900">
            <div className="flex items-baseline gap-1.5">
              <span className="truncate text-[12px] font-semibold">{thread.author_name.split('@')[0]}</span>
              <span className="shrink-0 text-[11px] text-neutral-400">{timeAgo(thread.created_at)}</span>
            </div>
            <p className="mt-0.5 text-[12px] leading-[18px] line-clamp-2 break-words">{thread.body}</p>
            {(thread.replies.length > 0 || working || resolved) && (
              <p className="mt-1 text-[11px] text-neutral-500">
                {working ? 'AI is working on it…'
                  : resolved ? 'Resolved'
                    : `${thread.replies.length} ${thread.replies.length === 1 ? 'reply' : 'replies'}${lastReply ? ` · ${lastReply.author_kind === 'ai' ? 'AI' : lastReply.author_name.split('@')[0]}` : ''}`}
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="relative">
          <Avatar name={thread.author_name} ai={thread.author_kind === 'ai'} />
          {working && <span className="absolute -inset-[3px] rounded-full border-2 border-violet-500 border-t-transparent animate-spin" />}
          {thread.replies.length > 0 && !working && (
            <span className="absolute -top-2.5 -right-2.5 min-w-4 h-4 px-1 rounded-full bg-neutral-900 border border-white text-[9px] font-semibold leading-[14px] text-white text-center">
              {thread.replies.length + 1}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export default function CanvasCommentLayer() {
  const {
    commentMode, setCommentMode, openThreads, activeThreadId, setActiveThreadId, createThread, threads, moveThread, me,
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

  const cancelDraft = () => {
    setDraft(null);
    setText('');
    setError(null);
  };

  const submit = async () => {
    if (!draft || !text.trim()) return;
    setSending(true);
    setError(null);
    try {
      const layerId = draft.layerId && draft.layerId !== 'body' ? draft.layerId : null;
      const created = await createThread({
        body: text.trim(), layerId, snapshot: snapshotOf(layers(), layerId), anchor: draft.anchor,
      });
      cancelDraft();
      if (created) setActiveThreadId(created.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send');
    } finally {
      setSending(false);
    }
  };

  const dropPin = (thread: CommentThread, clientX: number, clientY: number) => {
    const hit = hitTest(clientX, clientY);
    if (!hit) return;
    const layerId = hit.layerId && hit.layerId !== 'body' ? hit.layerId : null;
    moveThread(thread.id, { layerId, anchor: hit.anchor, snapshot: snapshotOf(layers(), layerId) }).catch(() => {});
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
            // As in Figma: a click away first closes what's open.
            if (activeThreadId) {
              setActiveThreadId(null);
              return;
            }
            if (draft && !text.trim()) {
              cancelDraft();
              return;
            }
            const hit = hitTest(e.clientX, e.clientY);
            // With text typed, the draft moves to the new spot and keeps it.
            setDraft({ point: { x: e.clientX, y: e.clientY }, layerId: hit?.layerId ?? null, anchor: hit?.anchor ?? { x: 0.5, y: 0.5 } });
          }}
        />
      )}

      {commentMode && hover && !draft && !activeThreadId && (
        <div
          className="fixed z-[69] pointer-events-none rounded-[2px] outline outline-1 outline-blue-500/60"
          style={{ left: hover.left, top: hover.top, width: hover.width, height: hover.height }}
        />
      )}

      {pinned.map((t) => {
        const pos = positions[t.id];
        if (!pos) return null;
        return (
          <Pin
            key={t.id} thread={t}
            pos={pos}
            active={activeThreadId === t.id}
            canMove={commentMode && !!me.id && t.author_id === me.id}
            onOpen={() => {
              cancelDraft();
              setActiveThreadId(activeThreadId === t.id ? null : t.id);
            }}
            onDrop={(x, y) => dropPin(t, x, y)}
          />
        );
      })}

      {/* New comment: your avatar in a pin, the composer beside it. */}
      {draft && (
        <>
          <div
            className="fixed z-[70] -translate-y-full p-1 bg-white shadow-[0_2px_10px_rgba(0,0,0,0.35)] ring-2 ring-blue-500 pointer-events-none animate-in zoom-in-50 duration-150"
            style={{ left: draft.point.x, top: draft.point.y, borderRadius: PIN_RADIUS, transformOrigin: 'bottom left' }}
          >
            <Avatar name={me.name} />
          </div>
          <Popover point={draft.point} width={300}>
            <div className="p-2">
              <Composer
                autoFocus value={text}
                onChange={setText}
                onSubmit={submit} onCancel={cancelDraft}
                placeholder="Add a comment" sending={sending}
              />
              {error && <p className="px-1 pt-1.5 text-[11px] text-red-400">{error}</p>}
            </div>
          </Popover>
        </>
      )}

      {/* Open thread */}
      {activeThread && positions[activeThread.id] && !draft && (
        <Popover point={positions[activeThread.id]}>
          <ThreadView
            thread={activeThread}
            onClose={() => setActiveThreadId(null)}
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
