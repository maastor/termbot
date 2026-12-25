import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ChatTask, Room, SharedTableRow, SharedTableSummary } from '../src/api/types.js';
import { key, printable } from '../src/term/input.js';
import { width } from '../src/term/width.js';
import { formatRoomTaskStrip } from '../src/state/rooms.js';
import { formatTableRowLine, formatTableSummaryRow } from '../src/state/tables.js';
import { onEvent, update } from '../src/state/update.js';
import { view } from '../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from './helpers/fixtures.js';

const A = agent('Nøva ✦');
const B = agent('Scout');

const room: Room = {
  id: 'rm1',
  name: 'Launch',
  leadAgentId: A.id,
  maxHops: 3,
  memberIds: [A.id, B.id],
  createdAt: 1,
  updatedAt: 1,
};

const sampleTable: SharedTableSummary = {
  name: 'release_items',
  description: 'Wave 1B checklist',
  columns: [
    { name: 'item', type: 'text', required: true },
    { name: 'done', type: 'boolean' },
  ],
  rowCount: 2,
  createdAt: 1,
  updatedAt: 1,
};

const sampleRows: SharedTableRow[] = [
  { id: 'r1', tableName: 'release_items', data: { item: 'Verify v5', done: true }, createdBy: 'user', createdAt: 1, updatedAt: 1 },
  { id: 'r2', tableName: 'release_items', data: { item: 'Check UI', done: false }, createdBy: 'user', createdAt: 1, updatedAt: 1 },
];

function setup(responses: Record<string, unknown> = {}, o: { cols?: number; rows?: number } = {}) {
  const m = onlineModel([A, B], { open: A.id, cols: o.cols ?? 80, rows: o.rows ?? 24 });
  Object.assign(m.features, { rooms: true, identity: true, unifiedOrchestration: true, sharedTables: true });
  m.focus = 'bots';
  const ctx = fakeCtx(() => m, responses);
  const press = (...ids: string[]) => {
    for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx);
  };
  const call = (n: string) => ctx.calls.filter((c) => c.name === n);
  return { m, ctx, press, call, screen: () => view(m).toText() };
}

describe('Phase 5 Wave 1B termBot parity & fast-check Invariant 6', () => {
  it('property: Room Task Strip and Shared Tables formatters stay <= w for all w in [40, 200] and strict ASCII in --ascii mode', () => {
    const taskArb: fc.Arbitrary<ChatTask> = fc.record({
      id: fc.stringMatching(/^[a-z0-9]{12}$/),
      agentId: fc.constantFrom(A.id, B.id),
      parentThreadId: fc.constant('room:rm1'),
      roomId: fc.constant('rm1'),
      taskNumber: fc.integer({ min: 1, max: 99 }),
      threadId: fc.constant('ptask:abc123def456'),
      originMessageId: fc.constant('m1'),
      title: fc.string({ minLength: 1, maxLength: 80 }),
      prompt: fc.constant('p'),
      status: fc.constantFrom('queued', 'running', 'done', 'error', 'cancelled', 'interrupted'),
      workspaceDir: fc.constant('/tmp/ws'),
      summary: fc.constant(''),
      result: fc.constant(''),
      error: fc.constant(null),
      depth: fc.constant(0),
      resumeAttempts: fc.constant(0),
      maxResumes: fc.constant(1),
      hadExternalSideEffect: fc.constant(false),
      awaitingHuman: fc.constantFrom('none', 'approval', 'secret'),
      wakeStatus: fc.constant('none'),
      wakeMessageId: fc.constant(null),
      createdAt: fc.constant(1),
      startedAt: fc.constant(null),
      updatedAt: fc.constant(1),
      finishedAt: fc.constant(null),
    });

    const tableArb: fc.Arbitrary<SharedTableSummary> = fc.record({
      name: fc.stringMatching(/^[a-z][a-z0-9_]{1,20}$/),
      description: fc.oneof(fc.string({ maxLength: 120 }), fc.constant('evil \x1b[31mred\x1b[0m café — 日本語 ✦')),
      columns: fc.array(fc.record({ name: fc.stringMatching(/^[a-z][a-z0-9_]{1,10}$/), type: fc.constantFrom<'text' | 'number' | 'boolean' | 'json'>('text', 'number', 'boolean', 'json'), required: fc.boolean() }), { minLength: 1, maxLength: 6 }),
      rowCount: fc.integer({ min: 0, max: 1000 }),
      createdAt: fc.constant(1),
      updatedAt: fc.constant(1),
    });

    fc.assert(
      fc.property(
        fc.integer({ min: 40, max: 200 }),
        fc.boolean(),
        fc.array(taskArb, { maxLength: 8 }),
        tableArb,
        (w, isAscii, tasks, tbl) => {
          const strip = formatRoomTaskStrip(tasks, [A, B], w, isAscii);
          expect(width(strip)).toBeLessThanOrEqual(w);
          if (isAscii) expect(strip).toMatch(/^[\x20-\x7e]*$/);

          const summary = formatTableSummaryRow(tbl, w, isAscii);
          expect(width(summary)).toBeLessThanOrEqual(w);
          if (isAscii) expect(summary).toMatch(/^[\x20-\x7e]*$/);

          const row: SharedTableRow = {
            id: 'row_1',
            tableName: tbl.name,
            data: Object.fromEntries(tbl.columns.map((c) => [c.name, c.type === 'number' ? 42 : c.type === 'boolean' ? true : 'hello \x1b[32mgreen\x1b[0m café — 日本語 ✦'])),
            createdBy: 'bot',
            createdAt: 1,
            updatedAt: 1,
          };
          const line = formatTableRowLine(row, tbl.columns, w, isAscii);
          expect(width(line)).toBeLessThanOrEqual(w);
          if (isAscii) expect(line).toMatch(/^[\x20-\x7e]*$/);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('T opens Shared Tables globally, while T inside 4 Routines still opens Triggers', async () => {
    const s = setup({
      tables: [sampleTable],
      routines: [{ id: 'rt1', agentId: A.id, name: 'Morning', cron: '0 9 * * *', prompt: 'hi', enabled: true, lastRunAt: null, nextRunAt: null, createdAt: 1 }],
      triggers: [],
      triggerEvents: [],
    });
    // Press T outside Routines -> Shared tables overlay
    s.press('T');
    await settle(s.ctx);
    expect(s.m.overlays.at(-1)).toMatchObject({ kind: 'admin', a: { screen: 'shared-tables' } });
    expect(s.call('tables')).toHaveLength(1);
    s.press('escape');

    // Switch to 4 Routines and press T -> Triggers, NOT Shared tables
    s.press('4');
    await settle(s.ctx);
    s.press('T');
    await settle(s.ctx);
    const top = s.m.overlays.at(-1) as any;
    expect(top?.kind).toBe('admin');
    expect(top?.a?.screen).not.toBe('shared-tables');
  });

  it('inside a room overlay, ^t opens room tasks and ^k stops the room; live chat_task.* updates strip', async () => {
    const activeTask: ChatTask = {
      id: 'abc123def456',
      agentId: A.id,
      parentThreadId: `room:${room.id}`,
      roomId: room.id,
      taskNumber: 1,
      threadId: 'ptask:abc123def456',
      originMessageId: 'm1',
      title: 'Nova reply',
      prompt: 'hi',
      status: 'running',
      workspaceDir: '',
      summary: '',
      result: '',
      error: null,
      depth: 0,
      resumeAttempts: 0,
      maxResumes: 1,
      hadExternalSideEffect: false,
      awaitingHuman: 'none',
      wakeStatus: 'none',
      wakeMessageId: null,
      createdAt: 1,
      startedAt: 1,
      updatedAt: 1,
      finishedAt: null,
    };
    const s = setup({
      rooms: [room],
      roomMessages: { room, messages: [], running: true, typing: [A.id] },
      roomTasks: [activeTask],
      stopRoom: { stopped: 1 },
    });
    s.press('M');
    await settle(s.ctx);
    s.press('enter');
    await settle(s.ctx);
    expect(s.screen()).toContain('#1 Nøva ✦');

    // Live chat_task event updates room tasks strip
    onEvent(s.m, { type: 'chat_task.updated', task: { ...activeTask, awaitingHuman: 'approval' } }, s.ctx);
    expect(s.screen()).toContain('#1 Nøva ✦');

    // ^t opens room-tasks overlay
    s.press('ctrl+t');
    await settle(s.ctx);
    expect(s.m.overlays.at(-1)).toMatchObject({ kind: 'admin', a: { screen: `room-tasks:${room.id}` } });
    s.press('escape');

    // ^k stops the room
    s.press('ctrl+k');
    await settle(s.ctx);
    expect(s.call('stopRoom')).toHaveLength(1);
  });

  it('Shared Tables supports inspecting rows, confirming delete, and live tables_changed refresh', async () => {
    const s = setup({
      tables: [sampleTable],
      tableRows: { table: sampleTable, rows: sampleRows, total: 2 },
      deleteTableRow: { ok: true },
      deleteTable: { ok: true },
    });
    s.press('T');
    await settle(s.ctx);
    s.press('enter');
    await settle(s.ctx);
    expect(s.m.overlays.at(-1)).toMatchObject({ kind: 'admin', a: { screen: 'shared-table-rows:release_items' } });

    // Confirm delete row
    s.press('d');
    expect(s.m.overlays.at(-1)?.kind).toBe('confirm');
    s.press('y');
    await settle(s.ctx);
    expect(s.call('deleteTableRow')).toHaveLength(1);

    // Live tables_changed triggers reload
    const before = s.call('tableRows').length;
    onEvent(s.m, { type: 'tables_changed', tableName: 'release_items' }, s.ctx);
    await settle(s.ctx);
    expect(s.call('tableRows').length).toBeGreaterThan(before);
  });
});
