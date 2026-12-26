/** Browser takeover + live view against a fake takeover server (proxying a real Maestro). */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FakeBrowserServer } from '../harness/fake-browser.js';
import { KEYS, Pty } from '../harness/pty.js';
import { freePort, serverAvailable, TestServer } from '../harness/server.js';
import { pageJpeg } from '../helpers/frames.js';
import { home, sleep } from './env.js';

const run = serverAvailable() ? describe : describe.skip;

run('e2e: browser takeover', () => {
  it('card → live half-block view → keys, mouse and paste reach the page → ^] → done', async () => {
    const srv = await new TestServer(await freePort()).start();
    let n = 0;
    const fake = await new FakeBrowserServer(srv.url, () => pageJpeg(320, 200, { x: 40 + (n++ % 200), y: 100 }), { fps: 30 }).start();
    const shop = await srv.api<{ id: string }>('POST', '/api/agents', { name: 'Shopping' });
    const h = home(fake.url);
    const p = new Pty({ cols: 120, rows: 36, env: { TERMBOT_HOME: h } });
    try {
      await p.waitFor('Shopping');
      await p.keys('/'); await p.type('Shopping'); await p.keys(KEYS.enter);
      await p.waitFor('Message Shopping');
      await sleep(500);
      fake.request({ agentId: shop.id, reason: 'Log in to Tesco: it asks for a 2FA code' });
      await p.waitFor('Needs you in the browser');
      let s = p.screen();
      expect(s).toContain('Log in to Tesco: it asks for a 2FA code');
      expect(s).toContain('https://www.tesco.com/account/login');
      expect(s).toContain('waiting for you in the browser');
      expect(p.raw).toContain('\x07'); // the bell, though notifications are off
      // live view
      await p.keys(KEYS.ctrl('p'), KEYS.enter);
      await p.waitFor('v view here');
      await p.keys('v');
      await p.waitFor('YOU HAVE THE PAGE');
      await p.waitFor(/▀{20}/);
      s = p.screen();
      expect(s.split('\n')[0]).toContain('🔒 https://www.tesco.com/account/login');
      expect(s.split('\n').at(-1)).toContain('^] termBot keys');
      expect(fake.received[0]).toMatchObject({ type: 'hello', mode: 'control', format: 'jpeg' });
      // frames are throttled to ~10 fps while the server sends 30: stale ones are dropped, not queued
      const acks0 = fake.received.filter((x) => x.type === 'ack').length, sent0 = fake.sentFrames;
      const deadline = Date.now() + 8_000;
      while (fake.sentFrames - sent0 <= 30 && Date.now() < deadline) await sleep(100);
      const acks = fake.received.filter((x) => x.type === 'ack').length - acks0, sent = fake.sentFrames - sent0;
      expect(sent).toBeGreaterThan(30);
      expect(acks).toBeLessThan(sent * 0.6);
      expect(acks).toBeGreaterThan(3);
      // typing, paste and a click go to the page
      await p.type('ab');
      await p.keys(KEYS.paste('123456'));
      await p.keys(KEYS.click(60, 20));
      await sleep(300);
      const keys = fake.received.filter((x) => x.type === 'key' && x.event === 'keyDown').map((x) => x.key);
      expect(keys).toEqual(['a', 'b']);
      expect(fake.received).toContainEqual({ type: 'text', text: '123456' });
      const click = fake.received.find((x) => x.type === 'mouse' && x.event === 'mousePressed');
      expect(click).toMatchObject({ button: 'left', clickCount: 1 });
      expect(click.x).toBeGreaterThan(400); expect(click.x).toBeLessThan(900);
      // q goes to the page until ^] gives termBot the keys
      await p.keys('q');
      await sleep(200);
      expect(p.screen()).toContain('YOU HAVE THE PAGE');
      await p.keys('\x1d'); // ^]
      await p.waitFor('TERMBOT KEYS');
      await p.keys(KEYS.ctrl('l'));
      await p.waitFor('Go to:');
      await p.keys(KEYS.ctrl('u'));
      await p.type('example.org'); await p.keys(KEYS.enter);
      await p.waitFor('https://example.org');
      expect(fake.received).toContainEqual({ type: 'navigate', url: 'https://example.org' });
      await p.keys('d');
      await p.waitGone('TERMBOT KEYS');
      await p.waitFor('Message Shopping');
      expect(fake.resolved).toEqual([{ id: 'tk-1', status: 'done' }]);
      await p.waitGone('Needs you in the browser');
      // nothing from the page leaked into the log
      const logDir = `${h}`;
      const logs = fs.readdirSync(logDir, { recursive: true }).map(String).filter((f) => f.endsWith('.log'));
      expect(logs).toContain('termbot.log');
      for (const f of logs) expect(fs.readFileSync(`${logDir}/${f}`, 'utf8')).not.toMatch(/123456|\/9j\//);
    } finally {
      await p.kill(); await fake.stop(); await srv.stop(); srv.cleanup(); fs.rmSync(h, { recursive: true, force: true });
    }
  }, 60_000);
});
