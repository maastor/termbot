/**
 * Real PTY E2E: MT-66 multi-open side-chat tabs at 80x24 and 120x36.
 * Verifies opening multiple side chats, switching by click and keyboard,
 * closing a tab without deleting history, reopening with history intact,
 * and clean overflow with many tabs.
 */
import { describe, expect, it } from 'vitest';
import { KEYS, Pty } from '../harness/pty.js';
import { freePort, serverAvailable, TestServer } from '../harness/server.js';
import { home, sleep } from './env.js';

const run = serverAvailable() ? describe : describe.skip;

function findOnRow(screen: string, needle: string, preferRow?: (row: string, idx: number) => boolean): { x: number; y: number } | null {
  const rows = screen.split('\n');
  for (let i = 0; i < rows.length; i++) {
    if (preferRow && !preferRow(rows[i], i)) continue;
    const x = rows[i].indexOf(needle);
    if (x >= 0) return { x, y: i };
  }
  return null;
}

run('e2e: multi-open side-chat tabs (MT-66)', () => {
  for (const dims of [{ cols: 80, rows: 24 }, { cols: 120, rows: 36 }]) {
    it(`opens multiple tabs, switches, closes without deleting history, and overflows cleanly at ${dims.cols}x${dims.rows}`, async () => {
      const srv = await new TestServer(await freePort()).start();
      const botId = (await srv.api<{ id: string }>('POST', '/api/agents', { name: 'Tabbot', title: 'Helper' })).id;
      const p = new Pty({ cols: dims.cols, rows: dims.rows, env: { TERMBOT_HOME: home(srv.url) } });
      try {
        await p.waitFor('Tabbot', 12_000);
        await p.keys('/');
        await p.type('Tabbot');
        await p.keys(KEYS.enter);
        await p.waitFor('Message Tabbot', 12_000);

        // Open first side chat via /side
        await p.type('/side Alpha');
        await p.keys(KEYS.enter);
        await p.waitFor('Tabbot · Alpha', 10_000);

        // Send a message in Alpha so it has real server history
        await p.type('ALPHA-HISTORY-TOKEN');
        await p.keys(KEYS.enter);
        await p.waitFor('ALPHA-HISTORY-TOKEN', 12_000);
        await p.waitFor('Mock provider', 15_000);
        await p.waitGone(/replying · type anytime|working · \^c/, 12_000);
        await sleep(150);

        // Open second side chat via /side
        await p.type('/side Beta');
        await p.keys(KEYS.enter);
        await p.waitFor('Tabbot · Beta', 10_000);
        await sleep(150);

        // Verify Main, Alpha, and Beta tabs are all visible on the chat tab row
        const bothScreen = p.screen();
        const tabRow = bothScreen.split('\n').find((r) => r.includes('Main') && r.includes('Alpha') && r.includes('Beta'));
        expect(tabRow).toBeTruthy();
        expect(tabRow!.indexOf('Main')).toBeLessThan(tabRow!.indexOf('Alpha'));
        expect(tabRow!.indexOf('Alpha')).toBeLessThan(tabRow!.indexOf('Beta'));

        // Switch to Alpha by clicking its tab
        const alphaPos = findOnRow(bothScreen, 'Alpha', (r) => r.includes('Main') && r.includes('Beta'));
        expect(alphaPos).toBeTruthy();
        p.send(KEYS.click(alphaPos!.x + 1, alphaPos!.y));
        await p.waitFor('Tabbot · Alpha', 10_000);
        await p.waitFor('echo hello', 10_000);

        // Switch to Beta via keyboard (alt+})
        await p.keys('\x1b}');
        await p.waitFor('Tabbot · Beta', 10_000);

        // Switch back to Alpha via keyboard (alt+{)
        await p.keys('\x1b{');
        await p.waitFor('Tabbot · Alpha', 10_000);

        // Close Alpha tab via keyboard (alt+w)
        await p.keys('\x1bw');
        await p.waitFor('Tabbot · Main chat', 10_000);
        await sleep(150);

        // Alpha tab is gone while Main and Beta remain
        const afterClose = p.screen();
        const afterRow = afterClose.split('\n').find((r) => r.includes('Main') && r.includes('Beta'));
        expect(afterRow).toBeTruthy();
        expect(afterRow!).not.toContain('Alpha');

        // Verify server chat & message history for Alpha are still intact
        const chats = await srv.api<{ id: string; title: string }[]>('GET', `/api/agents/${botId}/chats`);
        const alphaChat = chats.find((c) => c.title === 'Alpha');
        expect(alphaChat).toBeTruthy();
        const alphaMsgs = await srv.api<{ messages: { content: string }[] }>(
          'GET',
          `/api/agents/${botId}/chats/${alphaChat!.id}/messages/page?limit=20`,
        );
        expect(JSON.stringify(alphaMsgs)).toContain('ALPHA-HISTORY-TOKEN');

        // Reopen Alpha from 2 Side chats tab -> history is shown
        await p.keys(KEYS.tab);
        await p.keys('2');
        await p.waitFor('Side chats', 10_000);
        await p.waitFor('Alpha', 10_000);
        const sideRow = findOnRow(p.screen(), 'Alpha', (r) => !r.includes('Tabbot ·'));
        expect(sideRow).toBeTruthy();
        p.send(KEYS.click(sideRow!.x + 1, sideRow!.y));
        await p.waitFor('Tabbot · Alpha', 10_000);
        await p.waitFor('echo hello', 10_000);

        // Open many side chats via /side to verify clean overflow
        for (let i = 1; i <= 8; i++) {
          await p.type(`/side Extra${i}`);
          await p.keys(KEYS.enter);
          await p.waitFor(`Tabbot · Extra${i}`, 10_000);
        }
        await sleep(150);
        const overflowScreen = p.screen();
        const lines = overflowScreen.split('\n');
        expect(lines.length).toBe(dims.rows);
        for (const line of lines) {
          expect(line.length).toBeLessThanOrEqual(dims.cols);
        }
        const ovRow = lines.find((r) => !r.includes('Tabbot ·') && r.includes('Main') && r.includes('Extra8'));
        expect(ovRow).toBeTruthy();
        expect(ovRow!).toContain('‹');
      } finally {
        await p.kill();
        await srv.stop();
        srv.cleanup();
      }
    });
  }
});
