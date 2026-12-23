import type { Line, Style } from './style.js';
import { graphemes, gwidth, sanitizeInline, width } from './width.js';
import { HitCollector } from '../ui/hits.js';

/** One terminal cell. A wide grapheme occupies its cell plus a following `cont` cell. */
export interface Cell { ch: string; style: Style; cont?: boolean }

export interface Rect { x: number; y: number; w: number; h: number }

const EMPTY: Style = {};

/** A screen-sized grid of cells that views draw into. Pure data: the output layer diffs and flushes it. */
export class Frame {
  readonly cells: Cell[];
  readonly hits = new HitCollector();
  cursor: { x: number; y: number } | null = null;
  constructor(readonly cols: number, readonly rows: number, bg?: Style) {
    this.cells = new Array(cols * rows);
    const st = bg ?? EMPTY;
    for (let i = 0; i < this.cells.length; i++) this.cells[i] = { ch: ' ', style: st };
  }

  get(x: number, y: number): Cell | undefined {
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return undefined;
    return this.cells[y * this.cols + x];
  }

  set(x: number, y: number, ch: string, style: Style) {
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return;
    const i = y * this.cols + x;
    // Overwriting half of a wide char: blank its other half.
    const old = this.cells[i];
    if (old.cont && x > 0) this.cells[i - 1] = { ch: ' ', style: this.cells[i - 1].style };
    else if (!old.cont && gwidth(old.ch) === 2 && x + 1 < this.cols) this.cells[i + 1] = { ch: ' ', style: this.cells[i + 1].style };
    this.cells[i] = { ch, style };
  }

  fill(r: Rect, style: Style, ch = ' ') {
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) this.set(x, y, ch, style);
  }

  /**
   * Write text at (x, y), clipped to `maxW` columns. Background falls through from the cell when the
   * style has none. Returns the columns written.
   */
  text(x: number, y: number, s: string, style: Style = EMPTY, maxW = this.cols - x): number {
    if (!s || maxW <= 0 || y < 0 || y >= this.rows) return 0;
    const cols = this.cols;
    const row = y * cols;
    const cells = this.cells;
    const hasBg = !!style.bg;
    let lastBg: string | undefined;
    let lastSt: Style = style;
    const resolveStyle = (underBg: string | undefined): Style => {
      if (hasBg || !underBg) return style;
      if (underBg === lastBg) return lastSt;
      lastBg = underBg;
      lastSt = { ...style, bg: underBg };
      return lastSt;
    };

    // Fast path: plain printable ASCII (no control chars, no wide glyphs, no grapheme clusters).
    let asciiOnly = true;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x20 || c >= 0x7f) { asciiOnly = false; break; }
    }
    if (asciiOnly) {
      const lim = Math.min(s.length, maxW);
      let col = 0;
      for (let i = 0; i < lim; i++) {
        const cx = x + col;
        if (cx >= 0 && cx < cols) {
          const idx = row + cx;
          const old = cells[idx];
          const st = resolveStyle(old.style.bg);
          if (old.cont && cx > 0) cells[idx - 1] = { ch: ' ', style: cells[idx - 1].style };
          else if (!old.cont && old.ch.length > 0 && (old.ch.charCodeAt(0) >= 0x7f || old.ch.length > 1) && gwidth(old.ch) === 2 && cx + 1 < cols) {
            cells[idx + 1] = { ch: ' ', style: cells[idx + 1].style };
          }
          cells[idx] = { ch: s[i], style: st };
        }
        col++;
      }
      return col;
    }

    let col = 0;
    for (const g of graphemes(sanitizeInline(s))) {
      const w = gwidth(g);
      if (w === 0) continue;
      if (col + w > maxW) break;
      const cx = x + col;
      const under = cx >= 0 && cx < cols ? cells[row + cx] : undefined;
      const st = under ? resolveStyle(under.style.bg) : style;
      this.set(cx, y, g, st);
      if (w === 2 && cx >= 0 && cx + 1 < cols) {
        cells[row + cx + 1] = { ch: '', style: st, cont: true };
      }
      col += w;
    }
    return col;
  }

  line(x: number, y: number, l: Line, maxW = this.cols - x, base?: Style): number {
    let col = 0;
    for (const sp of l) {
      if (col >= maxW) break;
      col += this.text(x + col, y, sp.text, base ? { ...base, ...sp.style } : sp.style ?? EMPTY, maxW - col);
    }
    return col;
  }

  /** Rounded (or square) border with optional labels inset in the top and bottom edges. */
  box(r: Rect, style: Style, opts: { rounded?: boolean; title?: Line; titleRight?: Line; footer?: Line; footerRight?: Line; ascii?: boolean } = {}) {
    if (r.w < 2 || r.h < 2) return;
    const ch = opts.ascii ? { tl: '+', tr: '+', bl: '+', br: '+', h: '-', v: '|' }
      : opts.rounded === false ? { tl: '┌', tr: '┐', bl: '└', br: '┘', h: '─', v: '│' }
        : { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│' };
    const x2 = r.x + r.w - 1, y2 = r.y + r.h - 1;
    const hasBg = !!style.bg;
    let lastBg: string | undefined;
    let lastSt: Style = style;
    const put = (cx: number, cy: number, glyph: string) => {
      const under = this.get(cx, cy);
      if (!under) return;
      let st = style;
      if (!hasBg && under.style.bg) {
        if (under.style.bg !== lastBg) { lastBg = under.style.bg; lastSt = { ...style, bg: lastBg }; }
        st = lastSt;
      }
      this.set(cx, cy, glyph, st);
    };
    for (let x = r.x + 1; x < x2; x++) { put(x, r.y, ch.h); put(x, y2, ch.h); }
    for (let y = r.y + 1; y < y2; y++) { put(r.x, y, ch.v); put(x2, y, ch.v); }
    put(r.x, r.y, ch.tl); put(x2, r.y, ch.tr);
    put(r.x, y2, ch.bl); put(x2, y2, ch.br);
    const label = (l: Line | undefined, y: number, right: boolean) => {
      if (!l) return;
      const w = l.reduce((a, s) => a + width(s.text), 0) + 2;
      const avail = r.w - 4;
      if (avail < 4) return;
      const x = right ? Math.max(r.x + 2, x2 - 1 - Math.min(w, avail)) : r.x + 2;
      this.line(x, y, [{ text: ' ' }, ...l, { text: ' ' }], Math.min(w, avail), { bg: style.bg });
    };
    label(opts.title, r.y, false); label(opts.titleRight, r.y, true);
    label(opts.footer, y2, false); label(opts.footerRight, y2, true);
  }

  /** Recolour a cell without changing its glyph. Wide characters keep both halves in sync. */
  recolor(x: number, y: number, style: Style) {
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return;
    const i = y * this.cols + x;
    const cell = this.cells[i];
    if (cell.cont && x > 0) {
      const lead = this.cells[i - 1];
      lead.style = { ...lead.style, ...style };
      cell.style = { ...cell.style, ...style };
      return;
    }
    cell.style = { ...cell.style, ...style };
    if (gwidth(cell.ch) === 2 && x + 1 < this.cols) this.cells[i + 1].style = { ...this.cells[i + 1].style, ...style };
  }

  /** Plain text of the frame (for tests and snapshots). */
  toText(): string {
    const out: string[] = [];
    for (let y = 0; y < this.rows; y++) {
      let s = '';
      for (let x = 0; x < this.cols; x++) { const c = this.cells[y * this.cols + x]; if (!c.cont) s += c.ch; }
      out.push(s.replace(/\s+$/, ''));
    }
    return out.join('\n');
  }
}
