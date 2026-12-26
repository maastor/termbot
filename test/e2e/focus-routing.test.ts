/**
 * Real PTY E2E: MT-70 focus indicators, key routing, slash commands in nav,
 * and Settings non-colour selection cursor + p/m toast feedback.
 */
import { describe, expect, it } from 'vitest';
import { KEYS, Pty } from '../harness/pty.js';
import { freePort, serverAvailable, TestServer } from '../harness/server.js';
import { home, sleep } from './env.js';

const run = serverAvailable() ? describe : describe.skip;

run('e2e: MT-70 focus trap, key routing, and settings cursor', () => {
  it('verifies non-colour focus state, 1-9 routing, Esc/Enter/i, slash in nav, and Settings > cursor under NO_COLOR + --ascii', async () => {
    const srv = await new TestServer(await freePort()).start();
    await srv.api('POST', '/api/agents', { name: 'Focusbot', title: 'Helper' });
    const p = new Pty({
      cols: 120,
      rows: 30,
      args: ['--ascii'],
      env: { TERMBOT_HOME: home(srv.url), NO_COLOR: '1' },
    });
    try {
      await p.waitFor('Focusbot', 12_000);
      await p.keys('/');
      await p.type('Focusbot');
      await p.keys(KEYS.enter);
      await p.waitFor('Message Focusbot', 12_000);

      // 1. Composer focused: visible non-colour indicators (> Compose + [COMPOSE])
      const composed = p.screen();
      expect(composed).toContain('> Compose');
      expect(composed).toContain('[COMPOSE]');

      // 2. Pressing 1 while focused types "1" into composer
      await p.keys('1');
      await p.waitFor('| 1', 5_000);
      await p.keys(KEYS.backspace);
      await sleep(100);

      // 3. Esc exits composer to nav with visible indicator change
      await p.keys(KEYS.esc);
      await p.waitFor('[NAV]', 5_000);
      const navScreen = p.screen();
      expect(navScreen).toContain('Nav (enter/i to type)');
      expect(navScreen).not.toContain('[COMPOSE]');
      expect(navScreen).not.toContain('> Compose');

      // 4. i refocuses composer from nav, Esc returns to nav
      await p.keys('i');
      await p.waitFor('[COMPOSE]', 5_000);
      await p.keys(KEYS.esc);
      await p.waitFor('[NAV]', 5_000);

      // 5. Slash command typed in nav (/compact + Enter) focuses composer with /compact, never sent to model
      await p.type('/compact');
      await p.keys(KEYS.enter);
      await p.waitFor('Composer focused with /compact', 5_000);
      const afterSlash = p.screen();
      expect(afterSlash).toContain('[COMPOSE]');
      expect(afterSlash).toContain('/compact');
      expect(afterSlash).not.toContain('Mock provider');

      // Clear draft and return to nav
      await p.keys(KEYS.ctrl('c'));
      await sleep(100);
      await p.keys(KEYS.esc);
      await p.waitFor('[NAV]', 5_000);

      // 6. Number key 8 switches to Settings in nav
      await p.keys('8');
      await p.waitFor('Providers', 10_000);
      await p.waitFor('Global providers', 10_000);
      const settingsScreen = p.screen();
      expect(settingsScreen.split('\n').some((l) => l.includes(' > ') && l.includes('Model'))).toBe(true);

      // Move down to Context row: > cursor moves and p gives toast feedback (not silent)
      await p.keys(KEYS.down);
      await sleep(150);
      const settingsDown = p.screen();
      expect(settingsDown.split('\n').some((l) => l.includes(' > ') && l.includes('Context'))).toBe(true);
      await p.keys('p');
      await p.waitFor('Select a provider row', 5_000);

      // 7. Number key 1 returns to Chat in nav, Enter refocuses composer
      await p.keys('1');
      await p.waitFor('Nav (enter/i to type)', 5_000);
      await p.keys(KEYS.enter);
      await p.waitFor('[COMPOSE]', 5_000);
    } finally {
      await p.kill();
      await srv.stop();
    }
  }, 45_000);
});
