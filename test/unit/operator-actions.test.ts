import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { OperatorDetail, OperatorItem, TaskAction } from '../../src/api/operator.js';
import { adminOverlay } from '../../src/state/admin.js';
import { activeThread } from '../../src/state/model.js';
import { openOperator } from '../../src/state/operator.js';
import { update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const current = agent('Ava'), owner = agent('Bob');
const id = 'abcde1234567';
const row: OperatorItem = {
  key: `task:${id}`, id, kind: 'task', lane: 'active', status: 'running',
  agentId: owner.id, agentName: owner.name, threadId: `ptask:${id}`, chatId: '123456789abc', context: 'Ship',
  task: { id, number: 2, title: 'Report' }, title: 'Report', text: '', at: NOW,
};
const path = `/api/agents/${owner.id}/chats/${row.chatId}/tasks/${id}/actions`;

async function session(options: { retry?: boolean; blocked?: string; post?: unknown } = {}) {
  const m = onlineModel([current, owner], { open: current.id, cols: 80, rows: 24 });
  m.conn.health!.features = ['operator-workspace'];
  m.features.multipleChats = true;
  const item: OperatorItem = options.retry ? { ...row, status: 'interrupted', lane: 'stopped' } : row;
  const detail: OperatorDetail = {
    item, receipt: item.key, actions: { active: !options.retry, retryBlocked: options.blocked, target: 'mock/mock · This machine' },
  };
  let receipt: OperatorDetail | undefined;
  const ctx = fakeCtx(() => m, {
    get: (url: string) => url === '/api/operator' ? { items: receipt ? [item, receipt.item] : [item] }
      : url.includes(id) ? detail : receipt,
    post: options.post ?? ((_url: string, action: TaskAction) => {
      if (action.kind === 'steer') return { kind: 'steer', key: item.key, status: 'not applied yet' };
      const retry = action.kind === 'retry';
      const key = retry ? 'task:other' : 'turn:other';
      receipt = {
        item: {
          ...item, key, kind: retry ? 'task' : 'turn', id: 'other', status: 'done', lane: 'review',
          threadId: retry ? 'ptask:other' : `chat:${row.chatId}`, messageId: action.kind === 'next' ? 'delivered' : undefined,
        },
        receipt: key, message: action.kind === 'side' ? 'Standalone answer' : undefined,
      };
      return { kind: action.kind, status: 'queued', duplicate: false, key };
    }),
  });
  const press = (...ids: string[]) => {
    for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx);
  };
  const paste = (text: string) => update(m, { type: 'paste', text }, ctx);
  const writes = () => ctx.calls.filter((c) => c.name === 'post').map((c) => c.args);
  openOperator(m, ctx);
  await settle(ctx);
  return { m, ctx, press, paste, writes, screen: () => view(m).toText() };
}

describe('operator task commands at 80x24', () => {
  it.each([['t', 'steer'], ['n', 'next'], ['a', 'side']])('sends %s to the selected chat and keeps the current composer', async (key, kind) => {
    const { m, press, paste, screen, ctx, writes } = await session();
    expect(screen()).toContain('t steer · n queue next · a side question · f retry');
    press(key);
    await settle(ctx);
    expect(screen()).toContain('Bob / Ship #2');
    paste('Do this once');
    press('enter', 'enter');
    await settle(ctx);
    expect(writes()).toEqual([[path, { kind, content: 'Do this once' }]]);
    expect(activeThread(m)).toBe(`agent:${current.id}`);
    expect(ctx.calls.filter((c) => ['send', 'createChat', 'decide'].includes(c.name))).toHaveLength(0);
    if (kind === 'side') {
      expect(adminOverlay(m)?.idx).toBe(1);
      press('enter');
      await settle(ctx);
      expect(screen()).toContain('Standalone answer');
      expect(activeThread(m)).toBe(`agent:${current.id}`);
    } else if (kind === 'next') {
      press('enter');
      await settle(ctx);
      expect(activeThread(m)).toBe(`chat:${row.chatId}`);
      expect(screen()).toContain('turn:other');
    }
  });

  it('retains input and never replays automatically after a disconnect', async () => {
    const { m, press, paste, ctx, screen, writes } = await session({ post: new ApiError(0, 'offline', 'lost') });
    press('n');
    await settle(ctx);
    paste('Keep this draft');
    press('enter');
    await settle(ctx);
    expect(screen()).toContain('Delivery unknown');
    expect(screen()).toContain('Keep this draft');
    expect(m.overlays.at(-1)?.kind).toBe('form');
    press('escape', 'r');
    await settle(ctx);
    expect(writes()).toHaveLength(1);
  });

  it('requires explicit confirmation of one task; Enter, cancellation and blocked attempts do not post', async () => {
    const { press, ctx, screen, writes } = await session({ retry: true });
    press('f');
    await settle(ctx);
    expect(screen()).toContain(id);
    press('enter', 'escape');
    expect(writes()).toEqual([]);
    press('f');
    await settle(ctx);
    press('y');
    await settle(ctx);
    expect(writes()).toEqual([[path, { kind: 'retry', confirmTaskId: id }]]);
    const blocked = await session({ retry: true, blocked: 'External effects recorded' });
    blocked.press('f');
    await settle(blocked.ctx);
    expect(blocked.m.toast?.text).toContain('External effects');
    expect(blocked.writes()).toEqual([]);
  });

  it('does not send after the connection changes with a command or confirmation open', async () => {
    for (const retry of [true, false]) {
      const { press, ctx, paste, writes } = await session({ retry });
      press(retry ? 'f' : 'n');
      await settle(ctx);
      if (!retry) paste('Hold this');
      ctx.current = () => false;
      press(retry ? 'y' : 'enter');
      await settle(ctx);
      expect(writes()).toEqual([]);
    }
  });
});
