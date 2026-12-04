/**
 * Drawing browser frames in a terminal. The renderer is picked once per viewer from what the terminal can do:
 * kitty graphics (kitty, Ghostty, WezTerm) → iTerm2 inline images → sixel → truecolor half blocks (two pixels
 * per cell; 256 and 16 colours degrade in the output layer) → ASCII shading (no colour or no Unicode).
 */
import zlib from 'node:zlib';
import jpeg from 'jpeg-js';
import { envVar } from '../env.js';
import type { Caps } from '../term/caps.js';
import type { Frame } from '../term/frame.js';
import type { Rect } from './protocol.js';

export const GFX = ['kitty', 'iterm', 'sixel', 'halfblock', 'ascii'] as const;
export type Gfx = (typeof GFX)[number];
export const isImageGfx = (g: Gfx) => g === 'kitty' || g === 'iterm' || g === 'sixel';

/**
 * `da1` is the primary device attributes reply (CSI ? 62 ; 4 ; … c): attribute 4 means sixel.
 * TERMBOT_GRAPHICS=kitty|iterm|sixel|halfblock|ascii overrides; inside tmux, images are off unless forced
 * (they need passthrough and break when panes move).
 */
export function detectGfx(env: NodeJS.ProcessEnv, caps: Pick<Caps, 'color' | 'unicode' | 'tmux'>, da1: number[] | null = null): Gfx {
  const forced = (envVar(env, 'GRAPHICS') ?? '').toLowerCase();
  if ((GFX as readonly string[]).includes(forced)) return forced as Gfx;
  if (caps.color === 0 || !caps.unicode) return 'ascii';
  if (!caps.tmux) {
    const term = env.TERM ?? '', prog = env.TERM_PROGRAM ?? '';
    if (term === 'xterm-kitty' || env.KITTY_WINDOW_ID || /ghostty/i.test(term) || /^(ghostty|WezTerm)$/i.test(prog) || env.WEZTERM_PANE) return 'kitty';
    if (prog === 'iTerm.app' || env.LC_TERMINAL === 'iTerm2') return 'iterm';
    if (da1?.includes(4) || /^(foot|mlterm|yaft)/.test(term) || /sixel/.test(term)) return 'sixel';
  }
  return 'halfblock';
}

// ---- pixels -------------------------------------------------------------------------------------------------
export interface Pixels { w: number; h: number; data: Uint8Array } // RGBA

export function decodeJpeg(buf: Uint8Array): Pixels {
  const r = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 256, maxResolutionInMP: 40 });
  return { w: r.width, h: r.height, data: r.data };
}

/** Area-average downscale (box filter); nearest when enlarging. */
export function scale(src: Pixels, w: number, h: number): Pixels {
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  if (w === src.w && h === src.h) return src;
  const out = new Uint8Array(w * h * 4);
  const sx = src.w / w, sy = src.h / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.min(src.h, Math.floor((y + 1) * sy)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.min(src.w, Math.floor((x + 1) * sx)));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const i = (yy * src.w + xx) * 4; r += src.data[i]; g += src.data[i + 1]; b += src.data[i + 2]; n++; }
      const o = (y * w + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
    }
  }
  return { w, h, data: out };
}

const hex2 = (v: number) => (v < 16 ? '0' : '') + v.toString(16);
const hexAt = (p: Pixels, x: number, y: number) => { const i = (y * p.w + x) * 4; return `#${hex2(p.data[i])}${hex2(p.data[i + 1])}${hex2(p.data[i + 2])}`; };

/** Half blocks: each cell shows two vertical pixels (▀ fg = top, bg = bottom). */
export function drawHalfBlocks(f: Frame, rect: Rect, src: Pixels) {
  const p = scale(src, rect.w, rect.h * 2);
  for (let y = 0; y < rect.h; y++) for (let x = 0; x < rect.w; x++) f.set(rect.x + x, rect.y + y, '▀', { fg: hexAt(p, x, y * 2), bg: hexAt(p, x, y * 2 + 1) });
}

const RAMP = ' .:-=+*#%@';
/** ASCII: one luminance character per cell, coloured when the terminal has colour. */
export function drawAscii(f: Frame, rect: Rect, src: Pixels, color: boolean) {
  const p = scale(src, rect.w, rect.h);
  for (let y = 0; y < rect.h; y++) for (let x = 0; x < rect.w; x++) {
    const i = (y * p.w + x) * 4;
    const lum = (0.299 * p.data[i] + 0.587 * p.data[i + 1] + 0.114 * p.data[i + 2]) / 255;
    // Dark ink on a light page reads better inverted: pages are mostly white, so draw darkness.
    f.set(rect.x + x, rect.y + y, RAMP[Math.min(RAMP.length - 1, Math.floor((1 - lum) * RAMP.length))], color ? { fg: hexAt(p, x, y) } : {});
  }
}

// ---- image protocols ------------------------------------------------------------------------------------------
const at = (rect: Rect) => `\x1b7\x1b[${rect.y + 1};${rect.x + 1}H`; // save cursor, move
const back = '\x1b8';

/** kitty: transmit+display RGBA (zlib), replacing image `id` placement 1 in place. Quiet (q=2), cursor stays (C=1). */
export function kittyImage(p: Pixels, id: number, rect: Rect): string {
  const payload = zlib.deflateSync(p.data, { level: 1 }).toString('base64');
  let out = at(rect);
  for (let i = 0; i < payload.length; i += 4096) {
    const chunk = payload.slice(i, i + 4096), more = i + 4096 < payload.length ? 1 : 0;
    out += i === 0 ? `\x1b_Ga=T,f=32,o=z,s=${p.w},v=${p.h},i=${id},p=1,c=${rect.w},r=${rect.h},q=2,C=1,z=-1,m=${more};${chunk}\x1b\\` : `\x1b_Gm=${more};${chunk}\x1b\\`;
  }
  return out + back;
}
export const kittyDelete = (id: number) => `\x1b_Ga=d,d=I,i=${id},q=2\x1b\\`;

/** iTerm2 inline image: the JPEG as is, stretched over the rect (the rect already has the page's aspect). */
export function itermImage(jpegBytes: Uint8Array, rect: Rect): string {
  return `${at(rect)}\x1b]1337;File=inline=1;size=${jpegBytes.length};width=${rect.w};height=${rect.h};preserveAspectRatio=0:${Buffer.from(jpegBytes).toString('base64')}\x07${back}`;
}

/** Sixel with a fixed 6×6×6 colour cube (216 registers), run-length encoded. */
export function sixelImage(p: Pixels, rect: Rect): string {
  const q = (v: number) => Math.min(5, Math.round(v / 51));
  const idx = new Uint8Array(p.w * p.h);
  const used = new Set<number>();
  for (let i = 0; i < p.w * p.h; i++) { const c = q(p.data[i * 4]) * 36 + q(p.data[i * 4 + 1]) * 6 + q(p.data[i * 4 + 2]); idx[i] = c; used.add(c); }
  let out = `${at(rect)}\x1bPq"1;1;${p.w};${p.h}`;
  for (const c of used) out += `#${c};2;${Math.round(Math.floor(c / 36) * 20)};${Math.round((Math.floor(c / 6) % 6) * 20)};${Math.round((c % 6) * 20)}`;
  for (let y0 = 0; y0 < p.h; y0 += 6) {
    const inBand = new Set<number>();
    for (let y = y0; y < Math.min(p.h, y0 + 6); y++) for (let x = 0; x < p.w; x++) inBand.add(idx[y * p.w + x]);
    let firstColor = true;
    for (const c of inBand) {
      if (!firstColor) out += '$';
      firstColor = false;
      out += `#${c}`;
      let run = 0, prev = -1;
      const emit = () => { if (run) { const ch = String.fromCharCode(63 + prev); out += run > 3 ? `!${run}${ch}` : ch.repeat(run); } };
      for (let x = 0; x < p.w; x++) {
        let bits = 0;
        for (let k = 0; k < 6; k++) { const y = y0 + k; if (y < p.h && idx[y * p.w + x] === c) bits |= 1 << k; }
        if (bits === prev) run++; else { emit(); prev = bits; run = 1; }
      }
      emit();
    }
    out += '-';
  }
  return `${out}\x1b\\${back}`;
}
