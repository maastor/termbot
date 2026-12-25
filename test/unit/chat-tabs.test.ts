import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChatSummary, Message } from '../../src/api/types.js';
import { LocalStore } from '../../src/localstate.js';
import { commands } from '../../src/state/commands.js';
import { KEYMAP } from '../../src/state/keymap.js';
import { activeThread, MAIN_CHAT_ID, selectedChatId } from '../../src/state/model.js';
import { closeChatTab, openChatTabsForAgent } from '../../src/state/chats.js';
import { update } from '../../src/state/update.js';
import { key, printable, type Key } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { lineWidth } from '../../src/ui/wrap.js';
import { agent, fakeCtx, msg, NOW, onlineModel, settle } from '../helpers/fixtures.js';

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
  messageCount: 2,
  running: false,
  ...over,
});

function setup(
  o: Parameters<typeof onlineModel>[1] & { multipleChats?: boolean } = {},
  responses: Record<string, unknown> = {},
) {
  const m = onlineModel([A, B], { open: A.id, cols: 120, rows: 36, ...o });
  m.focus = 'chat';
  m.features.multipleChats = o.multipleChats !== false;
  const ctx = fakeCtx(() => m, {
    agentChats: [mkChat(A.id, MAIN_CHAT_ID, 'Main chat')],
    page: { messages: [], hasMore: false, oldestId: null },
    ...responses,
  });
  const press = (...ids: string[]) => {
    for (const id of ids) update(m, { type: 'key', key: K(id) }, ctx);
  };
  const clickRect = (rect: { x: number; y: number; w: number; h: number }, dx = 0) => {
    update(m, { type: 'mouse', action: 'down', button: 0, x: rect.x + dx, y: rect.y }, ctx);
  };
  const screen = () => view(m).toText();
  const assertNoOverflow = () => {
    const f = view(m);
    for (const line of f.toText().split('\n')) {
      expect(lineWidth([{ text: line }])).toBeLessThanOrEqual(m.cols);
    }
    return f;
  };
  return { m, ctx, press, clickRect, screen, assertNoOverflow };
}

describe('MT-66: multi-open side-chat tabs', () => {
  it('sanitizes openChatTabs on LocalStore load (drops main, empties, non-strings, duplicates)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-tabs-'));
    try {
      const file = path.join(dir, 'local.json');
      fs.writeFileSync(file, JSON.stringify({
        version: 1,
        servers: {
          'http://127.0.0.1:1': { openChatTabs: ['bad'] },
          'http://127.0.0.1:2': {
            openChatTabs: {
              a1: ['main', 'c1', '', 42, 'c1', 'c2', 'main'],
              a2: ['main', ''],
              a3: 'not-an-array',
            },
          },
        },
      }));
      const store = new LocalStore(file);
      expect(store.forServer('http://127.0.0.1:1').openChatTabs).toEqual({});
      expect(store.forServer('http://127.0.0.1:2').openChatTabs).toEqual({ a1: ['c1', 'c2'] });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('always keeps Main tab first and never closeable', () => {
    const c1 = mkChat(A.id, 's1', 'Design');
    const c2 = mkChat(A.id, 's2', 'Deploy');
    const s = setup({ cols: 80, rows: 24 });
    s.m.chats[A.id] = [mkChat(A.id, MAIN_CHAT_ID, 'Main chat'), c1, c2];
    s.m.local.openChatTabs[A.id] = ['s1', 's2'];

    const tabs = openChatTabsForAgent(s.m, A.id);
    expect(tabs.map((t) => [t.id, t.main, t.closeable])).toEqual([
      [MAIN_CHAT_ID, true, false],
      ['s1', false, true],
      ['s2', false, true],
    ]);

    const f = s.assertNoOverflow();
    const tabHits = f.hits.regions.filter((r) => r.action.kind === 'chat-tab');
    expect(tabHits[0]?.action).toEqual({ kind: 'chat-tab', chatId: MAIN_CHAT_ID });
    const mainClose = f.hits.regions.find((r) => r.action.kind === 'chat-tab-close' && r.action.chatId === MAIN_CHAT_ID);
    expect(mainClose).toBeUndefined();

    // Attempting to close Main shows toast and keeps Main open
    closeChatTab(s.m, A.id, MAIN_CHAT_ID, s.ctx);
    expect(s.m.toast?.text).toContain('Main tab cannot be closed');
    expect(openChatTabsForAgent(s.m, A.id)[0].id).toBe(MAIN_CHAT_ID);
  });

  for (const dims of [{ cols: 80, rows: 24 }, { cols: 120, rows: 36 }]) {
    it(`opens multiple side-chat tabs via +, /side, 2 Side chats, and /chat and switches by click & keyboard (${dims.cols}x${dims.rows})`, async () => {
      const c1 = mkChat(A.id, 's1', 'Alpha notes');
      const c2 = mkChat(A.id, 's2', 'Bug triage');
      const c3 = mkChat(A.id, 's3', 'Release plan');
      let createdIdx = 0;
      const createdList = [c1, c2];
      const s = setup(dims, {
        agentChats: () => [mkChat(A.id, MAIN_CHAT_ID, 'Main chat'), c1, c2, c3],
        createChat: () => createdList[createdIdx++] ?? c2,
      });
      s.m.chats[A.id] = [mkChat(A.id, MAIN_CHAT_ID, 'Main chat'), c3];

      // Click '+' on the tab strip to create & open side chat 1
      let f = s.assertNoOverflow();
      const plusHits = f.hits.regions.filter((r) => r.action.kind === 'header-new-chat');
      expect(plusHits.length).toBeGreaterThanOrEqual(1);
      s.clickRect(plusHits[plusHits.length - 1].rect);
      await settle(s.ctx);
      expect(selectedChatId(s.m, A.id)).toBe('s1');
      expect(openChatTabsForAgent(s.m, A.id).map((t) => t.id)).toEqual([MAIN_CHAT_ID, 's1']);

      // Open a second side chat via /side
      s.m.focus = 'input';
      s.m.input = { text: '/side Bug triage', cursor: 16 };
      s.press('enter');
      await settle(s.ctx);
      expect(selectedChatId(s.m, A.id)).toBe('s2');
      expect(openChatTabsForAgent(s.m, A.id).map((t) => t.id)).toEqual([MAIN_CHAT_ID, 's1', 's2']);

      // Open a third existing side chat from 2 Side chats table
      s.m.focus = 'chat';
      s.press('2');
      await settle(s.ctx);
      const rowHit = view(s.m).hits.regions.find((r) => r.action.kind === 'panel-row' && r.action.key === 's3');
      expect(rowHit).toBeTruthy();
      s.clickRect(rowHit!.rect, 1);
      await settle(s.ctx);
      expect(s.m.view).toBe('chat');
      expect(selectedChatId(s.m, A.id)).toBe('s3');
      expect(openChatTabsForAgent(s.m, A.id).map((t) => t.id)).toEqual([MAIN_CHAT_ID, 's1', 's2', 's3']);

      // Visible tabs render alongside Main without overflowing width
      f = s.assertNoOverflow();
      const tabRowText = f.toText().split('\n')[5] ?? f.toText();
      expect(f.toText()).toContain('Main');
      expect(f.toText()).toContain('Alpha notes');
      expect(f.toText()).toContain('Bug triage');
      expect(f.toText()).toContain('Release plan');
      expect(tabRowText.length).toBeGreaterThan(0);

      // Click Main tab -> switches to Main, side tabs stay open
      const mainHit = f.hits.regions.find((r) => r.action.kind === 'chat-tab' && r.action.chatId === MAIN_CHAT_ID);
      expect(mainHit).toBeTruthy();
      s.clickRect(mainHit!.rect, 1);
      expect(selectedChatId(s.m, A.id)).toBe(MAIN_CHAT_ID);
      expect(openChatTabsForAgent(s.m, A.id).map((t) => t.id)).toEqual([MAIN_CHAT_ID, 's1', 's2', 's3']);

      // Click s2 tab -> switches to s2
      f = s.assertNoOverflow();
      const s2Hit = f.hits.regions.find((r) => r.action.kind === 'chat-tab' && r.action.chatId === 's2');
      expect(s2Hit).toBeTruthy();
      s.clickRect(s2Hit!.rect, 1);
      expect(selectedChatId(s.m, A.id)).toBe('s2');

      // Keyboard switching in chat context: '{' and '}'
      s.m.focus = 'chat';
      s.press('{');
      expect(selectedChatId(s.m, A.id)).toBe('s1');
      s.press('}');
      expect(selectedChatId(s.m, A.id)).toBe('s2');

      // Keyboard switching in input context: alt+{ and alt+}
      s.m.focus = 'input';
      s.press('alt+}');
      expect(selectedChatId(s.m, A.id)).toBe('s3');
      s.press('alt+{');
      expect(selectedChatId(s.m, A.id)).toBe('s2');

      // /main still switches back to Main and keeps tabs open
      s.m.input = { text: '/main', cursor: 5 };
      s.press('enter');
      expect(selectedChatId(s.m, A.id)).toBe(MAIN_CHAT_ID);
      expect(openChatTabsForAgent(s.m, A.id).map((t) => t.id)).toEqual([MAIN_CHAT_ID, 's1', 's2', 's3']);

      // /chat overlay still works
      s.m.input = { text: '/chat', cursor: 5 };
      s.press('enter');
      await settle(s.ctx);
      expect(s.m.overlays.at(-1)?.kind).toBe('chats');
    });
  }

  it('exposes "Close tab" label in hit targets, keymap, and command palette', () => {
    const c1 = mkChat(A.id, 's1', 'Research');
    const s = setup({ cols: 120, rows: 36 });
    s.m.chats[A.id] = [mkChat(A.id, MAIN_CHAT_ID, 'Main chat'), c1];
    s.m.local.openChatTabs[A.id] = ['s1'];

    const f = s.assertNoOverflow();
    const closeHit = f.hits.regions.find((r) => r.action.kind === 'chat-tab-close' && r.action.chatId === 's1');
    expect(closeHit).toBeTruthy();
    expect(closeHit!.action).toEqual({ kind: 'chat-tab-close', chatId: 's1', label: 'Close tab' });

    const chatBind = KEYMAP.find((b) => b.ctx === 'chat' && b.action === 'close-chat-tab');
    expect(chatBind?.desc).toBe('Close tab');
    const inputBind = KEYMAP.find((b) => b.ctx === 'input' && b.action === 'close-chat-tab');
    expect(inputBind?.desc).toBe('Close tab');
    const cmd = commands(s.m).find((c) => c.id === 'close-chat-tab');
    expect(cmd?.label).toBe('Close tab');
  });

  it('closing a tab removes it without calling deleteChat and preserves message history on reopen', async () => {
    const c1 = mkChat(A.id, 's1', 'History chat');
    const c2 = mkChat(A.id, 's2', 'Other chat');
    const s1Msgs: Message[] = [
      msg(A, 'user', 'Keep this side chat history', { threadId: 'chat:s1' }),
      msg(A, 'assistant', 'History preserved safely', { threadId: 'chat:s1' }),
    ];
    const s = setup({ cols: 120, rows: 36 }, {
      agentChats: [mkChat(A.id, MAIN_CHAT_ID, 'Main chat'), c1, c2],
      page: (_id: string, _q: unknown, chatId?: string) => ({
        messages: chatId === 's1' ? s1Msgs : [],
        hasMore: false,
        oldestId: null,
      }),
    });
    s.m.chats[A.id] = [mkChat(A.id, MAIN_CHAT_ID, 'Main chat'), c1, c2];
    s.m.local.openChatTabs[A.id] = ['s1', 's2'];
    s.m.local.selectedChat[A.id] = 's1';
    s.m.threads['chat:s1'] = { messages: s1Msgs, hasMore: false, oldestId: null, loaded: true, loading: false, loadingOlder: false };

    // Close s1 by clicking its close affordance
    const f = s.assertNoOverflow();
    const closeS1 = f.hits.regions.find((r) => r.action.kind === 'chat-tab-close' && r.action.chatId === 's1');
    expect(closeS1).toBeTruthy();
    s.clickRect(closeS1!.rect);
    await settle(s.ctx);

    expect(openChatTabsForAgent(s.m, A.id).map((t) => t.id)).toEqual([MAIN_CHAT_ID, 's2']);
    expect(selectedChatId(s.m, A.id)).toBe(MAIN_CHAT_ID);
    expect(s.ctx.calls.filter((c) => c.name === 'deleteChat')).toHaveLength(0);
    expect(s.m.threads['chat:s1']?.messages.map((x) => x.content)).toEqual([
      'Keep this side chat history',
      'History preserved safely',
    ]);

    // Close s2 via keyboard 'w' in chat focus
    s.m.local.selectedChat[A.id] = 's2';
    s.m.focus = 'chat';
    s.press('w');
    expect(openChatTabsForAgent(s.m, A.id).map((t) => t.id)).toEqual([MAIN_CHAT_ID]);
    expect(selectedChatId(s.m, A.id)).toBe(MAIN_CHAT_ID);
    expect(s.ctx.calls.filter((c) => c.name === 'deleteChat')).toHaveLength(0);

    // Reopen s1 from 2 Side chats table -> tab returns and messages are still intact
    s.press('2');
    await settle(s.ctx);
    const rowS1 = view(s.m).hits.regions.find((r) => r.action.kind === 'panel-row' && r.action.key === 's1');
    expect(rowS1).toBeTruthy();
    s.clickRect(rowS1!.rect, 1);
    await settle(s.ctx);

    expect(selectedChatId(s.m, A.id)).toBe('s1');
    expect(activeThread(s.m)).toBe('chat:s1');
    expect(openChatTabsForAgent(s.m, A.id).map((t) => t.id)).toEqual([MAIN_CHAT_ID, 's1']);
    expect(s.screen()).toContain('Keep this side chat history');
    expect(s.screen()).toContain('History preserved safely');

    // Close s1 via alt+w from input focus
    s.m.focus = 'input';
    s.press('alt+w');
    expect(openChatTabsForAgent(s.m, A.id).map((t) => t.id)).toEqual([MAIN_CHAT_ID]);
    expect(selectedChatId(s.m, A.id)).toBe(MAIN_CHAT_ID);
    expect(s.ctx.calls.filter((c) => c.name === 'deleteChat')).toHaveLength(0);
  });

  for (const dims of [{ cols: 80, rows: 24 }, { cols: 120, rows: 36 }]) {
    it(`overflows cleanly with 12 side tabs at ${dims.cols}x${dims.rows}: Main pinned first, active tab visible, shift controls work, no line overflow`, () => {
      const sideChats = Array.from({ length: 12 }, (_, i) => mkChat(A.id, `s${i + 1}`, `Side Topic ${i + 1}`));
      const s = setup(dims);
      s.m.chats[A.id] = [mkChat(A.id, MAIN_CHAT_ID, 'Main chat'), ...sideChats];
      s.m.local.openChatTabs[A.id] = sideChats.map((c) => c.id);
      s.m.local.selectedChat[A.id] = 's10';

      // Initial render: Main is first, active tab s10 is visible, overflow indicators present
      let f = s.assertNoOverflow();
      const tabHits = f.hits.regions.filter((r) => r.action.kind === 'chat-tab');
      expect(tabHits[0]?.action).toEqual({ kind: 'chat-tab', chatId: MAIN_CHAT_ID });
      expect(tabHits.some((r) => r.action.kind === 'chat-tab' && r.action.chatId === 's10')).toBe(true);
      const shiftLeft = f.hits.regions.find((r) => r.action.kind === 'chat-tab-shift' && r.action.dir === -1);
      expect(shiftLeft).toBeTruthy();

      // Clicking left shift arrow moves the visible window left
      s.clickRect(shiftLeft!.rect);
      f = s.assertNoOverflow();
      expect(s.m.chatTabShift).toBeDefined();
      const shiftRight = f.hits.regions.find((r) => r.action.kind === 'chat-tab-shift' && r.action.dir === 1);
      expect(shiftRight).toBeTruthy();

      // Clicking right shift arrow moves the visible window right
      const prevShift = s.m.chatTabShift!;
      s.clickRect(shiftRight!.rect);
      f = s.assertNoOverflow();
      expect(s.m.chatTabShift).toBeGreaterThanOrEqual(prevShift);
      expect(f.hits.regions.filter((r) => r.action.kind === 'chat-tab')[0]?.action).toEqual({
        kind: 'chat-tab',
        chatId: MAIN_CHAT_ID,
      });
    });
  }
});
