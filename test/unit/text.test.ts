import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../../src/ui/markdown.js';
import { wrap, lineWidth, clipLine } from '../../src/ui/wrap.js';
import { THEMES } from '../../src/ui/theme.js';
import { highlight } from '../../src/ui/highlight.js';
import { shortWhen, toolSummary, previewOf, dur, bytes } from '../../src/ui/format.js';
import { BODY_TYPES, bigSprite, creatureFor, renderSprite, smallSprite } from '../../src/ui/avatar.js';
import type { Line } from '../../src/term/style.js';

const text = (ls: Line[]) => ls.map((l) => l.map((s) => s.text).join('')).join('\n');
const md = (s: string, w = 60) => renderMarkdown(s, w, { theme: THEMES.navy });

describe('wrap', () => {
  it('word-wraps styled spans to width and keeps styles', () => {
    const out = wrap([{ text: 'hello ', style: { bold: true } }, { text: 'wonderful world of terminals' }], 12);
    expect(out.every((l) => lineWidth(l) <= 12)).toBe(true);
    expect(out[0][0].style?.bold).toBe(true);
    expect(text(out).replace(/\s+/g, ' ').trim()).toBe('hello wonderful world of terminals');
  });
  it('hard-breaks words longer than the width and handles wide chars', () => {
    const out = wrap([{ text: 'x'.repeat(25) }], 10);
    expect(out.length).toBe(3);
    const cjk = wrap([{ text: '世界'.repeat(10) }], 9);
    expect(cjk.every((l) => lineWidth(l) <= 9)).toBe(true);
  });
  it('clips with an ellipsis', () => {
    expect(text([clipLine([{ text: 'abcdefgh' }], 5)])).toBe('abcd…');
  });
});

describe('markdown', () => {
  it('renders headings, emphasis, lists and links with OSC 8 targets', () => {
    const r = md('# Title\n\nSome **bold** and *it* and [a link](https://x.dev).\n\n- one\n- two\n  - nested\n\n1. first\n2. second');
    const t = text(r.lines);
    expect(t).toContain('Title');
    expect(t).toContain('• one');
    expect(t).toContain('◦ nested');
    expect(t).toContain('1. first');
    expect(r.links).toContain('https://x.dev');
    const link = r.lines.flat().find((s) => s.text.includes('a link'));
    expect(link?.style?.link).toBe('https://x.dev');
    expect(link?.style?.underline).toBe(true);
    expect(r.lines.flat().find((s) => s.text === 'bold')?.style?.bold).toBe(true);
  });
  it('renders fenced code in a box with its language label and records the block', () => {
    const r = md('```ts\nconst a: number = 1;\n```');
    expect(text(r.lines)).toMatch(/ts\s*$/m);
    expect(r.code).toHaveLength(1);
    expect(r.code[0]).toMatchObject({ lang: 'ts', code: 'const a: number = 1;' });
  });
  it('keeps prose in an unlabelled fence plain (no guessed highlighting)', () => {
    const ls = highlight('Sent to Shopping. Their reply will arrive in this chat as a new turn.', undefined, THEMES.navy.syntax, {});
    const colours = new Set(ls.flat().map((s) => s.style?.fg));
    expect(colours.size).toBe(1);
  });
  it('renders blockquotes with a bar on every wrapped line, tables, tasks and hr', () => {
    const r = md('> ' + 'quoted words '.repeat(12) + '\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n- [ ] todo\n\n---', 40);
    const t = text(r.lines).split('\n');
    const quoted = t.filter((l) => l.includes('quoted'));
    expect(quoted.length).toBeGreaterThan(1);
    expect(quoted.every((l) => l.trimStart().startsWith('▎'))).toBe(true);
    expect(t.some((l) => l.includes('a') && l.includes('b') && l.includes('│'))).toBe(true);
    expect(t.some((l) => l.includes('☑') || l.includes('[x]') || l.includes('✓'))).toBe(true);
  });
  it('never exceeds the width, decodes entities and survives ascii mode', () => {
    const src = '## H\n\n' + 'word '.repeat(80) + '\n\nTom &amp; Jerry &lt;3\n\n```\n' + 'x'.repeat(200) + '\n```';
    for (const w of [20, 37, 80]) for (const l of renderMarkdown(src, w, { theme: THEMES.navy }).lines) expect(lineWidth(l)).toBeLessThanOrEqual(w);
    expect(text(md('Tom &amp; Jerry &lt;3').lines)).toContain('Tom & Jerry <3');
    expect(text(renderMarkdown('- a\n\n---', 20, { theme: THEMES.mono, ascii: true }).lines)).not.toMatch(/[•─]/);
  });
  it('strips terminal escapes from model output', () => {
    expect(text(md('evil \x1b[2J\x1b]52;c;AAAA\x07 text').lines)).not.toContain('\x1b');
  });
});

describe('format', () => {
  const now = new Date(2026, 11, 4, 13, 0).getTime();
  it('shows clock today, Yesterday, weekday, then date', () => {
    expect(shortWhen(new Date(2026, 11, 4, 9, 47).getTime(), now)).toMatch(/9:47/);
    expect(shortWhen(new Date(2026, 11, 3, 9, 0).getTime(), now)).toBe('Yesterday');
    expect(shortWhen(new Date(2026, 11, 1, 9, 0).getTime(), now)).toBe('Tue');
    expect(shortWhen(new Date(2026, 9, 25, 9, 0).getTime(), now)).toMatch(/Oct 25/);
  });
  it('summarises tools and previews', () => {
    expect(toolSummary('shell', { command: 'ls -la' })).toContain('ls -la');
    expect(toolSummary('send_to_agent', { target_id: 'Shopping', message: 'hi' })).toContain('Shopping');
    expect(previewOf('**bold** and `code`\n\nnext')).toBe('bold and code next');
    expect(dur(75)).toMatch(/1m/);
    expect(bytes(2048)).toMatch(/2(\.0)? ?KB/i);
  });
});

describe('avatars', () => {
  it('are deterministic per bot and differ between bots', () => {
    const a = creatureFor({ id: 'abc' }), b = creatureFor({ id: 'abc' }), c = creatureFor({ id: 'xyz' });
    expect(a).toEqual(b);
    expect(JSON.stringify(bigSprite(a)) === JSON.stringify(bigSprite(c)) && a.hue === c.hue).toBe(false);
  });
  it('ignore the server defaults (🤖, #6366f1) so unconfigured bots still look different', () => {
    const ids = Array.from({ length: 30 }, (_, i) => `bot-${i}`);
    const bodies = new Set(ids.map((id) => creatureFor({ id, avatar: '🤖', color: '#6366f1' }).body));
    const hues = new Set(ids.map((id) => Math.round(creatureFor({ id, avatar: '🤖', color: '#6366f1' }).hue / 30)));
    expect(bodies.size).toBeGreaterThan(2);
    expect(hues.size).toBeGreaterThan(3);
  });
  it('map emoji to body types and honour custom colours', () => {
    expect(creatureFor({ id: 'q', avatar: '🍄' }).body).toBe('mushroom');
    expect(creatureFor({ id: 'q', avatar: '👻' }).body).toBe('ghost');
    const red = creatureFor({ id: 'q', color: '#ff0000' }).hue;
    expect(Math.min(red, 360 - red)).toBeLessThan(15);
  });
  it('render every body type at both sizes in colour and ascii', () => {
    for (let i = 0; i < 200; i++) {
      const c = creatureFor({ id: `s${i}` });
      expect(BODY_TYPES).toContain(c.body);
      const big = renderSprite(bigSprite(c), c, { mode: 'color', bg: '#000000' });
      expect(big).toHaveLength(6);
      expect(big.every((l) => lineWidth(l) === 12)).toBe(true);
      const small = renderSprite(smallSprite(c), c, { mode: 'ascii' });
      expect(small).toHaveLength(2);
      expect(small.every((l) => lineWidth(l) === 6 && /^[\x20-\x7e]*$/.test(l.map((s) => s.text).join('')))).toBe(true);
    }
  });
});

describe('tool summaries for agent tools (regression: send_to_agent used the wrong arg name)', () => {
  it('uses target_id like the server schema', () => {
    expect(toolSummary('send_to_agent', { target_id: 'Shopping', message: 'find a kettle', wait: false })).toBe('→ Shopping: find a kettle');
    expect(toolSummary('read_agent_transcript', { target_id: 'Research' })).toBe('Research');
  });
});
