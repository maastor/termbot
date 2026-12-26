/** Bot messaging v2 and approvals v2 against the REAL Maestro (no fake in between): the contract check. */
import { describe, expect, it } from 'vitest';
import { KEYS, Pty } from '../harness/pty.js';
import { freePort, serverAvailable, TestServer } from '../harness/server.js';
import { home, launch, sleep } from './env.js';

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
      await t.p.waitFor('Reply from Bo', 15_000);
      const chains = await t.srv.api<{ chains: any[] }>('GET', '/api/agent-messages/chains');
      expect(chains.chains).toHaveLength(1);
      expect(chains.chains[0].root.priority).toBe('urgent');
      await t.p.keys(KEYS.esc);
      await t.p.type('C');
      await t.p.waitFor('Bot chains');
      await t.p.waitFor(/1 msg ·/, 10_000);
      await t.p.keys(KEYS.enter);
      await t.p.waitFor('Ana → Bo', 10_000);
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
      await t.srv.api('PUT', `/api/agents/${t.bo}/pause`, { paused: true });
      await t.say('ask Bo: first');
      await t.p.waitFor('queued', 15_000);
      const list = await t.srv.api<{ messages: any[] }>('GET', '/api/agent-messages');
      expect(list.messages).toMatchObject([{ fromAgentId: t.ana, toAgentId: t.bo, status: 'queued' }]);
      const rec = list.messages[0];
      await t.p.keys(KEYS.esc); await t.p.type('C'); await t.p.waitFor('1 msg ·');
      await t.p.keys(KEYS.enter); await t.p.waitFor(/Ana → Bo.*queued.*first/);
      await t.p.type('x');
      await t.p.waitFor(/Ana → Bo.*cancelled.*first/);
      const after = await t.srv.api<any>('GET', `/api/agent-messages/${rec.id}`);
      expect(after).toMatchObject({ id: rec.id, status: 'cancelled' });
      expect(t.p.screen()).not.toMatch(/Couldn't cancel/);
    } finally { await t.done(); }
  }, 90_000);

  it('legacy shell approval updates the open bot in both directions without reopening', async () => {
    const t = await launch({ serverEnv: { LLM_PROVIDER: 'mock' } });
    try {
      const [bot] = await t.api<{ id: string }[]>('GET', '/api/agents');
      await t.pty.waitFor('Chief');
      await t.pty.keys(KEYS.enter);
      await t.pty.waitFor('Message Chief');
      await t.pty.waitFor('approvals: Balanced');
      for (const [shellApproval, label] of [['always', 'Ask for everything'], ['risky', 'Balanced']]) {
        await t.api('PUT', '/api/settings', { shellApproval });
        const policy = await t.api<{ effective: { label: string } }>('GET', `/api/approvals/policy?agentId=${bot.id}`);
        expect(policy.effective.label).toContain(label);
        await t.pty.waitFor(`approvals: ${label}`, 4000);
        expect(t.pty.screen()).toContain('Message Chief');
      }
    } finally { await t.done(); }
  });

  it('approvals: level line, allow once, always allow for this bot (a real rule is created)', async () => {
    const t = await boot();
    try {
      await t.srv.api('PUT', '/api/settings', { shellApproval: 'always' });
      const preview = (agentId: string) => t.srv.api('POST', '/api/approvals/preview', {
        agentId, tool: 'shell', args: { command: 'echo second' },
      });
      expect(await preview(t.ana)).toMatchObject({ action: 'ask', source: 'level' });
      await t.say('run: echo needs-ok');
      await t.p.waitFor('Approval needed', 15_000);
      await t.p.keys(KEYS.ctrl('p'), KEYS.enter);
      await t.p.waitFor('A always (bot)');
      await t.p.waitFor(/Approval needed · Main chat.*Ask for everything/);
      await t.p.type('y');
      await t.p.waitGone('Approval needed');
      await t.p.waitFor('Approved.');
      await t.p.waitFor('exit_code: 0', 15_000);
      expect(await t.srv.api('GET', '/api/approvals/rules')).toEqual([]);
      await t.say('run: echo second');
      await t.p.waitFor('Approval needed', 15_000);
      await t.p.keys(KEYS.ctrl('p'), KEYS.enter);
      await t.p.waitFor('A always (bot)');
      await t.p.type('A');
      await t.p.waitFor('Always allow for Ana');
      await t.p.type('i');
      await t.p.waitFor('Full approval request');
      await t.p.waitFor('"command": "echo second"');
      await t.p.keys(KEYS.esc);
      await t.p.waitFor('Always allow for Ana');
      expect(await t.srv.api('GET', '/api/approvals')).toMatchObject([{ agentId: t.ana, args: { command: 'echo second' } }]);
      expect(await t.srv.api('GET', '/api/approvals/rules')).toEqual([]);
      await t.p.type('y');
      await t.p.waitFor(/Allowed for Ana from now on/, 15_000);
      await t.p.waitFor('second', 15_000);
      const rules = await t.srv.api<any[]>('GET', '/api/approvals/rules');
      expect(rules).toMatchObject([{ agentId: t.ana, effect: 'allow' }]);
      expect(await preview(t.ana)).toMatchObject({ action: 'allow', source: 'allow-rule', ruleId: rules[0].id });
      expect(await preview(t.bo)).toMatchObject({ action: 'ask', source: 'level' });
      expect((await t.srv.api<any[]>('GET', '/api/approvals')).length).toBe(0);
    } finally { await t.done(); }
  }, 120_000);

  it('approvals: a request resolved elsewhere returns the next key to the composer', async () => {
    const t = await boot();
    try {
      await t.srv.api('PUT', '/api/settings', { shellApproval: 'always' });
      await t.say('run: echo one');
      await t.p.waitFor('Approval needed', 15_000);
      await t.p.waitFor('^p review · type to compose');
      const [a] = await t.srv.api<any[]>('GET', '/api/approvals');
      await t.p.type('yn');
      await t.p.waitFor('│ yn');
      expect(await t.srv.api('GET', '/api/approvals')).toEqual([a]);
      await t.p.keys(KEYS.backspace, KEYS.backspace);
      await t.p.waitFor('Approval needed');
      await t.p.keys(KEYS.ctrl('p'), KEYS.enter);
      await t.p.waitFor('n deny');
      await t.srv.api('POST', `/api/approvals/${a.id}/decide`, { approved: false });
      await t.p.waitGone('Approval needed');
      await t.p.type('y');
      await t.p.waitFor('│ y');
      expect(t.p.screen()).not.toMatch(/Couldn't send the decision/);
    } finally { await t.done(); }
  }, 90_000);
});

const VALUE = 'ghp_RealSecret_9f8e7d';

run('e2e (real Maestro): secrets, rooms, usage, onboarding', () => {
  it('secret request: masked prompt, the value reaches the server and appears nowhere on the terminal', async () => {
    const t = await boot();
    try {
      await t.say('secret: GITHUB_TOKEN https://api.github.com');
      await t.p.waitFor('needs a secret', 15_000);
      expect(t.p.screen()).toContain('https://api.github.com');
      await t.p.keys(KEYS.alt('s'), KEYS.enter);
      await t.p.waitFor('asks for');
      await t.p.type(VALUE);
      await t.p.waitFor('•••••', 5_000);
      expect(t.p.screen()).not.toContain(VALUE);
      await t.p.keys(KEYS.enter);
      await t.p.waitFor(/Saved GITHUB_TOKEN/, 10_000);
      const saved = await t.srv.api<any[]>('GET', '/api/bot-secrets');
      expect(saved.map((x) => x.name)).toContain('GITHUB_TOKEN');
      expect(JSON.stringify(saved)).not.toContain(VALUE);
      expect(t.p.raw).not.toContain(VALUE);
      expect(t.p.screen()).not.toContain(VALUE);
      expect(await t.srv.api<any[]>('GET', '/api/secret-requests')).toEqual([]);
    } finally { await t.done(); }
  }, 90_000);

  it('secret request: x declines', async () => {
    const t = await boot();
    try {
      await t.say('secret: SLACK_TOKEN https://slack.com');
      await t.p.waitFor('needs a secret', 15_000);
      await t.p.keys(KEYS.alt('s'));
      await t.p.waitFor('x decline');
      await t.p.type('x');
      await t.p.waitFor(/Declined/, 10_000);
      await sleep(500);
      expect(await t.srv.api<any[]>('GET', '/api/secret-requests')).toEqual([]);
      expect(await t.srv.api<any[]>('GET', '/api/bot-secrets')).toEqual([]);
    } finally { await t.done(); }
  }, 90_000);

  it('group chat: list, open, post, a bot answers live', async () => {
    const t = await boot();
    try {
      const room = await t.srv.api<{ id: string }>('POST', '/api/rooms', { name: 'Planning', memberIds: [t.ana, t.bo] });
      await t.p.keys(KEYS.esc);
      await t.p.type('M');
      await t.p.waitFor('Planning', 10_000);
      await t.p.keys(KEYS.enter);
      await t.p.waitFor('Message the group', 10_000);
      await t.p.type('@Ana what is 2+2'); await t.p.keys(KEYS.enter);
      await t.p.waitFor('what is 2+2', 10_000);
      await t.p.waitFor(/Ana\s+\d?\d:\d\d/, 20_000);
      const v = await t.srv.api<{ messages: any[] }>('GET', `/api/rooms/${room.id}/messages`);
      expect(v.messages.some((m) => m.author === 'user' && m.content.includes('what is 2+2'))).toBe(true);
      expect(v.messages.some((m) => m.author === 'bot')).toBe(true);
    } finally { await t.done(); }
  }, 90_000);

  it('usage and pause: P pauses the bot on the server, a refused run explains itself, U shows usage, caps save', async () => {
    const t = await boot();
    try {
      await t.say('hello there'); await t.p.waitFor('mock', 15_000);
      await t.p.keys(KEYS.esc); await t.p.type('P');
      await t.p.waitFor(/paused/, 10_000);
      expect((await t.srv.api<{ bots: string[] }>('GET', '/api/pause')).bots).toContain(t.ana);
      await t.p.type('U');
      await t.p.waitFor(/Today\s+\S+ tokens/, 10_000);
      expect(t.p.screen()).toMatch(/Today\s+\S+ tokens/);
      await t.p.type('c');
      await t.p.waitFor('Caps for');
      await t.p.keys(KEYS.tab, KEYS.tab); await t.p.type('5'); await t.p.keys(KEYS.enter);
      await t.p.waitFor(/Caps saved/, 10_000);
      const u = await t.srv.api<any>('GET', '/api/usage?days=30');
      expect(u.caps.global.dailyUsd).toBe(5);
      await t.p.type('P'); await sleep(600);
      expect((await t.srv.api<{ all: boolean }>('GET', '/api/pause')).all).toBe(true);
    } finally { await t.done(); }
  }, 120_000);

  it('onboarding: a fresh server offers setup; finishing it posts the answers', async () => {
    const srv = await new TestServer(await freePort(), undefined, { MAESTRO_ONBOARDING: 'on' }).start();
    const p = new Pty({ cols: 120, rows: 36, env: { TERMBOT_HOME: home(srv.url) } });
    try {
      await p.waitFor('Welcome to Maestro', 15_000);
      await p.keys(KEYS.enter);
      await p.waitFor('Set up Maestro');
      await p.type('Max'); await p.keys(KEYS.enter);
      await p.waitFor(/All set/, 15_000);
      expect((await srv.api<{ needed: boolean }>('GET', '/api/onboarding')).needed).toBe(false);
    } finally { await p.kill(); await srv.stop(); srv.cleanup(); }
  }, 90_000);
});
