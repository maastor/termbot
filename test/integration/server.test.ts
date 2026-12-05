/**
 * Contract tests against the real Maestro server (mock provider, temp DATA_DIR, random port).
 * They use the TUI's own Api, EventStream and reducer, so a server change that breaks the client fails here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api, MIN_SERVER, cmpVersion } from '../../src/api/client.js';
import { EventStream } from '../../src/api/events.js';
import type { AppEvent, Hello, Message } from '../../src/api/types.js';
import { fetchRun, threadLlmPath } from '../../src/state/runsettings.js';
import { createModel, loadAll, onEvent, onHealth, openAgent, update, type Ctx } from '../../src/state/update.js';
import type { Model } from '../../src/state/model.js';
import { DEFAULT_CONFIG } from '../../src/config.js';
import { emptyLocal } from '../../src/localstate.js';
import { key } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { isMaestroHealth } from '../../src/discover.js';
import { TestServer, serverAvailable } from '../harness/server.js';
import { CAPS } from '../helpers/fixtures.js';

const run = serverAvailable() ? describe : describe.skip;
const until = async <T>(fn: () => T | undefined | false | null, ms = 10_000): Promise<T> => {
  const t0 = Date.now();
  for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 40)); }
};

run('integration: real server', () => {
  const srv = new TestServer();
  let api: Api;
  beforeAll(async () => { await srv.start(); api = new Api({ baseUrl: srv.url }); });
  afterAll(async () => { await srv.stop(); srv.cleanup(); });

  function collect() {
    const events: AppEvent[] = []; const hellos: { h: Hello; reconnect: boolean }[] = []; let resets = 0;
    const s = new EventStream(srv.url, { hello: (h, reconnect) => hellos.push({ h, reconnect }), event: (e) => events.push(e), reset: () => { resets++; }, status: () => {} }, { maxBackoffMs: 300 });
    s.start();
    return { s, events, hellos, get resets() { return resets; } };
  }

  it('health passes the version handshake', async () => {
    const h = await api.health();
    expect(isMaestroHealth(h)).toBe(true);
    expect(cmpVersion(h.version, MIN_SERVER)).toBeGreaterThanOrEqual(0);
    expect(h.provider).toBe('mock');
  });

  it('creates, lists, renames and deletes bots', async () => {
    const a = await api.createAgent({ name: 'Temp', title: 't', avatar: '🍄', color: '#ff0000' });
    expect((await api.agents()).some((x) => x.id === a.id)).toBe(true);
    await api.updateAgent(a.id, { name: 'Temp2' });
    expect((await api.agents()).find((x) => x.id === a.id)?.name).toBe('Temp2');
    await api.deleteAgent(a.id);
    expect((await api.agents()).some((x) => x.id === a.id)).toBe(false);
  });

  it('streams a reply over SSE: run_state, deltas, final message; pages history', async () => {
    const a = await api.createAgent({ name: 'Streamer' });
    const c = collect();
    await until(() => c.hellos.length);
    await api.send(a.id, 'hello there');
    await until(() => c.events.some((e) => e.type === 'run_state' && (e as any).running === false && (e as any).threadId === `agent:${a.id}`));
    expect(c.events.some((e) => e.type === 'delta')).toBe(true);
    const page = await api.page(a.id, { limit: 50 });
    expect(page.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(page.messages[1].content.length).toBeGreaterThan(0);
    const older = await api.page(a.id, { limit: 1 });
    expect(older.hasMore).toBe(true);
    c.s.close();
  });

  it('second send while busy routes in parallel on parallel-tasks servers (409 on legacy)', async () => {
    const a = await api.createAgent({ name: 'Busy' });
    const h = await api.health();
    const parallel = h.features?.includes('parallel-tasks');
    await api.send(a.id, 'run: sleep 1');
    if (parallel) {
      const res = await api.send(a.id, 'again');
      expect(res.ok).toBe(true);
      expect(res.route).toBeTruthy();
    } else {
      await expect(api.send(a.id, 'again')).rejects.toMatchObject({ status: 409 });
    }
    await api.stop(a.id);
  });

  it('approval flow: request event, approve, tool finishes', async () => {
    const a = await api.createAgent({ name: 'Approver' });
    const c = collect();
    await until(() => c.hellos.length);
    await api.send(a.id, 'run: ls -la /');
    const req = await until(() => c.events.find((e) => e.type === 'approval_request') as any);
    expect((await api.approvals()).some((x) => x.id === req.approval.id)).toBe(true);
    await api.decide(req.approval.id, true);
    await until(() => c.events.some((e) => e.type === 'approval_resolved'));
    await until(() => c.events.some((e) => e.type === 'run_state' && (e as any).running === false && (e as any).threadId === `agent:${a.id}`));
    const tool = (await api.page(a.id)).messages.find((m) => m.role === 'tool');
    expect(tool?.meta?.status).toBe('ok');
    c.s.close();
  });

  it('stop ends a running reply', async () => {
    const a = await api.createAgent({ name: 'Stopper' });
    await api.send(a.id, 'run: sleep 5');
    await new Promise((r) => setTimeout(r, 300));
    expect((await api.stop(a.id)).stopped).toBe(true);
  });

  it('bot-to-bot: ask creates a record, cards on both sides, unread and mark-read', async () => {
    const from = await api.createAgent({ name: 'Asker' });
    const to = await api.createAgent({ name: 'Helper' });
    const c = collect();
    await until(() => c.hellos.length);
    await api.send(from.id, 'ask Helper: what is 2+2');
    const done = await until(() => c.events.find((e) => e.type === 'agent_message.updated' && (e as any).agentMessage.status === 'replied') as any, 15_000);
    const rec = done.agentMessage;
    expect(rec).toMatchObject({ fromAgentId: from.id, toAgentId: to.id, message: 'what is 2+2' });
    const list = await api.agentMessages({ agentId: from.id });
    expect(list?.messages.some((x) => x.id === rec.id)).toBe(true);
    const fromMsgs = (await api.page(from.id, { limit: 50 })).messages;
    expect(fromMsgs.find((m) => m.id === rec.senderMessageId)?.name).toBe('send_to_agent');
    // bot messaging v2: the incoming card lives in the work thread (agentmsg:<chain>:<target>), not the target's main chat
    const v2 = ((await api.health()) as { features?: string[] }).features?.includes('bot-messaging-v2');
    const wt = v2 ? await api.threadMessages(rec.workThreadId) : null;
    const toMsgs = v2 ? (Array.isArray(wt) ? wt : wt!.messages) : (await api.page(to.id, { limit: 50 })).messages;
    expect(toMsgs.some((m) => m.meta?.kind === 'agent_message' && m.meta.fromAgentId === from.id)).toBe(true);
    const unread = await api.agentUnread();
    expect(unread[to.id]).toBeGreaterThan(0);
    await api.markAgentRead(to.id);
    expect((await api.agentUnread())[to.id] ?? 0).toBe(0);
    c.s.close();
  });

  it('ask and wait returns the reply in the same turn', async () => {
    const from = await api.createAgent({ name: 'Waiter' });
    await api.createAgent({ name: 'Answerer' });
    await api.send(from.id, 'ask and wait Answerer: ping');
    const page = await (async () => { for (let i = 0; i < 100; i++) { const p = await api.page(from.id, { limit: 50 }); if (p.messages.some((m) => m.role === 'assistant' && m.content)) return p; await new Promise((r) => setTimeout(r, 100)); } throw new Error('no reply'); })();
    const tool = page.messages.find((m) => m.name === 'send_to_agent');
    expect(tool?.meta?.args?.wait).toBe(true);
  });

  it('run settings: model override and context window via the capability check', async () => {
    const a = await api.createAgent({ name: 'Tuner' });
    const r = await fetchRun(api, a.id);
    expect(r).toMatchObject({ loaded: true, modelSupported: true, contextSupported: true, provider: 'mock' });
    expect(r.window).toBeGreaterThan(0);
    await api.put(`/api/agents/${a.id}/llm`, { provider: 'mock', model: 'mock-2' });
    expect((await fetchRun(api, a.id)).model).toBe('mock-2');
    if (!r.layered) {
      await api.put('/api/context', { model: 'mock-2', contextWindow: 64000 });
      expect((await fetchRun(api, a.id)).window).toBe(64000);
      await api.put('/api/context', { model: 'mock-2', contextWindow: null });
    }
    await api.put(`/api/agents/${a.id}/llm`, {});
  });

  it('layered run settings (chat → agent → global) when the server has /api/llm/capabilities', async (t) => {
    const a = await api.createAgent({ name: 'Layers' });
    const r0 = await fetchRun(api, a.id);
    if (!r0.layered) return t.skip();
    expect(r0).toMatchObject({ provider: 'mock', effortSupported: false, effortNote: 'mock has no effort setting', contextPerBot: true });
    await api.put(`/api/agents/${a.id}/llm`, { contextWindow: 48000 });
    const r1 = await fetchRun(api, a.id);
    expect(r1).toMatchObject({ window: 48000, agentOverride: { contextWindow: 48000 }, sources: { contextWindow: 'agent' } });
    await api.put(threadLlmPath(a.id), { contextWindow: 24000, effort: 'high' });
    const r2 = await fetchRun(api, a.id, 'chat');
    expect(r2).toMatchObject({ window: 24000, chatOverride: { contextWindow: 24000, effort: 'high' }, sources: { contextWindow: 'chat', effort: 'chat' }, requestedEffort: 'high' });
    const cli = await api.get<{ providers: { id: string; kind: string }[] }>('/api/providers');
    expect(cli.providers.filter((p) => p.kind === 'cli').map((p) => p.id).length).toBeGreaterThan(0);
    await api.put(threadLlmPath(a.id), {});
    await api.put(`/api/agents/${a.id}/llm`, {});
  });

  it('reconnect: server restart gives a new boot, the client gets hello again and refetches', async () => {
    const c = collect();
    await until(() => c.hellos.length);
    const boot = c.hellos[0].h.bootId;
    await srv.restart();
    await until(() => c.hellos.length >= 2, 20_000);
    expect(c.hellos[1].reconnect).toBe(true);
    expect(c.hellos[1].h.bootId).not.toBe(boot);
    api = new Api({ baseUrl: srv.url });
    expect((await api.agents()).length).toBeGreaterThan(0);
    c.s.close();
  });

  it('headless app: the reducer loads everything, opens a chat and renders a streamed reply', async () => {
    const a = await api.createAgent({ name: 'Headless' });
    let m: Model = createModel({ cfg: { ...DEFAULT_CONFIG, updateCheck: false }, caps: CAPS, cols: 120, rows: 36, local: emptyLocal(), url: srv.url, firstRun: false });
    const ctx: Ctx = { api, dispatch: (fn) => fn(m), persist() {}, saveConfig() {}, copy() {}, edit: async () => null, page: async () => {}, notify() {}, quit() {}, connect() {}, reconnectNow() {}, readImage: async () => { throw new Error('n/a'); }, log: { info() {}, warn() {}, error() {} } };
    expect(onHealth(m, await api.health(), ctx)).toBe(true);
    m.conn.state = 'online'; m.conn.everOnline = true;
    const es = new EventStream(srv.url, { hello: () => {}, event: (e) => onEvent(m, e, ctx), reset: () => loadAll(m, ctx), status: () => {} });
    es.start();
    loadAll(m, ctx);
    await until(() => m.agents.some((x) => x.id === a.id));
    openAgent(m, a.id, ctx);
    for (const ch of 'tell me a story') update(m, { type: 'key', key: key(ch, {}, ch) }, ctx);
    update(m, { type: 'key', key: key('enter') }, ctx);
    await until(() => !m.running.has(`agent:${a.id}`) && (m.threads[`agent:${a.id}`]?.messages ?? []).some((x: Message) => x.role === 'assistant' && x.content && !x.meta?.streaming), 15_000);
    const screen = view(m).toText();
    expect(screen).toContain('tell me a story');
    expect(screen).toMatch(/Headless\s+\d+:\d+/);
    es.close();
  });
});
