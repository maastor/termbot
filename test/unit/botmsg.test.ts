import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { AgentMessage } from '../../src/api/types.js';
import { key, printable } from '../../src/term/input.js';
import { loadAll, onEvent, update } from '../../src/state/update.js';
import { advertisesMessaging, buildTree, chainsOverlay, messagingOverride, peerLabel, badges } from '../../src/state/botmsg.js';
import { commands } from '../../src/state/commands.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Ana'), B = agent('Bo'), C = agent('Cy');
let n = 0;
function rec(o: Partial<AgentMessage> = {}): AgentMessage {
  n++;
  return { id: `am${n}`, chainId: 'ch1', hop: 1, path: [A.id], parentId: null, replyTo: null, fromAgentId: A.id, toAgentId: B.id, fromThreadId: `agent:${A.id}`, workThreadId: `agentmsg:ch1:${B.id}`, senderMessageId: null, targetMessageId: null, replyMessageId: null,
    intent: 'request', priority: 'normal', address: null, message: `msg ${n}`, reply: null, error: null, note: null, status: 'running', delivery: 'async', attempts: 1, createdAt: 1000 + n, updatedAt: 1000 + n, finishedAt: null, readAt: null, replyReadAt: null, ...o } as AgentMessage;
}
const CHAIN_ROWS = [rec({ id: 'r1', status: 'replied', reply: 'done' }), rec({ id: 'r2', parentId: 'r1', fromAgentId: B.id, toAgentId: C.id, priority: 'urgent' }), rec({ id: 'r3', parentId: 'r2', fromAgentId: C.id, toAgentId: B.id, intent: 'question', status: 'queued', workThreadId: `agent:${B.id}` })];

function setup(o: { feature?: boolean; responses?: Record<string, unknown> } = {}) {
  const m = onlineModel([A, B, C], { open: A.id, cols: 130, rows: 36 });
  m.focus = 'input';
  m.features.messagingV2 = o.feature !== false;
  const ctx = fakeCtx(() => m, { chains: { chains: [{ chainId: 'ch1', startedAt: 1, updatedAt: 3, messages: 3, active: true, problems: 0, agents: [A.id, B.id, C.id], root: CHAIN_ROWS[0] }] }, chain: { chainId: 'ch1', messages: CHAIN_ROWS }, ...(o.responses ?? {}) });
  const press = (...ids: string[]) => { for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx); };
  return { m, ctx, press, screen: () => view(m).toText() };
}

describe('messaging feature detection', () => {
  it('reads health features, capabilities and the env override', () => {
    expect(advertisesMessaging({ features: ['bot-messaging-v2'] })).toBe(true);
    expect(advertisesMessaging({ capabilities: { botMessaging: true } })).toBe(true);
    expect(advertisesMessaging({ features: ['identity'] })).toBe(false);
    expect(messagingOverride({ TERMBOT_MESSAGING: '1' })).toBe(true);
    expect(messagingOverride({ TERMBOT_MESSAGING: '0' })).toBe(false);
    expect(messagingOverride({})).toBeNull();
  });
  it('turns on from /api/health, loads peers, and shows the palette entry', async () => {
    const s = setup({ feature: false, responses: { agents: [A, B, C], health: { ok: true, version: '1', uptimeSec: 1, schemaVersion: 1, features: ['bot-messaging-v2'] }, mailbox: { status: 'working', messages: [{ status: 'queued' }, { status: 'queued' }] } } });
    loadAll(s.m, s.ctx); await settle(s.ctx);
    expect(s.m.features.messagingV2).toBe(true);
    expect(s.m.peers[B.id]).toEqual({ status: 'working', queued: 2 });
    expect(commands(s.m).some((c) => c.id === 'chains')).toBe(true);
  });
  it('probes the chains endpoint when nothing is advertised, and stays off on an older server', async () => {
    const on = setup({ feature: false });
    loadAll(on.m, on.ctx); await settle(on.ctx);
    expect(on.m.features.messagingV2).toBe(true);
    const off = setup({ feature: false, responses: { capabilities: new ApiError(404, 'http_404', 'x'), chains: new ApiError(404, 'http_404', 'x') } });
    loadAll(off.m, off.ctx); await settle(off.ctx);
    expect(off.m.features.messagingV2).toBe(false);
    expect(commands(off.m).some((c) => c.id === 'chains')).toBe(false);
    off.m.focus = 'bots'; off.press('C');
    expect(chainsOverlay(off.m)).toBeNull();
    expect(off.m.toast?.text).toMatch(/no bot chains/);
    expect(off.screen()).not.toMatch(/working ·/);
  });
  it('turns on when an SSE record carries v2 fields', async () => {
    const s = setup({ feature: false });
    onEvent(s.m, { type: 'agent_message.created', agentMessage: rec() }, s.ctx); await settle(s.ctx);
    expect(s.m.features.messagingV2).toBe(true);
  });
});

describe('chain tree and badges', () => {
  it('nests by parentId and keeps orphans as roots', () => {
    const t = buildTree([...CHAIN_ROWS, rec({ id: 'r4', parentId: 'gone' })]);
    expect(t.map((x) => [x.r.id, x.depth])).toEqual([['r1', 0], ['r2', 1], ['r3', 2], ['r4', 0]]);
  });
  it('badges only non-default intent and priority; peer label hides available', () => {
    expect(badges({ intent: 'request', priority: 'normal' })).toEqual([]);
    expect(badges({ intent: 'question', priority: 'urgent' }, true)).toEqual(['!! urgent', '? question']);
    expect(peerLabel({ status: 'available', queued: 0 })).toBeNull();
    expect(peerLabel({ status: 'working', queued: 2 })).toBe('working · 2 queued');
  });
});

describe('chains overlay', () => {
  it('lists chains, opens the tree, cancels, reads the work thread, answers a question', async () => {
    const s = setup({ responses: { cancelAgentMessage: rec({ id: 'r2', status: 'cancelled' }), threadMessages: { messages: [{ id: 'x', role: 'assistant', content: 'working on it', createdAt: 1 }] } } });
    s.m.focus = 'bots'; s.press('C'); await settle(s.ctx);
    expect(chainsOverlay(s.m)?.chains).toHaveLength(1);
    expect(s.screen()).toContain('Bot chains');
    s.press('enter'); await settle(s.ctx);
    expect(chainsOverlay(s.m)?.chain?.messages).toHaveLength(3);
    const txt = s.screen();
    expect(txt).toContain('Ana → Bo'); expect(txt).toContain('urgent'); expect(txt).toContain('question');
    // cancel the second record
    s.press('down', 'x'); await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'cancelAgentMessage')?.args[0]).toBe('r2');
    // work thread
    s.press('t'); await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'threadMessages')?.args[0]).toBe('agentmsg:ch1:' + B.id);
    expect(s.m.overlays.at(-1)).toMatchObject({ kind: 'detail' });
    expect((s.m.overlays.at(-1) as any).text).toContain('working on it');
    s.press('escape');
    // answer the clarifying question (r3 asked by Cy to Bo)
    s.press('down', 'a');
    expect(s.m.openId).toBe(B.id);
    expect(s.m.input.text).toBe('Answer for Cy: ');
    expect(chainsOverlay(s.m)).toBeNull();
  });
  it('esc in the tree steps back to the list; esc in the list closes', async () => {
    const s = setup();
    s.m.focus = 'bots'; s.press('C'); await settle(s.ctx); s.press('enter'); await settle(s.ctx);
    s.press('escape');
    expect(chainsOverlay(s.m)).not.toBeNull(); expect(chainsOverlay(s.m)!.chain).toBeNull();
    s.press('escape');
    expect(chainsOverlay(s.m)).toBeNull();
  });
  it('does not call cancel on a finished record', async () => {
    const s = setup();
    s.m.focus = 'bots'; s.press('C'); await settle(s.ctx); s.press('enter'); await settle(s.ctx);
    s.press('x');
    expect(s.ctx.calls.some((c) => c.name === 'cancelAgentMessage')).toBe(false);
    expect(s.m.toast?.text).toMatch(/Already replied/);
  });
  it('shows the server error instead of crashing', async () => {
    const s = setup({ responses: { chains: new ApiError(500, 'boom', 'it broke') } });
    s.m.focus = 'bots'; s.press('C'); await settle(s.ctx);
    expect(s.screen()).toContain('it broke');
  });
  it('live SSE updates refresh an open tree', async () => {
    const s = setup();
    s.m.focus = 'bots'; s.press('C'); await settle(s.ctx); s.press('enter'); await settle(s.ctx);
    onEvent(s.m, { type: 'agent_message.updated', agentMessage: { ...CHAIN_ROWS[1], status: 'replied' } }, s.ctx);
    expect(chainsOverlay(s.m)?.chain?.messages[1].status).toBe('replied');
    onEvent(s.m, { type: 'agent_message.created', agentMessage: rec({ id: 'r9', parentId: 'r1' }) }, s.ctx);
    expect(chainsOverlay(s.m)?.chain?.messages).toHaveLength(4);
  });
});

describe('peer status and cards', () => {
  it('shows the open bot\'s peer status in the header', async () => {
    const s = setup();
    s.m.peers[A.id] = { status: 'busy', queued: 0 };
    expect(s.screen()).toContain('busy with you');
  });
  it('Q on a question card opens the asked bot with the answer lead-in', () => {
    const s = setup();
    s.m.focus = 'chat';
    s.m.agentMessages = [rec({ id: 'q1', fromAgentId: B.id, toAgentId: A.id, intent: 'question', status: 'queued' })];
    s.press('Q');
    expect(s.m.input.text).toBe('Answer for Bo: ');
  });
});
