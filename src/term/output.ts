import type { Caps, ColorDepth } from './caps.js';
import type { Frame } from './frame.js';
import { hexToRgb, type Style } from './style.js';

const ESC = '\x1b[';

const ANSI16: [number, number, number][] = [
  [0, 0, 0], [205, 49, 49], [13, 188, 121], [229, 229, 16], [36, 114, 200], [188, 63, 188], [17, 168, 205], [229, 229, 229],
  [102, 102, 102], [241, 76, 76], [35, 209, 139], [245, 245, 67], [59, 142, 234], [214, 112, 214], [41, 184, 219], [255, 255, 255],
];

function nearest16(r: number, g: number, b: number): number {
  let best = 0, bd = Infinity;
  for (let i = 0; i < 16; i++) {
    const [R, G, B] = ANSI16[i];
    const d = (r - R) ** 2 * 0.3 + (g - G) ** 2 * 0.59 + (b - B) ** 2 * 0.11;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}
function to256(r: number, g: number, b: number): number {
  const gray = Math.abs(r - g) < 10 && Math.abs(g - b) < 10;
  if (gray) {
    if (r < 8) return 16;
    if (r > 248) return 231;
    return Math.round(((r - 8) / 247) * 24) + 232;
  }
  const q = (v: number) => (v < 48 ? 0 : v < 115 ? 1 : Math.floor((v - 35) / 40));
  return 16 + 36 * q(r) + 6 * q(g) + q(b);
}

const colorCache = new Map<string, string>();
export function colorSgr(hex: string, depth: ColorDepth, bg: boolean): string {
  const key = `${hex}|${depth}|${bg ? 1 : 0}`;
  let cached = colorCache.get(key);
  if (cached !== undefined) return cached;
  const [r, g, b] = hexToRgb(hex);
  if (depth === 24) cached = `${bg ? 48 : 38};2;${r};${g};${b}`;
  else if (depth === 256) cached = `${bg ? 48 : 38};5;${to256(r, g, b)}`;
  else {
    const n = nearest16(r, g, b);
    cached = String((bg ? 40 : 30) + (n < 8 ? n : n - 8 + 60));
  }
  if (colorCache.size > 1024) colorCache.clear();
  colorCache.set(key, cached);
  return cached;
}

function sameSgr(a: Style | null, b: Style): boolean {
  if (!a) return false;
  if (a === b) return true;
  return (a.fg ?? '') === (b.fg ?? '')
    && (a.bg ?? '') === (b.bg ?? '')
    && !!a.bold === !!b.bold
    && !!a.dim === !!b.dim
    && !!a.italic === !!b.italic
    && !!a.underline === !!b.underline
    && !!a.inverse === !!b.inverse
    && !!a.strike === !!b.strike;
}

function sameCell(a: Frame['cells'][number] | undefined, b: Frame['cells'][number]): boolean {
  if (!a || a.ch !== b.ch || !!a.cont !== !!b.cont) return false;
  const sa = a.style, sb = b.style;
  if (sa === sb) return true;
  return (sa.fg ?? '') === (sb.fg ?? '')
    && (sa.bg ?? '') === (sb.bg ?? '')
    && !!sa.bold === !!sb.bold
    && !!sa.dim === !!sb.dim
    && !!sa.italic === !!sb.italic
    && !!sa.underline === !!sb.underline
    && !!sa.inverse === !!sb.inverse
    && !!sa.strike === !!sb.strike
    && (sa.link ?? '') === (sb.link ?? '');
}

export function sgr(s: Style, depth: ColorDepth): string {
  const p: string[] = ['0'];
  if (s.bold) p.push('1');
  if (s.dim) p.push('2');
  if (s.italic) p.push('3');
  if (s.underline) p.push('4');
  if (s.inverse) p.push('7');
  if (s.strike) p.push('9');
  if (depth) {
    if (s.fg) p.push(colorSgr(s.fg, depth, false));
    if (s.bg) p.push(colorSgr(s.bg, depth, true));
  }
  return `${ESC}${p.join(';')}m`;
}

/**
 * Turns frames into terminal bytes. Keeps the previous frame and writes only changed runs,
 * wrapped in synchronised-output markers so a frame appears at once.
 */
export class Output {
  private prev: Frame | null = null;
  /** The last render repainted the whole screen (first frame, resize, reset). */
  lastFull = false;
  constructor(private caps: Caps) {}

  reset() { this.prev = null; }
  setCaps(c: Caps) { this.caps = c; this.prev = null; }

  render(f: Frame): string {
    const depth = this.caps.color;
    const prev = this.prev && this.prev.cols === f.cols && this.prev.rows === f.rows ? this.prev : null;
    let out = '';
    this.lastFull = !prev;
    if (!prev) out += `${ESC}0m${ESC}2J`;
    let curStyle: Style | null = null;
    let curLink = '';
    for (let y = 0; y < f.rows; y++) {
      const row = y * f.cols;
      // Redraw one contiguous span per row: from the first to the last changed cell, widened so it never
      // starts or ends inside a wide character (old or new). Writing into half of a wide character makes
      // terminals blank the other half, which is how glyphs next to emoji used to vanish.
      let lo = 0, hi = f.cols - 1;
      if (prev) {
        while (lo < f.cols && sameCell(prev.cells[row + lo], f.cells[row + lo])) lo++;
        if (lo === f.cols) continue;
        while (hi > lo && sameCell(prev.cells[row + hi], f.cells[row + hi])) hi--;
        while (lo > 0 && (f.cells[row + lo].cont || prev.cells[row + lo].cont)) lo--;
        while (hi + 1 < f.cols && (f.cells[row + hi + 1].cont || prev.cells[row + hi + 1].cont)) hi++;
      }
      out += `${ESC}${y + 1};${lo + 1}H`;
      let x = lo;
      while (x <= hi) {
        const c = f.cells[row + x];
        if (c.cont) { out += sgr({}, depth); curStyle = null; out += ' '; x++; continue; }
        if (!sameSgr(curStyle, c.style)) { out += sgr(c.style, depth); curStyle = c.style; }
        const rawLink = this.caps.links ? c.style.link ?? '' : '';
        const link = rawLink ? rawLink.replace(/[\x00-\x1f\x7f-\x9f]/g, '') : '';
        if (link !== curLink) { out += `\x1b]8;;${link}\x1b\\`; curLink = link; }
        const wide = f.cells[row + x + 1]?.cont && x + 1 < f.cols;
        // Blank the second cell first: if this terminal thinks the grapheme is narrow, no stale glyph remains.
        if (wide) out += `${ESC}${y + 1};${x + 2}H ${ESC}${y + 1};${x + 1}H`;
        out += c.ch || ' ';
        if (wide) {
          x += 2;
          // Terminals disagree on emoji widths (VS16, ZWJ, older Unicode tables). Re-anchor the cursor
          // after every wide grapheme so one disagreement can't shift the rest of the row.
          if (x <= hi) out += `${ESC}${y + 1};${x + 1}H`;
        } else x++;
      }
    }
    if (curLink) out += `\x1b]8;;\x1b\\`;
    out += `${ESC}0m`;
    if (f.cursor) out += `${ESC}${f.cursor.y + 1};${f.cursor.x + 1}H${ESC}?25h`;
    else out += `${ESC}?25l`;
    this.prev = f;
    if (!out.replace(/\x1b\[0m|\x1b\[\?25[hl]|\x1b\[\d+;\d+H/g, '')) {
      // Only cursor moves: still emit them (cursor follows typing).
      return out;
    }
    return this.caps.sync ? `${ESC}?2026h${out}${ESC}?2026l` : out;
  }
}

export const enterSeq = (mouse: boolean) =>
  `${ESC}?1049h${ESC}?25l${ESC}?2004h${ESC}?1004h${mouse ? `${ESC}?1000h${ESC}?1002h${ESC}?1006h` : ''}`;
/** Disable kitty keyboard flags we never set too (harmless), mouse, paste, focus; show cursor; leave alt screen. */
export const leaveSeq = () => `${ESC}?1000l${ESC}?1002l${ESC}?1006l${ESC}?1004l${ESC}?2004l${ESC}0m${ESC}?25h${ESC}?1049l`;
