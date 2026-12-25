import { describe, expect, it } from 'vitest';
import type { ChatSummary } from '../../src/api/types.js';
import { commands } from '../../src/state/commands.js';
import { MAIN_CHAT_ID, selectedChatId, VIEWS, activeThread } from '../../src/state/model.js';
import { sideChatsForAgent } from '../../src/state/chats.js';
import { update } from '../../src/state/update.js';
import { key, printable, type Key } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { lineWidth } from '../../src/ui/wrap.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Alpha', { title: 'Main bot' });
const B = agent('Beta', { title: 'Other bot' });

const K = (id: string): Key => (id.length === 1 ? printable(id) : key(id));

const mkChat = (agentId: string, id: string, title: string, over: Partial<ChatSummary> = {}): ChatSummary => ({
  id,
  agentId,
  threadId: id === MAIN_CHAT_ID ? `agent:${agentId}` : `chat:${id}`,
  title,
  main: id === MAIN_CHAT_ID,
  archived: false,
  createdAt: NOW - 300_000,
  updatedAt: NOW - 60_000,
  lastMessageAt: NOW - 60_000,
  preview: '',
  messageCount: 3,
  running: false,
  ...over,
});

function setup(
  o: Parameters<typeof onlineModel>[1] & { multipleChats?: boolean; identity?: boolean } = {},
  responses: Record<string, unknown> = {},
) {
  const m = onlineModel([A, B], { open: A.id, cols: 120, rows: 32, ...o });
  m.focus = 'chat';
  m.features.multipleChats = o.multipleChats !== false;
  m.features.identity = o.identity === true;
  const ctx = fakeCtx(() => m, {
    agentChats: [mkChat(A.id, MAIN_CHAT_ID, 'Main chat')],
    tasks: [],
    routines: [],
    memory: [],
    skills: [],
    workspace: { type: 'dir', path: '.', root: '/tmp', entries: [] },
    providers: { providers: [], default: { provider: 'mock', model: 'mock' } },
    settings: { provider: 'mock', model: 'mock', shellApproval: 'ask', timezone: 'UTC', maxSteps: '10', workspaceDir: '/tmp', skillsDir: '/tmp', tools: [] },
    identity: { agentId: A.id, files: [] },
    page: { messages: [], hasMore: false, oldestId: null },
    ...responses,
  });
  const press = (...ids: string[]) => {
    for (const id of ids) update(m, { type: 'key', key: K(id) }, ctx);
  };
  const screen = () => view(m).toText();
  return { m, ctx, press, screen };
}

describe('MT-62: 2 Side chats tab', () => {
  it('places side-chats at index 1 in VIEWS and shifts number keys 1..9 (Identity stays gated)', async () => {
    expect(VIEWS).toEqual(['chat', 'side-chats', 'tasks', 'routines', 'memory', 'skills', 'files', 'settings', 'identity']);

    const s = setup({ identity: false });
    const navCmds = commands(s.m).filter((c) => c.id.startsWith('view-'));
    expect(navCmds.map((c) => [c.id, c.key])).toEqual([
      ['view-chat', '1'],
      ['view-side-chats', '2'],
      ['view-tasks', '3'],
      ['view-routines', '4'],
      ['view-memory', '5'],
      ['view-skills', '6'],
      ['view-files', '7'],
      ['view-settings', '8'],
    ]);

    const expectedOrder = ['chat', 'side-chats', 'tasks', 'routines', 'memory', 'skills', 'files', 'settings'] as const;
    for (let i = 0; i < expectedOrder.length; i++) {
      s.press(String(i + 1));
      await settle(s.ctx);
      expect(s.m.view).toBe(expectedOrder[i]);
    }
    // 9 Identity is gated when identity feature is off
    s.press('9');
    expect(s.m.view).toBe('settings');
    expect(s.m.toast?.text).toMatch(/9 Identity/);

    // When identity feature is on, 9 opens Identity and command palette lists key 9
    s.m.features.identity = true;
    expect(commands(s.m).find((c) => c.id === 'view-identity')?.key).toBe('9');
    s.press('9');
    await settle(s.ctx);
    expect(s.m.view).toBe('identity');
  });

  it('keeps full tab labels readable at 80x24 without overflow', async () => {
    const s = setup({ cols: 80, rows: 24 });
    s.press('2');
    await settle(s.ctx);
    const text = s.screen();
    expect(text).toContain('2 Side chats');
    expect(text).toContain('1 Chat');
    for (const line of text.split('\n')) {
      expect(lineWidth([{ text: line }])).toBeLessThanOrEqual(80);
    }
  });

  it('filters side chats to active bot only, excluding main and archived chats', async () => {
    const cMain = mkChat(A.id, MAIN_CHAT_ID, 'Main chat', { main: true });
    const cSide1 = mkChat(A.id, 'side1', 'Trip planning', { main: false, archived: false });
    const cSide2 = mkChat(A.id, 'side2', 'Code audit', { main: false, archived: false });
    const cArch = mkChat(A.id, 'arch1', 'Old archive', { main: false, archived: true });
    const cOther = mkChat(B.id, 'other1', 'Beta side chat', { main: false, archived: false });

    const s = setup({}, {
      agentChats: [cMain, cSide1, cSide2, cArch],
    });
    s.m.chats[B.id] = [cOther];

    s.press('2');
    await settle(s.ctx);
    expect(s.ctx.calls.some((c) => c.name === 'agentChats' && c.args[0] === A.id && c.args[1] === 'no')).toBe(true);

    const filtered = sideChatsForAgent(s.m, A.id);
    expect(filtered.map((c) => c.id)).toEqual(['side1', 'side2']);

    const text = s.screen();
    expect(text).toContain('Trip planning');
    expect(text).toContain('Code audit');
    expect(text).not.toContain('Old archive');
    expect(text).not.toContain('Beta side chat');
    // Main chat is not listed as a row in Side chats table
    expect(text.split('\n').filter((l) => l.includes('Main chat')).every((l) => l.includes(A.name))).toBe(true);
  });

  it('renders empty state "No side chats yet" and visible "New side chat" action', async () => {
    const s = setup({}, { agentChats: [mkChat(A.id, MAIN_CHAT_ID, 'Main chat')] });
    s.press('2');
    await settle(s.ctx);
    const text = s.screen();
    expect(text).toContain('No side chats yet');
    expect(text).toContain('New side chat');
  });

  it('renders table columns in order: title, last activity, running state', async () => {
    const cRunning = mkChat(A.id, 's-run', 'Deploy check', {
      lastMessageAt: NOW - 120_000,
      running: true,
    });
    const cIdle = mkChat(A.id, 's-idle', 'Design notes', {
      lastMessageAt: NOW - 3_600_000,
      running: false,
    });
    const s = setup({ cols: 120, rows: 30 }, {
      agentChats: [mkChat(A.id, MAIN_CHAT_ID, 'Main chat'), cRunning, cIdle],
    });

    s.press('2');
    await settle(s.ctx);
    const lines = s.screen().split('\n');
    const headerLine = lines.find((l) => l.includes('Title') && l.includes('Last activity'));
    expect(headerLine).toBeTruthy();
    expect(headerLine!.indexOf('Title')).toBeLessThan(headerLine!.indexOf('Last activity'));
    expect(headerLine!.indexOf('Last activity')).toBeLessThan(headerLine!.indexOf('Running state'));

    const runLine = lines.find((l) => l.includes('Deploy check'));
    expect(runLine).toBeTruthy();
    expect(runLine!).toContain('2m ago');
    expect(runLine!).toContain('running');
    expect(runLine!.indexOf('Deploy check')).toBeLessThan(runLine!.indexOf('2m ago'));
    expect(runLine!.indexOf('2m ago')).toBeLessThan(runLine!.indexOf('running'));

    const idleLine = lines.find((l) => l.includes('Design notes'));
    expect(idleLine).toBeTruthy();
    expect(idleLine!).toContain('1h ago');
    expect(idleLine!).toContain('idle');
    expect(idleLine!.indexOf('Design notes')).toBeLessThan(idleLine!.indexOf('1h ago'));
    expect(idleLine!.indexOf('1h ago')).toBeLessThan(idleLine!.indexOf('idle'));
  });

  it('supports up/down selection and Enter jump-in to the selected side chat', async () => {
    const c1 = mkChat(A.id, 'side-a', 'First side');
    const c2 = mkChat(A.id, 'side-b', 'Second side');
    const s = setup({}, {
      agentChats: [mkChat(A.id, MAIN_CHAT_ID, 'Main chat'), c1, c2],
    });

    s.press('2');
    await settle(s.ctx);
    expect(s.m.view).toBe('side-chats');
    expect(s.m.panels.idx).toBe(0);

    s.press('down');
    expect(s.m.panels.idx).toBe(1);
    s.press('up');
    expect(s.m.panels.idx).toBe(0);
    s.press('down', 'enter');
    await settle(s.ctx);

    expect(s.m.view).toBe('chat');
    expect(s.m.focus).toBe('input');
    expect(selectedChatId(s.m, A.id)).toBe('side-b');
    expect(activeThread(s.m)).toBe('chat:side-b');
  });

  it('opens a side chat on single mouse click using existing panel-row hit targets', async () => {
    const c1 = mkChat(A.id, 'side-a', 'First side');
    const c2 = mkChat(A.id, 'side-b', 'Second side');
    const s = setup({}, {
      agentChats: [mkChat(A.id, MAIN_CHAT_ID, 'Main chat'), c1, c2],
    });

    s.press('2');
    await settle(s.ctx);
    const frame = view(s.m);
    const rowHit = frame.hits.regions.find((r) => r.action.kind === 'panel-row' && r.action.key === 'side-b');
    expect(rowHit).toBeTruthy();

    update(s.m, { type: 'mouse', action: 'down', button: 0, x: rowHit!.rect.x + 2, y: rowHit!.rect.y }, s.ctx);
    await settle(s.ctx);

    expect(s.m.view).toBe('chat');
    expect(selectedChatId(s.m, A.id)).toBe('side-b');
  });

  it('creates and opens a side chat via "New side chat" button click and n key', async () => {
    const created1 = mkChat(A.id, 'created-1', 'New chat 1');
    const created2 = mkChat(A.id, 'created-2', 'New chat 2');
    let count = 0;
    const s = setup({}, {
      agentChats: [mkChat(A.id, MAIN_CHAT_ID, 'Main chat')],
      createChat: () => (++count === 1 ? created1 : created2),
    });

    // Click "New side chat" action in empty state
    s.press('2');
    await settle(s.ctx);
    const btnHit = view(s.m).hits.regions.find((r) => r.action.kind === 'footer-hint' && r.action.action === 'new-side-chat');
    expect(btnHit).toBeTruthy();
    update(s.m, { type: 'mouse', action: 'down', button: 0, x: btnHit!.rect.x + 1, y: btnHit!.rect.y }, s.ctx);
    await settle(s.ctx);
    expect(s.ctx.calls.filter((c) => c.name === 'createChat')).toHaveLength(1);
    expect(s.m.view).toBe('chat');
    expect(selectedChatId(s.m, A.id)).toBe('created-1');

    // Press n from Side chats tab
    s.press('escape', '2');
    await settle(s.ctx);
    s.press('n');
    await settle(s.ctx);
    expect(s.ctx.calls.filter((c) => c.name === 'createChat')).toHaveLength(2);
    expect(s.m.view).toBe('chat');
    expect(selectedChatId(s.m, A.id)).toBe('created-2');
  });

  it('preserves existing /side [title], /main, /chat picker, and header + / Main controls', async () => {
    const created = mkChat(A.id, 'slash-side', 'Budget check');
    const s = setup({ cols: 100, rows: 24 }, {
      agentChats: [mkChat(A.id, MAIN_CHAT_ID, 'Main chat'), created],
      createChat: created,
    });
    s.m.focus = 'input';

    // /side [title]
    s.m.input = { text: '/side Budget check', cursor: 18 };
    s.press('enter');
    await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'createChat')?.args).toEqual([A.id, 'Budget check']);
    expect(selectedChatId(s.m, A.id)).toBe('slash-side');

    // /main
    s.m.input = { text: '/main', cursor: 5 };
    s.press('enter');
    expect(selectedChatId(s.m, A.id)).toBe(MAIN_CHAT_ID);

    // /chat picker
    s.m.input = { text: '/chat', cursor: 5 };
    s.press('enter');
    await settle(s.ctx);
    expect(s.m.overlays.at(-1)?.kind).toBe('chats');
    s.press('escape');

    // Header + and Main controls
    const plus = view(s.m).hits.regions.find((r) => r.action.kind === 'header-new-chat');
    expect(plus).toBeTruthy();
    update(s.m, { type: 'mouse', action: 'down', button: 0, x: plus!.rect.x, y: plus!.rect.y }, s.ctx);
    await settle(s.ctx);
    expect(selectedChatId(s.m, A.id)).toBe('slash-side');

    const mainBtn = view(s.m).hits.regions.find((r) => r.action.kind === 'header-main-chat');
    expect(mainBtn).toBeTruthy();
    update(s.m, { type: 'mouse', action: 'down', button: 0, x: mainBtn!.rect.x + 1, y: mainBtn!.rect.y }, s.ctx);
    expect(selectedChatId(s.m, A.id)).toBe(MAIN_CHAT_ID);
  });
});
