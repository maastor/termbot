import { Lexer, type Token, type Tokens } from 'marked';
import type { Line, Style } from '../term/style.js';
import { sanitize, width } from '../term/width.js';
import { highlight } from './highlight.js';
import type { Theme } from './theme.js';
import { lineWidth, wrap } from './wrap.js';

export interface CodeBlock { lang: string; code: string; line: number; height: number }
export interface RenderedMd { lines: Line[]; code: CodeBlock[]; links: string[] }

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'", nbsp: ' ' };
export const decode = (s: string) => (s.includes('&') ? s.replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/g, (_, e) => ENT[e]) : s);

export interface MdOpts { theme: Theme; ascii?: boolean; base?: Style }

let sharedLexer = new Lexer({ gfm: true });
function lexGfm(src: string): Token[] {
  const toks = [] as unknown as Token[] & { links: Record<string, { href: string | null; title: string | null }> };
  toks.links = Object.create(null);
  (sharedLexer as any).tokens = toks;
  (sharedLexer as any).inlineQueue = [];
  (sharedLexer as any).state = { inLink: false, inRawBlock: false, linkEmitted: false, linkParenPossible: true, top: true, inBlockquote: false };
  try {
    return sharedLexer.lex(src);
  } catch {
    sharedLexer = new Lexer({ gfm: true });
    return [{ type: 'paragraph', raw: src, text: src, tokens: [{ type: 'text', raw: src, text: src }] } as Token];
  }
}

function hasPlainAutolink(s: string, a: number, b: number): boolean {
  for (let i = a; i < b; i++) {
    const c = s.charCodeAt(i);
    if (c === 64 /* @ */) return true;
    if (c === 58 /* : */ && i + 2 < b && s.charCodeAt(i + 1) === 47 && s.charCodeAt(i + 2) === 47) return true;
    if ((c === 119 || c === 87) && i + 3 < b && (s[i + 1] === 'w' || s[i + 1] === 'W') && (s[i + 2] === 'w' || s[i + 2] === 'W') && s.charCodeAt(i + 3) === 46) return true;
  }
  return false;
}

function parseSimpleInline(s: string, base: Style, boldSt: Style, linkSt: Style, links: string[]): Line | null {
  const out: Line = [];
  let i = 0;
  let start = 0;
  const n = s.length;
  while (i < n) {
    const c = s.charCodeAt(i);
    if (c === 42 /* * */) {
      if (i + 1 < n && s.charCodeAt(i + 1) === 42 && (i + 2 >= n || s.charCodeAt(i + 2) !== 42)) {
        const end = s.indexOf('**', i + 2);
        if (end > i + 2 && (end + 2 >= n || s.charCodeAt(end + 2) !== 42)) {
          if (s.charCodeAt(i + 2) <= 0x20 || s.charCodeAt(end - 1) <= 0x20) return null;
          for (let j = i + 2; j < end; j++) {
            const ic = s.charCodeAt(j);
            if (ic === 42 || ic === 95 || ic === 96 || ic === 92 || ic === 126 || ic === 60 || ic === 38 || ic === 91 || ic === 93 || ic === 33) return null;
          }
          if (hasPlainAutolink(s, start, i) || hasPlainAutolink(s, i + 2, end)) return null;
          if (i > start) out.push({ text: s.slice(start, i), style: base });
          out.push({ text: s.slice(i + 2, end), style: boldSt });
          i = end + 2;
          start = i;
          continue;
        }
      }
      return null;
    }
    if (c === 91 /* [ */) {
      const cb = s.indexOf(']', i + 1);
      if (cb > i + 1 && cb + 1 < n && s.charCodeAt(cb + 1) === 40 /* ( */) {
        const cp = s.indexOf(')', cb + 2);
        if (cp > cb + 2) {
          for (let j = i + 1; j < cb; j++) {
            const lc = s.charCodeAt(j);
            if (lc === 42 || lc === 95 || lc === 96 || lc === 92 || lc === 126 || lc === 60 || lc === 38 || lc === 91 || lc === 93 || lc === 33) return null;
          }
          for (let j = cb + 2; j < cp; j++) {
            const hc = s.charCodeAt(j);
            if (hc <= 0x20 || hc === 40 || hc === 41 || hc === 60 || hc === 62 || hc === 34 || hc === 39 || hc === 92 || hc === 38) return null;
          }
          if (hasPlainAutolink(s, start, i)) return null;
          if (i > start) out.push({ text: s.slice(start, i), style: base });
          const href = s.slice(cb + 2, cp);
          links.push(href);
          out.push({ text: s.slice(i + 1, cb), style: { ...linkSt, link: href } });
          i = cp + 1;
          start = i;
          continue;
        }
      }
      return null;
    }
    if (c === 93 || c === 95 || c === 96 || c === 92 || c === 126 || c === 60 || c === 38 || c === 33) return null;
    i++;
  }
  if (hasPlainAutolink(s, start, n)) return null;
  if (start < n) out.push({ text: s.slice(start), style: base });
  return out;
}

/**
 * Fast path for the common simple chat subset (single-line paragraphs and flat tight `- ` bullet
 * lists containing plain text, `**bold**`, and `[label](url)` links). Returns `null` on any richer
 * GFM construct so `marked` handles headings, code, tables, quotes, nested lists, escapes, etc.
 */
function trySimpleMarkdown(clean: string, w: number, t: Theme, base: Style, ascii: boolean): RenderedMd | null {
  if (!clean) return { lines: [], code: [], links: [] };
  if (clean.includes('\r') || clean.includes('|') || clean.includes('`') || clean.includes('<') || clean.includes('&') || clean.includes('\\')) return null;
  const rawLines = clean.split('\n');
  const lines: Line[] = [];
  const links: string[] = [];
  const boldSt: Style = { ...base, bold: true, fg: t.strong || base.fg };
  const linkSt: Style = { ...base, fg: t.link || undefined, underline: true };
  const bulletChar = ascii ? '*' : '•';
  const hang: Line = [{ text: '   ' }];
  let prevKind: 'none' | 'para' | 'list' = 'none';

  for (let i = 0; i < rawLines.length; i++) {
    const rl = rawLines[i];
    if (!rl) {
      if (prevKind !== 'none' && lines.length && lines[lines.length - 1].length) lines.push([]);
      prevKind = 'none';
      continue;
    }
    if (rl.endsWith('  ')) return null;
    const c0 = rl.charCodeAt(0);
    if (c0 <= 0x20 || c0 === 35 /* # */ || c0 === 62 /* > */ || c0 === 126 /* ~ */ || c0 === 61 /* = */ || c0 === 43 /* + */ || c0 === 42 /* * */) return null;
    if (c0 >= 48 && c0 <= 57 && /^\d+[.)]\s/.test(rl)) return null;
    if (c0 === 45 /* - */) {
      if (rl.length < 3 || rl.charCodeAt(1) !== 32) return null;
      const c2 = rl.charCodeAt(2);
      if (c2 <= 0x20 || c2 === 91 /* [ */ || c2 === 45 /* - */) return null;
      if (prevKind === 'para') return null;
      const spans = parseSimpleInline(rl.slice(2), base, boldSt, linkSt, links);
      if (!spans) return null;
      const mk: Line = [{ text: ` ${bulletChar} `, style: { fg: t.accent || undefined } }];
      const wrapped = wrap(spans, w, mk, hang);
      for (let j = 0; j < wrapped.length; j++) lines.push(wrapped[j]);
      prevKind = 'list';
      continue;
    }
    if (prevKind !== 'none') return null;
    const spans = parseSimpleInline(rl, base, boldSt, linkSt, links);
    if (!spans) return null;
    const wrapped = wrap(spans, w);
    for (let j = 0; j < wrapped.length; j++) lines.push(wrapped[j]);
    prevKind = 'para';
  }
  while (lines.length && lines[lines.length - 1].length === 0) lines.pop();
  return { lines, code: [], links };
}

/** Render Markdown to wrapped, styled terminal lines at `w` columns. */
export function renderMarkdown(src: string, w: number, o: MdOpts): RenderedMd {
  const t = o.theme;
  const base: Style = o.base ?? { fg: t.fg || undefined };
  const clean = sanitize(src);
  const fast = trySimpleMarkdown(clean, w, t, base, !!o.ascii);
  if (fast) return fast;
  const out: RenderedMd = { lines: [], code: [], links: [] };
  const tokens = lexGfm(clean);
  const bullet = o.ascii ? ['*', '-', '+'] : ['•', '◦', '▪'];

  const inline = (toks: Token[] | undefined, st: Style): Line => {
    const l: Line = [];
    for (const tk of toks ?? []) {
      switch (tk.type) {
        case 'strong': l.push(...inline((tk as Tokens.Strong).tokens, { ...st, bold: true, fg: st.fg === base.fg ? t.strong || st.fg : st.fg })); break;
        case 'em': l.push(...inline((tk as Tokens.Em).tokens, { ...st, italic: true })); break;
        case 'del': l.push(...inline((tk as Tokens.Del).tokens, { ...st, strike: true })); break;
        case 'codespan': l.push({ text: decode((tk as Tokens.Codespan).text), style: { ...st, fg: t.syntax.string ? t.accent2 : undefined, bg: t.codeBg || undefined, inverse: !t.codeBg ? false : undefined } }); break;
        case 'br': l.push({ text: '\n', style: st }); break;
        case 'link': {
          const lk = tk as Tokens.Link;
          out.links.push(lk.href);
          l.push(...inline(lk.tokens, { ...st, fg: t.link || undefined, underline: true, link: lk.href }));
          break;
        }
        case 'image': { const im = tk as Tokens.Image; l.push({ text: `[image: ${im.text || im.href}]`, style: { ...st, fg: t.dim || undefined, link: im.href } }); break; }
        case 'escape': l.push({ text: decode((tk as Tokens.Escape).text), style: st }); break;
        case 'html': l.push({ text: decode((tk as Tokens.HTML).text), style: { ...st, fg: t.dim || undefined } }); break;
        case 'text': {
          const tt = tk as Tokens.Text;
          if (tt.tokens?.length) l.push(...inline(tt.tokens, st));
          else l.push({ text: decode(tt.text), style: st });
          break;
        }
        default: l.push({ text: decode((tk as any).text ?? tk.raw ?? ''), style: st });
      }
    }
    return l;
  };

  const blank = () => { if (out.lines.length && out.lines[out.lines.length - 1].length) out.lines.push([]); };

  const block = (toks: Token[], indent: Line, width0: number, st: Style, depth: number) => {
    for (const tk of toks) {
      switch (tk.type) {
        case 'space': break;
        case 'heading': {
          const h = tk as Tokens.Heading;
          blank();
          const hs: Style = { ...st, bold: true, fg: t.heading || undefined, underline: h.depth === 1 && !t.heading ? true : undefined };
          const prefix = h.depth <= 2 ? [] : [{ text: '', style: hs }];
          for (const l of wrap(inline(h.tokens, hs), width0, [...indent, ...prefix], indent)) out.lines.push(l);
          if (h.depth === 1) out.lines.push([...indent, { text: (o.ascii ? '=' : '━').repeat(Math.min(width0 - lineWidth(indent), Math.max(4, lineWidth(inline(h.tokens, hs))))), style: { fg: t.accent || undefined } }]);
          break;
        }
        case 'paragraph': {
          const p = tk as Tokens.Paragraph;
          for (const l of wrap(inline(p.tokens, st), width0, indent, indent)) out.lines.push(l);
          out.lines.push([]);
          break;
        }
        case 'text': {
          const p = tk as Tokens.Text;
          for (const l of wrap(p.tokens ? inline(p.tokens, st) : [{ text: decode(p.text), style: st }], width0, indent, indent)) out.lines.push(l);
          break;
        }
        case 'list': {
          const list = tk as Tokens.List;
          let n = typeof list.start === 'number' ? list.start : 1;
          const indentW = lineWidth(indent);
          for (const item of list.items) {
            const marker = item.task ? (item.checked ? (o.ascii ? '[x]' : '☑') : (o.ascii ? '[ ]' : '☐')) : list.ordered ? `${n++}.` : bullet[depth % bullet.length];
            const mw = width(marker);
            const mk: Line = [{ text: ` ${marker} `, style: { fg: (list.ordered ? t.dim : t.accent) || undefined } }];
            const start = out.lines.length;
            const hang: Line = [...indent, { text: ' '.repeat(mw + 2) }];
            block(item.tokens.filter((x) => x.type !== 'space'), hang, width0, st, depth + 1);
            // Put the marker on the first line of the item.
            if (out.lines.length > start) {
              const first = out.lines[start];
              const pre = indentW + mw + 2;
              // replace the hanging indent with indent+marker
              let skip = pre;
              const rest: Line = [];
              for (const sp of first) {
                if (skip > 0) { const take = Math.min(skip, sp.text.length); const remain = sp.text.slice(take); skip -= take; if (remain) rest.push({ text: remain, style: sp.style }); }
                else rest.push(sp);
              }
              out.lines[start] = [...indent, ...mk, ...rest];
            }
            // drop the blank line paragraphs leave inside tight lists
            if (!item.loose) while (out.lines.length > start + 1 && out.lines[out.lines.length - 1].length === 0) out.lines.pop();
          }
          if (depth === 0) out.lines.push([]);
          break;
        }
        case 'blockquote': {
          const q = tk as Tokens.Blockquote;
          block(q.tokens, [...indent, { text: o.ascii ? '| ' : '▎ ', style: { fg: t.accent2 || undefined } }], width0, { ...st, fg: t.quote || undefined, italic: true }, depth);
          break;
        }
        case 'code': {
          const c = tk as Tokens.Code;
          const code = c.text.replace(/\n$/, '');
          const lang = (c.lang ?? '').split(/\s/)[0];
          const iw = lineWidth(indent);
          const boxW = Math.max(10, width0 - iw);
          const bg = t.codeBg || undefined;
          const start = out.lines.length;
          const label = lang ?? '';
          out.lines.push([...indent, { text: ' '.repeat(Math.max(0, boxW - width(label) - 1)) + label + ' ', style: { bg, fg: t.codeLabel || undefined, dim: !t.codeLabel } }]);
          for (const hl of highlight(code, lang, t.syntax, { bg, fg: t.codeFg || undefined })) {
            for (const l of wrap(hl, boxW - 2, [{ text: ' ', style: { bg } }], [{ text: ' ', style: { bg } }])) {
              const pad = boxW - lineWidth(l);
              out.lines.push([...indent, ...l, ...(pad > 0 ? [{ text: ' '.repeat(pad), style: { bg } }] : [])]);
            }
          }
          out.lines.push([...indent, { text: ' '.repeat(boxW), style: { bg } }]);
          out.code.push({ lang, code, line: start, height: out.lines.length - start });
          out.lines.push([]);
          break;
        }
        case 'hr': out.lines.push([...indent, { text: (o.ascii ? '-' : '─').repeat(Math.max(1, width0 - lineWidth(indent))), style: { fg: t.faint || undefined } }]); out.lines.push([]); break;
        case 'table': {
          const tb = tk as Tokens.Table;
          const head = tb.header.map((c) => inline(c.tokens, { ...st, bold: true }));
          const rows = tb.rows.map((r) => r.map((c) => inline(c.tokens, st)));
          const cols = head.length;
          const nat = Array.from({ length: cols }, (_, i) => Math.max(lineWidth(head[i]), ...rows.map((r) => lineWidth(r[i] ?? []))));
          const avail = width0 - lineWidth(indent) - (cols - 1) * 3;
          const total = nat.reduce((a, b) => a + b, 0);
          const cw = total <= avail ? nat : nat.map((n) => Math.max(3, Math.floor((n / total) * avail)));
          const sep = { text: ' │ ', style: { fg: t.faint || undefined } };
          const row = (cells: Line[]) => {
            const wrapped = cells.map((c, i) => wrap(c, cw[i]));
            const h = Math.max(...wrapped.map((x) => x.length));
            for (let y = 0; y < h; y++) {
              const l: Line = [...indent];
              wrapped.forEach((wl, i) => {
                const cell = wl[y] ?? [];
                const pad = cw[i] - lineWidth(cell);
                const right = tb.align[i] === 'right';
                if (i) l.push(sep);
                if (right && pad > 0) l.push({ text: ' '.repeat(pad) });
                l.push(...cell);
                if (!right && pad > 0) l.push({ text: ' '.repeat(pad) });
              });
              out.lines.push(l);
            }
          };
          row(head);
          out.lines.push([...indent, { text: cw.map((n) => (o.ascii ? '-' : '─').repeat(n)).join(o.ascii ? '-+-' : '─┼─'), style: { fg: t.faint || undefined } }]);
          for (const r of rows) row(r);
          out.lines.push([]);
          break;
        }
        case 'html': for (const l of wrap([{ text: decode((tk as Tokens.HTML).text), style: { ...st, fg: t.dim || undefined } }], width0, indent)) out.lines.push(l); break;
        case 'def': break;
        default: for (const l of wrap([{ text: decode(tk.raw), style: st }], width0, indent)) out.lines.push(l);
      }
    }
  };
  block(tokens, [], w, base, 0);
  while (out.lines.length && out.lines[out.lines.length - 1].length === 0) out.lines.pop();
  return out;
}
