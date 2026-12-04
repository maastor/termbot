import { hexToHsl, hsl, type Line, type Style } from '../term/style.js';

/**
 * Deterministic pixel creatures. A sprite is a grid of roles; a palette maps roles to colours.
 * Roles: '.' none, o outline, b body, l light, s shadow, w eye white, p pupil, c cheek, d detail, a accent.
 */
export type Role = '.' | 'o' | 'b' | 'l' | 's' | 'w' | 'p' | 'c' | 'd' | 'a';
export type Grid = Role[][];
export const BODY_TYPES = ['blob', 'mushroom', 'ghost', 'cat', 'robot', 'slime'] as const;
export type BodyType = (typeof BODY_TYPES)[number];

export interface Creature { body: BodyType; hue: number; palette: Record<Role, string | null>; seed: number }

export function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
function rng(seed: number) {
  let a = seed || 1;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const EMOJI_BODY: [RegExp, BodyType][] = [
  [/🍄/u, 'mushroom'], [/👻/u, 'ghost'], [/[🐱😺😸🐈🦁🐯🦊]/u, 'cat'], [/[🤖⚙🛠💻🧑‍💻👾]/u, 'robot'], [/[🫧💧🧪🐸]/u, 'slime'],
];

export const SERVER_DEFAULT_AVATAR = '🤖';
export const SERVER_DEFAULT_COLOR = '#6366f1';

export interface AvatarSource { id: string; avatar?: string; color?: string }

export function creatureFor(a: AvatarSource): Creature {
  // The server fills in 🤖 and #6366f1 when none were chosen: treat those as "not set".
  const emoji = a.avatar && !a.avatar.startsWith('data:') && a.avatar !== SERVER_DEFAULT_AVATAR ? a.avatar : '';
  const seed = hash(`${a.id}|${emoji}`);
  const r = rng(seed);
  const forced = EMOJI_BODY.find(([re]) => re.test(emoji))?.[1];
  const body = forced ?? BODY_TYPES[Math.floor(r() * BODY_TYPES.length)];
  const custom = a.color && /^#[0-9a-f]{6}$/i.test(a.color) && a.color.toLowerCase() !== SERVER_DEFAULT_COLOR ? hexToHsl(a.color) : null;
  // Spread hues over a pleasant set rather than uniform random (avoids muddy olive/brown).
  const HUES = [4, 22, 38, 95, 150, 172, 192, 210, 232, 262, 286, 318, 340];
  const hue = custom && custom[1] > 15 ? custom[0] : HUES[Math.floor(r() * HUES.length)];
  const sat = custom && custom[1] > 15 ? Math.max(45, Math.min(85, custom[1])) : 62 + r() * 18;
  const palette: Record<Role, string | null> = {
    '.': null,
    o: hsl(hue, sat * 0.6, 27),
    b: hsl(hue, sat, 60),
    l: hsl(hue, Math.min(95, sat + 10), 76),
    s: hsl(hue, sat * 0.9, 44),
    w: '#f6f7fb',
    p: '#141826',
    c: hsl(350, 85, 74),
    d: body === 'mushroom' ? '#f4ead7' : hsl(hue + 180, 55, 70),
    a: body === 'robot' ? hsl(hue + 160, 90, 62) : hsl(48, 95, 62),
  };
  return { body, hue, palette, seed };
}

// ---- 12×12 sprites -------------------------------------------------------------------------------
const W = 12, H = 12;
type Mask = (x: number, y: number) => boolean;
const ell = (cx: number, cy: number, rx: number, ry: number): Mask => (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
const or = (...m: Mask[]): Mask => (x, y) => m.some((f) => f(x, y));

function shade(mask: Mask, outline = true): Grid {
  const g: Grid = [];
  for (let y = 0; y < H; y++) {
    const row: Role[] = [];
    for (let x = 0; x < W; x++) {
      const px = x + 0.5, py = y + 0.5;
      if (!mask(px, py)) { row.push('.'); continue; }
      const edge = !mask(px - 1, py) || !mask(px + 1, py) || !mask(px, py - 1) || !mask(px, py + 1);
      if (edge && outline) row.push('o');
      else if (!mask(px, py + 2) || !mask(px + 1.5, py + 1)) row.push('s');
      else if (!mask(px - 1.5, py - 1) || !mask(px - 1, py - 2)) row.push('l');
      else row.push('b');
    }
    g.push(row);
  }
  return g;
}
const put = (g: Grid, x: number, y: number, r: Role) => { if (y >= 0 && y < H && x >= 0 && x < W) g[y][x] = r; };
function eyes(g: Grid, y: number, lx: number, rx: number, look: number, tall = true) {
  for (const x of [lx, rx]) {
    put(g, x, y, 'w'); put(g, x + 1, y, 'w');
    if (tall) { put(g, x, y + 1, 'w'); put(g, x + 1, y + 1, 'w'); }
    put(g, x + look, y + (tall ? 1 : 0), 'p');
  }
}

export function bigSprite(c: Creature): Grid {
  const r = rng(c.seed ^ 0x9e3779b9);
  const look = r() < 0.5 ? 0 : 1;
  let g: Grid;
  switch (c.body) {
    case 'blob': {
      g = shade(or(ell(6, 7.2, 5.6, 4.6), ell(3.2, 11, 1.6, 1.2), ell(8.8, 11, 1.6, 1.2)));
      eyes(g, 5, 3, 7, look);
      put(g, 2, 8, 'c'); put(g, 9, 8, 'c');
      put(g, 5, 8, 'p'); put(g, 6, 8, 'p');
      break;
    }
    case 'mushroom': {
      const cap = (x: number, y: number) => y <= 6.2 && ell(6, 6, 6, 5.6)(x, y);
      const stem = (x: number, y: number) => y > 6 && x >= 2.6 && x <= 9.4 && ell(6, 8.4, 3.6, 3.6)(x, y);
      g = shade(or(cap, stem));
      // stem is cream with its own shading
      for (let y = 7; y < H; y++) for (let x = 0; x < W; x++) if (g[y][x] === 'b' || g[y][x] === 'l') g[y][x] = 'd';
      const spots: [number, number][] = r() < 0.5 ? [[3, 2], [8, 3], [5, 4]] : [[2, 4], [6, 1], [9, 4], [5, 4]];
      for (const [x, y] of spots) { if (g[y]?.[x] && g[y][x] !== 'o') { put(g, x, y, 'w'); if (g[y][x + 1] !== 'o') put(g, x + 1, y, 'w'); } }
      eyes(g, 8, 4, 7, look, false);
      put(g, 4, 9, 'p'); put(g, 7, 9, 'p'); // freckles / feet-ish shadow under eyes
      put(g, 4, 9, 'c'); put(g, 7, 9, 'c');
      break;
    }
    case 'ghost': {
      const top = ell(6, 5.6, 5.2, 5);
      const body = (x: number, y: number) => y >= 5.5 && y < 11 && x >= 0.8 && x <= 11.2;
      const hem = (x: number, y: number) => y >= 11 && y < 12 && x >= 0.8 && x <= 11.2 && Math.floor(x) % 3 !== 1;
      g = shade(or(top, body, hem));
      eyes(g, 4, 3, 7, look);
      put(g, 5, 8, 'p'); put(g, 6, 8, 'p'); put(g, 5, 7, 's');
      put(g, 2, 7, 'c'); put(g, 9, 7, 'c');
      break;
    }
    case 'cat': {
      const head = ell(6, 7.4, 5.6, 4.4);
      const earL = (x: number, y: number) => y >= 0.5 && y < 4.5 && x >= 0.8 && x <= 0.8 + (y - 0.5) * 0.9 + 1;
      const earR = (x: number, y: number) => earL(12 - x, y);
      g = shade(or(head, earL, earR));
      put(g, 1, 3, 'c'); put(g, 10, 3, 'c');
      eyes(g, 6, 3, 7, look, false);
      put(g, 5, 8, 'c'); put(g, 6, 8, 'c');
      put(g, 4, 9, 'p'); put(g, 7, 9, 'p'); put(g, 5, 9, 's'); put(g, 6, 9, 's');
      break;
    }
    case 'robot': {
      const head = (x: number, y: number) => x >= 1 && x <= 11 && y >= 3 && y <= 11 && !((x < 2 || x > 10) && (y < 4 || y > 10));
      const ant = (x: number, y: number) => x >= 5.5 && x <= 6.5 && y >= 1 && y < 3;
      g = shade(or(head, ant));
      put(g, 5, 0, 'a'); put(g, 6, 0, 'a'); put(g, 5, 1, 'o'); put(g, 6, 1, 'o'); put(g, 5, 2, 'o'); put(g, 6, 2, 'o');
      // visor
      for (let x = 2; x <= 9; x++) for (let y = 5; y <= 7; y++) put(g, x, y, 'o');
      put(g, 3, 6, 'a'); put(g, 4, 6, 'a'); put(g, 7, 6, 'a'); put(g, 8, 6, 'a');
      if (look) { put(g, 4, 5, 'a'); put(g, 8, 5, 'a'); }
      for (let x = 4; x <= 7; x++) put(g, x, 9, x % 2 ? 'l' : 's');
      put(g, 0, 7, 's'); put(g, 11, 7, 's');
      break;
    }
    case 'slime':
    default: {
      const dome = (x: number, y: number) => y >= 2 && y < 11.6 && ell(6, 11.5, 6, 9.4)(x, y);
      g = shade(dome);
      put(g, 3, 4, 'w'); put(g, 3, 5, 'w'); put(g, 4, 4, 'w');
      eyes(g, 6, 3, 7, look);
      put(g, 5, 9, 'p'); put(g, 6, 9, 'p');
      if (r() < 0.6) { put(g, 2, 11, 's'); put(g, 9, 11, 's'); }
      break;
    }
  }
  return g;
}

// ---- 6×4 icons (2 text rows) ---------------------------------------------------------------------
const SMALL: Record<BodyType, string[]> = {
  blob: ['.bbbb.', 'bpbbpb', 'cbbbbc', '.s..s.'],
  mushroom: ['.bbbb.', 'bwbbwb', '.dppd.', '.dddd.'],
  ghost: ['.bbbb.', 'bpbbpb', 'bbbbbb', 'b.bb.b'],
  cat: ['b....b', 'bbbbbb', 'bpbbpb', '.bccb.'],
  robot: ['..aa..', 'ssssss', 'sabbas', 'ssssss'],
  slime: ['..ll..', '.blbb.', 'bpbbpb', 'bbbbbb'],
};
export function smallSprite(c: Creature): Grid {
  return SMALL[c.body].map((row) => row.split('') as Role[]);
}

// ---- rendering --------------------------------------------------------------------------------------
const ASCII: Record<Role, string> = { '.': ' ', o: '#', b: '%', l: '+', s: '%', w: 'o', p: '@', c: '*', d: '=', a: '^' };

/**
 * Render a role grid to text lines. Colour: two pixels per cell with ▀ / ▄; transparent pixels show `bg`.
 * ASCII (no colour or no unicode): one char per cell, picking the more salient of the two pixels.
 */
export function renderSprite(g: Grid, c: Creature, opts: { bg?: string; mode: 'color' | 'ascii' }): Line[] {
  const lines: Line[] = [];
  const pal = c.palette;
  for (let y = 0; y < g.length; y += 2) {
    const top = g[y], bot = g[y + 1] ?? top.map(() => '.' as Role);
    const line: Line = [];
    for (let x = 0; x < top.length; x++) {
      const t = top[x], b = bot[x];
      if (opts.mode === 'ascii') {
        const rank = (r: Role) => ' .sbld#*o=^@'.indexOf(ASCII[r]) + ('wpca'.includes(r) ? 20 : 0);
        const r = rank(t) >= rank(b) ? t : b;
        line.push({ text: t === '.' && b === '.' ? ' ' : ASCII[r] });
        continue;
      }
      const tc = pal[t], bc = pal[b];
      let span: { text: string; style: Style };
      if (!tc && !bc) span = { text: ' ', style: { bg: opts.bg } };
      else if (tc && !bc) span = { text: '▀', style: { fg: tc, bg: opts.bg } };
      else if (!tc && bc) span = { text: '▄', style: { fg: bc, bg: opts.bg } };
      else if (tc === bc) span = { text: '█', style: { fg: tc!, bg: opts.bg } };
      else span = { text: '▀', style: { fg: tc!, bg: bc! } };
      const last = line[line.length - 1];
      if (last && last.style && span.style.fg === last.style.fg && span.style.bg === last.style.bg) last.text += span.text;
      else line.push(span);
    }
    lines.push(line);
  }
  return lines;
}

const spriteCache = new Map<string, { big: Line[]; small: Line[]; creature: Creature }>();
export function avatarLines(a: AvatarSource, bg: string, mode: 'color' | 'ascii') {
  const k = `${a.id}|${a.avatar?.slice(0, 16)}|${a.color}|${bg}|${mode}`;
  let v = spriteCache.get(k);
  if (!v) {
    const creature = creatureFor(a);
    v = { creature, big: renderSprite(bigSprite(creature), creature, { bg, mode }), small: renderSprite(smallSprite(creature), creature, { bg, mode }) };
    if (spriteCache.size > 2000) spriteCache.clear();
    spriteCache.set(k, v);
  }
  return v;
}
