/**
 * Mapping between the editor window and the canvas iframe, which is drawn
 * scaled (zoom is a CSS transform on its container).
 */

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** iframe.getBoundingClientRect() is scaled; iframe.clientWidth is not. */
export function canvasScale(iframeRect: Rect, iframeClientWidth: number): number {
  return iframeClientWidth > 0 ? iframeRect.width / iframeClientWidth : 1;
}

/** A point in the editor window → the same point inside the iframe. */
export function toCanvasPoint(clientX: number, clientY: number, iframeRect: Rect, scale: number) {
  return { x: (clientX - iframeRect.left) / scale, y: (clientY - iframeRect.top) / scale };
}

/** Where a canvas point sits on an element, as fractions (so pins follow layout changes). */
export function anchorOn(point: { x: number; y: number }, elementRect: Rect) {
  const fx = elementRect.width > 0 ? (point.x - elementRect.left) / elementRect.width : 0.5;
  const fy = elementRect.height > 0 ? (point.y - elementRect.top) / elementRect.height : 0.5;
  return { x: Math.min(1, Math.max(0, fx)), y: Math.min(1, Math.max(0, fy)) };
}

/** An element's anchor → the point in the editor window, or null when it is scrolled out of the canvas. */
export function pinPosition(
  anchor: { x?: number; y?: number },
  elementRect: Rect,
  iframeRect: Rect,
  scale: number,
): { x: number; y: number } | null {
  const fx = anchor.x ?? 0;
  const fy = anchor.y ?? 0;
  const x = iframeRect.left + (elementRect.left + fx * elementRect.width) * scale;
  const y = iframeRect.top + (elementRect.top + fy * elementRect.height) * scale;
  const inside = x >= iframeRect.left - 1 && x <= iframeRect.left + iframeRect.width + 1
    && y >= iframeRect.top - 1 && y <= iframeRect.top + iframeRect.height + 1;
  return inside ? { x, y } : null;
}

/** Keep a popover of the given size on screen, next to a point. */
export function placePopover(point: { x: number; y: number }, size: { width: number; height: number }, viewport: { width: number; height: number }) {
  // Beside the pin (32px, tip at the point), top-aligned with it, as in Figma.
  const margin = 12;
  let left = point.x + 40;
  let top = point.y - 32;
  if (left + size.width > viewport.width - margin) left = point.x - size.width - 8;
  if (top + size.height > viewport.height - margin) top = viewport.height - margin - size.height;
  return { left: Math.max(margin, left), top: Math.max(margin, top) };
}
