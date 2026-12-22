import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Approval, ChatSummary, ChatTask, ChatTaskDetail, SecretRequest } from '../../src/api/types.js';
import { LocalStore } from '../../src/localstate.js';
import { Frame } from '../../src/term/frame.js';
import { key, printable, type Key } from '../../src/term/input.js';
import { Output } from '../../src/term/output.js';
import { osc9 } from '../../src/term/terminal.js';
import { sanitize, width } from '../../src/term/width.js';
import { loadPolicy } from '../../src/state/approvals.js';
import { agentHasRunningWork, loadTaskDetail, sortedTasksForThread, switchChat } from '../../src/state/chats.js';
import { hints } from '../../src/state/keymap.js';
import { activeThread, type Model } from '../../src/state/model.js';
import { answerFirstSecret, pendingSecretForOpen } from '../../src/state/secrets.js';
import { loadRun, loadThread, onEvent, openAgent, update, type Ctx } from '../../src/state/update.js';
import { sameDay } from '../../src/ui/format.js';
import { THEMES } from '../../src/ui/theme.js';
import { buildTranscript, prependTranscript } from '../../src/ui/transcript.js';
import { transcriptOf, view } from '../../src/ui/view.js';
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

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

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
  const screen = () => view(m).toText();
  return { m, ctx, press, screen };
}

describe('Slice 5b Security fixes & defense-in-depth', () => {
  it('Security #1: strips ANSI/OSC escape sequences before truncate() so approval commands cannot be hidden', () => {
    const pad = 'A'.repeat(90);
    const evilCmd = `\x1b]2;${pad}\x07\x1b[31mrm -rf /tmp/target\x1b[0m\nignored`;
    const ap: Approval = {
      id: 'ap-ansi',
      agentId: A.id,
      threadId: `agent:${A.id}`,
      parentThreadId: `agent:${A.id}`,
      chatId: 'main',
      chatTitle: `\x1b]0;${pad}\x07Main chat`,
      tool: 'shell',
      args: { command: evilCmd },
      reason: `\x1b[2Joutside workspace`,
      createdAt: NOW,
      expiresAt: NOW + 60_000,
    };
    const s = setup({ cols: 80, rows: 24 });
    s.m.approvals = [ap];
    const scr = s.screen();
    expect(scr).toContain('rm -rf /tmp/target');
    expect(scr).not.toContain(pad);
    expect(scr).not.toContain('\x1b');

    const f = new Frame(40, 1);
    f.text(0, 0, `\x1b]52;c;${pad}\x07hello\nworld`, {}, 20);
    expect(f.toText()).toBe('hello world');
  });

  it('Security #2: inline Approval & Secret cards include taskTitle, and ^p moves via onto line 3', () => {
    const ap: Approval = {
      id: 'ap-ctx',
      agentId: A.id,
      threadId: 'ptask:tk0000000002',
      parentThreadId: `agent:${A.id}`,
      chatId: 'main',
      chatTitle: 'Release planning',
      taskId: 'tk0000000002',
      taskNumber: 2,
      taskTitle: 'Audit deps',
      via: { kind: 'agent_message', fromAgentId: B.id, fromAgentName: 'Bo', agentMessageId: 'am-1' },
      tool: 'shell',
      args: { command: 'npm audit' },
      reason: 'network access',
      createdAt: NOW,
      expiresAt: NOW + 60_000,
    };
    const s = setup({ cols: 120, rows: 30 });
    s.m.approvals = [ap];
    const bar = s.screen();
    expect(bar).toContain('Task #2: Audit deps');

    // ^p overlay keeps Task #2: Audit deps on line 1 and shows via on line 3 (even at 84 cols)
    s.m.cols = 88;
    s.press('ctrl+p');
    const ov = s.screen();
    expect(ov).toContain('Task #2: Audit deps');
    expect(ov).toContain('via a message from Bo');

    // Secret card includes taskTitle
    s.press('escape');
    s.m.approvals = [];
    const sec: SecretRequest = {
      id: 'sec-ctx',
      agentId: A.id,
      agentName: 'Ana',
      threadId: 'ptask:tk0000000003',
      parentThreadId: `agent:${A.id}`,
      chatId: 'main',
      chatTitle: 'Release planning',
      taskId: 'tk0000000003',
      taskNumber: 3,
      taskTitle: 'Fetch metrics',
      name: 'API_KEY',
      label: 'API key',
      reason: 'auth',
      createdAt: NOW,
      expiresAt: NOW + 60_000,
    };
    s.m.secrets = [sec];
    expect(s.screen()).toContain('Task #3: Fetch metrics');
  });

  it('Security #3: isolates Main-chat secrets from side chats, prioritizes open chat in S, and ^p Enter switches to Main chat', async () => {
    const cMain = mkChat(A.id, 'main', 'Main chat');
    const cSide = mkChat(A.id, 'side00000001', 'Side chat');
    const s = setup({ cols: 100, rows: 30 });
    s.m.chats[A.id] = [cMain, cSide];
    s.m.local.selectedChat[A.id] = cSide.id;

    const mainSec: SecretRequest = {
      id: 'sec-main',
      agentId: A.id,
      agentName: 'Ana',
      threadId: `agent:${A.id}`,
      name: 'MAIN_TOKEN',
      label: 'Main token',
      reason: 'main only',
      createdAt: NOW,
      expiresAt: NOW + 60_000,
    };
    const sideSec: SecretRequest = {
      id: 'sec-side',
      agentId: A.id,
      agentName: 'Ana',
      threadId: cSide.threadId,
      parentThreadId: cSide.threadId,
      chatId: cSide.id,
      chatTitle: 'Side chat',
      name: 'SIDE_TOKEN',
      label: 'Side token',
      reason: 'side only',
      createdAt: NOW + 1,
      expiresAt: NOW + 60_000,
    };
    // Main secret must NOT leak into Side chat
    s.m.secrets = [mainSec];
    expect(pendingSecretForOpen(s.m)).toBeNull();

    // When both exist, S prioritizes the open chat's secret (sideSec)
    s.m.secrets = [mainSec, sideSec];
    answerFirstSecret(s.m, s.ctx);
    const formOv = s.m.overlays.at(-1);
    expect(formOv?.kind).toBe('form');
    if (formOv?.kind === 'form') expect(formOv.tag).toBe('secret:sec-side');
    s.m.overlays = [];

    // ^p Enter on a Main-chat approval while on Side chat switches to Main chat
    s.m.approvals = [{
      id: 'ap-main',
      agentId: A.id,
      threadId: `agent:${A.id}`,
      parentThreadId: `agent:${A.id}`,
      chatId: 'main',
      chatTitle: 'Main chat',
      tool: 'shell',
      args: { command: 'ls' },
      reason: 'test',
      createdAt: NOW,
      expiresAt: NOW + 60_000,
    }];
    s.press('ctrl+p', 'enter');
    await settle(s.ctx);
    expect(activeThread(s.m)).toBe(`agent:${A.id}`);
    expect(s.m.local.selectedChat[A.id]).toBeUndefined();
  });

  it('Security #5: c, [, ], t in bots focus target botCursor instead of openId', async () => {
    const bMain = mkChat(B.id, 'main', 'Main chat');
    const bSide = mkChat(B.id, 'bside0000001', 'Bo side');
    const s = setup({ cols: 120, rows: 36 }, {
      agentChats: (id: string) => (id === B.id ? [bMain, bSide] : [mkChat(A.id, 'main', 'Main chat')]),
    });
    s.m.chats[B.id] = [bMain, bSide];
    s.m.focus = 'bots';
    s.m.openId = A.id;
    s.m.botCursor = B.id;

    s.press('c');
    await settle(s.ctx);
    expect(s.m.overlays.at(-1)).toMatchObject({ kind: 'chats', agentId: B.id });
    s.press('escape');

    s.press('t');
    await settle(s.ctx);
    expect(s.m.overlays.at(-1)).toMatchObject({ kind: 'chat-tasks', agentId: B.id });
    s.press('escape');

    s.press(']');
    expect(s.m.openId).toBe(B.id);
    expect(activeThread(s.m)).toBe(bSide.threadId);
  });

  it('Security defense-in-depth: strips controls from OSC 8 links & osc9, guards LocalStore selectedChat and non-array loadThread', async () => {
    const scr = new Output({ color: 24, unicode: true, links: true, sync: false, kitty: false, osc52: true, notify: true, tmux: false } as any);
    const f = new Frame(10, 1);
    f.text(0, 0, 'open', { link: 'https://example.com/\x07\x1b[31m\x9b2J' });
    const out = scr.render(f);
    expect(out).toContain('\x1b]8;;https://example.com/[31m2J\x1b\\');

    expect(osc9('hi\x9b2J\x85there')).toBe('\x1b]9;hi 2J there\x07');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-local-'));
    const file = path.join(tmp, 'local.json');
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      servers: {
        'http://127.0.0.1:1': { selectedChat: ['bad'] },
        'http://127.0.0.1:2': { selectedChat: { ok: 'c1', badNum: 123, badObj: {} } },
      },
    }));
    const store = new LocalStore(file);
    expect(store.forServer('http://127.0.0.1:1').selectedChat).toEqual({});
    expect(store.forServer('http://127.0.0.1:2').selectedChat).toEqual({ ok: 'c1' });
    fs.rmSync(tmp, { recursive: true, force: true });

    const s = setup({}, { page: { messages: null, hasMore: false, oldestId: null } });
    loadThread(s.m, A.id, s.ctx, 'main');
    await settle(s.ctx);
    expect(s.m.threads[`agent:${A.id}`]?.messages).toEqual([]);
  });
});

describe('Slice 5b Design Critic surgical fixes', () => {
  it('Design #1, #2, #4, #7, #8: task detail renders running tool summary, matches visible count, confirms x, sorts awaitingHuman first, shows cursor & % badge', async () => {
    const tRunning = mkTask(A.id, `agent:${A.id}`, 1, { title: '/task run: build app', status: 'running', awaitingHuman: 'none' });
    const tApproval = mkTask(A.id, `agent:${A.id}`, 2, { title: 'run: deploy prod', status: 'running', awaitingHuman: 'approval' });
    const tCancelled = mkTask(A.id, `agent:${A.id}`, 3, { title: 'aborted job', status: 'cancelled' });
    const detail: ChatTaskDetail = {
      task: tApproval,
      messages: [
        msg(A, 'user', 'Deploy prod', { threadId: tApproval.threadId }),
        msg(A, 'assistant', '', { threadId: tApproval.threadId }), // empty tool-call stub -> excluded from count
        msg(A, 'tool', '', { threadId: tApproval.threadId, name: 'shell', meta: { args: { command: 'deploy.sh' }, status: 'running' } }),
        ...Array.from({ length: 20 }, (_, i) => msg(A, 'assistant', `Step line ${i + 1}`, { threadId: tApproval.threadId })),
      ],
      steers: [],
      files: [],
    };
    const s = setup({ cols: 100, rows: 24 }, {
      chatTasks: [tRunning, tApproval, tCancelled],
      chatTaskDetail: detail,
      cancelChatTask: { ok: true, task: { ...tApproval, status: 'cancelled' } },
    });
    s.m.chatTasks[`agent:${A.id}`] = [tRunning, tApproval, tCancelled];

    // Design #3, #4, #5: Task Strip sorts #2 (approval) before #1, strips /task and run:, omits cancelled, shows (/tasks) in input focus
    const stripInput = s.screen();
    expect(stripInput.indexOf('#2')).toBeLessThan(stripInput.indexOf('#1'));
    expect(stripInput).not.toContain('aborted job');
    expect(stripInput).not.toContain('/task ');
    expect(stripInput).not.toContain('run:');
    expect(stripInput).toContain('(/tasks)');
    expect(hints('bots').some((h) => h.key === 'c' && h.desc === 'chats')).toBe(true);
    expect(hints('chat').some((h) => h.key === 'c' && h.desc === 'chats')).toBe(true);

    // Open Chat Tasks overlay: sorted #2 first, ▸ cursor on selected row
    s.m.focus = 'chat';
    s.press('t');
    await settle(s.ctx);
    expect(sortedTasksForThread(s.m, `agent:${A.id}`).map((x) => x.taskNumber)).toEqual([2, 1, 3]);
    const listScr = s.screen();
    expect(listScr).toContain('▸ ');
    expect(listScr.indexOf('#2')).toBeLessThan(listScr.indexOf('#1'));

    // x in list view asks confirmation before cancelling
    s.press('x');
    expect(s.m.overlays.at(-1)).toMatchObject({ kind: 'confirm', title: 'Cancel Task #2?', danger: true });
    s.press('n');
    expect(s.ctx.calls.some((c) => c.name === 'cancelChatTask')).toBe(false);

    // Enter opens detail: empty tool renders toolSummary [running], count excludes empty assistant stub, % scroll badge shown
    s.press('enter');
    await settle(s.ctx);
    const detScr = s.screen();
    expect(detScr).toContain('Live transcript (22 msgs)');
    expect(detScr).toContain('deploy.sh');
    expect(detScr).toContain('[running]');
    expect(detScr).toMatch(/\d+%/);
  });

  it('Design #6, #7, #8: Approval card strips policy suffix and uses compact <68 footer; Chats overlay shows main-protected footer & ▸ cursor', async () => {
    // At cols=100 (split pane), right pane is ~63 cols so approval input box is <68 cols -> compact footer
    const s = setup({ cols: 100, rows: 24 }, {
      agentChats: [mkChat(A.id, 'main', 'Main chat'), mkChat(A.id, 'c2', 'Side')],
      approvalPolicy: { effective: { label: 'Balanced (Settings default)' } },
    });
    s.m.approvals = [{
      id: 'ap-compact',
      agentId: A.id,
      threadId: `agent:${A.id}`,
      parentThreadId: `agent:${A.id}`,
      chatId: 'main',
      chatTitle: 'Main chat',
      tool: 'shell',
      args: { command: 'ls /etc' },
      reason: 'Outside workspace (Balanced)',
      createdAt: NOW,
      expiresAt: NOW + 60_000,
    }];
    expect(s.screen()).toContain('^p review');
    s.press('ctrl+p', 'enter');
    await settle(s.ctx);
    expect(s.m.requestFocus?.id).toBe('ap-compact');
    const scr = s.screen();
    expect(scr).toContain('Outside workspace');
    expect(scr).not.toContain('(Balanced)');
    expect(scr).toContain('y once · A bot · g all · n deny · esc');

    s.m.approvals = [];
    s.m.chats[A.id] = [mkChat(A.id, 'main', 'Main chat'), mkChat(A.id, 'c2', 'Side')];
    s.m.cols = 100;
    s.m.focus = 'bots';
    s.press('c');
    await settle(s.ctx);
    const chatsMain = s.screen();
    expect(chatsMain).toContain('▸ ');
    expect(chatsMain).toContain('(main protected)');
    s.press('down');
    expect(s.screen()).toContain('r rename');
  });
});

describe('Slice 5b Change Reviewer bug fixes (#1–#7)', () => {
  it('CR #1: stale c.running does not keep agentHasRunningWork or Chats overlay spinner stuck after completion', () => {
    const cMain = mkChat(A.id, 'main', 'Main chat', { running: true });
    const s = setup({ cols: 100, rows: 30 });
    s.m.chats[A.id] = [cMain];
    expect(agentHasRunningWork(s.m, A.id)).toBe(false);
    s.m.overlays.push({ kind: 'chats', agentId: A.id, idx: 0, showArchived: false, items: [cMain], loading: false });
    const scr = s.screen();
    expect(scr).not.toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Main chat/);
  });

  it('CR #2: remote chat delete/archive cleans thread/tasks/draft/overlay and restores Main draft without leak', async () => {
    const cMain = mkChat(A.id, 'main', 'Main chat');
    const cSide = mkChat(A.id, 'side00000001', 'Secret project');
    const s = setup({ cols: 100, rows: 30 }, {
      agentChats: [cMain],
    });
    s.m.chats[A.id] = [cMain, cSide];
    s.m.local.selectedChat[A.id] = cSide.id;
    s.m.drafts[`agent:${A.id}`] = 'MAIN_SAFE_DRAFT';
    s.m.input = { text: 'SECRET_SIDE_DRAFT', cursor: 17 };
    s.m.attachments = [{ name: 'a.png', dataUrl: 'data:image/png;base64,AA', size: 10 }];
    s.m.threads[cSide.threadId] = { messages: [msg(A, 'user', 'hi', { id: 'm-side', threadId: cSide.threadId })], hasMore: false, oldestId: null, loaded: true, loading: false, loadingOlder: false };
    s.m.routes['m-side'] = { action: 'new_task', stage: 'rule', reason: 'slash', taskNumber: 1 };
    s.m.chatTasks[cSide.threadId] = [mkTask(A.id, cSide.threadId, 1)];
    s.m.overlays.push({ kind: 'chat-tasks', agentId: A.id, threadId: cSide.threadId, chatId: cSide.id, idx: 0, detail: null, detailLoading: false, detailScroll: 0 });

    onEvent(s.m, { type: 'chats_changed', agentId: A.id }, s.ctx);
    await settle(s.ctx);

    expect(activeThread(s.m)).toBe(`agent:${A.id}`);
    expect(s.m.input.text).toBe('MAIN_SAFE_DRAFT');
    expect(s.m.attachments).toEqual([]);
    expect(s.m.threads[cSide.threadId]).toBeUndefined();
    expect(s.m.chatTasks[cSide.threadId]).toBeUndefined();
    expect(s.m.routes['m-side']).toBeUndefined();
    expect(s.m.overlays.some((o) => o.kind === 'chat-tasks')).toBe(false);
    expect(s.ctx.calls.some((c) => c.name === 'approvalPolicy')).toBe(true);
  });

  it('CR #3: bare /stop delegates when parallel tasks run, toasts when idle; legacy /cancel and /steer never send literal text', async () => {
    // Active parallel task with idle foreground: bare /stop forwards to send()
    const s = setup();
    s.m.chatTasks[`agent:${A.id}`] = [mkTask(A.id, `agent:${A.id}`, 1)];
    s.m.input = { text: '/stop', cursor: 5 };
    s.press('enter');
    await settle(s.ctx);
    expect(s.ctx.calls.filter((c) => c.name === 'send').map((c) => c.args[1])).toContain('/stop');

    // Idle chat (no running turn, no active task): bare /stop toasts
    s.m.chatTasks[`agent:${A.id}`] = [];
    s.m.input = { text: '/stop', cursor: 5 };
    s.press('enter');
    expect(s.m.toast?.text).toBe('Nothing is running in this chat.');

    // Parallel server bare /steer toasts usage
    s.m.input = { text: '/steer', cursor: 6 };
    s.press('enter');
    expect(s.m.toast?.text).toBe('Usage: /steer #N <instruction>');

    // Legacy server bare /cancel and /steer are blocked cleanly
    const old = setup({ parallelTasks: false });
    old.m.input = { text: '/cancel', cursor: 7 };
    old.press('enter');
    expect(old.m.toast?.text).toMatch(/newer Maestro/);
    old.m.input = { text: '/steer', cursor: 6 };
    old.press('enter');
    expect(old.m.toast?.text).toMatch(/newer Maestro/);
    expect(old.ctx.calls.some((c) => c.name === 'send')).toBe(false);
  });

  it('CR #4: failed send() after switching chats does not clobber the newly active chat composer', async () => {
    const sendDef = deferred<any>();
    const cMain = mkChat(A.id, 'main', 'Main chat');
    const cSide = mkChat(A.id, 'side00000001', 'Side chat');
    const s = setup({}, { send: () => sendDef.promise });
    s.m.chats[A.id] = [cMain, cSide];
    s.m.input = { text: 'PRIVATE_MAIN_MSG', cursor: 16 };
    s.press('enter');

    switchChat(s.m, A.id, cSide.id, s.ctx, true);
    expect(s.m.input.text).toBe('');

    sendDef.reject(new Error('network down'));
    await settle(s.ctx);
    expect(s.m.input.text).toBe('');
    expect(s.m.drafts[`agent:${A.id}`]).toBe('PRIVATE_MAIN_MSG');
  });

  it('CR #5: async race guards drop stale loadTaskDetail, reloadChatsOverlay, loadRun, and loadPolicy responses', async () => {
    const d1 = deferred<ChatTaskDetail>();
    const d2 = deferred<ChatTaskDetail>();
    const t1 = mkTask(A.id, `agent:${A.id}`, 1);
    const t2 = mkTask(A.id, `agent:${A.id}`, 2);
    const archDef = deferred<ChatSummary[]>();
    const activeDef = deferred<ChatSummary[]>();
    const cMain = mkChat(A.id, 'main', 'Main chat');
    const cArch = mkChat(A.id, 'arch00000001', 'Archived', { archived: true });
    const polSide = deferred<any>();
    const polMain = deferred<any>();
    const runSide = deferred<any>();
    const runMain = deferred<any>();

    const s = setup({}, {
      chatTaskDetail: (_a: string, _c: string, tid: string) => (tid === t1.id ? d1.promise : d2.promise),
      agentChats: (_a: string, arch: string) => (arch === 'yes' ? archDef.promise : activeDef.promise),
      approvalPolicy: (_a: string, th?: string) => (th === 'chat:side00000001' ? polSide.promise : polMain.promise),
      get: (p: string) => (p.includes('side00000001') ? runSide.promise : runMain.promise),
    });

    // 1. loadTaskDetail out-of-order + Esc close
    const flush = () => new Promise((r) => setTimeout(r, 0));
    const ov: Extract<Model['overlays'][number], { kind: 'chat-tasks' }> = {
      kind: 'chat-tasks', agentId: A.id, threadId: `agent:${A.id}`, chatId: 'main', idx: 0, detail: null, detailLoading: false, detailScroll: 0,
    };
    s.m.overlays.push(ov);
    loadTaskDetail(s.m, ov, t1.id, s.ctx);
    loadTaskDetail(s.m, ov, t2.id, s.ctx);
    d2.resolve({ task: t2, messages: [], steers: [], files: [] });
    await flush();
    expect(ov.detail?.task.id).toBe(t2.id);
    d1.resolve({ task: t1, messages: [], steers: [], files: [] });
    await flush();
    expect(ov.detail?.task.id).toBe(t2.id);
    s.m.overlays = [];

    // 2. reloadChatsOverlay out-of-order A toggle
    const cOv: Extract<Model['overlays'][number], { kind: 'chats' }> = {
      kind: 'chats', agentId: A.id, idx: 0, showArchived: false, items: [cMain], loading: false,
    };
    s.m.overlays.push(cOv);
    s.press('A'); // showArchived -> true (fires archDef)
    s.press('A'); // showArchived -> false (fires activeDef)
    activeDef.resolve([cMain]);
    await flush();
    archDef.resolve([cMain, cArch]);
    await flush();
    expect(cOv.showArchived).toBe(false);
    expect(s.m.chats[A.id]?.some((c) => c.archived)).toBe(false);
    s.m.overlays = [];

    // 3. loadPolicy & loadRun out-of-order across chat switch
    s.m.local.selectedChat[A.id] = 'side00000001';
    loadPolicy(s.m, s.ctx, A.id);
    loadRun(s.m, A.id, s.ctx);
    delete s.m.local.selectedChat[A.id];
    loadPolicy(s.m, s.ctx, A.id);
    loadRun(s.m, A.id, s.ctx);
    polMain.resolve({ effective: { label: 'Balanced (main)' } });
    runMain.resolve({ effective: { provider: 'mock', model: 'main-m' }, layers: {}, sources: {} });
    await flush();
    polSide.resolve({ effective: { label: 'Autonomous (side)' } });
    runSide.resolve({ effective: { provider: 'mock', model: 'side-m' }, layers: {}, sources: {} });
    await flush();
    expect(s.m.policy[A.id]).toBe('Balanced (main)');

    // 4. openAgent reloads runSettings when multipleChats is enabled even if already loaded
    const callsBefore = s.ctx.calls.filter((c) => c.name === 'get').length;
    openAgent(s.m, A.id, s.ctx, false);
    expect(s.ctx.calls.filter((c) => c.name === 'get').length).toBeGreaterThan(callsBefore);
  });

  it('CR #6 & #7: switchChat clears unread, mouse wheel clamps o.idx, side-chat approval notifies, setAgents prunes removed agents', async () => {
    const cMain = mkChat(A.id, 'main', 'Main chat');
    const cSide = mkChat(A.id, 'side00000001', 'Side chat');
    const s = setup({}, { agents: [A] });
    s.m.chats[A.id] = [cMain, cSide];
    s.m.chats[B.id] = [mkChat(B.id, 'main', 'Main chat')];
    s.m.chatTasks[`agent:${B.id}`] = [mkTask(B.id, `agent:${B.id}`, 1)];
    s.m.unread[A.id] = 3;

    // switchChat clears unread
    switchChat(s.m, A.id, cSide.id, s.ctx, true);
    expect(s.m.unread[A.id]).toBe(0);

    // Side-chat approval notifies when viewing Main chat of the same focused bot
    switchChat(s.m, A.id, 'main', s.ctx, true);
    s.m.termFocused = true;
    const notesBefore = s.ctx.notified.length;
    onEvent(s.m, {
      type: 'approval_request',
      approval: {
        id: 'ap-side-notify',
        agentId: A.id,
        threadId: 'ptask:tk0000000009',
        parentThreadId: cSide.threadId,
        chatId: cSide.id,
        chatTitle: 'Side chat',
        tool: 'shell',
        args: { command: 'echo hi' },
        reason: 'needs ok',
        createdAt: NOW,
        expiresAt: NOW + 60_000,
      },
    }, s.ctx);
    expect(s.ctx.notified.length).toBe(notesBefore + 1);

    // Mouse wheel clamps o.idx to list length - 1 in chats and chat-tasks overlays
    const cOv: Extract<Model['overlays'][number], { kind: 'chats' }> = {
      kind: 'chats', agentId: A.id, idx: 0, showArchived: false, items: [cMain, cSide], loading: false,
    };
    s.m.overlays.push(cOv);
    for (let i = 0; i < 6; i++) update(s.m, { type: 'mouse', action: 'wheeldown', x: 10, y: 10, button: 0 }, s.ctx);
    expect(cOv.idx).toBe(1);
    s.m.overlays = [];

    // setAgents (via agents_changed) prunes deleted agent B's chats & chatTasks
    onEvent(s.m, { type: 'agents_changed' }, s.ctx);
    await settle(s.ctx);
    expect(s.m.chats[B.id]).toBeUndefined();
    expect(s.m.chatTasks[`agent:${B.id}`]).toBeUndefined();
  });
});

describe('Slice 6 QA regression fixes (approval provenance + 10k transcript perf)', () => {
  it('Approval card preserves full policy provenance when space allows and falls back to short label on narrow task cards', () => {
    // 1. No chat/task context (legacy maestro-v2 shape): full provenance shown at 120x36 and 80x24
    for (const [cols, rows] of [[120, 36], [80, 24]] as const) {
      const s = setup({ cols, rows });
      s.m.policy[A.id] = 'Balanced (set for this bot)';
      s.m.approvals = [{
        id: 'ap-prov',
        agentId: A.id,
        threadId: `agent:${A.id}`,
        tool: 'run_shell',
        args: { command: 'npm test' },
        reason: 'run the tests',
        createdAt: NOW,
        expiresAt: NOW + 60_000,
      }];
      const scr = s.screen();
      expect(scr).toContain('Balanced (set for this bot)');
      expect(scr).toContain('run the tests');
    }

    // 2. Short chat context at 120x36 still keeps full provenance alongside chat title
    const sWide = setup({ cols: 120, rows: 36 });
    sWide.m.policy[A.id] = 'Balanced (set for this bot)';
    sWide.m.approvals = [{
      id: 'ap-wide',
      agentId: A.id,
      threadId: `agent:${A.id}`,
      parentThreadId: `agent:${A.id}`,
      chatId: 'main',
      chatTitle: 'Main chat',
      tool: 'shell',
      args: { command: 'ls' },
      reason: 'outside workspace (Balanced)',
      createdAt: NOW,
      expiresAt: NOW + 60_000,
    }];
    const wideScr = sWide.screen();
    expect(wideScr).toContain('Main chat');
    expect(wideScr).toContain('Balanced (set for this bot)');
    expect(wideScr).not.toContain('(Balanced)');

    // 3. Task context at 120x24 falls back from full provenance to short policy label so Task #2: Audit deps stays intact
    const sNarrow = setup({ cols: 120, rows: 24 });
    sNarrow.m.policy[A.id] = 'Balanced (set for this bot)';
    sNarrow.m.approvals = [{
      id: 'ap-narrow',
      agentId: A.id,
      threadId: 'ptask:tk0000000002',
      parentThreadId: `agent:${A.id}`,
      chatId: 'main',
      chatTitle: 'Release',
      taskId: 'tk0000000002',
      taskNumber: 2,
      taskTitle: 'Audit deps',
      via: { kind: 'agent_message', fromAgentId: B.id, fromAgentName: 'Bo', agentMessageId: 'am-1' },
      tool: 'shell',
      args: { command: '\x1b[31mnpm audit\x1b[0m' },
      reason: 'network access (Balanced)',
      createdAt: NOW,
      expiresAt: NOW + 60_000,
    }];
    const narrowScr = sNarrow.screen();
    expect(narrowScr).toContain('Task #2: Audit deps');
    expect(narrowScr).toContain('Balanced');
    expect(narrowScr).not.toContain('set for this bot');
    expect(narrowScr).toContain('via a message from Bo');
    expect(narrowScr).toContain('npm audit');
    expect(narrowScr).not.toContain('\x1b');
    expect(narrowScr).not.toContain('(Balanced)');
  });

  it('sanitize() fast path preserves clean multiline text and still strips ANSI/OSC/C1 escapes', () => {
    const clean = 'Line one\nLine two with **markdown** and emoji 🚀';
    expect(sanitize(clean)).toBe(clean);
    expect(sanitize('a\tb\x1b[31mred\x1b[0m\x1b]0;title\x07\x9b2J\x00end')).toBe('a    bredend');
    expect(width(' • ')).toBe(3);
    expect(width('•')).toBe(1);
    expect(sameDay(NOW, NOW - 1000)).toBe(true);
    expect(sameDay(NOW, NOW - 2 * 86_400_000)).toBe(false);
  });

  it('prependTranscript matches full buildTranscript bit-for-bit across same-day and multi-day joins and respects mutations', () => {
    const t0 = NOW - 600 * 10 * 60_000; // spans ~4 days (same-day and cross-day boundaries)
    const all = Array.from({ length: 600 }, (_, i) => msg(
      A,
      i % 2 ? 'assistant' : 'user',
      i % 2 ? `Reply **${i}** with a [link](https://example.com/${i}) and wrapping copy.\n\n- item one\n- item two` : `Question ${i}?`,
      { id: `p-${i}`, createdAt: t0 + i * 10 * 60_000 },
    ));
    const opts = {
      theme: Object.values(THEMES)[0],
      width: 80,
      agent: A,
      agentsById: new Map([[A.id, A]]),
      expanded: {},
      running: false,
      frame: 0,
      now: NOW,
      ascii: false,
      spriteMode: 'color' as const,
    };

    // Build via 3x200 incremental prepends
    let tr = buildTranscript(all.slice(400), opts);
    tr = prependTranscript(all.slice(200, 400), tr, all[400], opts)!;
    expect(tr).not.toBeNull();
    tr = prependTranscript(all.slice(0, 200), tr, all[200], opts)!;
    expect(tr).not.toBeNull();

    const full = buildTranscript(all, opts);
    expect(tr.lines).toEqual(full.lines);
    expect(tr.blocks).toEqual(full.blocks);

    // transcriptOf() uses incremental prepend on new prepended array AND still catches in-place mutation
    const s = setup({ cols: 120, rows: 36 });
    const thId = `agent:${A.id}`;
    s.m.threads[thId] = { messages: all.slice(400), hasMore: true, oldestId: all[400].id, loaded: true, loading: false, loadingOlder: false };
    transcriptOf(s.m, A.id, 80);
    s.m.threads[thId].messages = [...all.slice(200, 400), ...s.m.threads[thId].messages];
    const inc = transcriptOf(s.m, A.id, 80);
    expect(inc.blocks.length).toBe(400);
    // Mutate a suffix message in-place and verify transcriptOf() reflects it
    s.m.threads[thId].messages[399] = { ...s.m.threads[thId].messages[399], content: 'MUTATED_TAIL' };
    const afterMut = transcriptOf(s.m, A.id, 80);
    expect(afterMut.blocks.at(-1)?.text).toBe('MUTATED_TAIL');
  });
});
