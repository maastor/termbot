import stringWidth from 'string-width';

const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const cache = new Map<string, number>();
const widthCache = new Map<string, number>();
const graphemeCache = new Map<string, string[]>();

export function clusterAt(text: string, index: number) {
  return seg.segment(text).containing(index);
}

function isPrintableAscii(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c >= 0x7f) return false;
  }
  return true;
}

/** Grapheme clusters of a string (emoji with modifiers/ZWJ stay one unit). */
export function graphemes(s: string): string[] {
  // Fast path: plain ASCII.
  if (isPrintableAscii(s)) return s.split('');
  if (s.length <= 64) {
    let hit = graphemeCache.get(s);
    if (hit === undefined) {
      hit = Array.from(seg.segment(s), (x) => x.segment);
      if (graphemeCache.size > 4096) graphemeCache.clear();
      graphemeCache.set(s, hit);
    }
    return hit;
  }
  return Array.from(seg.segment(s), (x) => x.segment);
}

/** Terminal column width of one grapheme: 0, 1 or 2. */
export function gwidth(g: string): number {
  if (g.length === 1) {
    const c = g.charCodeAt(0);
    if (c >= 0x20 && c < 0x7f) return 1;
  }
  let w = cache.get(g);
  if (w === undefined) {
    w = Math.min(2, stringWidth(g));
    if (cache.size > 5000) cache.clear();
    cache.set(g, w);
  }
  return w;
}

export function width(s: string): number {
  const len = s.length;
  if (len === 0) return 0;
  if (len === 1) return gwidth(s);
  if (isPrintableAscii(s)) return len;
  if (len <= 64) {
    const hit = widthCache.get(s);
    if (hit !== undefined) return hit;
  }
  let w = 0;
  for (const g of graphemes(s)) w += gwidth(g);
  if (len <= 64) {
    if (widthCache.size > 4096) widthCache.clear();
    widthCache.set(s, w);
  }
  return w;
}

const HAS_SANITIZE_CTRL = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const BIDI_CTRL = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
export const TAB_SPACES = '    ';

/** Remove C0/C1 control characters, Unicode bidi overrides, and escape sequences: server text must never drive the terminal. */
export function sanitize(s: string): string {
  if (!HAS_SANITIZE_CTRL.test(s)) return s;
  return s
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x9b[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)?/g, '')
    .replace(/\x9d[^\x07\x9c]*(\x07|\x9c)?/g, '')
    .replace(/\x1b[PX^_][^\x1b]*(\x1b\\)?/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/\t/g, TAB_SPACES)
    .replace(BIDI_CTRL, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

const HAS_CTRL = /[\x00-\x1f\x7f-\x9f\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;

/** Single-line sanitization: strips escape sequences/controls and flattens line breaks to spaces. */
export function sanitizeInline(s: string): string {
  if (!HAS_CTRL.test(s)) return s;
  return sanitize(s).replace(/[\r\n]+/g, ' ');
}

/** Scroll one editable line by whole graphemes, leaving space for the cursor cell. */
export function cursorWindow(text: string, cursor: number, columns: number) {
  const before = sanitizeInline(text.slice(0, cursor));
  let x = width(before);
  let start = 0;
  if (x > columns - 2) {
    for (const g of graphemes(before)) {
      start += g.length;
      x -= gwidth(g);
      if (x <= columns - 2) break;
    }
  }
  return { text: before.slice(start) + sanitizeInline(text.slice(cursor)), x };
}

/** Truncate to `max` columns, adding an ellipsis when cut. */
export function truncate(s: string, max: number, ellipsis = '…'): string {
  if (max <= 0) return '';
  s = sanitizeInline(s);
  if (width(s) <= max) return s;
  const ew = width(ellipsis);
  let out = '';
  let w = 0;
  for (const g of graphemes(s)) {
    const gw = gwidth(g);
    if (w + gw > max - ew) break;
    out += g;
    w += gw;
  }
  return out + ellipsis;
}

export function padEnd(s: string, n: number): string {
  const w = width(s);
  return w >= n ? s : s + ' '.repeat(n - w);
}
