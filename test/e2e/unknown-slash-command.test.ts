/**
 * Real PTY E2E: MT-75 unknown slash command shows error toast, clears composer,
 * never sends to model, and lets the user immediately type a normal message.
 */
import { describe, expect, it } from 'vitest';
import { KEYS, Pty } from '../harness/pty.js';
import { freePort, serverAvailable, TestServer } from '../harness/server.js';
import { home, sleep } from './env.js';

const run = serverAvailable() ? describe : describe.skip;

run('e2e: MT-75 unknown slash command clears composer', () => {
  it('shows error toast, clears composer, never sends, and allows immediate follow-up message', async () => {
    const srv = await new TestServer(await freePort()).start();
    const created = await srv.api('POST', '/api/agents', { name: 'Slashbot', title: 'Helper' });
    const p = new Pty({
      cols: 120,
      rows: 30,
      args: ['--ascii'],
      env: { TERMBOT_HOME: home(srv.url), NO_COLOR: '1' },
    });
    try {
      await p.waitFor('Slashbot', 12_000);
      await p.keys('/');
      await p.type('Slashbot');
      await p.keys(KEYS.enter);
      await p.waitFor('Message Slashbot', 12_000);

      // Submit unknown single-token slash command
      await p.type('/zzzunknown');
      await p.waitFor('/zzzunknown', 5_000);
      await p.keys(KEYS.enter);
      await p.waitFor('Unknown command: /zzzunknown. Type /help for commands.', 5_000);
      await sleep(150);

      // Composer must be cleared (placeholder restored, /zzzunknown not left in input line)
      const afterError = p.screen();
      expect(afterError).toContain('Message Slashbot');
      const inputLines = afterError.split('\n').filter((l) => l.includes('Message Slashbot') || /^\s*[|│]\s*\/zzzunknown/.test(l));
      expect(inputLines.some((l) => l.includes('/zzzunknown'))).toBe(false);

      // Nothing was sent to the model
      const history = await srv.api('GET', `/api/agents/${created.id}/messages`);
      expect(history.messages ?? history).toEqual([]);

      // Immediately typing a normal message sends cleanly without stale prefix
      await p.type('hello world');
      await p.keys(KEYS.enter);
      await p.waitFor('hello world', 8_000);
      await sleep(200);
      const afterSend = await srv.api('GET', `/api/agents/${created.id}/messages`);
      const msgs: Array<{ role?: string; content?: string }> = Array.isArray(afterSend) ? afterSend : (afterSend.messages ?? []);
      expect(msgs.some((msg) => msg.role === 'user' && msg.content === 'hello world')).toBe(true);
      expect(msgs.some((msg) => (msg.content ?? '').includes('/zzzunknown'))).toBe(false);
    } finally {
      await p.kill();
      await srv.stop();
    }
  }, 45_000);
});
