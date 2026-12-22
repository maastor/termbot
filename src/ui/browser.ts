/** The live browser view (full screen), the takeover card under a chat, and the QR code overlay. */
import qrcode from 'qrcode-generator';
import type { Takeover } from '../api/types.js';
import { fit, security, type Placement, type Rect } from '../browser/protocol.js';
import { drawAscii, drawHalfBlocks, isImageGfx, scale, type Pixels } from '../browser/render.js';
import type { Frame } from '../term/frame.js';
import type { Line, Style } from '../term/style.js';
import { cursorWindow, truncate, width } from '../term/width.js';
import type { Model } from '../state/model.js';
import { ago } from './format.js';

const C = (c: string) => c || undefined;
const asciiOf = (m: Model) => !m.caps.unicode;

/** Default cell size in pixels when the terminal didn't say (most fonts are about 1:2). */
export const DEFAULT_CELL = { w: 8, h: 16 };

export interface ViewerGeom { status: Rect; urlBar: Rect | null; area: Rect; footer: Rect; image: Rect | null; placement: Placement | null }
export function viewerGeom(m: Model): ViewerGeom {
  const v = m.browser!;
  const top = v.urlBar ? 2 : 1;
  const status = { x: 0, y: 0, w: m.cols, h: 1 };
  const urlBar = v.urlBar ? { x: 0, y: 1, w: m.cols, h: 1 } : null;
  const footer = { x: 0, y: m.rows - 1, w: m.cols, h: 1 };
  const area = { x: 0, y: top, w: m.cols, h: Math.max(1, m.rows - top - 1) };
  const dims = v.page ?? (v.frame ? { width: v.frame.w, height: v.frame.h } : null);
  if (!dims) return { status, urlBar, area, footer, image: null, placement: null };
  const cell = m.termInfo.cell ?? DEFAULT_CELL;
  const image = fit(area, dims.width, dims.height, cell.w, cell.h);
  return { status, urlBar, area, footer, image, placement: { rect: image, cellW: cell.w, cellH: cell.h } };
}

const scaledFrames = new WeakMap<Pixels, Pixels>();
const scaledFor = (frame: Pixels, w: number, h: number) => {
  const cached = scaledFrames.get(frame);
  if (cached && cached.w === w && cached.h === h) return cached;
  const scaled = scale(frame, w, h);
  scaledFrames.set(frame, scaled);
  return scaled;
};

export function drawViewer(f: Frame, m: Model) {
  const t = m.theme, v = m.browser!, g = viewerGeom(m);
  const bar: Style = { bg: C(t.raised), fg: C(t.fg) };
  // status line: lock, URL, title, state, mode
  f.fill(g.status, bar);
  const sec = security(v.url, v.secure);
  const lock = asciiOf(m) ? (sec === 'secure' ? '[s]' : sec === 'insecure' ? '[!]' : '[ ]') : sec === 'secure' ? '🔒' : sec === 'insecure' ? '⚠' : '◌';
  const lockStyle: Style = { ...bar, fg: C(sec === 'insecure' ? t.err : sec === 'secure' ? t.ok : t.dim) };
  const state = v.state === 'live' ? (v.mode === 'control' ? (v.input === 'page' ? 'YOU HAVE THE PAGE' : 'TERMBOT KEYS') : 'WATCHING') : v.state === 'connecting' ? 'CONNECTING' : 'CLOSED';
  const right = ` ${state} `;
  const rightStyle: Style = { ...bar, bold: true, fg: C(v.state !== 'live' ? t.warn : v.mode === 'control' && v.input === 'page' ? t.ok : t.accent) };
  const urlText = v.url || 'about:blank';
  const title = v.title ? `  ${v.title}` : '';
  f.line(1, 0, [{ text: `${lock} `, style: lockStyle }, { text: urlText, style: { ...bar, fg: C(sec === 'insecure' ? t.warn : t.strong) } }, { text: title, style: { ...bar, fg: C(t.dim) } }, ...(sec === 'insecure' ? [{ text: '  not secure', style: { ...bar, fg: C(t.err) } }] : [])], Math.max(1, m.cols - width(right) - 2));
  f.text(m.cols - width(right) - 1, 0, right, rightStyle);
  if (g.urlBar && v.urlBar) {
    const st: Style = { bg: C(t.bg), fg: C(t.strong) };
    f.fill(g.urlBar, st);
    f.text(1, 1, 'Go to:', { ...st, fg: C(t.accent), bold: true });
    const line = cursorWindow(v.urlBar.text, v.urlBar.cursor, m.cols - 10);
    f.text(8, 1, line.text, st, m.cols - 10);
    f.cursor = { x: 8 + line.x, y: 1 };
  }
  // page
  if (!g.image || !v.frame) {
    const msg = v.state === 'closed' ? `The browser view closed: ${v.error ?? 'the session ended'}.` : 'Connecting to the browser…';
    f.text(Math.max(0, Math.floor((m.cols - width(msg)) / 2)), g.area.y + Math.floor(g.area.h / 2), truncate(msg, m.cols), { fg: C(v.state === 'closed' ? t.err : t.dim) });
  } else if (isImageGfx(v.gfx)) {
    // The terminal draws the picture over these cells (src/browser/host.ts); keep them blank and stable.
    f.fill(g.image, { bg: C(t.bg) });
  } else if (v.gfx === 'ascii') {
    drawAscii(f, g.image, scaledFor(v.frame, g.image.w, g.image.h), m.caps.color !== 0);
  } else {
    const px = scaledFor(v.frame, g.image.w, g.image.h * 2);
    drawHalfBlocks(f, g.image, px);
  }
  if (v.state === 'closed' && v.frame) f.text(1, g.footer.y - 1, ` ${v.error ?? 'closed'} `, { fg: C(t.err), bg: C(t.raised) });
  // footer
  f.fill(g.footer, bar);
  const keys = footerKeys(m);
  f.line(1, g.footer.y, keys.flatMap(([k, d], i) => [{ text: `${i ? ' · ' : ''}${k}`, style: { ...bar, fg: C(t.strong), bold: true } }, { text: k ? ` ${d}` : d, style: { ...bar, fg: C(t.dim) } }]), m.cols - 2);
}

export function footerKeys(m: Model): [string, string][] {
  const v = m.browser!;
  if (v.state === 'closed') return [['q', 'close']];
  if (v.urlBar) return [['enter', 'go'], ['esc', 'cancel']];
  if (v.input === 'page') return [['^]', 'termBot keys'], ['', 'keys, mouse and paste go to the page']];
  const take = !!v.takeoverId;
  if (v.mode === 'watch') return [v.error ? ['', 'Read-only'] : ['i', 'request control'], ['c', take ? 'link/QR' : 'copy URL'], ['q', 'close']];
  return [['i', 'page'], ['^l', 'URL'], ['[', 'back'], ['r', 'reload'], ...(take ? [['d', 'done'], ['x', 'cancel'], ['c', 'link/QR']] as [string, string][] : [['w', 'give back']] as [string, string][]), ['q', 'close']];
}

// ---- takeover card ------------------------------------------------------------------------------------------
export const CARD_H = 5;
export function drawTakeoverCard(f: Frame, m: Model, r: Rect, tk: Takeover) {
  const t = m.theme;
  const st = { fg: C(t.warn) };
  const icon = asciiOf(m) ? '!' : '🖐';
  const left = tk.expiresAt ? ` · ${ago(tk.expiresAt, m.now)}` : '';
  f.box(r, st, { ascii: asciiOf(m), title: [{ text: `${icon} Needs you in the browser${left}`, style: { fg: C(t.warn), bold: true } }], footerRight: [{ text: 'o open · h window · v view here · c link/QR · d done · x cancel · esc later', style: { fg: C(t.dim) } }] });
  const w = r.w - 4;
  f.text(r.x + 2, r.y + 1, truncate(tk.reason || 'The bot needs a person for this page.', w), { fg: C(t.strong), bold: true });
  const sec = security(tk.url);
  f.line(r.x + 2, r.y + 2, [{ text: sec === 'secure' ? (asciiOf(m) ? '[s] ' : '🔒 ') : sec === 'insecure' ? (asciiOf(m) ? '[!] ' : '⚠ ') : '', style: { fg: C(sec === 'insecure' ? t.err : t.ok) } }, { text: tk.url || '(no page yet)', style: { fg: C(t.accent2) } }, ...(tk.title ? [{ text: `  ${tk.title}`, style: { fg: C(t.dim) } }] : [])], w);
  f.text(r.x + 2, r.y + 3, truncate('Finish the step (log in, solve the check), then press d. The bot waits until then.', w), { fg: C(t.dim) });
}

// ---- QR ----------------------------------------------------------------------------------------------------
export function qrMatrix(text: string): boolean[][] {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => q.isDark(r, c)));
}

/** Half-block QR (two modules per cell row), black on white with a quiet zone; ASCII uses ## per module. */
export function qrLines(text: string, asciiMode: boolean): Line[] {
  const mx = qrMatrix(text), quiet = 2, n = mx.length + quiet * 2;
  const dark = (r: number, c: number) => r >= quiet && c >= quiet && r < n - quiet && c < n - quiet && mx[r - quiet][c - quiet];
  const lines: Line[] = [];
  if (asciiMode) {
    for (let r = 0; r < n; r++) lines.push([{ text: Array.from({ length: n }, (_, c) => (dark(r, c) ? '##' : '  ')).join(''), style: { fg: '#000000', bg: '#ffffff' } }]);
    return lines;
  }
  for (let r = 0; r < n; r += 2) {
    let s = '';
    for (let c = 0; c < n; c++) { const a = dark(r, c), b = r + 1 < n && dark(r + 1, c); s += a && b ? '█' : a ? '▀' : b ? '▄' : ' '; }
    lines.push([{ text: s, style: { fg: '#000000', bg: '#ffffff' } }]);
  }
  return lines;
}
