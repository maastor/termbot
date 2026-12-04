import { describe, expect, it } from 'vitest';
import xterm from '@xterm/headless';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { gwidth, sanitize, truncate, width, padEnd } from '../../src/term/width.js';
import { Frame } from '../../src/term/frame.js';
import { Output } from '../../src/term/output.js';
import { InputParser } from '../../src/term/input.js';
import { detectCaps } from '../../src/term/caps.js';

describe('width', () => {
  it('measures ascii, CJK, emoji, ZWJ and combining marks', () => {
    expect(width('abc')).toBe(3);
    expect(width('世界')).toBe(4);
    expect(width('👋')).toBe(2);
    expect(width('👩‍💻')).toBe(2);
    expect(width('é')).toBe(1);
    expect(gwidth('\u0301')).toBe(0);
  });
  it('strips escape sequences and control characters from untrusted text', () => {
    expect(sanitize('a\x1b[31mred\x1b[0m\x07b')).toBe('aredb');
    expect(sanitize('x\x1b]8;;http://evil\x1b\\y')).not.toContain('\x1b');
  });
  it('truncates by display width without splitting wide chars', () => {
    expect(truncate('hello world', 6)).toBe('hello…');
    expect(width(truncate('世界世界', 5))).toBeLessThanOrEqual(5);
    expect(padEnd('ab', 4)).toBe('ab  ');
  });
});

describe('frame', () => {
  it('writes wide chars as head + continuation and clears overwritten halves', () => {
    const f = new Frame(6, 1);
    f.text(0, 0, '世a', {});
    expect(f.cells[1].cont).toBe(true);
    f.text(1, 0, 'b', {});
    expect(f.cells[0].ch).toBe(' ');
    expect(f.toText().trimEnd()).toBe(' ba');
  });
  it('draws a titled rounded box', () => {
    const f = new Frame(20, 3);
    f.box({ x: 0, y: 0, w: 20, h: 3 }, {}, { rounded: true, title: [{ text: 'Hi' }], footerRight: [{ text: 'enter' }] });
    const t = f.toText().split('\n');
    expect(t[0].startsWith('╭')).toBe(true);
    expect(t[0]).toContain('Hi');
    expect(t[2]).toContain('enter');
  });
});

const caps: any = { color: 24, unicode: true, links: false, sync: false, tmux: false };
function term(cols: number, rows: number, v: '6' | '11') {
  const t = new (xterm as any).Terminal({ cols, rows, allowProposedApi: true });
  if (v === '11') { t.loadAddon(new Unicode11Addon()); t.unicode.activeVersion = '11'; }
  return t;
}
const write = (t: any, s: string) => new Promise<void>((r) => t.write(s, r));
function dump(t: any, cols: number, rows: number) {
  const b = t.buffer.active; const o: string[] = [];
  for (let y = 0; y < rows; y++) { const l = b.getLine(y); let s = ''; for (let x = 0; x < cols; x++) { const c = l.getCell(x); s += c.getWidth() === 0 ? '' : c.getChars() || ' '; } o.push(s); }
  return o.join('\n');
}

describe('output diff renderer', () => {
  // Regression: glyphs next to emoji vanished because a diff wrote into half of a wide char,
  // and a terminal with narrower emoji tables shifted the rest of the row.
  for (const v of ['11', '6'] as const) {
    it(`incremental frames equal a full redraw (unicode ${v})`, async () => {
      const texts = ['▎ 👋 Hi there friend', '  Deep Research', 'ab👋cd👋ef', '👋👋👋', '▎Hello 世界 ok', 'x', ''];
      let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
      for (let i = 0; i < 120; i++) {
        const t1 = term(30, 3, v), t2 = term(30, 3, v);
        const out = new Output(caps);
        let f!: Frame;
        for (let k = 0; k < 4; k++) {
          f = new Frame(30, 3);
          for (let y = 0; y < 3; y++) f.text(Math.floor(rnd() * 6), y, texts[Math.floor(rnd() * texts.length)], { bold: rnd() > 0.5 });
          await write(t1, out.render(f));
        }
        await write(t2, new Output(caps).render(f));
        expect(dump(t1, 30, 3)).toBe(dump(t2, 30, 3));
      }
    });
  }
  it('emits nothing but cursor state when the frame is unchanged', () => {
    const o = new Output(caps); const f = new Frame(10, 2); f.text(0, 0, 'hi', {});
    o.render(f);
    const g = new Frame(10, 2); g.text(0, 0, 'hi', {});
    expect(o.render(g).replace(/\x1b\[0m|\x1b\[\?25[hl]/g, '')).toBe('');
  });
  it('wraps in synchronized output when supported and downgrades colour', () => {
    const f = new Frame(4, 1); f.text(0, 0, 'x', { fg: '#ff0000' });
    expect(new Output({ ...caps, sync: true }).render(f)).toContain('\x1b[?2026h');
    expect(new Output({ ...caps, color: 256 }).render(f)).toMatch(/38;5;\d+/);
    expect(new Output({ ...caps, color: 0 }).render(f)).not.toMatch(/38;/);
  });
  it('emits OSC 8 hyperlinks only when links are enabled', () => {
    const f = new Frame(10, 1); f.text(0, 0, 'link', { link: 'https://x.dev' });
    expect(new Output({ ...caps, links: true }).render(f)).toContain('\x1b]8;;https://x.dev');
    expect(new Output(caps).render(f)).not.toContain(']8;;');
  });
});

describe('input parser', () => {
  const ids = (s: string) => new InputParser().feed(s).map((e) => (e.type === 'key' ? e.key.id : e.type));
  it('parses printable, control, arrows, function and modified keys', () => {
    expect(ids('a')).toEqual(['a']);
    expect(ids('\x03')).toEqual(['ctrl+c']);
    expect(ids('\r')).toEqual(['enter']);
    expect(ids('\x1b[A\x1b[B\x1b[C\x1b[D')).toEqual(['up', 'down', 'right', 'left']);
    expect(ids('\x1b[5~\x1b[6~')).toEqual(['pageup', 'pagedown']);
    expect(ids('\x1b[Z')).toEqual(['shift+tab']);
    expect(ids('\x1b\r')).toEqual(['alt+enter']);
    expect(ids('\x1b[1;5A')).toEqual(['ctrl+up']);
    expect(ids('\x7f')).toEqual(['backspace']);
    expect(ids('\x1b[13;2u')).toEqual(['shift+enter']);
  });
  it('waits for more bytes before deciding a lone ESC', () => {
    const p = new InputParser();
    expect(p.feed('\x1b')).toEqual([]);
    const ev = p.flush();
    expect(ev.map((e: any) => e.key.id)).toEqual(['escape']);
  });
  it('handles bracketed paste split across chunks and normalises CRLF', () => {
    const p = new InputParser();
    expect(p.feed('\x1b[200~line1\r\nli')).toEqual([]);
    expect(p.feed('ne2\x1b[201~')).toEqual([{ type: 'paste', text: 'line1\nline2' }]);
  });
  it('parses SGR mouse and focus events', () => {
    const p = new InputParser();
    expect(p.feed('\x1b[<0;10;5M')).toEqual([{ type: 'mouse', action: 'down', button: 0, x: 9, y: 4 }]);
    expect((p.feed('\x1b[<64;1;1M')[0] as any).action).toBe('wheelup');
    expect(p.feed('\x1b[I')).toEqual([{ type: 'focus', focused: true }]);
  });
  it('keeps multi-byte text intact', () => {
    expect(new InputParser().feed('é👋').filter((e) => e.type === 'key').map((e: any) => e.key.text ?? e.key.id).join('')).toBe('é👋');
  });
});

describe('caps', () => {
  it('honours NO_COLOR, FORCE_COLOR, COLORTERM and TERM', () => {
    expect(detectCaps({ NO_COLOR: '1', TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'en_US.UTF-8' }).color).toBe(0);
    expect(detectCaps({ TERM: 'xterm-256color', LANG: 'en_US.UTF-8' }).color).toBe(256);
    expect(detectCaps({ TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'en_US.UTF-8' }).color).toBe(24);
    expect(detectCaps({ TERM: 'dumb', LANG: 'C' }).unicode).toBe(false);
    expect(detectCaps({ TERM: 'xterm', FORCE_COLOR: '3', LANG: 'en_US.UTF-8' }).color).toBe(24);
  });
  it('turns hyperlinks off under tmux unless asked', () => {
    expect(detectCaps({ TERM: 'tmux-256color', TMUX: '/tmp/x', LANG: 'en_US.UTF-8' }).links).toBe(false);
    expect(detectCaps({ TERM: 'tmux-256color', TMUX: '/tmp/x', TERMBOT_LINKS: '1', LANG: 'en_US.UTF-8' }).links).toBe(true);
  });
});

describe('stale ESC (regression: esc then `/` under load became alt+/ and the next letters ran as list keys)', () => {
  it('a lone ESC older than the timeout resolves to escape before the next byte is parsed', () => {
    const p = new InputParser();
    expect(p.feed('\x1b', 1000)).toEqual([]);
    const evs = p.feed('/', 1000 + 200);
    expect(evs.map((e) => e.type === 'key' && e.key.id)).toEqual(['escape', '/']);
  });
  it('a quick ESC + key is still alt+key, and split CSI sequences still join', () => {
    const p = new InputParser();
    p.feed('\x1b', 1000);
    expect(p.feed('m', 1005).map((e) => e.type === 'key' && e.key.id)).toEqual(['alt+m']);
    p.feed('\x1b[', 2000);
    expect(p.feed('A', 2002).map((e) => e.type === 'key' && e.key.id)).toEqual(['up']);
  });
});
