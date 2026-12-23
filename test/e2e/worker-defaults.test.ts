import { describe, expect, it } from 'vitest';
import { KEYS } from '../harness/pty.js';
import { serverAvailable } from '../harness/server.js';
import { launch } from './env.js';

const run = serverAvailable() ? describe : describe.skip;

run('e2e: worker model and effort', () => {
  it('saves a global worker model from the 80x24 settings screen', async () => {
    const L = await launch({ agents: [{ name: 'Workbot' }], pty: { cols: 80, rows: 24 } });
    try {
      await L.pty.waitFor('Workbot', 12_000);
      await L.pty.keys(KEYS.esc, KEYS.esc, '/');
      await L.pty.type('Workbot');
      await L.pty.keys(KEYS.enter);
      await L.pty.waitFor('Message Workbot', 12_000);
      await L.pty.keys(KEYS.ctrl('k'));
      await L.pty.type('Worker model');
      await L.pty.keys(KEYS.enter);
      await L.pty.waitFor('Worker model and effort', 8_000);
      const screen = L.pty.screen();
      expect(screen).toContain('Global model');
      expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);
      await L.pty.keys(KEYS.enter);
      await L.pty.type('mock-worker');
      await L.pty.keys(KEYS.enter);
      await L.pty.waitFor('mock-worker', 8_000);
      const saved = await L.api<{ model: string }>('GET', '/api/worker-defaults');
      expect(saved.model).toBe('mock-worker');
    } finally {
      await L.done();
    }
  });
});
