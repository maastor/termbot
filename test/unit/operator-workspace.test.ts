import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { OperatorItem } from '../../src/api/operator.js';
import { adminOverlay } from '../../src/state/admin.js';
import { activeThread } from '../../src/state/model.js';
import { openOperator, openOperatorSearch } from '../../src/state/operator.js';
import { focusedCard } from '../../src/state/pending.js';
import { update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { lineWidth } from '../../src/ui/wrap.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const a = agent('Ava'), b = agent('Bob');
const chatId = '123456789abc';
const threadId = `chat:${chatId}`;
const hit: OperatorItem = {
  key: 'message:older', kind: 'message', id: 'older', messageId: 'older', agentId: b.id, agentName: b.name,
  lane: 'matches', status: 'assistant', threadId, context: 'Build', chatId, title: 'Reply', text: 'a needle', at: NOW - 60000,
};
const decision = (id: string): OperatorItem => ({
  ...hit, key: `approval:${id}`, id, kind: 'approval', lane: 'needs', title: 'Review shell', status: 'approval',
  threadId: `ptask:${id}`, task: { id, number: 2, title: 'Post report' },
});
const full = (item: OperatorItem) => ({ item, receipt: `Receipt ${item.key}`, message: item.kind === 'message' ? 'full text of an older message' : undefined });
function session(responses: Record<string, unknown> = {}) {
  const m = onlineModel([a, b], { open: a.id, cols: 80, rows: 24 });
  m.conn.health!.features = ['operator-workspace'];
  m.features.multipleChats = true;
  m.features.parallelTasks = true;
  const ctx = fakeCtx(() => m, { chatTasks: [], ...responses });
  const press = (...ids: string[]) => {
    for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx);
  };
  return { m, ctx, press, screen: () => view(m).toText() };
}

describe('operator at 80x24', () => {
  it('offers an older-server fallback without probing or resolving a request', () => {
    const { m, ctx } = session();
    m.conn.health!.features = [];
    openOperator(m, ctx);
    expect(m.toast?.text).toContain('Update Maestro');
    expect(ctx.calls).toEqual([]);
  });

  it('searches older pages, copies a stable link and opens the full result over its owner chat', async () => {
    const { m, ctx, press, screen } = session({
      post: (_url: string, body: { before?: string }) => body.before ? { items: [hit] } : { items: [{ ...hit, id: 'newer', key: 'message:newer' }], before: 'newer' },
      get: (url: string) => url.includes('/operator/') ? full(hit) : {},
    });
    openOperatorSearch(m, ctx);
    update(m, { type: 'paste', text: 'needle' }, ctx);
    press('enter');
    await settle(ctx);
    expect(screen()).toContain('n older');
    press('n');
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'post').at(-1)?.args).toEqual(['/api/operator/search', { q: 'needle', before: 'newer' }]);
    for (const word of ['Bob', 'Build', 'older', 'needle', 'y handoff']) expect(screen()).toContain(word);
    press('y');
    await settle(ctx);
    expect(ctx.copied).toEqual(['Receipt message:older\nhttp://127.0.0.1:7777/#operator=message:older']);
    press('enter');
    await settle(ctx);
    expect(activeThread(m)).toBe(threadId);
    expect(m.openId).toBe(b.id);
    expect(screen()).toContain('full text of an older message');
    expect(ctx.calls.filter((c) => c.name === 'send')).toHaveLength(0);
  });

  it('preserves selection by id, clears it on resolution and focuses only an explicit request', async () => {
    const one = decision('one'), two = decision('two');
    let items = [one, two];
    const { m, ctx, press, screen } = session({ get: (url: string) => url === '/api/operator' ? { items } : full(one) });
    m.approvals = [one, two].map((i) => ({
      id: i.id, threadId: i.threadId, agentId: i.agentId, parentThreadId: threadId, chatId,
      tool: 'shell', args: {}, reason: 'test', createdAt: NOW, expiresAt: NOW + 50000,
    }));
    openOperator(m, ctx);
    await settle(ctx);
    expect(screen()).toContain('Needs you: 2');
    press('down');
    items = [two, one];
    press('r');
    await settle(ctx);
    expect(adminOverlay(m)?.idx).toBe(0);
    items = [one];
    press('r');
    await settle(ctx);
    expect(screen()).toContain('Selection gone');
    press('enter');
    expect(m.openId).toBe(a.id);
    press('down', 'enter');
    await settle(ctx);
    expect(activeThread(m)).toBe(threadId);
    expect(focusedCard(m)?.request.id).toBe('one');
    expect(ctx.calls.filter((c) => c.name.startsWith('decide'))).toHaveLength(0);
  });

  it('does not open a different record after a stale or missing response', async () => {
    const { m, ctx, press } = session({ get: (url: string) => url === '/api/operator'
      ? { items: [decision('one'), decision('two')] } : new ApiError(404, 'not_found', 'gone') });
    openOperator(m, ctx);
    await settle(ctx);
    press('enter');
    await settle(ctx);
    expect(adminOverlay(m)?.idx).toBe(-1);
    expect(m.requestFocus).toBeNull();
    press('down', 'enter', 'escape');
    await settle(ctx);
    expect(m.overlays).toEqual([]);
    expect(m.openId).toBe(a.id);
  });

  it('focuses a non-chat request by id without attributing it to Main', async () => {
    const item = { ...decision('routine'), chatId: undefined, task: undefined, threadId: 'routine:work' };
    const { m, ctx, press } = session({ get: (url: string) => url === '/api/operator' ? { items: [item] } : full(item) });
    m.approvals = ['another', item.id].map((id) => ({
      id, threadId: item.threadId, agentId: item.agentId, tool: 'shell', args: {}, reason: 'test', createdAt: NOW, expiresAt: NOW + 50000,
    }));
    openOperator(m, ctx);
    await settle(ctx);
    press('enter');
    await settle(ctx);
    expect(m.overlays.at(-1)).toMatchObject({ kind: 'approvals', idx: 1, selected: { id: item.id } });
    expect(m.openId).toBe(a.id);
  });

  it('keeps archived hits read only and rejects a late result for another row', async () => {
    const archived = { ...hit, archived: true };
    const { m, ctx, press, screen } = session({
      post: { items: [archived, decision('other')] }, get: full(archived),
    });
    openOperator(m, ctx, 'older');
    await settle(ctx);
    press('enter', 'down');
    await settle(ctx);
    expect(m.overlays.at(-1)?.kind).toBe('admin');
    press('up', 'enter');
    await settle(ctx);
    expect(screen()).toContain('Archived · read only');
    expect(m.openId).toBe(a.id);
    expect(ctx.calls.filter((c) => ['send', 'updateChat'].includes(c.name))).toEqual([]);
  });

  it('navigates to the scoped task without steering and keeps a side chat separate', async () => {
    const task = { ...decision('abcdefghijkl'), key: 'task:abcdefghijkl', kind: 'task', lane: 'active', status: 'running' } as const;
    const record = { id: task.id, threadId: task.threadId, parentThreadId: threadId, agentId: b.id, title: 'Post report', taskNumber: 2, status: 'running' };
    const { m, ctx, press } = session({
      get: (url: string) => url === '/api/operator' ? { items: [task] } : full(task),
      chatTaskDetail: { task: record, messages: [], steers: [], files: [] },
      createChat: { id: 'side' }, agentChats: [{ id: 'side', agentId: b.id }],
    });
    openOperator(m, ctx);
    await settle(ctx);
    press('enter');
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'chatTaskDetail')?.args).toEqual([b.id, chatId, task.id]);
    expect(m.overlays.at(-1)).toMatchObject({ kind: 'chat-tasks', detail: { task: record } });
    press('q');
    openOperator(m, ctx);
    await settle(ctx);
    press('s', 'n');
    expect(ctx.calls.filter((c) => c.name === 'createChat')).toEqual([]);
    press('s', 'y');
    await settle(ctx);
    expect(activeThread(m)).toBe('chat:side');
    expect(ctx.calls.filter((c) => ['send', 'steerChatTask', 'cancelChatTask'].includes(c.name))).toEqual([]);
  });

  it('renders scannable, column-aligned operator rows with right-aligned age and id at 80x24 and 120x36', async () => {
    const items: OperatorItem[] = [
      { ...decision('12345'), at: NOW - 60_000, title: 'Review shell', text: 'ls -la' },
      {
        key: 'task:fghij', kind: 'task', id: 'fghij', agentId: a.id, agentName: a.name,
        lane: 'active', status: 'running', threadId: 'ptask:fghij', context: 'Main', chatId: 'main',
        task: { id: 'fghij', number: 1, title: 'Build report' }, title: 'Build report', text: 'Generating summary', at: NOW - 14_000,
      },
      {
        key: 'task:45678', kind: 'task', id: '45678', agentId: b.id, agentName: b.name,
        lane: 'review', status: 'done', threadId: 'ptask:45678', context: 'Build', chatId,
        task: { id: '45678', number: 4, title: 'Price check' }, title: 'Price check', text: 'Found 3 options', at: NOW - 300_000,
      },
    ];
    for (const [cols, rows] of [[80, 24], [120, 36]] as const) {
      const m = onlineModel([a, b], { open: a.id, cols, rows });
      m.conn.health!.features = ['operator-workspace'];
      const ctx = fakeCtx(() => m, { get: () => ({ items }) });
      openOperator(m, ctx);
      await settle(ctx);
      const lines = view(m).toText().split('\n');
      for (const line of lines) expect(lineWidth([{ text: line }])).toBeLessThanOrEqual(cols);
      const r0 = lines.find((l) => l.includes('12345'))!;
      const r1 = lines.find((l) => l.includes('fghij'))!;
      const r2 = lines.find((l) => l.includes('45678'))!;
      expect(r0 && r1 && r2).toBeTruthy();
      // Target column (Bot/Chat) aligns vertically across different status widths
      expect(r0.indexOf('Bob/Build')).toBe(r1.indexOf('Ava/Main'));
      expect(r1.indexOf('Ava/Main')).toBe(r2.indexOf('Bob/Build'));
      // Detail column aligns vertically and separates title from body with ·
      expect(r0.indexOf('Review shell · ls -la')).toBe(r1.indexOf('Build report ·'));
      expect(r1.indexOf('Build report ·')).toBe(r2.indexOf('Price check ·'));
      // Age and short id are right-aligned at the edge
      expect(r0).toContain('1m · 12345');
      expect(r1).toContain('14s · fghij');
      expect(r2).toContain('5m · 45678');
      expect(r0.indexOf('12345') + 5).toBe(r1.indexOf('fghij') + 5);
      expect(r1.indexOf('fghij') + 5).toBe(r2.indexOf('45678') + 5);
    }
  });
});
