import type { Line, Span, Style } from '../term/style.js';
import { graphemes, gwidth, width } from '../term/width.js';

interface Piece { text: string; style?: Style; w: number; space: boolean }

function pieces(line: Line): Piece[] {
  const out: Piece[] = [];
  for (const sp of line) {
    for (const part of sp.text.split(/(\s+)/)) {
      if (!part) continue;
      out.push({ text: part, style: sp.style, w: width(part), space: /^\s+$/.test(part) });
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
 * in span text start new lines.
 */
export function wrap(line: Line, w: number, first: Line = [], rest: Line = first.length ? [{ text: ' '.repeat(lineWidth(first)) }] : []): Line[] {
  const out: Line[] = [];
  // Split on hard newlines first.
  const paras: Line[] = [[]];
  for (const sp of line) {
    const parts = sp.text.split('\n');
    parts.forEach((p, i) => { if (i > 0) paras.push([]); if (p) paras[paras.length - 1].push({ text: p, style: sp.style }); });
  }
  let isFirst = true;
  for (const para of paras) {
    let cur: Line = [...(isFirst ? first : rest)];
    let cw = lineWidth(cur);
    let avail = Math.max(1, w - cw);
    let used = 0;
    const newLine = () => { out.push(cur); isFirst = false; cur = [...rest]; cw = lineWidth(cur); avail = Math.max(1, w - cw); used = 0; };
    for (const p of pieces(para)) {
      if (p.space) {
        if (used === 0) continue; // no leading spaces on wrapped lines
        if (used + p.w >= avail) { newLine(); continue; }
        push(cur, p.text, p.style); used += p.w;
        continue;
      }
      if (used + p.w <= avail) { push(cur, p.text, p.style); used += p.w; continue; }
      if (p.w <= avail && used > 0) {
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
    out.push(cur);
    isFirst = false;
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
