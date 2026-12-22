/**
 * Browser takeover + live view against a REAL Maestro that has the takeover API (real Chrome, real screencast
 * websocket, a fake login site). Skipped unless TERMBOT_BROWSER_SERVER_DIR points at such a checkout and Chrome exists:
 *
 *   TERMBOT_BROWSER_SERVER_DIR=/path/to/Maestro npm run test:integration -- test/e2e/browser-real.test.ts
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { describe, expect, it } from 'vitest';
import { KEYS, Pty, ROOT } from '../harness/pty.js';
import { home, sleep } from './env.js';

const dir = process.env.TERMBOT_BROWSER_SERVER_DIR;
const chrome = process.env.CHROME_PATH ?? ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
const run = dir && chrome && fs.existsSync(path.join(dir, 'server/browser/takeover.ts')) ? describe : describe.skip;

class Driver {
  proc: ChildProcess; lines: any[] = []; waiters: { f: (o: any) => boolean; r: (o: any) => void }[] = [];
  constructor() {
    this.proc = spawn('npx', ['tsx', path.join(ROOT, 'test/harness/real-browser-driver.ts')], { cwd: dir, env: { ...process.env, CHROME_PATH: chrome }, stdio: ['pipe', 'pipe', 'inherit'] });
    this.proc.stdin!.on('error', () => {});
    createInterface({ input: this.proc.stdout! }).on('line', (l) => { try { const o = JSON.parse(l); this.lines.push(o); this.waiters = this.waiters.filter((w) => { if (w.f(o)) { w.r(o); return false; } return true; }); } catch { /* log noise */ } });
  }
  next<T = any>(f: (o: any) => boolean, ms = 60_000): Promise<T> {
    const have = this.lines.find(f); if (have) return Promise.resolve(have);
    return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('driver timeout')), ms); this.waiters.push({ f, r: (o) => { clearTimeout(t); res(o); } }); });
  }
  cmd(o: unknown) { if (this.proc.stdin?.writable) this.proc.stdin.write(JSON.stringify(o) + '\n', () => {}); }
  async stop() { this.cmd({ cmd: 'stop' }); await new Promise((r) => { this.proc.once('exit', r); setTimeout(() => { this.proc.kill(); r(0); }, 8000); }); this.proc.stdout?.destroy(); this.proc.stdin?.destroy(); }
}

run('e2e: browser takeover against the real server', () => {
  it('card → single-use link → live view of a real page → typing logs in → ^] → done resumes the bot', async () => {
    const d = new Driver();
    const ready = await d.next((o) => o.ready, 90_000);
    const h = home(ready.url);
    const p = new Pty({ cols: 120, rows: 36, env: { TERMBOT_HOME: h, TERMBOT_GRAPHICS: 'halfblock' } });
    try {
      await p.waitFor(ready.agentName);
      await p.keys('/'); await p.type(ready.agentName); await p.keys(KEYS.enter);
      await p.waitFor(`Message ${ready.agentName}`);
      await sleep(800);
      d.cmd({ cmd: 'takeover', reason: 'Log in to the test site', path: '/login' });
      await p.waitFor('Needs you in the browser', 30_000);
      expect(p.screen()).toContain('Log in to the test site');
      expect(p.raw).toContain('\x07');
      await p.keys(KEYS.ctrl('p'), KEYS.enter);
      await p.waitFor('v view here');
      // c: a fresh single-use link from POST …/link (the live URL itself carries no credential)
      await p.keys('c');
      await p.waitFor('One use, 15 minutes');
      expect(p.screen()).toMatch(/http:\/\/127\.0\.0\.1:\d+\/takeover\/\S+#\S+/);
      await p.keys(KEYS.esc);
      // v: the real screencast, as half blocks
      await p.keys('v');
      await p.waitFor('YOU HAVE THE PAGE', 30_000);
      await p.waitFor(/▀{20}/, 30_000);
      expect(p.screen().split('\n')[0]).toContain('/login');
      // the keyboard drives the real page: Tab to the first field, log in
      await p.type('\t'); await p.type('max'); await p.type('\t'); await p.type('secret'); await p.keys(KEYS.enter);
      await sleep(1500);
      d.cmd({ cmd: 'page' });
      const pg = await d.next((o) => o.page && /Welcome/.test(o.page.title));
      expect(pg.page.title).toBe('Welcome');
      await p.waitFor(/Welcome|\/login/, 5000).catch(() => {});
      // ^] then d: done resumes the bot
      await p.keys('\x1d');
      await p.waitFor('termBot has the keys');
      await p.keys('d');
      const fin = await d.next((o) => o.finished, 20_000);
      expect(fin.finished).toMatch(/The user finished the takeover/);
      await p.waitGone('Needs you in the browser');
      // b: watch the bot's still-open browser, read-only; taking control is refused by the server with a notice
      await p.keys(KEYS.esc); await sleep(300);
      await p.keys(KEYS.esc); await sleep(300);
      await p.keys('b');
      await p.waitFor('Watching (read-only)', 20_000);
      await p.waitFor(/▀{20}/, 20_000);
      await p.keys('i');
      await p.waitFor(/watch|can only be driven/i, 10_000);
    } finally {
      await p.kill(); await d.stop(); fs.rmSync(h, { recursive: true, force: true });
    }
  }, 180_000);
});
