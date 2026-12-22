import { setImmediate } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { ChatTask, Room, SharedTableSummary } from '../../src/api/types.js';
import { adminOverlay } from '../../src/state/admin.js';
import { readRoom, roomsOverlay } from '../../src/state/rooms.js';
import { openTableRows } from '../../src/state/tables.js';
import { act, loadPanel, onEvent, openAgent, update } from '../../src/state/update.js';
import { key } from '../../src/term/input.js';
import { panelItems } from '../../src/ui/panels.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const a = agent('Ana'), b = agent('Bob');
const rooms: Room[] = ['A', 'B'].map((id) => ({ id, name: id, memberIds: [a.id, b.id], leadAgentId: a.id, maxHops: 1, createdAt: 1, updatedAt: 1 }));
const roomMessages = (id: string) => ({
  room: rooms.find((r) => r.id === id)!, typing: [],
  messages: [{ id: `msg-${id}`, roomId: id, author: 'user', agentId: null, authorName: null, content: `in ${id}`, createdAt: 1 }],
});
const table: SharedTableSummary = { name: 'ops', columns: [{ name: 'text', type: 'text' }], description: '', rowCount: 21, createdAt: 1, updatedAt: 1 };
const page = (id: string, total = 21) => ({ table, total, rows: id ? [{ id, tableName: table.name, data: { text: id }, createdAt: 1, updatedAt: 1 }] : [] });

function setup(responses: Record<string, unknown> = {}) {
  const m = onlineModel([a, b], { open: a.id });
  Object.assign(m.features, { rooms: true, sharedTables: true, unifiedOrchestration: true });
  const ctx = fakeCtx(() => m, { rooms, roomMessages, roomTasks: [], ...responses });
  const press = (...keys: string[]) => {
    for (const id of keys) update(m, { type: 'key', key: key(id, {}, id.length === 1 ? id : undefined) }, ctx);
  };
  const calls = (name: string) => ctx.calls.filter((c) => c.name === name);
  const open = async () => {
    act(m, 'rooms', ctx);
    await setImmediate();
    press('enter');
    await setImmediate();
  };
  return { m, ctx, press, open, calls };
}

describe('room ownership', () => {
  it('a delayed open never replaces a newer selection, and paste edits only the active room', async () => {
    const slow = Promise.withResolvers<unknown>();
    const { m, ctx, press, open } = setup({ roomMessages: (id: string) => id === 'A' ? slow.promise : roomMessages(id) });
    await open();
    press('down', 'enter');
    await setImmediate();
    update(m, { type: 'paste', text: 'hello\nthere' }, ctx);
    slow.resolve(roomMessages('A'));
    await settle(ctx);
    expect(roomsOverlay(m)?.room?.view.room.id).toBe('B');
    expect(roomsOverlay(m)?.room?.input.text).toBe('hello\nthere');
    expect(m.input.text).toBe('');
  });

  it('does not apply a failed send or a late clear to another room', async () => {
    const post = Promise.withResolvers<unknown>(), clear = Promise.withResolvers<unknown>();
    const { m, ctx, press, open } = setup({ postRoomMessage: post.promise, clearRoom: clear.promise });
    await open();
    press('a', 'enter', 'ctrl+d', 'y', 'escape', 'down', 'enter');
    await setImmediate();
    press('b');
    post.reject(new ApiError(400, 'bad', 'rejected'));
    clear.resolve({ ok: true });
    await settle(ctx);
    expect(roomsOverlay(m)?.room?.input.text).toBe('b');
    expect(roomsOverlay(m)?.room?.view.messages.map((row) => row.content)).toEqual(['in B']);
  });

  it('preserves edits while a send is pending, Ctrl+K kills text and a zero stop count does not claim success', async () => {
    const { m, ctx, press, open, calls } = setup({ postRoomMessage: new ApiError(400, 'bad', 'rejected'), stopRoom: { stopped: 0 } });
    await open();
    press('a', 'enter', 'b', 'c', 'left', 'ctrl+k');
    await settle(ctx);
    expect(calls('stopRoom')).toHaveLength(0);
    expect(roomsOverlay(m)?.room?.input.text).toBe('b');
    press('ctrl+x');
    await settle(ctx);
    expect(calls('stopRoom')).toHaveLength(1);
    expect(m.toast?.text).not.toMatch(/^Stopped/);
  });

  it('keeps the strip active-only while a stale task page races a completion and the inspector retains the terminal row', async () => {
    const task = { id: 't', parentThreadId: 'room:A', agentId: a.id, taskNumber: 1, status: 'running', title: 'Task', awaitingHuman: 'none', updatedAt: 1 } as ChatTask;
    const slow = Promise.withResolvers<unknown>();
    const { m, ctx, open, press } = setup({ roomTasks: slow.promise });
    await open();
    onEvent(m, { type: 'chat_task.completed', task: { ...task, status: 'done', updatedAt: 2 } }, ctx);
    slow.resolve([task]);
    await settle(ctx);
    expect(roomsOverlay(m)?.room?.tasks).toEqual([]);
    press('ctrl+t');
    await settle(ctx);
    expect(adminOverlay(m)?.rows[0].detail).toContain('done');
  });

  it('keeps live room messages while refreshing and avoids task calls on older servers', async () => {
    const { m, ctx, open, press, calls } = setup();
    m.features.unifiedOrchestration = false;
    await open();
    readRoom(m, 'A', ctx, false);
    onEvent(m, { type: 'room_message', message: { ...roomMessages('A').messages[0], id: 'live', content: 'new', createdAt: 2 } }, ctx);
    await settle(ctx);
    expect(roomsOverlay(m)?.room?.view.messages.map((msg) => msg.content)).toEqual(['in A', 'new']);
    press('ctrl+t');
    expect(calls('roomTasks')).toEqual([]);
  });
});

describe('table query ownership', () => {
  it('disallows deleting a stale page and keeps the latest filter after older results arrive', async () => {
    const pending = Promise.withResolvers<unknown>();
    const { m, ctx, calls, press } = setup({ tableRows: (_: string, q: { offset: number; q?: string }) => q.offset ? pending.promise : page(q.q ?? 'initial') });
    openTableRows(m, table, ctx);
    await setImmediate();
    press('n', 'd', 'y');
    expect(calls('deleteTableRow')).toHaveLength(0);
    press('/', 'x', 'enter');
    await setImmediate();
    pending.resolve(page('stale'));
    await settle(ctx);
    expect(adminOverlay(m)?.rows[0]?.id).toBe('x');
    press('d', 'y');
    expect(calls('deleteTableRow')[0]?.args).toEqual(['ops', 'x']);
  });

  it('rechecks confirmation on refresh and clamps an empty last page', async () => {
    let count = 21;
    const { m, ctx, calls, press } = setup({ tableRows: (_: string, q: { offset: number }) => page(q.offset ? count === 21 ? 'last' : '' : 'first', count) });
    openTableRows(m, table, ctx);
    await settle(ctx);
    press('n');
    await settle(ctx);
    press('d');
    count = 20;
    onEvent(m, { type: 'tables_changed', tableName: 'ops' }, ctx);
    await settle(ctx);
    press('y');
    expect(calls('deleteTableRow')).toHaveLength(0);
    expect(adminOverlay(m)?.rows[0]?.id).toBe('first');
    expect(adminOverlay(m)?.head?.[0]).not.toContain('21-20');
  });

  it('invalidates rows and paging controls after a failed read until refresh succeeds', async () => {
    let failed = false;
    const { m, ctx, calls, press } = setup({ tableRows: () => failed ? new ApiError(503, 'busy', 'try later') : page('ok') });
    openTableRows(m, table, ctx);
    await settle(ctx);
    failed = true;
    press('r');
    await settle(ctx);
    press('n', 'd', 'y');
    expect(calls('tableRows')).toHaveLength(2);
    expect(calls('deleteTableRow')).toHaveLength(0);
    expect(adminOverlay(m)?.error).toBe('try later');
    failed = false;
    press('r');
    await settle(ctx);
    expect(adminOverlay(m)?.rows[0].id).toBe('ok');
  });
});

describe('memory availability', () => {
  it('does not publish an old budget or infer a recall setting from missing data', async () => {
    const slow = Promise.withResolvers<unknown>();
    const budget = { promptChars: 1, promptCap: 2, mdLines: 1, mdLineCap: 2, mdBytes: 1, mdByteCap: 2, status: 'ok' };
    const { m, ctx, calls } = setup({ memorySettings: {}, memoryBudget: (id: string) => id === a.id ? slow.promise : { ...budget, agentId: b.id } });
    act(m, 'view-memory', ctx);
    openAgent(m, b.id, ctx);
    act(m, 'view-memory', ctx);
    act(m, 'memory-recall', ctx);
    await setImmediate();
    slow.resolve({ ...budget, agentId: a.id });
    await settle(ctx);
    expect(m.panels.memBudget?.agentId).toBe(b.id);
    expect(calls('putMemorySettings')).toHaveLength(0);
  });

  it('cannot configure embeddings or a helper when the server has no usable snapshot', async () => {
    const { m, ctx, press } = setup({ memorySettings: new ApiError(404, 'missing', 'not supported'), providers: { providers: [] } });
    m.view = 'settings'; m.focus = 'chat';
    loadPanel(m, ctx);
    await settle(ctx);
    const idx = panelItems(m).findIndex((row) => row.key === ':mem-helper');
    if (idx !== -1) { m.panels.idx = idx; press('enter'); }
    expect(m.overlays).toEqual([]);
  });

  it('keeps legacy upkeep usable without offering unsupported writes and blocks actions after refresh fails', async () => {
    let unavailable = false;
    const { m, ctx, press, calls } = setup({
      memorySettings: { recall: false },
      memoryUpkeep: () => unavailable ? new ApiError(503, 'busy', 'try later') : {
        config: { enabled: false, time: '04:00', agentId: a.id }, pending: null, running: false,
      },
    });
    act(m, 'memory-upkeep', ctx);
    await settle(ctx);
    const rows = adminOverlay(m)?.rows.map((r) => r.id);
    expect(rows).toContain(':schedule');
    expect(rows).not.toContain(':helper');
    expect(rows).not.toContain(':shared');
    unavailable = true;
    press('r', 'R');
    await settle(ctx);
    press('R');
    expect(calls('runMemoryUpkeep')).toEqual([]);
  });
});
