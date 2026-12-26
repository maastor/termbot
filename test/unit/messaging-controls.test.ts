import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import type { AgentConnection, MessagingPolicy, PeerGroups } from '../../src/api/types.js';
import { commands } from '../../src/state/commands.js';
import { ed } from '../../src/state/editor.js';
import { act, update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const ada = agent('Ada'), bob = agent('Bob'), cy = agent('Cy');
const policy: MessagingPolicy = { accept: 'chosen', allowFrom: [cy.id], read: 'none', readFrom: [] };
const request: AgentConnection = { id: 'req', fromAgentId: ada.id, toAgentId: bob.id, status: 'pending', createdAt: 1, decidedAt: null };

function setup(responses: Record<string, unknown> = {}) {
  const m = onlineModel([ada, bob, cy], { open: ada.id, cols: 80, rows: 24 });
  m.features.messagingV2 = true;
  const ctx = fakeCtx(() => m, {
    peerGroups: { team: [bob.id] }, putPeerGroups: (groups: PeerGroups) => groups,
    messagingPolicy: policy, putMessagingPolicy: (_: string, patch: Partial<MessagingPolicy>) => ({ ...policy, ...patch }),
    agentConnections: { connections: [request] }, decideConnection: (_: string, allow: boolean) => ({ ...request, status: allow ? 'approved' : 'declined' }),
    ...responses,
  });
  const press = (...keys: string[]) => {
    for (const id of keys) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx);
  };
  const open = async (label: string) => { press('ctrl+k', ...label, 'enter'); await settle(ctx); };
  return { m, ctx, open, press, screen: () => view(m).toText(), calls: (name: string) => ctx.calls.filter(c => c.name === name).map(c => c.args), flush: () => settle(ctx) };
}

describe('peer groups at 80x24', () => {
  it('only drafts a group request on explicit Enter, does not replace a draft or edit built-ins', async () => {
    const s = setup();
    await s.open('Peer groups');
    for (const text of ['@all', '@idle', '@team', 'enter draft', 'n new', 'e edit', 'x delete']) expect(s.screen()).toContain(text);
    s.press('e', 'x');
    expect(s.m.overlays).toHaveLength(1);
    expect(s.m.input.text).toBe('');
    s.press('down', 'enter');
    expect(s.m.input.text).toBe('ask @idle: ');
    expect(s.calls('send')).toEqual([]);
    expect(s.calls('putPeerGroups')).toEqual([]);
    s.press(...'Plan', 'enter');
    expect(s.calls('send')).toEqual([[ada.id, 'ask @idle: Plan', []]]);
    s.m.input = ed('private');
    await s.open('Peer groups');
    s.press('enter');
    expect(s.m.input.text).toBe('private');
    expect(s.calls('send')).toHaveLength(1);
  });

  it('makes a named group with explicit members, preserves other groups and rejects reserved names', async () => {
    const s = setup();
    await s.open('Peer groups');
    s.press('n', ...'@ALL', 'enter');
    expect(s.screen()).toContain('reserved');
    s.press('ctrl+u', ...'@Docs', 'enter');
    expect(s.screen()).toContain('space toggle');
    expect(s.screen()).toContain('enter review');
    s.press('down', 'space', 'down', 'space', 'enter', 'enter');
    expect(s.screen()).toContain('@docs');
    expect(s.screen()).toContain(bob.id);
    expect(s.calls('putPeerGroups')).toEqual([]);
    s.press('y');
    await s.flush();
    expect(s.calls('putPeerGroups')).toEqual([[{ team: [bob.id], docs: [bob.id, cy.id] }]]);
    expect(s.calls('send')).toEqual([]);
  });

  it('reviews edits and deletion, and never overwrites a concurrent change to the selected group', async () => {
    let groups: PeerGroups = { team: [bob.id], keep: [cy.id] };
    const s = setup({ peerGroups: () => groups, putPeerGroups: (next: PeerGroups) => groups = next });
    await s.open('Peer groups');
    s.press('down', 'down', 'e', 'end', 'space', 'enter', 'y');
    await s.flush();
    expect(groups).toEqual({ team: [bob.id, cy.id], keep: [cy.id] });
    s.press('x', 'n');
    expect(s.calls('putPeerGroups')).toHaveLength(1);
    s.press('x');
    groups = { ...groups, team: [ada.id] };
    s.press('y');
    await s.flush();
    expect(s.calls('putPeerGroups')).toHaveLength(1);
    expect(s.m.toast?.text).toMatch(/changed/);
    s.press('x', 'y');
    await s.flush();
    expect(groups).toEqual({ keep: [cy.id] });
  });

  it('does not draft to a bot that shadows a group name or a different open chat', async () => {
    const s = setup();
    s.m.agents.push(agent('Team'));
    await s.open('Peer groups');
    s.press('end', 'enter');
    expect(s.m.input.text).toBe('');
    expect(s.m.toast?.text).toContain('name');
    s.m.overlays = [];
    s.m.focus = 'bots'; s.m.botCursor = bob.id;
    await s.open('Peer groups');
    s.press('enter');
    expect(s.m.input.text).toBe('');
    expect(s.m.openId).toBe(ada.id);
  });
});

describe('bot messaging settings and connection requests', () => {
  it('edits just the selected bot’s senders without granting transcript access', async () => {
    const s = setup();
    s.m.focus = 'bots'; s.m.botCursor = bob.id;
    await s.open('Bot messaging settings');
    for (const text of ['Bob', 'Accept messages', 'Read chat', 'enter edit']) expect(s.screen()).toContain(text);
    expect(s.calls('messagingPolicy')).toEqual([[bob.id]]);
    expect(s.m.openId).toBe(ada.id);
    s.press('enter', 'enter', 'space', 'down', 'space', 'enter');
    expect(s.screen()).toContain('Bob');
    expect(s.screen()).toContain(ada.id);
    expect(s.calls('putMessagingPolicy')).toEqual([]);
    s.press('y');
    await s.flush();
    expect(s.calls('putMessagingPolicy')).toEqual([[bob.id, { accept: 'chosen', allowFrom: [ada.id] }]]);
    expect(s.calls('send')).toEqual([]);
  });

  it('transcript access requires explicit confirmation and keeps message acceptance intact', async () => {
    const s = setup();
    await s.open('Bot messaging settings');
    s.press('down', 'enter', 'end', 'enter', 'enter');
    expect(s.screen()).toContain('Read chat');
    expect(s.screen()).toContain('all');
    expect(s.calls('putMessagingPolicy')).toEqual([]);
    s.press('y');
    await s.flush();
    expect(s.calls('putMessagingPolicy')).toEqual([[ada.id, { accept: 'chosen', read: 'all', readFrom: [] }]]);
  });

  it('blocks changed settings and unconfirmed saves', async () => {
    let current = policy;
    const s = setup({ messagingPolicy: () => current, putMessagingPolicy: {} });
    await s.open('Bot messaging settings');
    s.press('enter', 'home', 'enter');
    current = { ...policy, read: 'all' };
    s.press('y');
    await s.flush();
    expect(s.calls('putMessagingPolicy')).toEqual([]);
    expect(s.m.toast?.text).toMatch(/changed/);
    s.press('enter', 'home', 'enter', 'y');
    await s.flush();
    expect(s.calls('putMessagingPolicy')).toHaveLength(1);
    expect(s.m.toast?.text).toMatch(/not confirm/);
  });

  it.each([true, false])('confirms only the selected pending connection (allow=%s)', async allow => {
    const s = setup({ agentConnections: { connections: [request, { ...request, id: 'done', status: 'declined' }] } });
    await s.open('Bot connections');
    for (const text of ['Ada', 'Bob', 'pending', 'declined', 'y allow', 'n decline']) expect(s.screen()).toContain(text);
    s.press('down', 'y');
    expect(s.m.overlays).toHaveLength(1);
    s.press('up', allow ? 'y' : 'n', 'enter');
    expect(s.screen()).toContain(bob.id);
    expect(s.screen()).toContain(ada.id);
    expect(s.calls('decideConnection')).toEqual([]);
    s.press('y', 'y');
    await s.flush();
    expect(s.calls('decideConnection')).toEqual([['req', allow]]);
    expect(s.calls('putMessagingPolicy')).toEqual([]);
  });

  it('blocks stale decisions, hidden grants and dismissal during a pending recheck', async () => {
    let status = 'pending';
    const s = setup({ agentConnections: () => ({ connections: [{ ...request, status }] }), messagingPolicy: { ...policy, accept: 'none' } });
    await s.open('Bot connections');
    s.press('y', 'y');
    await s.flush();
    expect(s.calls('decideConnection')).toEqual([]);
    expect(s.m.toast?.text).toMatch(/other bots/);
    s.press('n');
    status = 'approved';
    s.press('y');
    await s.flush();
    expect(s.calls('decideConnection')).toEqual([]);
    expect(s.m.toast?.text).toMatch(/changed/);
    const t = setup();
    await t.open('Bot connections');
    t.press('n', 'y', 'escape');
    await t.flush();
    expect(t.calls('decideConnection')).toEqual([]);
  });

  it('hides unsupported commands and fails closed if individual routes are missing or incomplete', async () => {
    const s = setup();
    s.m.features.messagingV2 = false;
    for (const id of ['peer-groups', 'bot-connections', 'bot-messaging', 'messaging-limits']) {
      expect(commands(s.m).some(c => c.id === id)).toBe(false);
      act(s.m, id, s.ctx);
    }
    expect(s.ctx.calls).toEqual([]);
    const old = setup({ peerGroups: new ApiError(404, 'missing', 'missing'), messagingPolicy: { accept: 'all', allowFrom: [] } });
    await old.open('Peer groups');
    old.press('n', 'enter');
    expect(old.screen()).toContain('Update Maestro');
    old.press('escape');
    await old.open('Bot messaging settings');
    old.press('enter');
    expect(old.screen()).toContain('Update Maestro');
    expect(old.calls('putMessagingPolicy')).toEqual([]);
    expect(old.calls('putPeerGroups')).toEqual([]);
  });
});

describe('global messaging limits', () => {
  const limits = { maxHops: 4, ratePerMin: 10, waitSeconds: 120, ttlHours: 24, queueCap: 20, chainBudget: 25, autoApproveAgentRuns: true, future: 'keep' };

  it('shows the server without needing a selected bot and writes only the reviewed limit', async () => {
    let actual = limits;
    const s = setup({ messagingLimits: () => actual, putMessagingLimit: (key: string, value: number) => actual = { ...actual, [key]: value } });
    s.m.openId = s.m.botCursor = null;
    s.m.agents = [];
    await s.open('Global messaging limits');
    for (const text of [s.m.conn.url, 'All bots', 'Max hops', 'per minute', 'Wait for reply', 'Mail expires', 'Mailbox size', 'per conversation']) {
      expect(s.screen()).toContain(text);
    }
    s.press('end', 'up', 'enter');
    for (const v of ['1', '501', '2.5', '2e1', '']) {
      s.press('ctrl+u', ...v, 'enter');
      expect(s.screen()).toContain('2 to 500');
    }
    s.press('ctrl+u', ...'500', 'enter', 'enter');
    expect(s.screen()).toContain('25 → 500');
    expect(s.screen()).toContain(s.m.conn.url);
    s.press('n');
    expect(s.calls('putMessagingLimit')).toEqual([]);
    actual = { ...limits, ratePerMin: 42 };
    s.press('enter', 'y', 'y');
    await s.flush();
    expect(s.calls('putMessagingLimit')).toEqual([['chainBudget', 500]]);
    expect(s.screen()).toMatch(/Messages per conversation\s+500/);
    expect(s.screen()).toMatch(/Messages per bot per minute\s+42/);
    expect(s.calls('putMessagingPolicy')).toEqual([]);
    expect(s.calls('send')).toEqual([]);
  });

  it('rejects changes to the reviewed value or owner and refreshes after a failed write', async () => {
    let actual = limits;
    const s = setup({ messagingLimits: () => actual, putMessagingLimit: {} });
    await s.open('Global messaging limits');
    const edit = () => s.press('enter', 'ctrl+u', '3', 'enter', 'y');
    actual = { ...limits, maxHops: 5 };
    edit();
    await s.flush();
    expect(s.screen()).toContain('Limit changed');
    expect(s.screen()).toMatch(/Max hops per chain\s+5/);
    expect(s.calls('putMessagingLimit')).toEqual([]);
    edit();
    await s.flush();
    expect(s.screen()).toContain('not confirm');
    expect(s.screen()).toMatch(/Max hops per chain\s+5/);
    edit();
    s.m.conn.url = 'http://127.0.0.1:8888';
    await s.flush();
    expect(s.calls('putMessagingLimit')).toEqual([['maxHops', 3]]);
  });

  it('toggles autoApproveAgentRuns via enter and space with review, cancel, and stale-write checks', async () => {
    let actual = { ...limits };
    const s = setup({
      messagingLimits: () => actual,
      putMessagingLimit: (key: string, value: number | boolean) => actual = { ...actual, [key]: value },
    });
    await s.open('Global messaging limits');
    expect(s.screen()).toContain('Auto-approve agent-triggered runs');
    expect(s.screen()).toContain('on (Autonomous allowed)');

    s.press('end', 'enter');
    expect(s.screen()).toContain('Cap agent-triggered runs at Balanced?');
    expect(s.screen()).toContain('on → off');
    s.press('n');
    expect(s.calls('putMessagingLimit')).toEqual([]);

    s.press('space');
    expect(s.screen()).toContain('Cap agent-triggered runs at Balanced?');
    s.press('y');
    await s.flush();
    expect(s.calls('putMessagingLimit')).toEqual([['autoApproveAgentRuns', false]]);
    expect(s.screen()).toContain('off (capped at Balanced)');

    s.press('space');
    expect(s.screen()).toContain('Allow auto-approve for agent runs?');
    expect(s.screen()).toContain('off → on');
    actual = { ...actual, autoApproveAgentRuns: true };
    s.press('y');
    await s.flush();
    expect(s.screen()).toContain('Setting changed');
    expect(s.calls('putMessagingLimit')).toHaveLength(1);
    expect(s.screen()).toContain('on (Autonomous allowed)');

    s.press('enter', 'y');
    await s.flush();
    expect(s.calls('putMessagingLimit')).toEqual([
      ['autoApproveAgentRuns', false],
      ['autoApproveAgentRuns', false],
    ]);
    expect(s.screen()).toContain('off (capped at Balanced)');
  });

  it('rejects unconfirmed autoApproveAgentRuns writes and refreshes', async () => {
    const actual = { ...limits, autoApproveAgentRuns: false };
    const s = setup({
      messagingLimits: () => actual,
      putMessagingLimit: { ...actual, autoApproveAgentRuns: false },
    });
    await s.open('Global messaging limits');
    s.press('end', 'enter', 'y');
    await s.flush();
    expect(s.screen()).toContain('not confirm');
    expect(s.screen()).toContain('off (capped at Balanced)');
  });

  it('omits auto-approve row when older server omits it and rejects non-boolean values', async () => {
    const { autoApproveAgentRuns: _drop, ...legacy } = limits;
    const old = setup({ messagingLimits: () => legacy });
    await old.open('Global messaging limits');
    expect(old.screen()).not.toContain('Auto-approve agent-triggered runs');
    old.press('end', 'enter');
    expect(old.screen()).toContain('Messages per conversation');

    const bad = setup({ messagingLimits: () => ({ ...limits, autoApproveAgentRuns: 'on' }) });
    await bad.open('Global messaging limits');
    expect(bad.screen()).toContain('Update Maestro');
    expect(bad.calls('putMessagingLimit')).toEqual([]);
  });

  it.each([new ApiError(405, 'missing', 'missing'), { maxHops: 4 }, { ...limits, queueCap: 0 }])('blocks unsupported or incomplete settings', async result => {
    const s = setup({ messagingLimits: result });
    await s.open('Global messaging limits');
    s.press('enter', 'y');
    expect(s.screen()).toContain('Update Maestro');
    expect(s.calls('putMessagingLimit')).toEqual([]);
  });
});

it('uses Maestro’s exact paths, methods and JSON for setup and messaging requests', async () => {
  const calls: unknown[] = [];
  const api = new Api({ baseUrl: 'http://localhost', fetchImpl: async (url, init) => {
    calls.push([init?.method, new URL(String(url)).pathname, init?.body ? JSON.parse(String(init.body)) : null]);
    return Response.json({});
  } });
  await api.peerGroups(); await api.putPeerGroups({ team: [ada.id] });
  await api.messagingPolicy('a/b'); await api.putMessagingPolicy('a/b', policy);
  await api.agentConnections(); await api.decideConnection('ab/c', false);
  await api.messagingLimits(); await api.putMessagingLimit('waitSeconds', 15);
  await api.putMessagingLimit('autoApproveAgentRuns', false);
  await api.resetOnboarding();
  expect(calls).toEqual([
    ['GET', '/api/agent-messaging/groups', null], ['PUT', '/api/agent-messaging/groups', { team: [ada.id] }],
    ['GET', '/api/agents/a%2Fb/messaging', null], ['PUT', '/api/agents/a%2Fb/messaging', policy],
    ['GET', '/api/agent-connections', null], ['POST', '/api/agent-connections/ab%2Fc', { approve: false }],
    ['GET', '/api/agent-messaging/settings', null], ['PUT', '/api/agent-messaging/settings', { waitSeconds: 15 }],
    ['PUT', '/api/agent-messaging/settings', { autoApproveAgentRuns: false }],
    ['POST', '/api/onboarding/reset', {}],
  ]);
});
