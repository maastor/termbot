import { describe, expect, it, vi } from 'vitest';
import { fit, keyEvents, normaliseUrl, parseServerMsg, security, toPage, type ClientMsg } from '../../src/browser/protocol.js';
import { decodeJpeg, detectGfx, drawAscii, drawHalfBlocks, itermImage, kittyDelete, kittyImage, scale, sixelImage } from '../../src/browser/render.js';
import { BrowserSession, wsUrl, type WsLike } from '../../src/browser/session.js';
import { BrowserHost } from '../../src/browser/host.js';
import { Frame } from '../../src/term/frame.js';
import { InputParser, key, printable } from '../../src/term/input.js';
import { update } from '../../src/state/update.js';
import { openViewer } from '../../src/state/takeover.js';
import { view } from '../../src/ui/view.js';
import { viewerGeom } from '../../src/ui/browser.js';
import { agent, CAPS, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';
import { pageJpeg } from '../helpers/frames.js';

const tty = { color: 24 as const, unicode: true, tmux: false };

describe('renderer per terminal capability', () => {
  it.each([
    [{ TERM: 'xterm-kitty' }, tty, null, 'kitty'],
    [{ KITTY_WINDOW_ID: '1', TERM: 'xterm-256color' }, tty, null, 'kitty'],
    [{ TERM_PROGRAM: 'ghostty', TERM: 'xterm-ghostty' }, tty, null, 'kitty'],
    [{ TERM_PROGRAM: 'WezTerm' }, tty, null, 'kitty'],
    [{ TERM_PROGRAM: 'iTerm.app' }, tty, null, 'iterm'],
    [{ LC_TERMINAL: 'iTerm2' }, tty, null, 'iterm'],
    [{ TERM: 'xterm-256color' }, tty, [62, 4, 22], 'sixel'],
    [{ TERM: 'foot' }, tty, null, 'sixel'],
    [{ TERM: 'xterm-256color' }, tty, [62, 22], 'halfblock'],
    [{ TERM: 'xterm-256color' }, { ...tty, color: 256 as const }, null, 'halfblock'],
    [{ TERM: 'xterm-kitty' }, { ...tty, tmux: true }, null, 'halfblock'],
    [{ TERM: 'xterm' }, { ...tty, color: 0 as const }, null, 'ascii'],
    [{ TERM: 'xterm-kitty' }, { ...tty, unicode: false }, null, 'ascii'],
    [{ TERM: 'xterm-kitty', TERMBOT_GRAPHICS: 'halfblock' }, tty, null, 'halfblock'],
    [{ TERM: 'xterm', TERMBOT_GRAPHICS: 'sixel' }, { ...tty, tmux: true }, null, 'sixel'],
  ])('%o %o da1=%o → %s', (env, caps, da1, want) => {
    expect(detectGfx(env as NodeJS.ProcessEnv, caps, da1 as number[] | null)).toBe(want);
  });

  const px = decodeJpeg(pageJpeg(160, 100));
  it('decodes JPEG frames and scales them', () => {
    expect([px.w, px.h]).toEqual([160, 100]);
    const s = scale(px, 16, 10);
    expect([s.w, s.h, s.data.length]).toEqual([16, 10, 640]);
    // top rows are the dark header, the middle is the white page
    expect(s.data[0]).toBeLessThan(60);
    expect(s.data[(5 * 16 + 1) * 4]).toBeGreaterThan(200);
  });
  it('half blocks: two pixels per cell (fg top, bg bottom)', () => {
    const f = new Frame(20, 6);
    drawHalfBlocks(f, { x: 2, y: 1, w: 16, h: 5 }, px);
    const c = f.get(2, 1)!;
    expect(c.ch).toBe('▀');
    expect(c.style.fg).toMatch(/^#[0-9a-f]{6}$/);
    expect(c.style.bg).toMatch(/^#[0-9a-f]{6}$/);
    expect(f.get(1, 1)!.ch).toBe(' ');
  });
  it('ASCII shading, with and without colour', () => {
    const f = new Frame(10, 8);
    drawAscii(f, { x: 0, y: 0, w: 10, h: 8 }, px, false);
    const rows = f.toText().split('\n');
    expect(rows[0]).toMatch(/[@%#]/); // dark header
    expect(rows[3].trim().length).toBeLessThan(5); // white page is mostly blank
    expect(f.get(0, 0)!.style.fg).toBeUndefined();
  });
  it('kitty replaces image id in place, chunked, quiet; delete by id', () => {
    const s = kittyImage(scale(px, 64, 40), 7331, { x: 3, y: 2, w: 8, h: 5 });
    expect(s.startsWith('\x1b7\x1b[3;4H\x1b_Ga=T,f=32,o=z,s=64,v=40,i=7331,p=1,c=8,r=5,q=2,C=1')).toBe(true);
    expect(s.endsWith('\x1b8')).toBe(true);
    expect(kittyDelete(7331)).toBe('\x1b_Ga=d,d=I,i=7331,q=2\x1b\\');
  });
  it('iTerm2 inline image carries the JPEG as is', () => {
    const j = pageJpeg(32, 20);
    const s = itermImage(j, { x: 0, y: 1, w: 10, h: 4 });
    expect(s).toContain(`\x1b]1337;File=inline=1;size=${j.length};width=10;height=4;preserveAspectRatio=0:${j.toString('base64')}\x07`);
  });
  it('sixel: DCS q … ST with a palette and one band per 6 rows', () => {
    const s = sixelImage(scale(px, 20, 12), { x: 0, y: 0, w: 2, h: 1 });
    expect(s).toMatch(/^\x1b7\x1b\[1;1H\x1bPq"1;1;20;12#\d+;2;/);
    expect(s.endsWith('\x1b\\\x1b8')).toBe(true);
    expect(s.split('-').length - 1).toBe(2);
  });
});

describe('coordinates: terminal → page', () => {
  const area = { x: 0, y: 1, w: 100, h: 30 };
  it('fits the page keeping its aspect, centred', () => {
    const r = fit(area, 1280, 800, 8, 16);
    expect(r.h).toBe(30);
    expect(r.w).toBe(96); // 30 rows × 16 px = 480 px tall → 768 px wide → 96 cells
    expect(r.x).toBe(2);
  });
  it('cells map to the centre of the cell; pixels (SGR 1016) map exactly; outside is null', () => {
    const pl = { rect: { x: 10, y: 2, w: 80, h: 25 }, cellW: 10, cellH: 20 };
    const page = { width: 1280, height: 800 };
    expect(toPage({ x: 10, y: 2 }, pl, page)).toEqual({ x: 8, y: 16 });
    expect(toPage({ x: 89, y: 26 }, pl, page)).toEqual({ x: 1272, y: 784 });
    expect(toPage({ x: 9, y: 2 }, pl, page)).toBeNull();
    expect(toPage({ x: 100, y: 40, pixels: true }, pl, page)).toEqual({ x: 0, y: 0 });
    expect(toPage({ x: 500, y: 290, pixels: true }, pl, page)).toEqual({ x: 640, y: 400 });
    expect(toPage({ x: 900, y: 40, pixels: true }, pl, page)).toBeNull();
  });
});

describe('protocol details', () => {
  it('parses server messages defensively', () => {
    expect(parseServerMsg('{"type":"frame","data":"AAA","seq":3,"metadata":{"deviceWidth":1280}}')).toEqual({ type: 'frame', data: 'AAA', seq: 3, metadata: { deviceWidth: 1280 } });
    expect(parseServerMsg('{"type":"notice","message":"Watch only","reason":"watch_only"}')).toEqual({ type: 'notice', message: 'Watch only', reason: 'watch_only' });
    expect(parseServerMsg('{"type":"page","url":"https://x.test/","secure":true}')).toEqual({ type: 'page', url: 'https://x.test/', title: undefined, secure: true });
    expect(parseServerMsg('nope')).toBeNull();
    expect(parseServerMsg('{"type":"frame"}')).toBeNull();
  });
  it('lock marker and URL bar input', () => {
    expect(security('https://bank.test/')).toBe('secure');
    expect(security('http://shop.test/')).toBe('insecure');
    expect(security('http://127.0.0.1:3000/')).toBe('local');
    expect(security('https://x.test/', false)).toBe('insecure');
    expect(normaliseUrl('tesco.com/account')).toBe('https://tesco.com/account');
    expect(normaliseUrl('localhost:3000')).toBe('http://localhost:3000');
    expect(normaliseUrl('cheap kettles')).toBe('https://duckduckgo.com/?q=cheap%20kettles');
    expect(normaliseUrl('  ')).toBeNull();
    expect(wsUrl('http://127.0.0.1:7777', '/api/browser/takeovers/t1/ws?token=a')).toBe('ws://127.0.0.1:7777/api/browser/takeovers/t1/ws?token=a');
    expect(wsUrl('https://bot.example', 'wss://other/ws')).toBe('wss://other/ws');
  });
  it('keys become CDP keyDown/keyUp with text for printable keys and modifier bits', () => {
    expect(keyEvents(printable('a'))).toEqual([
      { type: 'key', event: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 0, text: 'a' },
      { type: 'key', event: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 0 },
    ]);
    expect(keyEvents(key('enter'))[0]).toMatchObject({ key: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
    expect(keyEvents(key('a', { ctrl: true }))[0]).toMatchObject({ key: 'a', modifiers: 2 });
    expect(keyEvents(key('a', { ctrl: true }))[0]).not.toHaveProperty('text');
    expect(keyEvents(key('left', { shift: true }))[0]).toMatchObject({ key: 'ArrowLeft', modifiers: 8 });
    expect(keyEvents(printable('é'))[0]).toMatchObject({ key: 'é', text: 'é' });
  });
  it('the input parser reads terminal reports and mouse modifiers / pixels', () => {
    const p = new InputParser();
    expect(p.feed('\x1b[6;20;10t')).toEqual([{ type: 'report', kind: 'cellsize', w: 10, h: 20 }]);
    expect(p.feed('\x1b[?1016;2$y')).toEqual([{ type: 'report', kind: 'mode', mode: 1016, supported: true }]);
    expect(p.feed('\x1b[?1016;0$y')).toEqual([{ type: 'report', kind: 'mode', mode: 1016, supported: false }]);
    expect(p.feed('\x1b[?62;4;22c')).toEqual([{ type: 'report', kind: 'da1', attrs: [62, 4, 22] }]);
    expect(p.feed('\x1b[<16;5;6M')).toEqual([{ type: 'mouse', action: 'down', button: 0, x: 4, y: 5, mods: 4 }]);
    p.pixelMouse = true;
    expect(p.feed('\x1b[<0;301;41M')).toEqual([{ type: 'mouse', action: 'down', button: 0, x: 300, y: 40, pixels: true }]);
  });
});

// ---- a fake frame stream ------------------------------------------------------------------------------
class FakeWs implements WsLike {
  readyState = 0; sent: string[] = []; closed = false;
  onopen: WsLike['onopen'] = null; onmessage: WsLike['onmessage'] = null; onclose: WsLike['onclose'] = null; onerror: WsLike['onerror'] = null;
  send(d: string) { this.sent.push(d); }
  close() { this.closed = true; this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.({}); }
  frame(seq: number, jpg = pageJpeg(64, 40)) { this.onmessage?.({ data: JSON.stringify({ type: 'frame', seq, data: jpg.toString('base64'), metadata: { deviceWidth: 1280, deviceHeight: 800 } }) }); }
  drop(code = 1006, reason = '') { this.readyState = 3; this.onclose?.({ code, reason }); }
}

describe('screencast session (fake frame stream)', () => {
  const hello = { type: 'hello' as const, mode: 'control' as const, maxWidth: 800, maxHeight: 500, quality: 60, format: 'jpeg' as const };
  it('says hello, hands over only the newest frame when ready, counts dropped ones, acks', () => {
    vi.useFakeTimers();
    const ws = new FakeWs();
    const got: number[] = [];
    const s = new BrowserSession('ws://x/ws', { open() {}, frame: (f) => got.push(f.seq!), page() {}, status() {}, closed() {} }, { ws: () => ws, intervalMs: 100, hello });
    s.start(); ws.open();
    expect(JSON.parse(ws.sent[0])).toEqual(hello);
    for (let i = 1; i <= 5; i++) ws.frame(i); // a burst faster than 10 fps
    vi.advanceTimersByTime(100);
    expect(got).toEqual([5]);
    expect(s.dropped).toBe(4);
    expect(ws.sent.map((x) => JSON.parse(x)).filter((x) => x.type === 'ack')).toEqual([{ type: 'ack', seq: 5 }]);
    ws.frame(6); ws.frame(7);
    vi.advanceTimersByTime(300); // still drawing frame 5: nothing more is delivered
    expect(got).toEqual([5]);
    s.ready();
    vi.advanceTimersByTime(100);
    expect(got).toEqual([5, 7]);
    // binary frames work too
    s.ready();
    ws.onmessage?.({ data: new Uint8Array(pageJpeg(8, 8)).buffer });
    vi.advanceTimersByTime(100);
    expect(got).toEqual([5, 7, undefined]);
    s.close();
    expect(ws.closed).toBe(true);
    vi.useRealTimers();
  });
  it('reports a lost connection', () => {
    const ws = new FakeWs();
    let why = '';
    const s = new BrowserSession('ws://x/ws', { open() {}, frame() {}, page() {}, status() {}, closed: (r) => { why = r; } }, { ws: () => ws, hello });
    s.start(); ws.open(); ws.drop(1006);
    expect(why).toBe('connection lost (1006)');
  });
});

// ---- the viewer in the app ------------------------------------------------------------------------------
const A = agent('Shopping');
const TK = { id: 'tk1', agentId: A.id, reason: 'Log in to Tesco (2FA)', url: 'https://www.tesco.com/account/login', liveUrl: '/takeover/tk1?t=secret', createdAt: 0, status: 'pending' as const };

function viewer(o: { takeover?: boolean; cols?: number; rows?: number } = {}) {
  const m = onlineModel([A], { open: A.id, cols: o.cols ?? 100, rows: o.rows ?? 32 });
  m.features.takeover = true;
  if (o.takeover !== false) m.takeovers = [{ ...TK }];
  else m.browserSessions = { [A.id]: { url: 'https://www.tesco.com/' } };
  const ctx = fakeCtx(() => m);
  openViewer(m, ctx, A.id);
  const b = m.browser!;
  b.state = 'live';
  b.frame = decodeJpeg(pageJpeg(320, 200));
  b.frameSeq = 1;
  b.page = { width: 1280, height: 800 };
  const press = (...ks: ReturnType<typeof key>[]) => { for (const k of ks) update(m, { type: 'key', key: k }, ctx); };
  const sent = () => ctx.browserLog.sent;
  return { m, ctx, press, sent };
}

describe('live viewer', () => {
  it('redraws the first frame on a new connection at the same sequence and size', () => {
    const firstPixel = (red: number) => {
      const { m } = viewer();
      m.browser!.frame = { w: 1, h: 1, data: Uint8Array.from([red, 0, 0, 255]) };
      const { x, y } = viewerGeom(m).image!;
      return view(m).get(x, y)!.style.fg;
    };
    expect(firstPixel(255)).toBe('#ff0000');
    expect(firstPixel(0)).toBe('#000000');
  });

  it('opens the takeover websocket in control mode, keys go to the page', () => {
    const { m, ctx, press, sent } = viewer();
    expect(ctx.browserLog.opened).toEqual([{ agentId: A.id, takeoverId: 'tk1', mode: 'control', url: 'ws://127.0.0.1:7777/api/browser/takeovers/tk1/ws' }]);
    expect(m.browser!.input).toBe('page');
    press(printable('q'), key('enter'));
    expect(sent().map((x) => (x as any).key)).toEqual(['q', 'q', 'Enter', 'Enter']);
    expect(m.browser).not.toBeNull(); // q went to the page, not termBot
  });
  it('^] hands the keys back to termBot; i returns them to the page; q closes', () => {
    const { m, ctx, press, sent } = viewer();
    press(key(']', { ctrl: true }));
    expect(m.browser!.input).toBe('termbot');
    expect(sent()).toEqual([]);
    press(printable('r'), printable('['), printable(']'));
    expect(sent()).toEqual([{ type: 'reload' }, { type: 'back' }, { type: 'forward' }]);
    press(printable('i'));
    expect(m.browser!.input).toBe('page');
    press(key(']', { ctrl: true }), printable('q'));
    expect(m.browser).toBeNull();
    expect(ctx.browserLog.closed).toBe(1);
  });
  it('^l opens a URL bar that navigates', () => {
    const { m, press, sent } = viewer();
    press(key(']', { ctrl: true }), key('l', { ctrl: true }));
    expect(m.browser!.urlBar).not.toBeNull();
    m.browser!.urlBar = { text: '', cursor: 0 };
    for (const ch of 'tesco.com') press(printable(ch));
    press(key('enter'));
    expect(sent()).toEqual([{ type: 'navigate', url: 'https://tesco.com' }]);
    expect(m.browser!.urlBar).toBeNull();
  });
  it('clicks, double clicks, drags and wheel map to page pixels', () => {
    const { m, ctx, sent } = viewer();
    const g = viewerGeom(m);
    const r = g.image!;
    const at = (fx: number, fy: number) => ({ x: r.x + Math.floor(fx * r.w), y: r.y + Math.floor(fy * r.h) });
    const p = at(0.5, 0.5);
    update(m, { type: 'mouse', action: 'down', button: 0, ...p }, ctx);
    update(m, { type: 'mouse', action: 'up', button: 0, ...p }, ctx);
    update(m, { type: 'mouse', action: 'down', button: 0, ...p }, ctx);
    update(m, { type: 'mouse', action: 'drag', button: 0, ...at(0.6, 0.5) }, ctx);
    update(m, { type: 'mouse', action: 'wheeldown', button: 0, ...p }, ctx);
    const ms = sent() as Extract<ClientMsg, { type: 'mouse' }>[];
    expect(ms.map((x) => [x.event, x.clickCount])).toEqual([['mousePressed', 1], ['mouseReleased', 1], ['mousePressed', 2], ['mouseMoved', 0], ['mouseWheel', 0]]);
    expect(ms[0].x).toBeGreaterThan(600); expect(ms[0].x).toBeLessThan(680);
    expect(ms[0].y).toBeGreaterThan(380); expect(ms[0].y).toBeLessThan(420);
    expect(ms[4].deltaY).toBe(100);
    // ctrl+click carries the CDP Ctrl bit
    update(m, { type: 'mouse', action: 'down', button: 2, mods: 4, ...p }, ctx);
    expect(ms.length).toBe(6);
    expect(sent().at(-1)).toMatchObject({ event: 'mousePressed', button: 'right', modifiers: 2 });
  });
  it('bracketed paste is typed into the page', () => {
    const { m, ctx, sent } = viewer();
    update(m, { type: 'paste', text: 'hunter2' }, ctx);
    expect(sent()).toEqual([{ type: 'text', text: 'hunter2' }]);
  });
  it('watch mode is read-only until i takes over', () => {
    const { m, ctx, press, sent } = viewer({ takeover: false });
    expect(ctx.browserLog.opened[0]).toMatchObject({ mode: 'watch', url: `ws://127.0.0.1:7777/api/agents/${A.id}/browser/ws` });
    expect(m.browser!.input).toBe('termbot');
    press(printable('r'), key('l', { ctrl: true }));
    update(m, { type: 'mouse', action: 'down', button: 0, x: 50, y: 15 }, ctx);
    expect(sent()).toEqual([]);
    press(printable('i'));
    expect(sent()).toEqual([{ type: 'control', mode: 'control' }]);
    expect(m.browser!.mode).toBe('control');
    press(printable('x'));
    expect(sent().at(-1)).toMatchObject({ type: 'key', key: 'x' });
  });
  it('d finishes the takeover from the viewer and closes it', async () => {
    const { m, ctx, press } = viewer();
    press(key(']', { ctrl: true }), printable('d'));
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'takeoverDone')?.args).toEqual(['tk1']);
    expect(m.browser).toBeNull();
    expect(m.takeovers).toEqual([]);
  });
  it('draws the status line (lock, URL, mode), the half-block page and the keys', () => {
    const { m, press } = viewer();
    m.toast = null;
    let s = view(m).toText();
    expect(s.split('\n')[0]).toContain('🔒 https://www.tesco.com/account/login');
    expect(s.split('\n')[0]).toContain('YOU HAVE THE PAGE');
    expect(s).toContain('▀');
    expect(s.split('\n').at(-1)).toContain('^] termBot keys');
    press(key(']', { ctrl: true }));
    m.toast = null;
    s = view(m).toText();
    expect(s.split('\n').at(-1)).toMatch(/i page · \^l URL · \[ back · r reload · d done · x cancel/);
    m.browser!.url = 'http://shop.test/'; m.browser!.secure = null;
    expect(view(m).toText().split('\n')[0]).toContain('not secure');
  });
  it('image renderers leave the page cells blank for the terminal picture', () => {
    const { m } = viewer();
    m.browser!.gfx = 'kitty';
    const g = viewerGeom(m);
    const f = view(m);
    expect(f.get(g.image!.x + 3, g.image!.y + 3)!.ch).toBe(' ');
  });
});

describe('viewer host (graphics writes, terminal modes, no logging of content)', () => {
  function host(o: { pixel?: boolean; env?: NodeJS.ProcessEnv } = {}) {
    const m = onlineModel([A], { open: A.id });
    m.features.takeover = true;
    m.takeovers = [{ ...TK }];
    if (o.pixel) { m.termInfo.pixelMouse = true; m.termInfo.cell = { w: 10, h: 20 }; }
    const writes: string[] = [];
    const logs: unknown[] = [];
    let pixel = false;
    const ws = new FakeWs();
    const h = new BrowserHost({
      write: (s, done) => { writes.push(s); done?.(); }, dispatch: (fn) => fn(m), model: () => m, resetOutput: () => writes.push('<reset>'),
      setPixelMouse: (on) => { pixel = on; }, caps: CAPS, env: o.env ?? { TERM: 'xterm-kitty' }, log: { info: (...a) => logs.push(a), warn: (...a) => logs.push(a) }, ws: () => ws, appMouse: false,
    });
    const ctx = fakeCtx(() => m);
    ctx.browser = { open: (v) => h.open(v), send: (x) => h.send(x), close: () => h.close() };
    openViewer(m, ctx, A.id);
    return { m, h, ws, writes, logs, ctx, pixelOn: () => pixel };
  }
  it('returns keys to termBot and drops the URL editor on watch_only', () => {
    const { m, h, ws, ctx } = host();
    try {
      ws.open();
      update(m, { type: 'key', key: key(']', { ctrl: true }) }, ctx);
      update(m, { type: 'key', key: key('l', { ctrl: true }) }, ctx);
      expect(view(m).toText()).toContain('Go to:');
      const sent = [...ws.sent];
      ws.onmessage?.({ data: JSON.stringify({ type: 'notice', reason: 'watch_only', message: 'Read only' }) });
      expect(m.browser).toMatchObject({ mode: 'watch', input: 'termbot', urlBar: null });
      expect(view(m).toText()).toContain('Read-only');
      for (const k of [key('enter'), printable('i'), printable('r')]) update(m, { type: 'key', key: k }, ctx);
      update(m, { type: 'paste', text: 'ignore' }, ctx);
      expect(ws.sent).toEqual(sent);
    } finally { h.close(); }
  });
  it('turns on SGR mouse and SGR-pixel only when the terminal has it, and off again', () => {
    const a = host({ pixel: true });
    expect(a.writes[0]).toBe('\x1b[?1000h\x1b[?1002h\x1b[?1006h\x1b[?1016h');
    expect(a.pixelOn()).toBe(true);
    expect(a.m.browser!.gfx).toBe('kitty');
    update(a.m, { type: 'key', key: printable('q') }, a.ctx); // q goes to the page (control mode)…
    update(a.m, { type: 'key', key: key(']', { ctrl: true }) }, a.ctx);
    update(a.m, { type: 'key', key: printable('q') }, a.ctx); // …until ^]
    expect(a.writes).toContain('\x1b[?1016l\x1b[?1000l\x1b[?1002l\x1b[?1006l');
    expect(a.pixelOn()).toBe(false);
    const b = host();
    expect(b.writes[0]).toBe('\x1b[?1000h\x1b[?1002h\x1b[?1006h');
  });
  it('draws frames with kitty in place (same id), and never logs frames or keys', () => {
    vi.useFakeTimers();
    const a = host();
    a.ws.open();
    a.ws.frame(1);
    vi.advanceTimersByTime(100);
    expect(a.m.browser!.frameSeq).toBe(1);
    expect(a.m.browser!.page).toEqual({ width: 1280, height: 800 });
    a.h.afterRender(false);
    const pics = a.writes.filter((w) => w.includes('\x1b_Ga=T'));
    expect(pics).toHaveLength(1);
    expect(pics[0]).toContain('i=7331,p=1');
    a.h.afterRender(false); // same frame, same place: not redrawn
    expect(a.writes.filter((w) => w.includes('\x1b_Ga=T'))).toHaveLength(1);
    update(a.m, { type: 'key', key: printable('s') }, a.ctx);
    update(a.m, { type: 'paste', text: 'my-password' }, a.ctx);
    expect(JSON.stringify(a.logs)).not.toMatch(/my-password|"s"|base64|\/9j\//);
    expect(a.ws.sent.some((x) => x.includes('my-password'))).toBe(true);
    vi.useRealTimers();
  });
  it('iTerm2 and sixel terminals get their own image format', () => {
    vi.useFakeTimers();
    for (const [env, re] of [[{ TERM_PROGRAM: 'iTerm.app' }, /\x1b\]1337;File=inline=1/], [{ TERM: 'foot' }, /\x1bPq"/]] as const) {
      const a = host({ env });
      a.ws.open(); a.ws.frame(1); vi.advanceTimersByTime(100);
      a.h.afterRender(false);
      expect(a.writes.join('')).toMatch(re);
    }
    vi.useRealTimers();
  });
});

describe('real websocket factory', () => {
  it('sends the owner marker and no Origin (the server refuses sockets that look like a web page)', async () => {
    const { defaultWs } = await import('../../src/browser/session.js');
    const http = await import('node:http');
    const seen = await new Promise<{ xg?: string; origin?: string }>((resolve) => {
      const srv = http.createServer().listen(0, '127.0.0.1', () => {
        srv.on('upgrade', (req, sock) => { resolve({ xg: `${req.headers['x-maestro']}/${req.headers['x-grokbot']}`, origin: req.headers.origin }); sock.destroy(); srv.close(); });
        const ws = defaultWs(`ws://127.0.0.1:${(srv.address() as import('node:net').AddressInfo).port}/x`) as unknown as { onerror: () => void };
        ws.onerror = () => {};
      });
    });
    expect(seen).toEqual({ xg: '1/1', origin: undefined });
  });
});
