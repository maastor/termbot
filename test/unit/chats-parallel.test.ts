import { describe, expect, it } from 'vitest';
import type { Approval, ChatSummary, ChatTask, ChatTaskDetail, SecretRequest } from '../../src/api/types.js';
import { key, printable, type Key } from '../../src/term/input.js';
import { act, loadAll, onEvent, onHealth, onHello, update } from '../../src/state/update.js';
import { activeThread, type Model } from '../../src/state/model.js';
import { view } from '../../src/ui/view.js';
import { lineWidth } from '../../src/ui/wrap.js';
import { agent, fakeCtx, msg, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Ana', { title: 'Research assistant' });
const B = agent('Bo', { title: 'Code reviewer' });

const K = (id: string): Key => {
  const [mods, name] = id.includes('+') && id.length > 1 ? [id.split('+').slice(0, -1), id.split('+').pop()!] : [[], id];
  return key(name, { ctrl: mods.includes('ctrl'), alt: mods.includes('alt'), shift: mods.includes('shift') }, name.length === 1 && !mods.length ? name : undefined);
};

const mkChat = (agentId: string, id: string, title: string, over: Partial<ChatSummary> = {}): ChatSummary => ({
  id,
  agentId,
  threadId: id === 'main' ? `agent:${agentId}` : `chat:${id}`,
  title,
  main: id === 'main',
  archived: false,
  createdAt: NOW - 60_000,
  updatedAt: NOW - 10_000,
  lastMessageAt: NOW - 10_000,
  preview: '',
  messageCount: 2,
  running: false,
  ...over,
});

const mkTask = (agentId: string, parentThreadId: string, num: number, over: Partial<ChatTask> = {}): ChatTask => ({
  id: `task0000000${num}`.slice(-12),
  agentId,
  parentThreadId,
  taskNumber: num,
  threadId: `ptask:task0000000${num}`.slice(-18),
  originMessageId: `orig-${num}`,
  title: `Task number ${num}`,
  prompt: `Do work ${num}`,
  status: 'running',
  workspaceDir: `/tmp/maestro/workspace/tasks/task0000000${num}`,
  summary: '',
  result: '',
  error: null,
  depth: 1,
  resumeAttempts: 0,
  maxResumes: 1,
  hadExternalSideEffect: false,
  awaitingHuman: 'none',
  wakeStatus: 'none',
  wakeMessageId: null,
  createdAt: NOW - 30_000,
  startedAt: NOW - 25_000,
  updatedAt: NOW - 5_000,
  finishedAt: null,
  ...over,
});

function setup(
  o: Parameters<typeof onlineModel>[1] & { multipleChats?: boolean; parallelTasks?: boolean } = {},
  responses: Record<string, unknown> = {},
) {
  const m = onlineModel([A, B], { open: A.id, ...o });
  m.features.multipleChats = o.multipleChats !== false;
  m.features.parallelTasks = o.parallelTasks !== false;
  m.features.secrets = true;
  m.features.approvalPolicy = true;
  const ctx = fakeCtx(() => m, {
    allChats: { [A.id]: [mkChat(A.id, 'main', 'Main chat')] },
    agentChats: [mkChat(A.id, 'main', 'Main chat')],
    chatTasks: [],
    send: { ok: true, threadId: `agent:${A.id}` },
    ...responses,
  });
  const press = (...ids: string[]) => {
    for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : K(id) }, ctx);
  };
  const type = (s: string) => { for (const ch of s) press(ch); };
  const screen = () => view(m).toText();
  const assertFits = (t: string) => {
    for (const l of t.split('\n')) expect(lineWidth([{ text: l }])).toBeLessThanOrEqual(m.cols);
  };
  return { m, ctx, press, type, screen, assertFits };
}

describe('feature detection and legacy degradation', () => {
  it('detects multiple-chats and parallel-tasks from /api/health and degrades cleanly on older servers', async () => {
    const s = setup({ multipleChats: false, parallelTasks: false });
    expect(onHealth(s.m, { ok: true, version: '0.1.0', schemaVersion: 1, provider: 'mock', model: 'mock', checks: {}, features: ['multiple-chats', 'parallel-tasks'] }, s.ctx)).toBe(true);
    expect(s.m.features.multipleChats).toBe(true);
    expect(s.m.features.parallelTasks).toBe(true);

    // Older server without those flags
    const old = setup({ multipleChats: false, parallelTasks: false });
    old.m.running.add(`agent:${A.id}`);
    old.type('hello');
    old.press('enter');
    expect(old.m.toast?.text).toMatch(/still working/);
    expect(old.ctx.calls.some((c) => c.name === 'send')).toBe(false);

    // Slash commands & overlays degrade with friendly toast
    old.m.input = { text: '/chat', cursor: 5 };
    old.press('enter');
    expect(old.m.overlays).toHaveLength(0);
    expect(old.m.toast?.text).toMatch(/newer Maestro/);

    old.m.input = { text: '/task audit deps', cursor: 16 };
    old.press('enter');
    expect(old.m.toast?.text).toMatch(/newer Maestro/);
    expect(old.ctx.calls.some((c) => c.name === 'send')).toBe(false);
  });
});

describe('Multiple Chats: switcher, CRUD, drafts, cycling, routines', () => {
  const cMain = mkChat(A.id, 'main', 'Main chat', { preview: 'Main hello' });
  const cTrip = mkChat(A.id, 'chat12345678', 'Trip planning', { preview: 'Flights to Lisbon' });
  const cArch = mkChat(A.id, 'arch12345678', 'Old notes', { archived: true });

  it('shows active chat title in header, preserves per-chat drafts and selectedChat across switches', async () => {
    const s = setup({ cols: 120, rows: 36 }, {
      agentChats: (_id: string, archived: string) => (archived === 'yes' ? [cMain, cTrip, cArch] : [cMain, cTrip]),
      page: { messages: [msg(A, 'assistant', 'Welcome to Trip', { threadId: cTrip.threadId })], hasMore: false, oldestId: null },
    });
    s.m.chats[A.id] = [cMain, cTrip];
    expect(s.screen()).toContain('Main chat');

    // Type draft in Main chat
    s.type('draft for main');
    // Open Chats overlay via /chat
    s.m.input = { text: '/chat', cursor: 5 };
    // Save main draft first by putting it back and using c in chat focus
    s.m.input = { text: 'draft for main', cursor: 14 };
    s.press('escape'); // bots focus
    s.press('c');
    await settle(s.ctx);
    expect(s.m.overlays.at(-1)?.kind).toBe('chats');
    expect(s.screen()).toContain('Trip planning');

    // Select Trip planning and switch
    s.press('down', 'enter');
    await settle(s.ctx);
    expect(s.m.local.selectedChat[A.id]).toBe(cTrip.id);
    expect(activeThread(s.m)).toBe(cTrip.threadId);
    expect(s.m.input.text).toBe('');
    expect(s.screen()).toContain('Trip planning');
    expect(s.screen()).toContain('Welcome to Trip');

    // Type draft in Trip planning, then cycle back with [ in bots focus
    s.type('draft for trip');
    s.press('escape'); // bots focus
    s.press('[');
    expect(activeThread(s.m)).toBe(`agent:${A.id}`);
    expect(s.m.input.text).toBe('draft for main');

    // Cycle forward with ]
    s.press(']');
    expect(activeThread(s.m)).toBe(cTrip.threadId);
    expect(s.m.input.text).toBe('draft for trip');
  });

  it('supports create, rename, archive/unarchive, show archived toggle, delete, and protects Main chat', async () => {
    const created = mkChat(A.id, 'newchat00001', 'Sprint review');
    const s = setup({ cols: 100, rows: 30 }, {
      agentChats: (_id: string, archived: string) => (archived === 'yes' ? [cMain, cTrip, cArch] : [cMain, cTrip]),
      createChat: created,
      updateChat: { ...cTrip, title: 'Lisbon 2026' },
      deleteChat: { ok: true },
    });
    s.m.chats[A.id] = [cMain, cTrip];
    s.press('escape', 'c');
    await settle(s.ctx);

    // Main chat is protected against rename, archive, delete
    s.press('r');
    expect(s.m.toast?.text).toMatch(/Main chat cannot be renamed/);
    s.press('a');
    expect(s.m.toast?.text).toMatch(/Main chat cannot be archived/);
    s.press('d');
    expect(s.m.toast?.text).toMatch(/Main chat cannot be deleted/);

    // Rename Trip planning
    s.press('down', 'r');
    expect(s.m.overlays.at(-1)?.kind).toBe('form');
    const top = s.m.overlays.at(-1) as any;
    top.fields[0].value = { text: 'Lisbon 2026', cursor: 11 };
    s.press('enter');
    await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'updateChat')?.args).toEqual([A.id, cTrip.id, { title: 'Lisbon 2026' }]);

    // Archive Trip planning
    s.press('a');
    await settle(s.ctx);
    expect(s.ctx.calls.filter((c) => c.name === 'updateChat').at(-1)?.args).toEqual([A.id, cTrip.id, { archived: true }]);

    // Toggle Show archived (A)
    s.press('A');
    await settle(s.ctx);
    expect(s.screen()).toContain('Old notes');
    expect(s.screen()).toContain('archived');

    // Delete Trip planning (with confirm)
    s.press('d');
    expect(s.m.overlays.at(-1)?.kind).toBe('confirm');
    s.press('y');
    await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'deleteChat')?.args).toEqual([A.id, cTrip.id]);

    // Create new chat (n)
    s.press('n');
    expect(s.m.overlays.at(-1)?.kind).toBe('form');
    const nf = s.m.overlays.at(-1) as any;
    nf.fields[0].value = { text: 'Sprint review', cursor: 13 };
    s.press('enter');
    await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'createChat')?.args).toEqual([A.id, 'Sprint review']);
    expect(activeThread(s.m)).toBe(created.threadId);
  });

  it('supports target chat on Routines panel create/edit and renders target chat badge', async () => {
    const s = setup({ cols: 120, rows: 36 }, {
      routines: [{ id: 'r1', agentId: A.id, name: 'Morning', cron: '0 9 * * *', prompt: 'Brief me', enabled: true, chatId: cTrip.id, lastRunAt: null, nextRunAt: null, createdAt: NOW }],
      createRoutine: { id: 'r2', agentId: A.id, name: 'Trip check', cron: '', prompt: 'Check fares', enabled: true, chatId: cTrip.id, lastRunAt: null, nextRunAt: null, createdAt: NOW },
    });
    s.m.chats[A.id] = [cMain, cTrip];
    s.press('escape', '3');
    await settle(s.ctx);
    expect(s.screen()).toContain('→ Trip planning');

    s.press('n');
    const f = s.m.overlays.at(-1) as any;
    expect(f.fields.some((x: any) => x.key === 'chat')).toBe(true);
    f.fields[0].value = { text: 'Trip check', cursor: 10 };
    f.fields[1].value = { text: '', cursor: 0 };
    f.fields[2].value = { text: 'Check fares', cursor: 11 };
    f.fields[3].value = { text: 'Trip planning', cursor: 13 };
    s.press('enter');
    await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'createRoutine')?.args[0]).toMatchObject({ name: 'Trip check', chatId: cTrip.id });
  });
});

describe('Parallel Tasks: unlocked composer, 80x24 Task Strip, Tasks overlay, slash commands, transcript', () => {
  it('unlocks composer mid-run and sends /task, /steer #N, /stop #N, /stop all to server router', async () => {
    const s = setup({ cols: 120, rows: 36 });
    s.m.running.add(`agent:${A.id}`);

    // Mid-run normal message is NOT blocked
    s.type('quick question?');
    s.press('enter');
    await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'send')?.args.slice(0, 2)).toEqual([A.id, 'quick question?']);

    // /task <prompt>, /steer #1 <text>, /stop #1, /stop all go through send()
    for (const cmd of ['/task audit package.json', '/steer #1 focus on devDeps', '/stop #1', '/stop all']) {
      s.m.input = { text: cmd, cursor: cmd.length };
      s.press('enter');
    }
    await settle(s.ctx);
    const sent = s.ctx.calls.filter((c) => c.name === 'send').map((c) => c.args[1]);
    expect(sent).toEqual(['quick question?', '/task audit package.json', '/steer #1 focus on devDeps', '/stop #1', '/stop all']);

    // Plain /stop stops the active thread foreground run
    s.m.input = { text: '/stop', cursor: 5 };
    s.press('enter');
    await settle(s.ctx);
    expect(s.ctx.calls.some((c) => c.name === 'stop' && c.args[0] === A.id)).toBe(true);
  });

  it('renders 1-line Task Strip cleanly inside both 80x24 and 120x36 without overflow', () => {
    const t1 = mkTask(A.id, `agent:${A.id}`, 1, { title: 'Audit package.json dependencies', status: 'running' });
    const t2 = mkTask(A.id, `agent:${A.id}`, 2, { title: 'Write release changelog notes', status: 'queued' });
    const t3 = mkTask(A.id, `agent:${A.id}`, 3, { title: 'Check test coverage', status: 'done' });

    for (const [cols, rows] of [[80, 24], [120, 36]] as const) {
      const s = setup({ cols, rows });
      s.m.chatTasks[`agent:${A.id}`] = [t1, t2, t3];
      const screen = s.screen();
      s.assertFits(screen);
      expect(screen).toContain('Tasks:');
      expect(screen).toContain('#1');
      expect(screen).toContain('#2');
      expect(screen).toContain('(/tasks)');
      s.m.focus = 'chat';
      expect(s.screen()).toMatch(/\(t inspect\)|\(t\)/);
    }
  });

  it('Chat Tasks overlay inspects live transcript, steer log, workspace folder, steers and cancels', async () => {
    const t1 = mkTask(A.id, `agent:${A.id}`, 1, { title: 'Audit deps', status: 'running', workspaceDir: '/data/workspace/tasks/task00000001' });
    const detail: ChatTaskDetail = {
      task: t1,
      messages: [msg(A, 'assistant', 'Found 3 outdated packages', { threadId: t1.threadId })],
      steers: [{ id: 'st1', taskId: t1.id, userMessageId: 'u2', mode: 'redirect', content: 'Output markdown table', appliedAt: NOW - 1000, createdAt: NOW - 2000 }],
      files: [{ name: 'report.md', size: 120, dir: false }],
    };
    const s = setup({ cols: 80, rows: 24 }, {
      chatTasks: [t1],
      chatTaskDetail: detail,
      steerChatTask: { ok: true, task: t1, steer: { id: 'st2', taskId: t1.id, userMessageId: '', mode: 'redirect', content: 'Keep it brief', appliedAt: null, createdAt: NOW } },
      cancelChatTask: { ok: true, task: { ...t1, status: 'cancelled' } },
    });
    s.m.chatTasks[`agent:${A.id}`] = [t1];

    s.press('escape', 't');
    await settle(s.ctx);
    expect(s.m.overlays.at(-1)?.kind).toBe('chat-tasks');
    const listScreen = s.screen();
    s.assertFits(listScreen);
    expect(listScreen).toContain('Parallel tasks');
    expect(listScreen).toContain('#1');
    expect(listScreen).toContain('Audit deps');

    // Open detail view
    s.press('enter');
    await settle(s.ctx);
    const detScreen = s.screen();
    s.assertFits(detScreen);
    expect(detScreen).toContain('tasks/task00000001');
    expect(detScreen).toContain('Output markdown table');
    expect(detScreen).toContain('report.md');
    expect(detScreen).toContain('Found 3 outdated packages');

    // Steer via `s`
    s.press('s');
    const sf = s.m.overlays.at(-1) as any;
    expect(sf.kind).toBe('form');
    sf.fields[0].value = { text: 'Keep it brief', cursor: 13 };
    sf.fields[1].value = { text: 'redirect', cursor: 8 };
    s.press('enter');
    await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'steerChatTask')?.args).toEqual([A.id, 'main', t1.id, 'Keep it brief', 'redirect']);

    // Cancel via `x` opens confirmation before cancelling
    s.press('x');
    expect(s.m.overlays.at(-1)?.kind).toBe('confirm');
    expect(s.ctx.calls.find((c) => c.name === 'cancelChatTask')).toBeUndefined();
    s.press('y');
    await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'cancelChatTask')?.args).toEqual([A.id, 'main', t1.id]);

    // Esc steps back to list, then closes overlay
    s.press('escape');
    expect(s.m.overlays.at(-1)?.kind).toBe('chat-tasks');
    expect((s.m.overlays.at(-1) as any).detail).toBeNull();
    s.press('escape');
    expect(s.m.overlays).toHaveLength(0);
  });

  it('transcript skips meta.hidden internal wakes and renders -> #N route chips and <- #N reply headers', () => {
    const u1 = msg(A, 'user', 'Audit package.json', { id: 'u-1', meta: { route: { action: 'new_task', stage: 'rule', reason: 'idle_work', taskId: 't1', taskNumber: 1 } } });
    const hiddenWake = msg(A, 'user', '<task_result>internal wake</task_result>', { id: 'w-1', meta: { hidden: true, internalWake: true, kind: 'task_wake' } });
    const a1 = msg(A, 'assistant', 'Audit complete: 2 deps outdated.', { id: 'a-1', meta: { replyTo: { messageId: 'u-1', preview: 'Audit package.json', taskId: 't1', taskNumber: 1, status: 'done' } } });
    const s = setup({ cols: 100, rows: 30, messages: { [A.id]: [u1, hiddenWake, a1] } });
    const screen = s.screen();
    s.assertFits(screen);
    expect(screen).toContain('→ #1');
    expect(screen).toContain('↩ #1');
    expect(screen).toContain('Audit package.json');
    expect(screen).not.toContain('internal wake');
    expect(screen).not.toContain('<task_result>');
  });
});

describe('Security Finding #7: chat title, task #N, and via context on Approval & Secret cards', () => {
  it('surfaces chat title, Task #N, and via on inline approval bar, ^p overlay, and secret card', () => {
    const ap: Approval = {
      id: 'ap-sec7',
      agentId: A.id,
      threadId: 'ptask:task00000002',
      parentThreadId: `agent:${A.id}`,
      chatId: 'main',
      chatTitle: 'Main chat',
      taskId: 'task00000002',
      taskNumber: 2,
      taskTitle: 'Deploy check',
      via: { kind: 'agent_message', fromAgentId: B.id, fromAgentName: 'Bo', agentMessageId: 'am1' },
      tool: 'shell',
      args: { command: 'rm -rf /tmp/x' },
      reason: 'touches absolute path',
      createdAt: NOW,
      expiresAt: NOW + 600_000,
    };
    const s = setup({ cols: 100, rows: 30 });
    s.m.approvals = [ap];
    const barScreen = s.screen();
    s.assertFits(barScreen);
    expect(barScreen).toContain('Main chat');
    expect(barScreen).toContain('Task #2');
    expect(barScreen).toContain('via a message from Bo');

    // ^p approvals overlay also surfaces full context
    s.press('ctrl+p');
    const ovScreen = s.screen();
    s.assertFits(ovScreen);
    expect(ovScreen).toContain('Main chat');
    expect(ovScreen).toContain('Task #2');
    expect(ovScreen).toContain('via a message from Bo');

    // Approval from a DIFFERENT chat does NOT show on Main chat's inline bar
    s.press('escape');
    s.m.approvals = [{ ...ap, id: 'ap-other', parentThreadId: 'chat:otherchat001', chatId: 'otherchat001', chatTitle: 'Other chat' }];
    expect(s.screen()).not.toContain('Approval needed');

    // Secret card surfaces chat title, Task #3, and via
    const sec: SecretRequest = {
      id: 'sec-7',
      agentId: A.id,
      agentName: 'Ana',
      threadId: 'ptask:task00000003',
      parentThreadId: `agent:${A.id}`,
      chatId: 'main',
      chatTitle: 'Main chat',
      taskId: 'task00000003',
      taskNumber: 3,
      taskTitle: 'Fetch API',
      via: { kind: 'external_event', fromAgentName: 'GitHub webhook' },
      name: 'API_TOKEN',
      label: 'API token',
      origin: 'https://api.example.com',
      reason: 'authenticate request',
      createdAt: NOW,
      expiresAt: NOW + 600_000,
    };
    s.m.secrets = [sec];
    const secScreen = s.screen();
    s.assertFits(secScreen);
    expect(secScreen).toContain('Main chat');
    expect(secScreen).toContain('Task #3');
    expect(secScreen).toContain('via GitHub webhook');
  });
});

describe('SSE & reconnect parity: hello.activeTasks, chat_task, chat_route, chats_changed, bootId resync', () => {
  it('hydrates hello.activeTasks, handles live SSE events, and resyncs on bootId change', async () => {
    const t1 = mkTask(A.id, `agent:${A.id}`, 1, { status: 'running', title: 'Initial task' });
    const t2 = mkTask(A.id, `agent:${A.id}`, 2, { status: 'queued', title: 'Second task' });
    const s = setup({ cols: 100, rows: 30 }, {
      agents: [A, B],
      allChats: { [A.id]: [mkChat(A.id, 'main', 'Main chat')] },
      agentChats: [mkChat(A.id, 'main', 'Main chat'), mkChat(A.id, 'chat99999999', 'Synced chat')],
      chatTasks: [t2],
    });
    s.m.conn.everOnline = false;

    // First hello hydrates activeTasks and records bootId
    onHello(s.m, { bootId: 'boot-1', lastEventId: 'boot-1.1.100', running: [], approvals: [], activeTasks: [t1], replay: 'none' }, false, s.ctx);
    await settle(s.ctx);
    expect(s.m.lastBootId).toBe('boot-1');
    expect(s.m.chatTasks[`agent:${A.id}`]?.map((x) => x.id)).toContain(t1.id);

    // chat_task.created & chat_route SSE events
    onEvent(s.m, { type: 'chat_task.created', task: t2 }, s.ctx);
    expect(s.m.chatTasks[`agent:${A.id}`]?.map((x) => x.taskNumber)).toEqual([1, 2]);
    onEvent(s.m, { type: 'chat_route', threadId: `agent:${A.id}`, messageId: 'm-route', route: { action: 'new_task', stage: 'rule', reason: 'slash', taskId: t2.id, taskNumber: 2 } }, s.ctx);
    expect(s.m.routes['m-route']?.taskNumber).toBe(2);

    // chats_changed reloads agent chats
    onEvent(s.m, { type: 'chats_changed', agentId: A.id }, s.ctx);
    await settle(s.ctx);
    expect(s.m.chats[A.id]?.some((c) => c.title === 'Synced chat')).toBe(true);

    // Reconnect with a NEW bootId triggers full resync and replaces stale activeTasks
    const loadCountBefore = s.ctx.calls.filter((c) => c.name === 'agents').length;
    onHello(s.m, { bootId: 'boot-2', lastEventId: 'boot-2.1.200', running: [], approvals: [], activeTasks: [t2], replay: 'catchup' }, true, s.ctx);
    await settle(s.ctx);
    expect(s.m.lastBootId).toBe('boot-2');
    expect(s.ctx.calls.filter((c) => c.name === 'agents').length).toBeGreaterThan(loadCountBefore);
    expect(s.m.chatTasks[`agent:${A.id}`]?.map((x) => x.id)).toEqual([t2.id]);
    expect(s.m.toast?.text).toMatch(/Reconnected/);
  });
});
