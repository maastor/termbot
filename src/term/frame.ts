import type { Line, Style } from './style.js';
import { graphemes, gwidth, sanitizeInline } from './width.js';

/** One terminal cell. A wide grapheme occupies its cell plus a following `cont` cell. */
export interface Cell { ch: string; style: Style; cont?: boolean }

export interface Rect { x: number; y: number; w: number; h: number }

const EMPTY: Style = {};

/** A screen-sized grid of cells that views draw into. Pure data: the output layer diffs and flushes it. */
export class Frame {
  readonly cells: Cell[];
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
    let col = 0;
    for (const g of graphemes(sanitizeInline(s))) {
      const w = gwidth(g);
      if (w === 0) continue;
      if (col + w > maxW) break;
      const cx = x + col;
      const under = this.get(cx, y);
      const st = style.bg || !under ? style : { ...style, bg: under.style.bg };
      this.set(cx, y, g, st);
      if (w === 2) {
        const i = y * this.cols + cx + 1;
        if (cx + 1 < this.cols && y < this.rows && y >= 0) this.cells[i] = { ch: '', style: st, cont: true };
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
    for (let x = r.x + 1; x < x2; x++) { this.text(x, r.y, ch.h, style); this.text(x, y2, ch.h, style); }
    for (let y = r.y + 1; y < y2; y++) { this.text(r.x, y, ch.v, style); this.text(x2, y, ch.v, style); }
    this.text(r.x, r.y, ch.tl, style); this.text(x2, r.y, ch.tr, style);
    this.text(r.x, y2, ch.bl, style); this.text(x2, y2, ch.br, style);
    const label = (l: Line | undefined, y: number, right: boolean) => {
      if (!l) return;
      const w = l.reduce((a, s) => a + [...s.text].length, 0) + 2;
      const avail = r.w - 4;
      if (avail < 4) return;
      const x = right ? Math.max(r.x + 2, x2 - 1 - Math.min(w, avail)) : r.x + 2;
      this.line(x, y, [{ text: ' ' }, ...l, { text: ' ' }], Math.min(w, avail), { bg: style.bg });
    };
    label(opts.title, r.y, false); label(opts.titleRight, r.y, true);
    label(opts.footer, y2, false); label(opts.footerRight, y2, true);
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
