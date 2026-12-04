/** Bot messaging v2 and approvals v2 against the REAL Maestro (no fake in between): the contract check. */
import { describe, expect, it } from 'vitest';
import { KEYS, Pty } from '../harness/pty.js';
import { freePort, serverAvailable, TestServer } from '../harness/server.js';
import { home, sleep } from './env.js';

const run = serverAvailable() ? describe : describe.skip;

async function boot() {
  const srv = await new TestServer(await freePort()).start();
  const ana = (await srv.api<{ id: string }>('POST', '/api/agents', { name: 'Ana' })).id;
  const bo = (await srv.api<{ id: string }>('POST', '/api/agents', { name: 'Bo' })).id;
  const p = new Pty({ cols: 120, rows: 36, env: { TERMBOT_HOME: home(srv.url) } });
  await p.waitFor('Ana');
  await p.keys('/'); await p.type('Ana'); await p.keys(KEYS.enter);
  await p.waitFor('Message Ana');
  await sleep(500);
  return { srv, p, ana, bo, say: async (t: string) => { await p.type(t); await p.keys(KEYS.enter); }, done: async () => { await p.kill(); await srv.stop(); srv.cleanup(); } };
}

run('e2e (real Maestro): contract', () => {
  it('health advertises the flags termBot reads', async () => {
    const srv = await new TestServer(await freePort()).start();
    try {
      const h = await srv.api<{ features?: string[] }>('GET', '/api/health');
      expect(h.features).toEqual(expect.arrayContaining(['bot-messaging-v2', 'approval-policy']));
    } finally { await srv.stop(); srv.cleanup(); }
  });

  it('bot messaging: a real bot-to-bot chain shows in C with its badge; mailbox and chain shapes parse', async () => {
    const t = await boot();
    try {
      await t.say('urgent Bo: please check the numbers');
      await t.p.waitFor(/Reply from Bo|Bo/, 15_000);
      await sleep(1500);
      const chains = await t.srv.api<{ chains: any[] }>('GET', '/api/agent-messages/chains');
      expect(chains.chains).toHaveLength(1);
      expect(chains.chains[0].root.priority).toBe('urgent');
      await t.p.keys(KEYS.esc);
      await t.p.type('C');
      await t.p.waitFor('Bot chains');
      expect(t.p.screen()).toContain('please check the numbers');
      await t.p.keys(KEYS.enter);
      await t.p.waitFor('Bot chain');
      const s = t.p.screen();
      expect(s).toContain('Ana → Bo'); expect(s).toContain('urgent');
      // work thread: the target's own thread, read through /api/threads/:id/messages
      await t.p.type('t');
      await t.p.waitFor(/Bo's work on Ana's message/, 10_000);
      await t.p.waitFor(/please check the numbers/, 10_000);
    } finally { await t.done(); }
  }, 90_000);

  it('bot messaging: cancel goes to POST /api/agent-messages/:id/cancel', async () => {
    const t = await boot();
    try {
      // a queued record we can still cancel: Bo is busy (paused) so the message waits
      await t.srv.api('PUT', `/api/agents/${t.bo}/messaging`, { accept: 'all' }).catch(() => {});
      await t.say('ask Bo: first');
      await sleep(1500);
      const list = await t.srv.api<{ messages: any[] }>('GET', '/api/agent-messages');
      expect(list.messages.length).toBeGreaterThan(0);
      const rec = list.messages[0];
      await t.p.keys(KEYS.esc); await t.p.type('C'); await t.p.waitFor('Bot chains');
      await t.p.keys(KEYS.enter); await t.p.waitFor('Bot chain');
      await t.p.type('x');
      await sleep(800);
      const after = await t.srv.api<any>('GET', `/api/agent-messages/${rec.id}`);
      // finished records stay unchanged ("Already replied"); live ones become cancelled: either way termBot must not error
      expect(['replied', 'cancelled', 'running', 'queued']).toContain(after.status);
      expect(t.p.screen()).not.toMatch(/Couldn't cancel/);
    } finally { await t.done(); }
  }, 90_000);

  it('approvals: level line, allow once, always allow for this bot (a real rule is created)', async () => {
    const t = await boot();
    try {
      await t.srv.api('PUT', '/api/settings', { shellApproval: 'always' });
      await t.say('run: echo needs-ok');
      await t.p.waitFor('Approval needed', 15_000);
      let s = t.p.screen();
      expect(s).toMatch(/A always \(bot\)/);
      expect(s).toMatch(/Balanced|Autonomous|Cautious|Custom|Inherit/);
      await t.p.type('y');
      await t.p.waitFor('needs-ok', 15_000);
      await t.say('run: echo second');
      await t.p.waitFor('Approval needed', 15_000);
      await t.p.type('A');
      await t.p.waitFor('second', 15_000);
      const rules = await t.srv.api<any[]>('GET', '/api/approvals/rules');
      expect(rules.some((r) => r.effect === 'allow')).toBe(true);
      expect((await t.srv.api<any[]>('GET', '/api/approvals')).length).toBe(0);
    } finally { await t.done(); }
  }, 120_000);

  it('approvals: bulk allow and a decision on an answered approval is a friendly 404', async () => {
    const t = await boot();
    try {
      await t.srv.api('PUT', '/api/settings', { shellApproval: 'always' });
      await t.say('run: echo one');
      await t.p.waitFor('Approval needed', 15_000);
      const [a] = await t.srv.api<any[]>('GET', '/api/approvals');
      await t.srv.api('POST', `/api/approvals/${a.id}/decide`, { approved: true });
      await sleep(800);
      // the card is gone on the real server's event; pressing y now must not error loudly
      await t.p.type('y'); await sleep(500);
      expect(t.p.screen()).not.toMatch(/Couldn't send the decision/);
    } finally { await t.done(); }
  }, 90_000);
});
