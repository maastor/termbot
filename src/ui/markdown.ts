import { Lexer, type Token, type Tokens } from 'marked';
import type { Line, Style } from '../term/style.js';
import { sanitize, width } from '../term/width.js';
import { highlight } from './highlight.js';
import type { Theme } from './theme.js';
import { lineWidth, wrap } from './wrap.js';

export interface CodeBlock { lang: string; code: string; line: number; height: number }
export interface RenderedMd { lines: Line[]; code: CodeBlock[]; links: string[] }

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'", nbsp: ' ' };
export const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/g, (_, e) => ENT[e]);

export interface MdOpts { theme: Theme; ascii?: boolean; base?: Style }

/** Render Markdown to wrapped, styled terminal lines at `w` columns. */
export function renderMarkdown(src: string, w: number, o: MdOpts): RenderedMd {
  const t = o.theme;
  const base: Style = o.base ?? { fg: t.fg || undefined };
  const out: RenderedMd = { lines: [], code: [], links: [] };
  let tokens: Token[];
  try { tokens = new Lexer({ gfm: true }).lex(sanitize(src)); } catch { tokens = [{ type: 'paragraph', raw: src, text: src, tokens: [{ type: 'text', raw: src, text: src }] } as Token]; }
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
          for (const item of list.items) {
            const marker = item.task ? (item.checked ? (o.ascii ? '[x]' : '☑') : (o.ascii ? '[ ]' : '☐')) : list.ordered ? `${n++}.` : bullet[depth % bullet.length];
            const mk: Line = [{ text: ` ${marker} `, style: { fg: (list.ordered ? t.dim : t.accent) || undefined } }];
            const start = out.lines.length;
            const hang: Line = [...indent, { text: ' '.repeat(width(marker) + 2) }];
            block(item.tokens.filter((x) => x.type !== 'space'), hang, width0, st, depth + 1);
            // Put the marker on the first line of the item.
            if (out.lines.length > start) {
              const first = out.lines[start];
              const pre = lineWidth(indent) + width(marker) + 2;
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
          const label = lang || 'code';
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
