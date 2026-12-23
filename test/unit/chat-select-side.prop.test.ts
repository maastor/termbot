/**
 * Property-based tests for chat mouse selection and one-step side-chat entry.
 *
 * Selection bug: mouse capture is on by default, so the terminal cannot select chat text,
 * and the chat ignored drag events. Side-chat friction: opening a side chat took /chats, n, Enter.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { key } from '../../src/term/input.js';
import { update } from '../../src/state/update.js';
import { view, chatGeom } from '../../src/ui/view.js';
import { layout } from '../../src/ui/layout.js';
import { lineText } from '../../src/term/style.js';
import { transcriptOf } from '../../src/ui/view.js';
import { cellInSel, orderSel, selectionText, sliceCols } from '../../src/state/mouse-select.js';
import { selectedChatId, MAIN_CHAT_ID } from '../../src/state/model.js';
import { agent, fakeCtx, msg, onlineModel, settle } from '../helpers/fixtures.js';
import { termbotSlashCommands } from '../../src/state/composer.js';

const TOKEN = 'COPYME-UNIQUE-TOKEN';

function chatModel(text: string, o: { cols?: number; rows?: number } = {}) {
  const a = agent('Grok');
  const m = onlineModel([a], {
    open: a.id,
    cols: o.cols ?? 80,
    rows: o.rows ?? 24,
    messages: { [a.id]: [msg(a, 'user', text), msg(a, 'assistant', 'A short reply.')] },
  });
  m.features.multipleChats = true;
  m.focus = 'input';
  return { a, m };
}

function bodyPointFor(m: ReturnType<typeof chatModel>['m'], needle: string) {
  const L = layout(m);
  if (!L.right) return null;
  const g = chatGeom(m, L.right);
  const tr = transcriptOf(m, m.openId!, g.body.w);
  const total = tr.lines.length;
  const start = Math.max(0, total - g.body.h);
  for (let i = 0; i < g.body.h; i++) {
    const line = lineText(tr.lines[start + i] ?? []);
    const col = line.indexOf(needle);
    if (col >= 0) return { x: g.body.x + col, y: g.body.y + i, col, line: start + i, endCol: col + needle.length - 1 };
  }
  return null;
}

describe('chat mouse selection', () => {
  it('drag across a visible token copies that token and keeps wheel scrolling', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(80, 100, 120),
        fc.constantFrom(24, 36),
        fc.integer({ min: 0, max: 8 }),
        (cols, rows, pad) => {
          const prefix = 'x'.repeat(pad);
          const { m } = chatModel(`${prefix}${TOKEN} tail`, { cols, rows });
          const ctx = fakeCtx(() => m);
          const hit = bodyPointFor(m, TOKEN);
          expect(hit).toBeTruthy();
          update(m, { type: 'mouse', action: 'down', button: 0, x: hit!.x, y: hit!.y }, ctx);
          update(m, { type: 'mouse', action: 'drag', button: 0, x: hit!.x + TOKEN.length - 1, y: hit!.y }, ctx);
          const painted = view(m);
          const cell = painted.get(hit!.x, hit!.y);
          expect(cell?.style.bg || cell?.style.inverse).toBeTruthy();
          update(m, { type: 'mouse', action: 'up', button: 0, x: hit!.x + TOKEN.length - 1, y: hit!.y }, ctx);
          expect(ctx.copied.join('')).toContain(TOKEN);
          const before = m.chat[`agent:${m.openId}`]?.scroll ?? 0;
          update(m, { type: 'mouse', action: 'wheelup', button: 0, x: hit!.x, y: hit!.y }, ctx);
          expect((m.chat[`agent:${m.openId}`]?.scroll ?? 0) >= before).toBe(true);
        },
      ),
      { numRuns: 24 },
    );
  });

  it('a click without a drag does not copy, and non-left buttons never start a selection', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 3 }), (button) => {
        const { m } = chatModel(`${TOKEN} stays`);
        const ctx = fakeCtx(() => m);
        const hit = bodyPointFor(m, TOKEN)!;
        update(m, { type: 'mouse', action: 'down', button: 0, x: hit.x, y: hit.y }, ctx);
        update(m, { type: 'mouse', action: 'up', button: 0, x: hit.x, y: hit.y }, ctx);
        expect(ctx.copied).toEqual([]);
        update(m, { type: 'mouse', action: 'down', button, x: hit.x, y: hit.y }, ctx);
        update(m, { type: 'mouse', action: 'drag', button, x: hit.x + 4, y: hit.y }, ctx);
        update(m, { type: 'mouse', action: 'up', button, x: hit.x + 4, y: hit.y }, ctx);
        expect(ctx.copied).toEqual([]);
        expect(m.chat[`agent:${m.openId}`]?.mouseSel ?? null).toBeNull();
      }),
      { numRuns: 12 },
    );
  });

  it('keyboard copy paths still work after a mouse selection exists', () => {
    const { m } = chatModel(`${TOKEN} keyboard`);
    const ctx = fakeCtx(() => m);
    const hit = bodyPointFor(m, TOKEN)!;
    update(m, { type: 'mouse', action: 'down', button: 0, x: hit.x, y: hit.y }, ctx);
    update(m, { type: 'mouse', action: 'drag', button: 0, x: hit.endCol + (hit.x - hit.col), y: hit.y }, ctx);
    update(m, { type: 'mouse', action: 'up', button: 0, x: hit.x + TOKEN.length - 1, y: hit.y }, ctx);
    ctx.copied.length = 0;
    m.focus = 'chat';
    update(m, { type: 'key', key: key('y', {}, 'y') }, ctx);
    expect(ctx.copied.at(-1)).toContain(TOKEN);
    ctx.copied.length = 0;
    update(m, { type: 'key', key: key('Y', {}, 'Y') }, ctx);
    expect(ctx.copied.at(-1)).toBe('A short reply.');
    ctx.copied.length = 0;
    m.focus = 'input';
    m.input = { text: '/copy', cursor: 5 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    expect(ctx.copied.at(-1)).toBe('A short reply.');
  });

  it('sliceCols and selectionText stay inside the source line for any column range', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 40 }),
        fc.integer({ min: 0, max: 50 }),
        fc.integer({ min: 0, max: 50 }),
        (text, a, b) => {
          const from = Math.min(a, b);
          const to = Math.max(a, b);
          const sliced = sliceCols(text, from, to);
          expect(text.includes(sliced) || sliced === '').toBe(true);
          const sel = { anchor: { line: 0, col: a }, head: { line: 0, col: b } };
          const { start, end } = orderSel(sel);
          expect(start.col <= end.col || start.line !== end.line).toBe(true);
          expect(cellInSel(sel, 0, start.col)).toBe(true);
          const copied = selectionText({ lines: [[{ text }]], blocks: [] }, sel);
          expect(copied.replace(/\s+$/u, '').length).toBeLessThanOrEqual(text.length);
        },
      ),
      { numRuns: 80 },
    );
  });
});

describe('one-step side chat entry', () => {
  it('/side creates a chat for the open bot only and never stops Main', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ]{0,20}$/), { nil: undefined }),
        async (title) => {
          const grok = agent('Grok');
          const other = agent('Other');
          const m = onlineModel([grok, other], { open: grok.id, cols: 80, rows: 24 });
          m.features.multipleChats = true;
          m.running.add(`agent:${grok.id}`);
          const created = {
            id: 'sidechat0001', agentId: grok.id, threadId: 'chat:sidechat0001', title: title?.trim() || 'New chat',
            main: false, archived: false, createdAt: 1, updatedAt: 1, lastMessageAt: null, preview: '', messageCount: 0, running: false,
          };
          const ctx = fakeCtx(() => m, {
            createChat: (id: string, t?: string) => {
              expect(id).toBe(grok.id);
              if (title?.trim()) expect(t).toBe(title.trim());
              return created;
            },
            page: { messages: [], hasMore: false, oldestId: null },
            agentChats: [created],
          });
          m.input = { text: title ? `/side ${title}` : '/side', cursor: (title ? `/side ${title}` : '/side').length };
          update(m, { type: 'key', key: key('enter') }, ctx);
          await settle(ctx);
          expect(ctx.calls.filter((c) => c.name === 'createChat')).toEqual([{ name: 'createChat', args: [grok.id, title?.trim() || undefined] }]);
          expect(ctx.calls.some((c) => c.name === 'stop')).toBe(false);
          expect(ctx.calls.some((c) => c.name === 'createChat' && c.args[0] === other.id)).toBe(false);
          expect(m.running.has(`agent:${grok.id}`)).toBe(true);
          expect(selectedChatId(m, grok.id)).toBe(created.id);
        },
      ),
      { numRuns: 16 },
    );
  });

  it('/btw never creates a chat, and /main returns to Main without creating', async () => {
    const grok = agent('Grok');
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    m.features.multipleChats = true;
    m.local.selectedChat[grok.id] = 'sidechat0001';
    const ctx = fakeCtx(() => m, { page: { messages: [], hasMore: false, oldestId: null } });
    m.input = { text: '/btw hello', cursor: 10 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.some((c) => c.name === 'createChat')).toBe(false);
    m.input = { text: '/main', cursor: 5 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    expect(selectedChatId(m, grok.id)).toBe(MAIN_CHAT_ID);
    expect(ctx.calls.some((c) => c.name === 'createChat')).toBe(false);
  });

  it('header + is visible at 80x24 and creates a side chat; Main returns', async () => {
    const grok = agent('Grok');
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    m.features.multipleChats = true;
    m.chats[grok.id] = [
      { id: 'main', agentId: grok.id, threadId: `agent:${grok.id}`, title: 'Main chat', main: true, archived: false, createdAt: 1, updatedAt: 1, lastMessageAt: null, preview: '', messageCount: 0, running: false },
    ];
    const created = {
      id: 'sidechat0001', agentId: grok.id, threadId: 'chat:sidechat0001', title: 'New chat',
      main: false, archived: false, createdAt: 1, updatedAt: 1, lastMessageAt: null, preview: '', messageCount: 0, running: false,
    };
    const ctx = fakeCtx(() => m, { createChat: created, page: { messages: [], hasMore: false, oldestId: null }, agentChats: [created] });
    const screen = view(m).toText();
    expect(screen.split('\n').every((l) => l.length <= 80)).toBe(true);
    expect(screen).toContain('+');
    const plus = view(m).hits.regions.find((r) => r.action.kind === 'header-new-chat');
    expect(plus).toBeTruthy();
    update(m, { type: 'mouse', action: 'down', button: 0, x: plus!.rect.x, y: plus!.rect.y }, ctx);
    await settle(ctx);
    expect(selectedChatId(m, grok.id)).toBe(created.id);
    m.chats[grok.id] = [...(m.chats[grok.id] ?? []), created];
    const mainHit = view(m).hits.regions.find((r) => r.action.kind === 'header-main-chat');
    expect(mainHit).toBeTruthy();
    expect(view(m).toText()).toContain('Main');
    update(m, { type: 'mouse', action: 'down', button: 0, x: mainHit!.rect.x + 1, y: mainHit!.rect.y }, ctx);
    expect(selectedChatId(m, grok.id)).toBe(MAIN_CHAT_ID);
  });

  it('slash catalogue keeps /btw distinct from /side', () => {
    const cmds = termbotSlashCommands({ multipleChats: true, operator: true });
    expect(cmds.some((c) => c.name === 'btw')).toBe(true);
    expect(cmds.some((c) => c.name === 'side')).toBe(true);
    expect(cmds.find((c) => c.name === 'btw')?.description).toMatch(/no history/);
    expect(cmds.find((c) => c.name === 'side')?.description).toMatch(/side chat/);
  });
});
