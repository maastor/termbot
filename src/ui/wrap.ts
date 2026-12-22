import type { Line, Span, Style } from '../term/style.js';
import { graphemes, gwidth, TAB_SPACES, width } from '../term/width.js';

interface Piece { text: string; style?: Style; w: number; space: boolean }

function isSpaceCode(c: number): boolean {
  return c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c || c === 0x0b || c === 0xa0;
}

function pieces(line: Line): Piece[] {
  const out: Piece[] = [];
  for (let li = 0; li < line.length; li++) {
    const sp = line[li];
    const s = sp.text;
    const len = s.length;
    let i = 0;
    while (i < len) {
      const spc = isSpaceCode(s.charCodeAt(i));
      const start = i;
      let ascii = true;
      while (i < len) {
        const c = s.charCodeAt(i);
        if (isSpaceCode(c) !== spc) break;
        if (c < 0x20 || c >= 0x7f) ascii = false;
        i++;
      }
      const part = start === 0 && i === len ? s : s.slice(start, i);
      out.push({ text: part, style: sp.style, w: ascii ? i - start : width(part), space: spc });
    }
  }
  return out;
}

function push(l: Line, text: string, style?: Style) {
  const last = l[l.length - 1];
  if (last && last.style === style) last.text += text;
  else l.push(style ? { text, style } : { text });
}

/**
 * Word-wrap styled text to `w` columns. `first`/`rest` are prefixes (e.g. bullets and their hanging
 * indent) whose widths are subtracted. Words longer than a line are broken by grapheme. Hard newlines
 * in span text start new lines and preserve their indentation.
 */
export function wrap(line: Line, w: number, first: Line = [], rest: Line = first.length ? [{ text: ' '.repeat(lineWidth(first)) }] : []): Line[] {
  // Fast path: single-line content with no hard newlines and no leading/trailing spaces that already fits.
  let hasBreakOrTab = false;
  let totalW = 0;
  let firstCh = -1;
  let lastCh = -1;
  for (let i = 0; i < line.length; i++) {
    const t = line[i].text;
    if (!t) continue;
    if (t.includes('\n') || t.includes('\t')) { hasBreakOrTab = true; break; }
    if (firstCh === -1) firstCh = t.charCodeAt(0);
    lastCh = t.charCodeAt(t.length - 1);
    totalW += width(t);
  }
  if (!hasBreakOrTab && totalW > 0 && firstCh > 0x20 && firstCh < 0x7f && lastCh > 0x20 && lastCh < 0x7f) {
    const avail0 = Math.max(1, w - lineWidth(first));
    if (totalW <= avail0) {
      const merged: Line = [];
      for (let i = 0; i < line.length; i++) {
        const sp = line[i];
        if (sp.text) push(merged, sp.text, sp.style);
      }
      return [first.length ? [...first, ...merged] : merged];
    }
  }

  const out: Line[] = [];
  // Split on hard newlines first.
  const paras: Line[] = [[]];
  for (const sp of line) {
    const parts = sp.text.replace(/\t/g, TAB_SPACES).split('\n');
    parts.forEach((p, i) => { if (i > 0) paras.push([]); if (p) paras[paras.length - 1].push({ text: p, style: sp.style }); });
  }
  let prefix = first;
  for (const para of paras) {
    let cur: Line = [];
    let avail = Math.max(1, w - lineWidth(prefix));
    let used = 0;
    let leading = true;
    const newLine = () => {
      out.push(prefix.length ? [...prefix, ...cur] : cur);
      prefix = rest;
      cur = []; avail = Math.max(1, w - lineWidth(rest)); used = 0;
    };
    for (const p of pieces(para)) {
      if (p.space && !leading) {
        if (used === 0) continue; // no leading spaces on wrapped lines
        if (used + p.w >= avail) { newLine(); continue; }
      }
      const afterWord = !leading;
      if (!p.space) leading = false;
      if (used + p.w <= avail) { push(cur, p.text, p.style); used += p.w; continue; }
      if (afterWord && p.w <= avail && used > 0) {
        // drop trailing space before wrapping
        const last = cur[cur.length - 1];
        if (last) last.text = last.text.replace(/\s+$/, '');
        newLine(); push(cur, p.text, p.style); used = p.w; continue;
      }
      // break a long word
      for (const g of graphemes(p.text)) {
        const gw = gwidth(g);
        if (used + gw > avail) newLine();
        push(cur, g, p.style); used += gw;
      }
    }
    const last = cur[cur.length - 1];
    if (last) last.text = last.text.replace(/\s+$/, '');
    newLine();
  }
  return out;
}

export function lineWidth(l: Line): number {
  let w = 0;
  for (const s of l) w += width(s.text);
  return w;
}

/** Clip a styled line to `w` columns (with an ellipsis when clipped). */
export function clipLine(l: Line, w: number, ellipsis = '…'): Line {
  if (lineWidth(l) <= w) return l;
  const out: Line = [];
  let used = 0;
  const max = w - width(ellipsis);
  for (const sp of l) {
    let t = '';
    for (const g of graphemes(sp.text)) {
      const gw = gwidth(g);
      if (used + gw > max) { if (t) out.push({ text: t, style: sp.style }); out.push({ text: ellipsis, style: sp.style }); return out; }
      t += g; used += gw;
    }
    out.push({ text: t, style: sp.style });
  }
  return out;
}

export const span = (text: string, style?: Style): Span => (style ? { text, style } : { text });
