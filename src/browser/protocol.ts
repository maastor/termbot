/**
 * The browser screencast protocol termBot speaks (the same websocket the web takeover page uses; see
 * docs/BROWSER-CLIENT.md and local-grokbot docs/BROWSER.md "Takeover"). Pure: no I/O here.
 *
 *  server → client  text JSON  {type:'frame', data:<base64 JPEG>, seq?, metadata:{deviceWidth, deviceHeight, …}}
 *                              {type:'page', url, title?, secure?}   {type:'status', status, reason?}
 *                   binary     a JPEG frame (metadata from the last 'meta' message, if any)
 *  client → server  {type:'hello', mode:'watch'|'control', maxWidth, maxHeight, quality}
 *                   {type:'ack', seq}  {type:'mouse', …CDP Input.dispatchMouseEvent}  {type:'key', …CDP Input.dispatchKeyEvent}
 *                   {type:'text', text}  {type:'navigate', url}  {type:'back'}  {type:'forward'}  {type:'reload'}
 *                   {type:'control', mode}
 */
import type { Key } from '../term/input.js';

export interface FrameMeta { deviceWidth: number; deviceHeight: number; pageScaleFactor?: number; offsetTop?: number; scrollOffsetX?: number; scrollOffsetY?: number; timestamp?: number }
export type ServerMsg =
  | { type: 'frame'; data: string; seq?: number; metadata?: Partial<FrameMeta> }
  | { type: 'meta'; seq?: number; metadata: Partial<FrameMeta> }
  | { type: 'page'; url: string; title?: string; secure?: boolean }
  | { type: 'status'; status: string; reason?: string }
  | { type: 'notice'; message: string; reason?: string };
export type MouseType = 'mousePressed' | 'mouseReleased' | 'mouseMoved' | 'mouseWheel';
export type ClientMsg =
  | { type: 'hello'; mode: 'watch' | 'control'; maxWidth: number; maxHeight: number; quality: number; format: 'jpeg' }
  | { type: 'ack'; seq: number }
  | { type: 'mouse'; event: MouseType; x: number; y: number; button: 'none' | 'left' | 'middle' | 'right'; buttons: number; clickCount: number; deltaX?: number; deltaY?: number; modifiers: number }
  | { type: 'key'; event: 'keyDown' | 'keyUp'; key: string; code: string; text?: string; windowsVirtualKeyCode: number; modifiers: number }
  | { type: 'text'; text: string }
  | { type: 'navigate'; url: string }
  | { type: 'back' } | { type: 'forward' } | { type: 'reload' }
  | { type: 'control'; mode: 'watch' | 'control' };

/** Parse one websocket text message defensively; null for anything we don't understand. */
export function parseServerMsg(text: string): ServerMsg | null {
  let j: any;
  try { j = JSON.parse(text); } catch { return null; }
  if (!j || typeof j !== 'object' || typeof j.type !== 'string') return null;
  if (j.type === 'frame' && typeof j.data === 'string') return { type: 'frame', data: j.data, seq: num(j.seq ?? j.sessionId), metadata: j.metadata && typeof j.metadata === 'object' ? j.metadata : undefined };
  if (j.type === 'meta' && j.metadata && typeof j.metadata === 'object') return { type: 'meta', seq: num(j.seq), metadata: j.metadata };
  if (j.type === 'page' && typeof j.url === 'string') return { type: 'page', url: j.url, title: typeof j.title === 'string' ? j.title : undefined, secure: typeof j.secure === 'boolean' ? j.secure : undefined };
  if (j.type === 'status' && typeof j.status === 'string') return { type: 'status', status: j.status, reason: typeof j.reason === 'string' ? j.reason : undefined };
  if (j.type === 'notice' && typeof j.message === 'string') return { type: 'notice', message: j.message, reason: typeof j.reason === 'string' ? j.reason : undefined };
  return null;
}
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Lock marker: https (or the server's own secure flag) = secure; http to a non-local host = insecure. */
export function security(url: string, secure?: boolean | null): 'secure' | 'insecure' | 'local' | 'unknown' {
  if (secure === true) return 'secure';
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' || u.protocol === 'wss:') return secure === false ? 'insecure' : 'secure';
    if (u.protocol === 'http:' || u.protocol === 'ws:') return /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(u.hostname) ? 'local' : 'insecure';
    return u.protocol === 'about:' || u.protocol === 'chrome:' || u.protocol === 'data:' ? 'local' : 'unknown';
  } catch { return 'unknown'; }
}

/** What the user typed in the URL bar → a URL to navigate to (bare hosts get https, words become a search). */
export function normaliseUrl(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^(about|data|chrome):/i.test(s)) return s;
  if (/^(localhost|\d+\.\d+\.\d+\.\d+)(:\d+)?(\/|$)/.test(s)) return `http://${s}`;
  if (!/\s/.test(s) && /^[^/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(s)) return `https://${s}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(s)}`;
}

// ---- geometry ---------------------------------------------------------------------------------------------
export interface Rect { x: number; y: number; w: number; h: number }
/** Where the page image sits, in cells, plus the cell size in pixels used to draw it. */
export interface Placement { rect: Rect; cellW: number; cellH: number }

/**
 * Fit an image of `imgW×imgH` (aspect of the page) into `area` (cells), keeping the aspect ratio, centred.
 * `cellW×cellH` is the terminal cell size in pixels (8×16 when unknown; half blocks make it 1×2 pixels).
 */
export function fit(area: Rect, imgW: number, imgH: number, cellW: number, cellH: number): Rect {
  if (area.w <= 0 || area.h <= 0 || imgW <= 0 || imgH <= 0) return { x: area.x, y: area.y, w: Math.max(0, area.w), h: Math.max(0, area.h) };
  const areaPxW = area.w * cellW, areaPxH = area.h * cellH;
  const s = Math.min(areaPxW / imgW, areaPxH / imgH);
  const w = Math.max(1, Math.min(area.w, Math.round((imgW * s) / cellW)));
  const h = Math.max(1, Math.min(area.h, Math.round((imgH * s) / cellH)));
  return { x: area.x + Math.floor((area.w - w) / 2), y: area.y + Math.floor((area.h - h) / 2), w, h };
}

/**
 * A mouse position → page CSS pixels. Cell coordinates aim at the centre of the cell; pixel coordinates
 * (SGR-pixel mode 1016) are exact. Returns null outside the image.
 */
export function toPage(p: { x: number; y: number; pixels?: boolean }, pl: Placement, page: { width: number; height: number }): { x: number; y: number } | null {
  const { rect, cellW, cellH } = pl;
  let fx: number, fy: number;
  if (p.pixels) { fx = (p.x - rect.x * cellW) / (rect.w * cellW); fy = (p.y - rect.y * cellH) / (rect.h * cellH); }
  else { fx = (p.x - rect.x + 0.5) / rect.w; fy = (p.y - rect.y + 0.5) / rect.h; }
  if (fx < 0 || fy < 0 || fx >= 1 || fy >= 1) return null;
  return { x: Math.round(fx * page.width * 100) / 100, y: Math.round(fy * page.height * 100) / 100 };
}

// ---- keys -----------------------------------------------------------------------------------------------------
/** CDP modifier bits: Alt=1, Ctrl=2, Meta=4, Shift=8. */
export const modifiers = (k: { alt?: boolean; ctrl?: boolean; shift?: boolean }) => (k.alt ? 1 : 0) | (k.ctrl ? 2 : 0) | (k.shift ? 8 : 0);

const NAMED: Record<string, [key: string, code: string, vk: number]> = {
  enter: ['Enter', 'Enter', 13], tab: ['Tab', 'Tab', 9], backspace: ['Backspace', 'Backspace', 8], escape: ['Escape', 'Escape', 27],
  space: [' ', 'Space', 32], up: ['ArrowUp', 'ArrowUp', 38], down: ['ArrowDown', 'ArrowDown', 40], left: ['ArrowLeft', 'ArrowLeft', 37],
  right: ['ArrowRight', 'ArrowRight', 39], home: ['Home', 'Home', 36], end: ['End', 'End', 35], pageup: ['PageUp', 'PageUp', 33],
  pagedown: ['PageDown', 'PageDown', 34], delete: ['Delete', 'Delete', 46], insert: ['Insert', 'Insert', 45],
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, [`F${i + 1}`, `F${i + 1}`, 112 + i]])),
};

/** A termBot key → the keyDown/keyUp pair the page should get. Printable keys carry `text`. */
export function keyEvents(k: Key): ClientMsg[] {
  const mods = modifiers(k);
  const named = NAMED[k.name];
  let key: string, code: string, vk: number, text: string | undefined;
  if (named) {
    [key, code, vk] = named;
    text = k.name === 'enter' ? '\r' : k.name === 'space' && !k.ctrl && !k.alt ? ' ' : undefined;
  } else if ([...k.name].length === 1) {
    const ch = k.name;
    key = ch;
    const up = ch.toUpperCase();
    code = /[a-z]/i.test(ch) ? `Key${up}` : /\d/.test(ch) ? `Digit${ch}` : '';
    vk = /[a-z0-9]/i.test(ch) ? up.charCodeAt(0) : 0;
    text = k.ctrl || k.alt ? undefined : k.text ?? ch;
  } else return [];
  return [
    { type: 'key', event: 'keyDown', key, code, windowsVirtualKeyCode: vk, modifiers: mods, ...(text !== undefined ? { text } : {}) },
    { type: 'key', event: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers: mods },
  ];
}

/** The modifier escape that hands control back to termBot (like telnet's ^]). */
export const ESCAPE_KEY_ID = 'ctrl+]';
