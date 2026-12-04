/** Bot-to-bot messages against the real server's mock (`ask <name>: msg`, `ask and wait <name>: msg`). */
import { describe, expect, it } from 'vitest';
import { KEYS } from '../harness/pty.js';
import { serverAvailable } from '../harness/server.js';
import { launch, sleep } from './env.js';

const run = serverAvailable() ? describe : describe.skip;

run('e2e: bot-to-bot', () => {
  it('ask: outgoing card with status and reply, ping on the target, incoming card there', async () => {
    const L = await launch({ agents: [{ name: 'Research', avatar: '🔭' }, { name: 'Shopping', avatar: '🛍️' }] });
    const p = L.pty;
    try {
      await p.waitFor('Shopping');
      await p.keys('/'); await p.type('Research'); await p.keys(KEYS.enter);
      await p.waitFor('Message Research');
      await p.type('ask Shopping: find the cheapest kettle'); await p.keys(KEYS.enter);
      await p.waitFor('Research → Shopping', 15_000);
      await p.waitFor('✓ replied', 15_000);
      await p.waitFor('Reply from Shopping', 15_000);
      const s = p.screen();
      expect(s).toContain('find the cheapest kettle');
      expect(s).not.toContain('[Reply from agent');
      // ping: the Shopping row shows an unread dot
      const pinged = () => { const lines = p.screen().split('\n'); const at = lines.findIndex((l) => /^│ {2}\S.{5} Shopping\s/.test(l)); return at >= 0 && lines[at + 1].slice(0, 46).includes('●'); };
      for (let i = 0; i < 50 && !pinged(); i++) await sleep(100);
      expect(pinged(), p.screen()).toBe(true);
      // collapsible reply on the outgoing card
      await p.keys(KEYS.tab, KEYS.tab);
      for (let i = 0; i < 6 && !p.screen().includes('▾ reply from'); i++) { await p.keys('['); await p.keys(KEYS.enter); await sleep(150); if (!p.screen().includes('▾ reply from')) await p.keys(KEYS.enter); }
      expect(p.screen()).toContain('▾ reply from Shopping');
      await p.keys(KEYS.esc, '/'); await p.type('Shopping'); await p.keys(KEYS.enter);
      await p.waitFor('Message Shopping');
      // bot messaging v2 servers keep the incoming card in the work thread (read it with C → t); older ones show it here
      const v2 = ((await L.api('GET', '/api/health')) as { features?: string[] }).features?.includes('bot-messaging-v2');
      if (v2) {
        await p.keys(KEYS.esc); await p.type('C');
        await p.waitFor('Bot chains');
        await p.keys(KEYS.enter); await p.waitFor('Bot chain');
        await p.waitFor('Research → Shopping');
        await p.type('t');
        await p.waitFor('find the cheapest kettle');
      } else {
        await p.waitFor('Research → Shopping');
        await p.waitFor('find the cheapest kettle');
      }
    } finally { await L.done(); }
  });

  it('ask and wait: the sender gets the answer in the same turn', async () => {
    const L = await launch({ agents: [{ name: 'Planner' }, { name: 'Helper' }] });
    const p = L.pty;
    try {
      await p.waitFor('Helper');
      await p.keys('/'); await p.type('Planner'); await p.keys(KEYS.enter);
      await p.type('ask and wait Helper: ping'); await p.keys(KEYS.enter);
      await p.waitFor('Planner → Helper', 15_000);
      await p.waitFor('✓ replied', 15_000);
      await p.waitGone(/Planner is thinking|working · \^c/, 15_000);
    } finally { await L.done(); }
  });
});
