import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { Message } from '../../src/api/types.js';
import { switchChat } from '../../src/state/chats.js';
import { roomsOverlay } from '../../src/state/rooms.js';
import { act, onEvent, update } from '../../src/state/update.js';
import { InputParser } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, msg, onlineModel, settle } from '../helpers/fixtures.js';

const bot = agent('Ana');
const delivered = { ok: true, threadId: `agent:${bot.id}` };
const image = { type: 'image' as const, name: 'private.png', dataUrl: 'data:image/png;base64,AA==' };
const room = { id: 'r', name: 'Group', memberIds: [bot.id], leadAgentId: bot.id, createdAt: 1, updatedAt: 1, maxHops: 1 };
function session(api: Record<string, unknown> = {}, messages: Message[] = []) {
  const m = onlineModel([bot], { open: bot.id, messages: { [bot.id]: messages }, cols: 80, rows: 24 });
  m.features.multipleChats = m.features.parallelTasks = m.features.rooms = true;
  const ctx = fakeCtx(() => m, { send: delivered, clear: { ok: true }, rooms: [room], roomMessages: { room, messages: [], typing: [] }, ...api });
  const parser = new InputParser();
  const type = (keys: string) => { for (const event of [...parser.feed(keys), ...parser.flush()]) update(m, event, ctx); };
  const sent = () => ctx.calls.filter(c => c.name === 'send' || c.name === 'postRoomMessage').map(c => c.args);
  return { m, ctx, type, sent, screen: () => view(m).toText() };
}

describe('retry stays in the original workflow', () => {
  it.each([
    { route: { action: 'new_task', reason: 'repository', taskId: 'repo' } },
    { kind: 'queue_next', sourceTaskId: 'repo' },
    { route: { action: 'steer', taskId: 'work' } },
    { kind: 'task_wake', hidden: true },
    { channel: { kind: 'external' } },
  ])('never re-routes or skips past %j', meta => {
    const { m, type, sent, screen } = session({}, [
      msg(bot, 'user', 'older ordinary text'), msg(bot, 'user', 'write code.txt: paired edit', { meta }),
      msg(bot, 'assistant', 'done'),
    ]);
    m.focus = 'chat';
    type('R');
    expect(sent()).toEqual([]);
    expect(screen()).toMatch(/cannot retry|can’t retry|use operator/i);
  });

  it('allows ordinary quick answers without consuming the current draft', () => {
    const { type, sent, m } = session({}, [msg(bot, 'user', 'hello', { meta: { route: { action: 'quick_answer' } } })]);
    type('unrelated\x0bretry\r');
    expect(sent()).toEqual([[bot.id, 'hello', []]]);
    expect(m.input.text).toBe('unrelated');
  });

  it.each(['', 'caption'])('requires reattachment for stored URLs with caption %j', async content => {
    const { type, ctx, sent, m, screen } = session({}, [msg(bot, 'user', content, {
      attachments: [{ ...image, dataUrl: '/api/attachments/example' }],
    })]);
    type('/attach unrelated.png\r');
    await settle(ctx);
    type('keep\x0bretry\r');
    expect(sent()).toEqual([]);
    expect(screen()).toMatch(/reattach/i);
    expect(m.input.text).toBe('keep');
    expect(m.attachments.map(x => x.name)).toEqual(['unrelated.png']);
  });
});

describe('message recovery', () => {
  it.each(['AB', 'BA'])('offers each failure in send order after %s completes, including duplicate protection', async order => {
    const a = Promise.withResolvers<unknown>(), b = Promise.withResolvers<unknown>();
    const api = vi.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise).mockResolvedValue(delivered);
    const { m, ctx, type, sent, screen } = session({ send: api });
    type('A\rB\rC');
    for (const name of order) {
      (name === 'A' ? a : b).reject(new Error('timeout'));
      await setImmediate();
    }
    type('\x15A\r');
    expect(sent()).toHaveLength(2);
    expect(screen()).toMatch(/duplicate/);
    type('n\x15C');
    expect(screen()).toContain('2 failed');
    type('\x0bretry\r');
    expect(screen()).toContain('Retry failed message');
    type('\r');
    expect(screen()).toMatch(/duplicate/);
    type('y');
    await settle(ctx);
    expect(m.input.text).toBe('C');
    type('\x0bretry\ry');
    await settle(ctx);
    expect(sent().map(x => x[1])).toEqual(['A', 'B', 'A', 'B']);
    expect(m.input.text).toBe('C');
    expect(screen()).not.toContain('failed');
  });

  it('keeps displaced room sends available after leaving and returning', async () => {
    const api = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new ApiError(400, 'bad', 'no'))
      .mockImplementation((roomId, content) => ({ message: { id: `msg-${content}`, roomId, content, author: 'user', createdAt: 1 } }));
    const { m, ctx, type, sent, screen } = session({ postRoomMessage: api });
    act(m, 'rooms', ctx);
    await settle(ctx);
    type('\r');
    await settle(ctx);
    type('A\rB\rC');
    await settle(ctx);
    type('\x1b');
    await settle(ctx);
    expect(screen()).toContain('Group chats');
    type('\r');
    await settle(ctx);
    expect(screen()).toContain('^r retry');
    type('\x12\r');
    expect(screen()).toMatch(/duplicate/);
    type('y');
    await settle(ctx);
    type('\x12\x12');
    await settle(ctx);
    expect(sent()).toEqual([['r', 'A'], ['r', 'B'], ['r', 'A'], ['r', 'B']]);
    expect(roomsOverlay(m)?.room?.input.text).toBe('C');
  });

  it('distinguishes identical pending text in two chats with one bot, even after a clear', async () => {
    const main = Promise.withResolvers<unknown>(), side = Promise.withResolvers<unknown>();
    const send = vi.fn().mockReturnValueOnce(main.promise).mockReturnValueOnce(side.promise)
      .mockResolvedValue({ ok: true, threadId: 'chat:side' });
    const { m, ctx, type, sent, screen } = session({ send });
    type('same\rsame\r');
    switchChat(m, bot.id, 'side', ctx);
    type('same\rkeep');
    main.reject(new Error('disconnected'));
    side.reject(new Error('disconnected'));
    await settle(ctx);
    switchChat(m, bot.id, 'main', ctx);
    act(m, 'clear-chat', ctx);
    type('y');
    await settle(ctx);
    switchChat(m, bot.id, 'side', ctx);
    type('\x0bretry\r');
    expect(screen()).toContain('duplicate');
    type('y');
    await settle(ctx);
    expect(sent()).toEqual([[bot.id, 'same', []], [bot.id, 'same', [], 'side'], [bot.id, 'same', [], 'side']]);
    expect(m.input.text).toBe('keep');
  });

  it('does not resurrect uncertain sends on clear or remove newer edits', async () => {
    const late = Promise.withResolvers<unknown>();
    const { m, ctx, type, sent, screen } = session({ send: vi.fn().mockRejectedValueOnce(new Error('timeout')).mockReturnValueOnce(late.promise) });
    type('A\rB\rkeep');
    await setImmediate();
    act(m, 'clear-chat', ctx);
    type('y');
    await setImmediate();
    late.reject(new Error('timeout'));
    await settle(ctx);
    act(m, 'retry', ctx);
    expect(m.input.text).toBe('keep');
    expect(sent()).toHaveLength(2);
    expect(screen()).toContain('Nothing to retry');
  });

  it('waits for an acknowledgement from the intended thread and warns before resending', async () => {
    const send = vi.fn().mockResolvedValueOnce({ ok: true, threadId: 'chat:other' }).mockResolvedValue(delivered);
    const { ctx, type, sent, screen } = session({ send });
    type('in Main\r');
    await settle(ctx);
    type('\r');
    expect(screen()).toContain('duplicate');
    expect(sent()).toHaveLength(1);
    type('y');
    await settle(ctx);
    expect(sent()).toEqual([[bot.id, 'in Main', []], [bot.id, 'in Main', []]]);
  });

  it('keeps a pending image-only draft separate from an earlier send failure', async () => {
    const { m, ctx, type, sent } = session({ send: new Error('timed out') });
    const loading = Promise.withResolvers<{ name: string; dataUrl: string; size: number }>();
    ctx.readImage = () => loading.promise;
    type('first\r/attach private.png\r');
    await setImmediate();
    loading.resolve({ ...image, size: 1 });
    await settle(ctx);
    expect(m.input.text).toBe('');
    type('\r');
    expect(sent()).toEqual([[bot.id, 'first', []], [bot.id, '', [image]]]);
    await settle(ctx);
  });

  it('retries just the failed image, not a new draft in either chat', async () => {
    const send = vi.fn().mockRejectedValueOnce(new ApiError(400, 'bad', 'no')).mockResolvedValue({ ok: true, threadId: 'chat:side' });
    const { m, ctx, type, sent } = session({ send });
    switchChat(m, bot.id, 'side', ctx);
    type('/attach private.png\r');
    await settle(ctx);
    type('\r/attach later.png\rkeep');
    await settle(ctx);
    switchChat(m, bot.id, 'main', ctx);
    type('main\x0bretry\r');
    expect(sent()).toHaveLength(1);
    switchChat(m, bot.id, 'side', ctx);
    type('\x0bretry\r\x0bretry\r');
    await settle(ctx);
    expect(sent()).toEqual(Array(2).fill([bot.id, '', [image], 'side']));
    expect(m.input.text).toBe('keep');
    expect(m.attachments.map(x => x.name)).toEqual(['later.png']);
  });
});

describe('attachment generation', () => {
  it('never reads into Main after chat deletion while the dialog is open', async () => {
    const { m, ctx, type } = session({ agentChats: [{ id: 'main' }] });
    switchChat(m, bot.id, 'side', ctx);
    const read = vi.spyOn(ctx, 'readImage');
    type('\x18private.png');
    onEvent(m, { type: 'chats_changed', agentId: bot.id }, ctx);
    await settle(ctx);
    type('\r');
    await settle(ctx);
    expect(read).not.toHaveBeenCalled();
    expect(m.attachments).toEqual([]);
  });

  it('blocks same-chunk send through image loading and restores the failed payload', async () => {
    const { m, ctx, type, sent } = session({ send: new ApiError(400, 'bad', 'not sent') });
    type('/attach private.png\rcaption\r');
    expect(sent()).toEqual([]);
    await settle(ctx);
    type('\r');
    await settle(ctx);
    expect(sent()).toEqual([[bot.id, 'caption', [image]]]);
    expect(m.input.text).toBe('caption');
    expect(m.attachments.map(x => x.name)).toEqual(['private.png']);
  });

  it('ignores reads cancelled before the next draft', async () => {
    const { m, ctx, type, sent } = session();
    type('/attach private.png\r\x03unrelated');
    await settle(ctx);
    expect(m.attachments).toEqual([]);
    type('\r');
    expect(sent()).toEqual([[bot.id, 'unrelated', []]]);
  });
});
