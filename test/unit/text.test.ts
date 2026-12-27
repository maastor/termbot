import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../../src/ui/markdown.js';
import { wrap, lineWidth, clipLine } from '../../src/ui/wrap.js';
import { THEMES } from '../../src/ui/theme.js';
import { highlight } from '../../src/ui/highlight.js';
import { shortWhen, toolSummary, previewOf, dur, bytes } from '../../src/ui/format.js';
import { createHash } from 'node:crypto';
import { type AvatarSource, BODY_TYPES, bigSprite, creatureFor, hash, HUES, mix, pinnedSprite, renderSprite, ROBOT_AXES, robotVariant, smallSprite } from '../../src/ui/avatar.js';

/** Independent FNV-1a (32-bit) over UTF-16 code units, as documented for the web app. */
// Golden values for id 'abc' (FNV-1a 0x1a47e90b → fmix32 0x1cc93dbc): change only together with the web app.
const GOLD = 0x1cc93dbc, GOLD_HUE = 192;
const GOLD_ROBOT = { antenna: 'double', head: 'square', eyes: 'round', mouth: 'grille', ears: 'bolts' };
const fmix = (h: number) => { h = (h ^ (h >>> 16)) >>> 0; h = Math.imul(h, 0x85ebca6b) >>> 0; h = (h ^ (h >>> 13)) >>> 0; h = Math.imul(h, 0xc2b2ae35) >>> 0; return (h ^ (h >>> 16)) >>> 0; };
const fnv = (s: string) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h; };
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

describe('avatars match the shared spec (Maestro docs/AVATARS.md golden values)', () => {
  const sha = (g: string[][]) => createHash('sha256').update(g.map((r) => r.join('')).join('/')).digest('hex').slice(0, 16);
  const GOLDEN: [AvatarSource, string, number, string, string, string, string][] = [
    [{ id: 'abc' }, 'robot', 192, '#59c0d9', 'd64590ef17bdf723', 'bbe9c5babe20ad9a', '8dda4d3c9bc56b30'],
    [{ id: 'V1StGXR8_Z' }, 'robot', 4, '#e95349', '65ebb255e0295713', '253b5878776a4973', '30089c1e9f829bba'],
    [{ id: 'bot-1' }, 'robot', 95, '#8edb57', '9328958e102b6a4f', '13ce741ddbc9e28f', '6a08d8e4e821a322'],
    [{ id: 'bot-2' }, 'robot', 210, '#5699dc', 'b26ba193822e6888', '459e644db9628cd4', '3466a1671a50f25d'],
    [{ id: 'abc', avatar: '🤖', color: '#6366f1' }, 'robot', 192, '#59c0d9', 'd64590ef17bdf723', 'bbe9c5babe20ad9a', '8dda4d3c9bc56b30'],
    [{ id: 'x9', avatar: '🍄' }, 'mushroom', 210, '#5599dd', '024b27531984d290', '42930ee9df845ad9', 'd5ab6c5240c19884'],
    [{ id: 'x9', avatar: '🧠' }, 'ghost', 192, '#59c0d9', 'ca19a925683855bf', '84ed4fbe90cb055d', '74cf7e13bd77798f'],
  ];
  it.each(GOLDEN)('%o → %s', (src, body, hue, colour, grid, pinned, small) => {
    const c = creatureFor(src);
    expect(c.body).toBe(body);
    expect(c.hue).toBe(hue);
    expect(c.palette.b).toBe(colour);
    expect(sha(bigSprite(c))).toBe(grid);
    expect(sha(pinnedSprite(c))).toBe(pinned);
    expect(sha(smallSprite(c))).toBe(small);
  });
  it('custom colour #10b981 keeps the abc robot shape with the colour hue', () => {
    const c = creatureFor({ id: 'abc', color: '#10b981' });
    expect(c.palette.b).toBe('#43efb6');
    expect(sha(bigSprite(c))).toBe('d64590ef17bdf723');
    expect(sha(pinnedSprite(c))).toBe('bbe9c5babe20ad9a');
  });
  it('pictures, bundled art paths and the ✦ spark draw as the robot', () => {
    for (const avatar of ['data:image/webp;base64,AAAA', '/avatars/owl.png', '✦']) expect(creatureFor({ id: 'abc', avatar })).toEqual(creatureFor({ id: 'abc' }));
  });
});

describe('avatars', () => {
  it('are deterministic per bot and differ between bots', () => {
    const a = creatureFor({ id: 'abc' }), b = creatureFor({ id: 'abc' }), c = creatureFor({ id: 'xyz' });
    expect(a).toEqual(b);
    expect(JSON.stringify(bigSprite(a)) === JSON.stringify(bigSprite(c)) && a.hue === c.hue).toBe(false);
  });
  it('every bot is a robot by default (unset, the server default 🤖, or 🤖), varied by its id', () => {
    const ids = Array.from({ length: 60 }, (_, i) => `bot-${i}`);
    const cs = ids.map((id) => creatureFor({ id, avatar: '🤖', color: '#6366f1' }));
    expect(new Set(cs.map((c) => c.body))).toEqual(new Set(['robot']));
    // unset and 🤖 are the same robot for the same id
    for (const id of ids.slice(0, 10)) expect(creatureFor({ id })).toEqual(creatureFor({ id, avatar: '🤖', color: '#6366f1' }));
    expect(new Set(cs.map((c) => c.hue)).size).toBeGreaterThan(6);
    for (const axis of Object.keys(ROBOT_AXES) as (keyof typeof ROBOT_AXES)[]) {
      expect(new Set(cs.map((c) => c.robot![axis])), axis).toEqual(new Set(ROBOT_AXES[axis]));
    }
    expect(new Set(cs.map((c) => JSON.stringify(bigSprite(c)))).size).toBeGreaterThan(40);
  });
  it('robot variation is a documented function of FNV-1a(id), so the web app can match it (docs/AVATARS.md)', () => {
    const id = 'Wm3x9QpL2a';
    expect(hash(id)).toBe(fnv(id));
    const h = fmix(fnv(id));
    expect(mix(hash(id))).toBe(h);
    const c = creatureFor({ id });
    expect(c.hue).toBe(HUES[(h & 0xff) % HUES.length]);
    const f = (k: number, n: number) => ((h >>> (8 + 4 * k)) & 15) % n;
    expect(c.robot).toEqual({ antenna: ROBOT_AXES.antenna[f(0, 4)], head: ROBOT_AXES.head[f(1, 3)], eyes: ROBOT_AXES.eyes[f(2, 4)], mouth: ROBOT_AXES.mouth[f(3, 4)], ears: ROBOT_AXES.ears[f(4, 3)] });
    expect(HUES).toEqual([4, 22, 38, 95, 150, 172, 192, 210, 232, 262, 286, 318, 340]);
    expect(hash('abc')).toBe(0x1a47e90b);
    expect(mix(0x1a47e90b)).toBe(GOLD);
    expect(creatureFor({ id: 'abc' }).robot).toEqual(GOLD_ROBOT);
    expect(creatureFor({ id: 'abc' }).hue).toBe(GOLD_HUE);
  });
  it('only an explicit non-robot emoji picks another creature; robot-ish emoji stay robots', () => {
    expect(creatureFor({ id: 'q', avatar: '🍄' }).body).toBe('mushroom');
    expect(creatureFor({ id: 'q', avatar: '👻' }).body).toBe('ghost');
    expect(creatureFor({ id: 'q', avatar: '🐱' }).body).toBe('cat');
    expect(creatureFor({ id: 'q', avatar: '🫧' }).body).toBe('slime');
    for (const e of ['💻', '👾', '⚙️']) expect(creatureFor({ id: 'q', avatar: e }).body).toBe('robot');
    const others = new Set(Array.from({ length: 40 }, (_, i) => creatureFor({ id: `o${i}`, avatar: '🛍️' }).body));
    expect(others.has('robot')).toBe(false);
    expect(others.size).toBeGreaterThan(2);
    expect(creatureFor({ id: 'q', avatar: '🛍️' }).robot).toBeUndefined();
  });
  it('honour custom colours', () => {
    const red = creatureFor({ id: 'q', color: '#ff0000' }).hue;
    expect(Math.min(red, 360 - red)).toBeLessThan(15);
    expect(creatureFor({ id: 'q', color: '#ff0000' }).body).toBe('robot');
  });
  it('render every body type at both sizes in colour and ascii', () => {
    const emoji = ['', '🍄', '👻', '🐱', '🫧', '🛍️'];
    for (let i = 0; i < 300; i++) {
      const c = creatureFor({ id: `s${i}`, avatar: emoji[i % emoji.length] });
      expect(BODY_TYPES).toContain(c.body);
      const big = renderSprite(bigSprite(c), c, { mode: 'color', bg: '#000000' });
      expect(big).toHaveLength(6);
      expect(big.every((l) => lineWidth(l) === 12)).toBe(true);
      const pin = renderSprite(pinnedSprite(c), c, { mode: 'color', bg: '#000000' });
      expect(pin).toHaveLength(5);
      expect(pin.every((l) => lineWidth(l) === 10)).toBe(true);
      const sg = smallSprite(c);
      expect(sg).toHaveLength(4);
      expect(sg[3].join('')).toBe('......');
      const small = renderSprite(sg, c, { mode: 'ascii' });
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

  it('summarises run_command maestro-tools.mjs invocations readably', () => {
    expect(toolSummary('run_command', { command: `node "/app/scripts/maestro-tools.mjs" call send_to_agent '{"target_id":"Coder","message":"fix bug"}'` })).toBe('✉ Coder: fix bug');
    expect(toolSummary('run_command', { command: 'node "/app/scripts/maestro-tools.mjs" send_to_agent --target Coder --message "hi there"' })).toBe('✉ Coder: hi there');
    expect(toolSummary('run_command', { command: 'node "/app/scripts/maestro-tools.mjs" list_agents' })).toBe('☰ list_agents');
    expect(toolSummary('run_command', { command: 'node "/app/scripts/maestro-tools.mjs" list' })).toBe('maestro-tools list');
    expect(toolSummary('run_command', { command: 'git status' })).toBe('$ git status');
  });
});
