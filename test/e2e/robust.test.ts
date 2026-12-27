/** Connection lifecycle, terminal modes, sizes, text edge cases, Ctrl-C and crash recovery, in a real pty. */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { KEYS, Pty } from '../harness/pty.js';
import { TestServer, freePort, reserveEphemeralPort, serverAvailable } from '../harness/server.js';
import { home, launch, sleep } from './env.js';

const run = serverAvailable() ? describe : describe.skip;
const restored = (p: Pty) => {
  expect(p.term.buffer.active.type).toBe('normal');
  expect(p.term.modes.mouseTrackingMode).toBe('none');
  expect(p.term.modes.bracketedPasteMode).toBe(false);
};

run('e2e: connection', () => {
  it('server down at startup: can\'t-reach screen with countdown, connects by itself when the server starts', async () => {
    const port = await freePort();
    const h = home(`http://127.0.0.1:${port}`);
    const p = new Pty({ env: { TERMBOT_HOME: h } });
    try {
      const s = await p.waitFor("Can't reach Maestro");
      expect(s).toMatch(/Retrying in \d+s|Retrying…/);
      expect(s).toContain('r retry now');
      const srv = new TestServer(port);
      await srv.start();
      try {
        await p.keys('r');
        await p.waitFor('termBot', 15_000);
        await p.waitFor(/Chief/);
      } finally { await srv.stop(); srv.cleanup(); }
    } finally { await p.kill(); }
  });

  it('first run with no config: discovery finds nothing and shows diagnostics; q quits cleanly', async () => {
    const blocked = await reserveEphemeralPort();
    const h = home();
    const p = new Pty({ env: { TERMBOT_HOME: h, TERMBOT_ROOT: path.join(h, 'no-install'), TERMBOT_DISCOVERY_PORTS: String(blocked.port) } });
    try {
      const s = await p.waitFor(`No server found on 127.0.0.1:${blocked.port}`, 15_000);
      expect(s).toContain('Welcome to termBot');
      expect(s).toContain("Can't reach Maestro");
      expect(s).toContain('Diagnostics: termbot doctor');
      expect(s).toContain('Bundled Maestro: termbot server logs');
      expect(s).toContain('r retry now · s server URL · q quit');
      await p.keys('q');
      // Exit 1 = quit before ever connecting (documented in termbot(1)), so scripts can tell.
      expect(await Promise.race([p.exited, sleep(4000).then(() => -1)])).toBe(1);
      restored(p);
    } finally {
      blocked.close();
      await p.kill();
      fs.rmSync(h, { recursive: true, force: true });
    }
  });

  it('s on the can\'t-reach screen changes the server URL and connects', async () => {
    const srv = new TestServer(await freePort());
    await srv.start();
    const h = home('http://127.0.0.1:1');
    const p = new Pty({ env: { TERMBOT_HOME: h } });
    try {
      await p.waitFor("Can't reach Maestro");
      await p.keys('s');
      await p.waitFor('server URL');
      await p.keys(KEYS.ctrl('u'));
      await p.type(srv.url);
      await p.keys(KEYS.enter);
      await p.waitFor('termBot', 15_000);
      await p.waitFor(/Chief/);
      expect(JSON.parse(fs.readFileSync(path.join(h, 'config.json'), 'utf8')).server).toBe(srv.url);
    } finally { await p.kill(); await srv.stop(); srv.cleanup(); }
  });

  it('reconnect after a server kill and restart: offline label, then live again and streaming works', async () => {
    const L = await launch({ agents: [{ name: 'Shopping' }] });
    const p = L.pty;
    try {
      await p.waitFor('Shopping');
      await p.keys('/'); await p.type('Shopping'); await p.keys(KEYS.enter);
      await p.waitFor('connected');
      await L.srv.stop();
      await p.waitFor(/reconnecting|offline|retrying/i, 15_000);
      await p.type('typed while offline');
      await p.waitFor('typed while offline');
      await L.srv.start();
      await p.waitFor('connected', 20_000);
      await p.keys(KEYS.enter);
      await p.waitFor(/Shopping\s+\d+:\d+/, 15_000);
    } finally { await L.done(); }
  });
});

run('e2e: terminal', () => {
  it('resize down to the minimum and below, then back', async () => {
    const L = await launch({ agents: [{ name: 'Shopping' }] });
    const p = L.pty;
    try {
      await p.waitFor('Shopping');
      p.resize(90, 24); await p.waitFor('Shopping');
      expect(p.screen()).not.toContain('PERSONAL');
      p.resize(50, 14); await sleep(400);
      const s = p.screen();
      expect(s.split('\n').every((l) => l.length <= 50)).toBe(true);
      expect(s).not.toMatch(/too small/i);
      p.resize(40, 10); await p.waitFor(/too small/i);
      p.resize(140, 40); await p.waitFor('termBot');
      await p.waitGone(/too small/i);
    } finally { await L.done(); }
  });

  it('NO_COLOR: no colour escapes at all, still readable', async () => {
    const L = await launch({ agents: [{ name: 'Shopping' }], pty: { env: { NO_COLOR: '1' } } });
    try {
      await L.pty.waitFor('Shopping');
      await sleep(300);
      expect(L.pty.raw).not.toMatch(/\x1b\[[0-9;]*(38|48);[25];/);
      expect(L.pty.raw).not.toMatch(/\x1b\[3[0-7]m/);
      expect(L.pty.screen()).toContain('termBot');
    } finally { await L.done(); }
  });

  it('256 colours: palette escapes only, no truecolor', async () => {
    const L = await launch({ agents: [{ name: 'Shopping' }], pty: { env: { COLORTERM: undefined, TERM: 'xterm-256color' } } });
    try {
      await L.pty.waitFor('Shopping');
      await sleep(300);
      expect(L.pty.raw).toMatch(/\x1b\[[0-9;]*38;5;\d+/);
      expect(L.pty.raw).not.toMatch(/38;2;\d+;\d+;\d+/);
    } finally { await L.done(); }
  });

  it('--ascii: no box drawing or block glyphs', async () => {
    const L = await launch({ agents: [{ name: 'Shopping' }], pty: { args: ['--ascii'] } });
    try {
      await L.pty.waitFor('Shopping');
      await sleep(300);
      expect(L.pty.screen()).not.toMatch(/[╭│▀▄█]/);
    } finally { await L.done(); }
  });

  it('long lines, emoji, CJK and ZWJ keep the frame aligned', async () => {
    const L = await launch({ agents: [{ name: 'Emoji 🍄 Bot' }] });
    const p = L.pty;
    try {
      await p.waitFor('Emoji');
      await p.keys('/'); await p.type('Emoji'); await p.keys(KEYS.enter);
      const msg = `${'👩‍💻 你好世界 🇺🇦 '.repeat(8)}${'x'.repeat(300)}`;
      await p.keys(KEYS.paste(msg)); await p.keys(KEYS.enter);
      await p.waitFor(/Emoji 🍄 Bot\s+\d+:\d+/, 15_000);
      await sleep(400);
      const b = p.term.buffer.active;
      for (let y = 0; y < p.rows; y++) {
        const line = b.getLine(y)!;
        const last = line.getCell(p.cols - 1)!.getChars();
        if (y > 0 && y < p.rows - 1) expect(last, `row ${y}`).toBe('│');
      }
    } finally { await L.done(); }
  });

  it('Ctrl-C: clears input, then arms quit, quits on the second press and restores the terminal', async () => {
    const L = await launch({ agents: [{ name: 'Shopping' }] });
    const p = L.pty;
    try {
      await p.waitFor('Shopping');
      await p.keys('/'); await p.type('Shopping'); await p.keys(KEYS.enter);
      await p.type('draft');
      await p.keys(KEYS.ctrl('c'));
      await p.waitGone('│ draft');
      await sleep(1700); // the arm from clearing expires
      await p.keys(KEYS.ctrl('c'));
      await p.waitFor(/again to quit/);
      await p.keys(KEYS.ctrl('c'));
      expect(await Promise.race([p.exited, sleep(4000).then(() => -1)])).toBe(0);
      restored(p);
    } finally { await L.done(); }
  });

  it('a crash restores the terminal, prints where the log is and exits 70', async () => {
    const L = await launch({ agents: [{ name: 'Shopping' }], pty: { env: { TERMBOT_CRASH_TEST: '1' } } });
    const p = L.pty;
    try {
      const code = await Promise.race([p.exited, sleep(8000).then(() => -1)]);
      expect(code).toBe(70);
      restored(p);
      expect(p.screen()).toMatch(/termbot crashed/);
      expect(p.screen()).toMatch(/termbot\.log/);
      const log = fs.readFileSync(path.join(L.home, 'termbot.log'), 'utf8');
      expect(log).toMatch(/crash test/);
    } finally { await L.done(); }
  });

  it('SIGTERM restores the terminal', async () => {
    const L = await launch({ agents: [{ name: 'Shopping' }] });
    const p = L.pty;
    try {
      await p.waitFor('Shopping');
      p.signal('TERM');
      await Promise.race([p.exited, sleep(4000)]);
      restored(p);
    } finally { await L.done(); }
  });
});
