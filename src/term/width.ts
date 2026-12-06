import stringWidth from 'string-width';

const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const cache = new Map<string, number>();

/** Grapheme clusters of a string (emoji with modifiers/ZWJ stay one unit). */
export function graphemes(s: string): string[] {
  // Fast path: plain ASCII.
  if (/^[\x20-\x7e]*$/.test(s)) return s.split('');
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
  if (/^[\x20-\x7e]*$/.test(s)) return s.length;
  let w = 0;
  for (const g of graphemes(s)) w += gwidth(g);
  return w;
}

/** Remove C0/C1 control characters and escape sequences: server text must never drive the terminal. */
export function sanitize(s: string): string {
  return s
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x9b[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)?/g, '')
    .replace(/\x9d[^\x07\x9c]*(\x07|\x9c)?/g, '')
    .replace(/\x1b[PX^_][^\x1b]*(\x1b\\)?/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/\t/g, '    ')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

const HAS_CTRL = /[\x00-\x1f\x7f-\x9f]/;

/** Single-line sanitization: strips escape sequences/controls and flattens line breaks to spaces. */
export function sanitizeInline(s: string): string {
  if (!HAS_CTRL.test(s)) return s;
  return sanitize(s).replace(/[\r\n]+/g, ' ');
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
