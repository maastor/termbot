/**
 * In-app mouse selection for the chat transcript. Mouse capture is on by default, so the
 * terminal cannot do its own drag selection; this maps cell drags onto transcript lines.
 */
import { DEFAULT_CHAT, activeThread, type ChatState, type Model } from './model.js';
import { chatGeom, transcriptOf } from '../ui/view.js';
import { layout } from '../ui/layout.js';
import { lineText } from '../term/style.js';
import { graphemes, gwidth } from '../term/width.js';
import type { Transcript } from '../ui/transcript.js';

export interface MousePoint { line: number; col: number }
export interface MouseSel { anchor: MousePoint; head: MousePoint }

export function orderSel(sel: MouseSel): { start: MousePoint; end: MousePoint } {
  const { anchor: a, head: b } = sel;
  if (a.line < b.line || (a.line === b.line && a.col <= b.col)) return { start: a, end: b };
  return { start: b, end: a };
}

export function samePoint(a: MousePoint, b: MousePoint) {
  return a.line === b.line && a.col === b.col;
}

/** Display-column slice, inclusive. A wide grapheme is kept when any of its cells is inside. */
export function sliceCols(text: string, from: number, toIncl: number): string {
  if (toIncl < from) return '';
  let col = 0;
  let out = '';
  for (const g of graphemes(text)) {
    const w = Math.max(1, gwidth(g));
    const start = col;
    const end = col + w - 1;
    if (end >= from && start <= toIncl) out += g;
    col += w;
    if (col > toIncl && start > toIncl) break;
  }
  return out;
}

function currentChatGeom(m: Model) {
  const L = layout(m);
  return L.right ? chatGeom(m, L.right) : null;
}

export function chatBodyContains(m: Model, x: number, y: number): boolean {
  const g = currentChatGeom(m);
  if (!g || m.view !== 'chat' || !m.openId) return false;
  const b = g.body;
  return x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h;
}

/** Map a screen cell onto a transcript line/column. Outside the body, clamp while dragging. */
export function chatPointAt(m: Model, x: number, y: number, clamp = false): MousePoint | null {
  if (!m.openId || m.view !== 'chat') return null;
  const g = currentChatGeom(m);
  if (!g) return null;
  const b = g.body;
  if (!clamp && (x < b.x || x >= b.x + b.w || y < b.y || y >= b.y + b.h)) return null;
  const cx = Math.max(b.x, Math.min(b.x + b.w - 1, x));
  const cy = Math.max(b.y, Math.min(b.y + b.h - 1, y));
  const thId = activeThread(m);
  if (!thId) return null;
  const tr = transcriptOf(m, m.openId, b.w);
  const cs = m.chat[thId] ?? DEFAULT_CHAT();
  const total = tr.lines.length;
  if (!total) return { line: 0, col: Math.max(0, cx - b.x) };
  const maxScroll = Math.max(0, total - b.h);
  const scroll = Math.min(cs.scroll, maxScroll);
  const start = Math.max(0, total - b.h - scroll);
  const line = Math.max(0, Math.min(total - 1, start + (cy - b.y)));
  const col = Math.max(0, Math.min(b.w - 1, cx - b.x));
  return { line, col };
}

export function selectionText(tr: Transcript, sel: MouseSel): string {
  if (!tr.lines.length) return '';
  const { start, end } = orderSel(sel);
  const last = tr.lines.length - 1;
  const from = Math.max(0, Math.min(last, start.line));
  const to = Math.max(0, Math.min(last, end.line));
  const parts: string[] = [];
  for (let line = from; line <= to; line++) {
    const text = lineText(tr.lines[line] ?? []);
    const c0 = line === from ? start.col : 0;
    const c1 = line === to ? end.col : 10_000;
    parts.push(sliceCols(text, c0, c1).replace(/\s+$/u, ''));
  }
  return parts.join('\n').replace(/^\n+|\n+$/g, '');
}

export function mouseSelectionText(m: Model): string {
  if (!m.openId) return '';
  const thId = activeThread(m);
  if (!thId) return '';
  const sel = m.chat[thId]?.mouseSel;
  if (!sel) return '';
  const g = currentChatGeom(m);
  if (!g) return '';
  return selectionText(transcriptOf(m, m.openId, g.body.w), sel);
}

export function cellInSel(sel: MouseSel, line: number, col: number): boolean {
  const { start, end } = orderSel(sel);
  if (line < start.line || line > end.line) return false;
  if (start.line === end.line) return col >= start.col && col <= end.col;
  if (line === start.line) return col >= start.col;
  if (line === end.line) return col <= end.col;
  return true;
}

export function chatState(m: Model): ChatState | null {
  const thId = activeThread(m);
  if (!thId) return null;
  return (m.chat[thId] ??= DEFAULT_CHAT());
}

export function clearMouseSel(m: Model) {
  const cs = chatState(m);
  if (cs) cs.mouseSel = null;
  m.mouseDrag = null;
}
