'use client';

/** Small building blocks shared by the canvas comments (Figma-style). */

import { useLayoutEffect, useRef } from 'react';

import { Button } from '@/components/ui/button';
import Icon from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

/**
 * Floating surfaces use Ycode's popover tokens, so panels, cards and menus
 * look like the rest of the editor (and follow its theme).
 */
export const SURFACE = 'bg-popover text-foreground border border-border shadow-lg';

/** Above the canvas overlays (z-70s); Ycode's menus default to z-50. */
export const MENU_Z = 'z-[90]';

const COLORS = ['#3b82f6', '#8b5cf6', '#ec4899', '#f97316', '#10b981', '#06b6d4', '#eab308', '#ef4444'];

/** A stable colour per author, like Figma's multiplayer colours. */
export function avatarColor(name: string): string {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[hash % COLORS.length];
}

export function initials(name: string): string {
  const clean = name.split('@')[0].replace(/[._-]+/g, ' ').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0][0]).toUpperCase();
}

export function Avatar({ name, ai = false, size = 24 }: { name: string; ai?: boolean; size?: number }) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white select-none"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.4),
        background: ai ? 'linear-gradient(135deg,#8b5cf6,#3b82f6)' : avatarColor(name),
      }}
      title={ai ? 'AI' : name}
    >
      {ai ? '✦' : initials(name)}
    </span>
  );
}

/**
 * The pin and the cursor share one shape: a soft rounded square whose
 * bottom-left corner is the sharp tip that sits on the commented spot.
 */
export const PIN_SIZE = 32;
export const PIN_RADIUS = `${PIN_SIZE * 0.42}px ${PIN_SIZE * 0.42}px ${PIN_SIZE * 0.42}px 2px`;

// 28×28 cursor, white bubble with a dark outline and a small plus, tip at (2, 26).
export const COMMENT_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28">'
  + '<path d="M2.5 25.5V13a10.5 10.5 0 0 1 10.5-10.5h2A10.5 10.5 0 0 1 25.5 13v2A10.5 10.5 0 0 1 15 25.5z" fill="white" stroke="#1e1e1e" stroke-width="1.5" stroke-linejoin="round"/>'
  + '<path d="M14 9.5v7M10.5 13h7" stroke="#1e1e1e" stroke-width="1.5" stroke-linecap="round"/>'
  + '</svg>',
)}") 2 26, crosshair`;

/** Figma-like composer in Ycode's input style: grows as you type, send button inside. */
export function Composer({
  value, onChange, onSubmit, onCancel, placeholder, autoFocus, sending = false, className,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel?: () => void;
  placeholder: string;
  autoFocus?: boolean;
  sending?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [value]);

  const ready = value.trim().length > 0 && !sending;
  return (
    <div className={cn('flex items-end gap-1 rounded-lg bg-input pl-3 pr-1 py-1 border border-transparent focus-within:border-ring transition-colors', className)}>
      <textarea
        ref={ref} autoFocus={autoFocus}
        value={value} rows={1}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (ready) onSubmit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onCancel?.();
            (e.target as HTMLTextAreaElement).blur();
          }
        }}
        placeholder={placeholder}
        className="flex-1 min-w-0 resize-none bg-transparent py-1 text-xs leading-5 text-foreground placeholder:text-muted-foreground outline-none"
      />
      <Button
        type="button" size="icon-xs"
        variant={ready ? 'default' : 'secondary'}
        onClick={onSubmit} disabled={!ready}
        aria-label="Send" className="mb-0.5 rounded-full"
      >
        {sending ? <Spinner className="size-3" /> : <Icon name="arrow-up" />}
      </Button>
    </div>
  );
}
