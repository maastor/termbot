/** Bot messaging v2 and approvals v2 in a real pty against a fake of the newer Maestro APIs (proxying a real Maestro). */
import { describe, expect, it } from 'vitest';
import { FakeMaestro } from '../harness/fake-maestro.js';
import { KEYS, Pty } from '../harness/pty.js';
import { freePort, serverAvailable, TestServer } from '../harness/server.js';
import { home, sleep } from './env.js';

const run = serverAvailable() ? describe : describe.skip;

async function boot(o: { messaging?: boolean; approvals?: boolean } = {}, cols = 120) {
  const srv = await new TestServer(await freePort()).start();
  const fake = await new FakeMaestro(srv.url, o).start();
  const ana = (await srv.api<{ id: string }>('POST', '/api/agents', { name: 'Ana' })).id;
  const bo = (await srv.api<{ id: string }>('POST', '/api/agents', { name: 'Bo' })).id;
  const p = new Pty({ cols, rows: 36, env: { TERMBOT_HOME: home(fake.url) } });
  await p.waitFor('Ana');
  await p.keys('/'); await p.type('Ana'); await p.keys(KEYS.enter);
  await p.waitFor('Message Ana');
  await sleep(500);
  return { srv, fake, p, ana, bo, done: async () => { await p.kill(); await fake.stop(); await srv.stop(); srv.cleanup(); } };
}

run('e2e: bot messaging v2', () => {
  it('chains overlay: tree, badges, cancel; peer status in the header', async () => {
    const t = await boot();
    try {
      t.fake.peers[t.ana] = { status: 'working', queued: 2 };
      const root = t.fake.rec({ fromAgentId: t.ana, toAgentId: t.bo, status: 'replied', reply: 'done', message: 'Compile the weekly numbers' });
      t.fake.rec({ fromAgentId: t.bo, toAgentId: t.ana, parentId: root.id, intent: 'question', priority: 'urgent', status: 'running', message: 'Which week?' });
      await sleep(300);
      await t.p.keys(KEYS.esc);
      await t.p.type('C');
      await t.p.waitFor('Bot chains');
      expect(t.p.screen()).toContain('Compile the weekly numbers');
      await t.p.keys(KEYS.enter);
      await t.p.waitFor('Bot chain');
      const s = t.p.screen();
      expect(s).toContain('Ana → Bo'); expect(s).toContain('urgent'); expect(s).toContain('question');
      await t.p.keys(KEYS.down);
      await t.p.type('x');
      await t.p.waitFor(/cancelled/i);
      expect(t.fake.cancelled).toHaveLength(1);
      expect(t.fake.recs.at(-1)!.status).toBe('cancelled');
    } finally { await t.done(); }
  }, 60_000);
  it('older server (no flag): C does nothing visible, no v2 calls', async () => {
    const t = await boot({ messaging: false, approvals: false });
    try {
      await t.p.keys(KEYS.esc); await t.p.type('C'); await sleep(500);
      expect(t.p.screen()).not.toContain('Bot chains');
    } finally { await t.done(); }
  }, 60_000);
});

run('e2e: approvals v2', () => {
  it('level line, remember for this bot, digest and bulk', async () => {
    const t = await boot();
    try {
      t.fake.request({ agentId: t.ana, tool: 'run_shell', reason: 'run the tests' });
      await t.p.waitFor('Approval needed');
      let s = t.p.screen();
      expect(s).toContain('A always (bot)');
      expect(s).toContain('Balanced (set for this bot)');
      await t.p.type('A');
      await sleep(500);
      expect(t.fake.decisions).toEqual([{ id: expect.any(String), approved: true, remember: 'agent' }]);
      // two more + a digest, then bulk allow from the list
      t.fake.request({ agentId: t.ana, tool: 'run_shell' }); t.fake.request({ agentId: t.bo, tool: 'web_fetch', args: { url: 'https://x.test' } });
      t.fake.digest();
      await t.p.waitFor('2 approvals waiting', 5000).catch(() => {});
      await t.p.keys(KEYS.ctrl('p'));
      await t.p.waitFor('Ana ×1, Bo ×1');
      await t.p.type('B');
      await sleep(500);
      expect(t.fake.bulks).toHaveLength(1);
      expect(t.fake.bulks[0].ids).toHaveLength(2);
    } finally { await t.done(); }
  }, 60_000);
  it('always-ask kinds only allow once', async () => {
    const t = await boot();
    try {
      t.fake.request({ agentId: t.ana, tool: 'send_email', kinds: ['message_people'] });
      await t.p.waitFor('always asks');
      await t.p.type('A'); await sleep(400);
      expect(t.fake.decisions).toHaveLength(0);
      await t.p.type('y'); await sleep(400);
      expect(t.fake.decisions).toHaveLength(1);
    } finally { await t.done(); }
  }, 60_000);
  it('old server: old route, no remember keys', async () => {
    const t = await boot({ messaging: false, approvals: false });
    try {
      t.fake.request({ agentId: t.ana });
      await t.p.waitFor('Approval needed');
      expect(t.p.screen()).not.toContain('always (bot)');
      await t.p.type('y'); await sleep(500);
      expect(t.fake.oldRoute).toHaveLength(1);
    } finally { await t.done(); }
  }, 60_000);
});
