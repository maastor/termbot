import { describe, expect, it } from 'vitest';
import { KEYS } from '../harness/pty.js';
import { serverAvailable } from '../harness/server.js';
import { launch } from './env.js';

const run = serverAvailable() ? describe : describe.skip;

run('e2e: proactive check-ins', () => {
  it('opens the check-in screen at 80x24, turns check-ins on, and keeps the chat', async () => {
    const L = await launch({ agents: [{ name: 'Checkbot' }], pty: { cols: 80, rows: 24 } });
    try {
      await L.pty.waitFor('Checkbot', 12_000);
      await L.pty.keys(KEYS.esc, KEYS.esc, '/');
      await L.pty.type('Checkbot');
      await L.pty.keys(KEYS.enter);
      await L.pty.waitFor('Message Checkbot', 12_000);
      await L.pty.keys(KEYS.ctrl('k'));
      await L.pty.type('Proactive check-ins');
      await L.pty.keys(KEYS.enter);
      await L.pty.waitFor('Proactive check-ins', 8_000);
      const screen = L.pty.screen();
      expect(screen).toContain('Check-ins are off');
      expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);
      await L.pty.keys(' ');
      await L.pty.waitFor('Check-ins are on', 8_000);
      const saved = await L.api<{ enabled: boolean }>('GET', '/api/checkins');
      expect(saved.enabled).toBe(true);
      await L.pty.keys(KEYS.esc);
      await L.pty.waitFor('Message Checkbot', 5_000);
    } finally {
      await L.done();
    }
  });
});
