import type { Agent } from '../api/types.js';
import { DEFAULT_SECTION } from '../localstate.js';
import type { Rect } from '../term/frame.js';
import type { Model } from '../state/model.js';

export const MIN_COLS = 50;
export const MIN_ROWS = 14;
export const WIDE = 100;
export const MIN_ATTACH_WIDTH = 70;

export interface Layout {
  tooSmall: boolean;
  frame: Rect;
  footer: Rect;
  left: Rect | null;
  rule: number | null;
  right: Rect | null;
  attach: Rect | null;
  attachRule: number | null;
  single: boolean;
}

/** Pane geometry for the current size and focus. Shared by the view and mouse hit-testing. */
export function layout(m: Model): Layout {
  const { cols, rows } = m;
  const tooSmall = cols < MIN_COLS || rows < MIN_ROWS;
  const frame = { x: 0, y: 0, w: cols, h: rows };
  const inner = { x: 1, y: 1, w: cols - 2, h: rows - 2 };
  const footer = { x: inner.x + 1, y: inner.y + inner.h - 1, w: inner.w - 2, h: 1 };
  const body = { x: inner.x, y: inner.y, w: inner.w, h: inner.h - 1 };
  const single = cols < WIDE;
  let left: Rect | null = null, right: Rect | null = null, rule: number | null = null;
  if (single) {
    if (m.focus === 'bots' || !m.openId) left = body; else right = body;
  } else {
    const lw = Math.max(34, Math.min(52, Math.round(cols * 0.33)));
    left = { x: body.x, y: body.y, w: lw, h: body.h };
    rule = body.x + lw;
    right = { x: rule + 1, y: body.y, w: body.w - lw - 1, h: body.h };
  }
  let attach: Rect | null = null, attachRule: number | null = null;
  if (m.attachPane && right && right.w >= MIN_ATTACH_WIDTH && m.openId && m.view === 'chat') {
    const aw = Math.round(right.w * 0.4);
    attach = { x: right.x + right.w - aw, y: right.y, w: aw, h: right.h };
    attachRule = attach.x - 1;
    right = { ...right, w: right.w - aw - 1 };
  }
  return { tooSmall, frame, footer, left, rule, right, attach, attachRule, single };
}

// ---- bots pane ---------------------------------------------------------------------------------------

export const BOTS_PAD = 1;
export const TILE_W = 11;
export const TILE_H = 7; // 5 sprite rows (10×10) + name + gap
export const MAX_GRID_COLS = 4;
export const ROW_H = 2;
/** Rows sit flush, like the mockup: the bold name line is the visual separator. */
export const ROW_GAP = 0;

export interface BotEntry { id: string; kind: 'tile' | 'row'; x: number; y: number; w: number; h: number; col?: number }
export interface SectionHeader { name: string; y: number; count: number }
export interface BotsLayout { entries: BotEntry[]; headers: SectionHeader[]; height: number; pinnedHeight: number; gridCols: number; filtered: boolean; empty: boolean }

export function sectionOf(m: Model, id: string): string { return m.local.sections[id] || DEFAULT_SECTION; }

export function sectionNames(m: Model): string[] {
  const used = new Set(m.agents.map((a) => sectionOf(m, a.id)));
  const order = m.local.sectionOrder.filter((s) => used.has(s));
  const rest = [...used].filter((s) => !order.includes(s)).sort((a, b) => (a === DEFAULT_SECTION ? 1 : b === DEFAULT_SECTION ? -1 : a.localeCompare(b)));
  return [...order, ...rest];
}

export function pinnedAgents(m: Model): Agent[] {
  const byId = new Map(m.agents.map((a) => [a.id, a]));
  const pins = m.local.pins.map((id) => byId.get(id)).filter(Boolean) as Agent[];
  return pins;
}

export function matchesFilter(a: Agent, q: string): boolean {
  if (!q) return true;
  const hay = `${a.name} ${a.title} ${a.description}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

/**
 * Positions (relative to the scrollable list area) of every bot: pinned tiles first, then section
 * rows. Pinned bots are not repeated in sections. With a filter, a flat list of matches.
 */
export function botsLayout(m: Model, width: number): BotsLayout {
  const entries: BotEntry[] = [];
  const headers: SectionHeader[] = [];
  const q = m.filter.text.text.trim();
  if (m.filter.active || q) {
    let y = 0;
    for (const a of m.agents.filter((a) => matchesFilter(a, q))) { entries.push({ id: a.id, kind: 'row', x: 0, y, w: width, h: ROW_H }); y += ROW_H + ROW_GAP; }
    return { entries, headers, height: y, pinnedHeight: 0, gridCols: 1, filtered: true, empty: !entries.length };
  }
  const gridCols = Math.max(1, Math.min(MAX_GRID_COLS, Math.floor((width + 1) / TILE_W)));
  const pinned = pinnedAgents(m);
  let y = 0;
  pinned.forEach((a, i) => {
    const col = i % gridCols, row = Math.floor(i / gridCols);
    const tileW = Math.floor((width + 1) / gridCols);
    entries.push({ id: a.id, kind: 'tile', x: col * tileW, y: row * TILE_H, w: tileW - 1, h: TILE_H - 1, col });
  });
  const pinnedHeight = pinned.length ? Math.ceil(pinned.length / gridCols) * TILE_H : 0;
  y = pinnedHeight;
  const pinnedSet = new Set(pinned.map((a) => a.id));
  for (const s of sectionNames(m)) {
    const members = m.agents.filter((a) => !pinnedSet.has(a.id) && sectionOf(m, a.id) === s);
    if (!members.length) continue;
    headers.push({ name: s, y, count: members.length });
    y += 1; // like the mockup: rows start right under the section label, a blank line ends the section
    for (const a of members) { entries.push({ id: a.id, kind: 'row', x: 0, y, w: width, h: ROW_H }); y += ROW_H + ROW_GAP; }
    y += 1;
  }
  return { entries, headers, height: y, pinnedHeight, gridCols, filtered: false, empty: !m.agents.length };
}

/**
 * Clamp and align bot-list scroll so pinned tile rows never scroll partway off the top edge.
 * Inside the pinned-grid band (0 < s < bl.pinnedHeight), scroll snaps to whole TILE_H rows.
 */
export function effectiveBotScroll(bl: BotsLayout, rawScroll: number, listH: number): number {
  if (bl.height <= listH) return 0;
  const maxScroll = Math.max(
    0,
    bl.height - listH,
    bl.pinnedHeight > listH ? bl.pinnedHeight - TILE_H : 0,
  );
  let s = Math.max(0, Math.min(Math.floor(rawScroll), maxScroll));
  if (bl.pinnedHeight > 0 && s > 0 && s < bl.pinnedHeight) {
    s = Math.min(bl.pinnedHeight, Math.ceil(s / TILE_H) * TILE_H);
  }
  return s;
}
