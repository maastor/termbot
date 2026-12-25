import type { ContextUsageSnapshot } from '../api/types.js';
import { sanitizeInline, truncate, width } from '../term/width.js';

export type ContextMeterTone = 'normal' | 'warn' | 'danger' | 'compacting';

export interface ContextMeterView {
  text: string;
  tone: ContextMeterTone;
  percent: number;
  compacting: boolean;
  cacheHit: boolean;
}

export function clampPercent(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, Math.round(v)));
}

/**
 * Format a compact, width-bounded context usage & compaction indicator for the chat header.
 * Guarantees: finite single-line output, percent clamped to 0..100, and display width <= maxWidth.
 */
export function formatContextMeter(
  usage: ContextUsageSnapshot | null | undefined,
  maxWidth: number,
  asciiMode = false,
  queued = false,
): ContextMeterView | null {
  if (!Number.isFinite(maxWidth) || maxWidth < 4) return null;
  if (!usage && !queued) return null;
  const cap = Math.floor(maxWidth);
  const percent = clampPercent(usage?.percent);
  const compacting = Boolean(usage?.compacting);
  const isQueued = Boolean(queued) && !compacting;
  const cacheRead = typeof usage?.cacheReadTokens === 'number' && Number.isFinite(usage.cacheReadTokens)
    ? Math.max(0, usage.cacheReadTokens)
    : 0;
  const cacheHit = cacheRead > 0;
  const danger = Boolean(usage?.overBudget) || percent >= 95;
  const tone: ContextMeterTone = compacting || isQueued
    ? 'compacting'
    : danger
      ? 'danger'
      : percent >= 80
        ? 'warn'
        : 'normal';

  let raw: string;
  if (compacting) {
    const full = asciiMode ? 'compacting...' : 'compacting…';
    const med = asciiMode ? 'compact...' : 'compact…';
    raw = width(full) <= cap ? full : width(med) <= cap ? med : truncate(full, cap);
  } else if (isQueued) {
    const full = 'compact queued';
    const short = 'queued';
    raw = width(full) <= cap ? full : width(short) <= cap ? short : truncate(short, cap);
  } else {
    const base = `ctx ${percent}%`;
    const withCache = cacheHit ? `${base} ${asciiMode ? 'c' : '⚡'}` : base;
    const short = `${percent}%`;
    if (width(withCache) <= cap) raw = withCache;
    else if (width(base) <= cap) raw = base;
    else if (width(short) <= cap) raw = short;
    else raw = truncate(short, cap);
  }

  const clean = sanitizeInline(raw);
  const text = width(clean) <= cap ? clean : truncate(clean, cap);
  return { text, tone, percent, compacting, cacheHit };
}
