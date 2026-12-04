import type { Caps, ColorDepth } from './caps.js';
import type { Frame } from './frame.js';
import { hexToRgb, styleKey, type Style } from './style.js';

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

export function colorSgr(hex: string, depth: ColorDepth, bg: boolean): string {
  const [r, g, b] = hexToRgb(hex);
  if (depth === 24) return `${bg ? 48 : 38};2;${r};${g};${b}`;
  if (depth === 256) return `${bg ? 48 : 38};5;${to256(r, g, b)}`;
  const n = nearest16(r, g, b);
  return String((bg ? 40 : 30) + (n < 8 ? n : n - 8 + 60));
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
  constructor(private caps: Caps) {}

  reset() { this.prev = null; }
  setCaps(c: Caps) { this.caps = c; this.prev = null; }

  render(f: Frame): string {
    const depth = this.caps.color;
    const prev = this.prev && this.prev.cols === f.cols && this.prev.rows === f.rows ? this.prev : null;
    let out = '';
    if (!prev) out += `${ESC}0m${ESC}2J`;
    let curStyle = '';
    let curLink = '';
    for (let y = 0; y < f.rows; y++) {
      let x = 0;
      let cursorAt = -1;
      while (x < f.cols) {
        const i = y * f.cols + x;
        const c = f.cells[i];
        const p = prev?.cells[i];
        if (prev && p && p.ch === c.ch && p.cont === c.cont && styleKey(p.style) === styleKey(c.style)) { x++; continue; }
        if (c.cont) { x++; continue; }
        if (cursorAt !== x) out += `${ESC}${y + 1};${x + 1}H`;
        const k = styleKey({ ...c.style, link: undefined });
        if (k !== curStyle) { out += sgr(c.style, depth); curStyle = k; }
        const link = this.caps.links ? c.style.link ?? '' : '';
        if (link !== curLink) { out += `\x1b]8;;${link}\x1b\\`; curLink = link; }
        out += c.ch || ' ';
        const w = f.cells[i + 1]?.cont && x + 1 < f.cols ? 2 : 1;
        x += w;
        cursorAt = x;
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
