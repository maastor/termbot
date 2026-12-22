import { clusterAt, graphemes, gwidth, sanitizeInline, TAB_SPACES, width } from '../term/width.js';

/** A text buffer with a cursor (UTF-16 index). Pure functions; used by the composer and dialog fields. */
export interface Editor { text: string; cursor: number }

export const ed = (text = ''): Editor => ({ text, cursor: text.length });

const prevG = (s: string, i: number) => clusterAt(s, i - 1)?.index ?? 0;
const nextG = (s: string, i: number) => {
  const g = clusterAt(s, i);
  return g ? g.index + g.segment.length : s.length;
};

export function insert(e: Editor, t: string): Editor { return { text: e.text.slice(0, e.cursor) + t + e.text.slice(e.cursor), cursor: e.cursor + t.length }; }
export function backspace(e: Editor): Editor { if (!e.cursor) return e; const p = prevG(e.text, e.cursor); return { text: e.text.slice(0, p) + e.text.slice(e.cursor), cursor: p }; }
export function del(e: Editor): Editor { if (e.cursor >= e.text.length) return e; return { text: e.text.slice(0, e.cursor) + e.text.slice(nextG(e.text, e.cursor)), cursor: e.cursor }; }
export function left(e: Editor): Editor { return e.cursor ? { ...e, cursor: prevG(e.text, e.cursor) } : e; }
export function right(e: Editor): Editor { return e.cursor < e.text.length ? { ...e, cursor: nextG(e.text, e.cursor) } : e; }
const startOfLine = (text: string, cursor: number) => cursor > 0 ? text.lastIndexOf('\n', cursor - 1) + 1 : 0;
export function lineStart(e: Editor): Editor { return { ...e, cursor: startOfLine(e.text, e.cursor) }; }
export function lineEnd(e: Editor): Editor { const i = e.text.indexOf('\n', e.cursor); return { ...e, cursor: i < 0 ? e.text.length : i }; }
export function wordLeft(e: Editor): Editor { const m = /\S+\s*$/.exec(e.text.slice(0, e.cursor)); return { ...e, cursor: m ? m.index : 0 }; }
export function wordRight(e: Editor): Editor { const m = /^\s*\S+/.exec(e.text.slice(e.cursor)); return { ...e, cursor: e.cursor + (m ? m[0].length : e.text.length - e.cursor) }; }
export function deleteWordBack(e: Editor): Editor { const w = wordLeft(e); return { text: e.text.slice(0, w.cursor) + e.text.slice(e.cursor), cursor: w.cursor }; }
export function killToStart(e: Editor): Editor { const s = lineStart(e).cursor; const from = s === e.cursor && s > 0 ? s - 1 : s; return { text: e.text.slice(0, from) + e.text.slice(e.cursor), cursor: from }; }
export function killToEnd(e: Editor): Editor { const end = lineEnd(e).cursor; const to = end === e.cursor && end < e.text.length ? end + 1 : end; return { text: e.text.slice(0, e.cursor) + e.text.slice(to), cursor: e.cursor }; }
export const onFirstLine = (e: Editor) => !e.text.slice(0, e.cursor).includes('\n');
export const onLastLine = (e: Editor) => !e.text.slice(e.cursor).includes('\n');
/** Keep the display column, stopping before a wide glyph if the target falls inside it. */
export function vertical(e: Editor, dir: -1 | 1): Editor | null {
  if (dir < 0 ? onFirstLine(e) : onLastLine(e)) return null;
  const start = startOfLine(e.text, e.cursor);
  let remaining = width(sanitizeInline(e.text.slice(start, e.cursor)));
  let cursor = dir < 0 ? startOfLine(e.text, start - 1) : e.text.indexOf('\n', e.cursor) + 1;
  const end = dir < 0 ? start - 1 : e.text.indexOf('\n', cursor);
  for (const g of graphemes(e.text.slice(cursor, end < 0 ? undefined : end))) {
    const w = g === '\t' ? TAB_SPACES.length : gwidth(g);
    if (w > remaining) break;
    remaining -= w;
    cursor += g.length;
  }
  return { ...e, cursor };
}

/** Apply a common editing key. Returns null when the key isn't an editing key. */
export function editKey(e: Editor, id: string, text?: string, multiline = false): Editor | null {
  switch (id) {
    case 'backspace': case 'ctrl+h': return backspace(e);
    case 'delete': case 'ctrl+d': return e.text ? del(e) : null;
    case 'left': case 'ctrl+b': return left(e);
    case 'right': case 'ctrl+f': return right(e);
    case 'home': case 'ctrl+a': return lineStart(e);
    case 'end': case 'ctrl+e': return lineEnd(e);
    case 'alt+left': case 'alt+b': case 'ctrl+left': return wordLeft(e);
    case 'alt+right': case 'alt+f': case 'ctrl+right': return wordRight(e);
    case 'ctrl+w': case 'alt+backspace': return deleteWordBack(e);
    case 'ctrl+u': return killToStart(e);
    case 'ctrl+k': return killToEnd(e);
    case 'ctrl+j': case 'alt+enter': case 'shift+enter': return multiline ? insert(e, '\n') : null;
    case 'space': return insert(e, ' ');
  }
  if (text !== undefined && !id.startsWith('ctrl+') && !id.startsWith('alt+')) return insert(e, text);
  return null;
}
