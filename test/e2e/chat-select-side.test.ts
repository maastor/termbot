/**
 * Real PTY: mouse drag selects chat text, /side opens a side chat in one step, /main returns.
 */
import { describe, expect, it } from 'vitest';
import { KEYS, Pty } from '../harness/pty.js';
import { freePort, serverAvailable, TestServer } from '../harness/server.js';
import { home, sleep } from './env.js';

const run = serverAvailable() ? describe : describe.skip;

function osc52(raw: string) {
  return [...raw.matchAll(/\x1b\]52;c;([A-Za-z0-9+/=]+)\x07/g)].map((m) => Buffer.from(m[1], 'base64').toString('utf8'));
}

run('e2e: chat selection and side chat entry', () => {
  it('80x24 drag copies chat text; wheel and clicks still work; /side then /main', async () => {
    const srv = await new TestServer(await freePort()).start();
    const grok = (await srv.api<{ id: string }>('POST', '/api/agents', { name: 'Selbot', title: 'Helper' })).id;
    const p = new Pty({ cols: 80, rows: 24, env: { TERMBOT_HOME: home(srv.url) } });
    try {
      await p.waitFor('Selbot', 12_000);
      await p.keys('/');
      await p.type('Selbot');
      await p.keys(KEYS.enter);
      await p.waitFor('Message Selbot', 12_000);
      await p.type('COPYME-UNIQUE-TOKEN please keep this line');
      await p.keys(KEYS.enter);
      await p.waitFor('COPYME-UNIQUE-TOKEN', 12_000);
      await p.waitFor('Mock provider', 15_000);
      await p.waitGone(/replying · type anytime|working · \^c/, 12_000);
      await sleep(200);

      const before = p.screen();
      expect(before).toContain('echo hello');
      expect(before).toContain('Main chat +');
      expect(p.term.modes.mouseTrackingMode).toBe('drag');
      const rows = before.split('\n');
      const y = rows.findIndex((r) => r.includes('echo hello'));
      const x0 = rows[y].indexOf('echo hello');
      const x1 = x0 + 'echo hello'.length - 1;
      p.send(KEYS.mouseDown(x0, y));
      await sleep(40);
      for (let x = x0 + 1; x <= x1; x++) {
        p.send(KEYS.mouseDrag(x, y));
        await sleep(15);
      }
      const mid = p.cellAt('echo hello');
      p.send(KEYS.mouseUp(x1, y));
      await sleep(250);
      const copied = osc52(p.raw);
      expect(copied.some((t) => t.includes('echo hello'))).toBe(true);
      expect(p.screen()).toContain('echo hello');
      expect(mid).toBeTruthy();

      p.send(KEYS.wheelUp(x0, y));
      await sleep(150);
      expect(p.screen()).toMatch(/Selbot/);

      await p.keys(KEYS.esc);
      await p.waitFor('Selbot');
      const list = p.screen().split('\n');
      const gy = list.findIndex((r) => /\bSelbot\b/.test(r));
      p.send(KEYS.click(list[gy].indexOf('Selbot'), gy));
      await p.waitFor('Message Selbot');

      await p.type('/side Notes');
      await p.keys(KEYS.enter);
      await p.waitFor('Selbot · Notes', 10_000);
      const chats = await srv.api<{ id: string; title: string }[]>('GET', `/api/agents/${grok}/chats`);
      expect(chats.some((c) => c.title === 'Notes')).toBe(true);
      const main = await srv.api<{ messages: { content: string }[] }>('GET', `/api/agents/${grok}/messages/page?limit=20`);
      expect(JSON.stringify(main)).toContain('COPYME-UNIQUE-TOKEN');

      await p.type('/main');
      await p.keys(KEYS.enter);
      await p.waitFor('Main chat', 10_000);
      expect(p.screen()).toContain('Selbot · Main chat');
    } finally {
      await p.kill();
      await srv.stop();
      srv.cleanup();
    }
  });
});
