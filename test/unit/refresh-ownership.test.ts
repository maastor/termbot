import { describe, expect, it, vi } from 'vitest';
import { act, loadAll, onEvent, onHello, onReset, update } from '../../src/state/update.js';
import { key } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const bot = agent('Ana');
const peer = agent('Ben');
const memory = [{ id: 'memo', agentId: bot.id, type: 'fact', content: 'private', createdAt: 1 }];
const usage = (n: number) => ({
  byBot: { [bot.id]: { tokens: 1, usd: 1 } }, caps: { global: { dailyTokens: n }, bots: { [bot.id]: { dailyTokens: n } } },
});
const computers = {
  enabled: true, assignments: {},
  computers: [{ id: 'box', name: 'Build box', backend: 'docker', config: {}, updatedAt: 1, status: { state: 'running' } }],
};

function setup(overrides: Record<string, unknown> = {}) {
  const m = onlineModel([bot, peer], { open: bot.id });
  m.focus = 'chat';
  m.features.usage = m.features.identity = true;
  const ctx = fakeCtx(() => m, {
    agents: [bot, peer], rooms: [], templates: [{ id: 'bot' }], pause: { all: false, bots: [] },
    setAgentPause: { all: false, bots: [bot.id] }, memory, ...overrides,
  });
  const press = (...keys: string[]) => {
    for (const id of keys) update(m, { type: 'key', key: key(id, {}, id.length === 1 ? id : undefined) }, ctx);
  };
  const calls = (name: string) => ctx.calls.filter(c => c.name === name).map(c => c.args);
  return { m, ctx, press, calls, screen: () => view(m).toText() };
}

describe('usage and computer snapshots', () => {
  it.each(['reset', 'reconnect', 'restore'])('rejects stale cap edits during and after %s', async mode => {
    const fresh = Promise.withResolvers<unknown>();
    const { m, ctx, press, calls, screen } = setup({ usage: vi.fn().mockReturnValueOnce(usage(100)).mockReturnValue(fresh.promise) });
    press('U');
    await settle(ctx);
    press('b');
    if (mode === 'reset') onReset(m, ctx);
    if (mode === 'restore') loadAll(m, ctx);
    if (mode === 'reconnect') onHello(m, { bootId: 'boot', lastEventId: '', running: [], approvals: [], replay: 'exact' }, true, ctx);
    press('enter');
    expect(calls('setCaps')).toEqual([]);
    fresh.resolve(usage(75));
    await settle(ctx);
    press('enter');
    expect(calls('setCaps')).toEqual([]);
    press('escape', 'b');
    expect(screen()).toContain('75');
    press('enter', 'b', 'enter');
    expect(calls('setCaps')).toHaveLength(1);
    expect(calls('setCaps')[0]).toMatchObject([{ bots: { [bot.id]: { dailyTokens: 75 } } }]);
  });

  it('does not act on hidden usage rows after a failed refresh', async () => {
    const { ctx, press, calls } = setup({ usage: vi.fn().mockReturnValueOnce(usage(100)).mockRejectedValue(new Error('unavailable')) });
    press('U');
    await settle(ctx);
    press('r');
    await settle(ctx);
    press('p');
    expect(calls('setAgentPause')).toEqual([]);
  });

  it('never interprets a usage row with no owner as the open bot or the global cap', async () => {
    const { ctx, press, calls } = setup({ usage: { ...usage(100), byBot: [{ tokens: 100, usd: 1 }] } });
    press('U');
    await settle(ctx);
    press('p', 'b', 'enter');
    expect(calls('setAgentPause')).toEqual([]);
    expect(calls('setCaps')).toEqual([]);
  });

  it('blocks a cap removal after the pause capability disappears', async () => {
    const { m, ctx, press, calls } = setup({ usage: usage(100), pause: new Error('offline') });
    press('U');
    await settle(ctx);
    press('c', 'ctrl+u', 'enter');
    onReset(m, ctx);
    await settle(ctx);
    press('y', 'escape', 'p', 'b', 'enter');
    expect(calls('setAgentPause')).toEqual([]);
    expect(calls('setCaps')).toEqual([]);
  });

  it('does not edit a computer from before reset, even before the new snapshot arrives', async () => {
    const fresh = Promise.withResolvers<unknown>();
    const { m, ctx, press, calls, screen } = setup({ computers: vi.fn().mockReturnValueOnce(computers).mockReturnValue(fresh.promise) });
    act(m, 'computers', ctx);
    await settle(ctx);
    press('down', 'e');
    onReset(m, ctx);
    press('enter');
    expect(calls('patchComputer')).toEqual([]);
    fresh.resolve({ ...computers, computers: [] });
    await settle(ctx);
    press('enter', 'escape');
    expect(calls('patchComputer')).toEqual([]);
    expect(screen()).toContain('No computers configured');
  });

  it('invalidates a destructive confirmation when a new snapshot replaces its computer', async () => {
    const { m, ctx, press, calls } = setup({ computers: vi.fn().mockReturnValueOnce(computers).mockReturnValue({ ...computers, computers: [] }) });
    act(m, 'computers', ctx);
    await settle(ctx);
    press('down', 'd');
    onEvent(m, { type: 'computers_changed' }, ctx);
    await settle(ctx);
    press('y');
    expect(calls('deleteComputer')).toEqual([]);
  });
});

describe('private memory', () => {
  it('never turns a bot-only save into a shared one when its bot disappears', async () => {
    const { m, ctx, press, calls } = setup({ agents: [peer] });
    press('4');
    await settle(ctx);
    press('n', 'x', 'tab', 'ctrl+u', 'y');
    onEvent(m, { type: 'agents_changed' }, ctx);
    await settle(ctx);
    press('enter');
    expect(calls('addMemory')).toEqual([]);
  });

  it('invalidates the old selection and confirmation on a failed refresh', async () => {
    const read = vi.fn().mockReturnValueOnce(memory).mockRejectedValue(new Error('could not load notes'));
    const { m, ctx, press, calls } = setup({ memory: read });
    press('4');
    await settle(ctx);
    press('x');
    onEvent(m, { type: 'memory_changed' }, ctx);
    await settle(ctx);
    press('y', 's');
    expect(calls('deleteMemory')).toEqual([]);
    expect(calls('patchMemory')).toEqual([]);
    read.mockReturnValue(memory);
    press('ctrl+l');
    await settle(ctx);
    press('s', 's');
    expect(calls('patchMemory')).toEqual([['memo', { agentId: null }]]);
  });

  it('does not submit a delayed edit over a replacement snapshot', async () => {
    const edit = Promise.withResolvers<string>();
    const { m, ctx, press, calls } = setup({ memory: vi.fn().mockReturnValueOnce(memory).mockReturnValue([]) });
    ctx.edit = () => edit.promise;
    press('4');
    await settle(ctx);
    press('e');
    onEvent(m, { type: 'memory_changed' }, ctx);
    await settle(ctx);
    edit.resolve('new text');
    await settle(ctx);
    expect(calls('editMemory')).toEqual([]);
  });
});
