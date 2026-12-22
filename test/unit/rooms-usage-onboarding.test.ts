import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { Room, RoomMessage, Usage } from '../../src/api/types.js';
import { key, printable } from '../../src/term/input.js';
import { loadAll, onEvent, update } from '../../src/state/update.js';
import { resolveMembers, roomsOverlay } from '../../src/state/rooms.js';
import { usageOverlay, botRows, capsLine } from '../../src/state/usage.js';
import { checkOnboarding, validZone } from '../../src/state/onboarding.js';
import { commands } from '../../src/state/commands.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, msg, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Ana'), B = agent('Bo'), C = agent('Cy');
const ROOM: Room = { id: 'r1', name: 'Trip planning', leadAgentId: A.id, maxHops: 4, memberIds: [A.id, B.id], createdAt: 1, updatedAt: Date.now() };
const rm = (o: Partial<RoomMessage>): RoomMessage => ({ id: `m${Math.random()}`, roomId: 'r1', author: 'bot', agentId: A.id, authorName: 'Ana', content: 'hi', meta: { hop: 0 }, createdAt: Date.now(), ...o });

function setup(responses: Record<string, unknown> = {}, flags: Partial<{ rooms: boolean; usage: boolean }> = { rooms: true, usage: true }) {
  const m = onlineModel([A, B, C], { open: A.id, cols: 130, rows: 36 });
  m.features.rooms = !!flags.rooms; m.features.usage = !!flags.usage;
  m.rooms = flags.rooms ? [ROOM] : [];
  const ctx = fakeCtx(() => m, { rooms: [ROOM], roomMessages: { room: ROOM, messages: [rm({ content: 'Where to?', author: 'user', agentId: null, authorName: null }), rm({ content: 'Lisbon, maybe.' }), rm({ author: 'system', agentId: null, authorName: null, content: 'Loop limit reached', meta: { kind: 'limit' } })], typing: [], running: false }, postRoomMessage: (_id: string, content: string) => ({ message: rm({ id: 'posted', author: 'user', agentId: null, authorName: null, content }), woke: [] }), createRoom: { ...ROOM, id: 'r2', name: 'New' }, ...responses });
  const press = (...ids: string[]) => { for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx); };
  const type = (s: string) => { for (const ch of s) press(ch); };
  m.focus = 'bots';
  return { m, ctx, press, type, screen: () => view(m).toText() };
}

describe('group chats', () => {
  it('lists rooms, opens one, shows you / bots / system notes, sends, and appends live messages', async () => {
    const s = setup();
    s.press('M'); await settle(s.ctx);
    expect(s.screen()).toContain('Trip planning'); expect(s.screen()).toContain('Ana, Bo');
    s.press('enter'); await settle(s.ctx);
    let t = s.screen();
    expect(t).toContain('You'); expect(t).toContain('Where to?'); expect(t).toContain('Lisbon, maybe.'); expect(t).toContain('Loop limit reached');
    s.type('@Bo plan it'); s.press('enter'); await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'postRoomMessage')?.args).toEqual(['r1', '@Bo plan it']);
    onEvent(s.m, { type: 'room_message', message: rm({ id: 'live', content: 'Booked it.', authorName: 'Bo', agentId: B.id, meta: { hop: 1, byAgentId: A.id } }) }, s.ctx);
    onEvent(s.m, { type: 'room_message', message: rm({ id: 'live', content: 'dup' }) }, s.ctx);
    t = s.screen();
    expect(t).toContain('Booked it.'); expect(t).toContain('asked by Ana'); expect(t).not.toContain('dup');
  });
  it('shows who is replying from run_state on room threads, and leaves per-bot state alone', async () => {
    const s = setup(); s.press('M'); await settle(s.ctx); s.press('enter'); await settle(s.ctx);
    onEvent(s.m, { type: 'run_state', threadId: `room:r1:${B.id}`, agentId: B.id, running: true } as any, s.ctx);
    expect(s.screen()).toContain('Bo is replying');
    expect(s.m.agents.find((a) => a.id === B.id)).toBeTruthy();
    onEvent(s.m, { type: 'run_state', threadId: `room:r1:${B.id}`, agentId: B.id, running: false } as any, s.ctx);
    expect(s.screen()).not.toContain('is replying');
    expect(s.ctx.notified).toHaveLength(0);
  });
  it('tab completes @names from the members; ^x stops; esc goes back', async () => {
    const s = setup(); s.press('M'); await settle(s.ctx); s.press('enter'); await settle(s.ctx);
    s.type('hey @B'); s.press('tab');
    expect((roomsOverlay(s.m)!.room!.input.text)).toBe('hey @Bo ');
    s.type('@C'); s.press('tab'); // Cy isn't a member
    expect(roomsOverlay(s.m)!.room!.input.text).toBe('hey @Bo @C');
    s.press('ctrl+x'); await settle(s.ctx);
    expect(s.ctx.calls.some((c) => c.name === 'stopRoom')).toBe(true);
    s.press('escape');
    expect(roomsOverlay(s.m)!.room).toBeNull();
  });
  it.each([50, 80, 120])('advertises room controls only when they work at %i columns', async cols => {
    const s = setup();
    s.m.cols = cols;
    s.press('M'); await settle(s.ctx); s.press('enter'); await settle(s.ctx);
    expect(s.screen()).toContain('^x stop');
    expect(s.screen()).toContain('^k stop');
    expect(s.screen()).not.toContain('^t tasks');
    s.m.features.unifiedOrchestration = true;
    s.type('red blue');
    expect(s.screen()).toContain('^t tasks');
    expect(s.screen()).toContain('^k cut to end');
    expect(s.screen()).not.toContain('^k stop');
    s.press('alt+b', 'ctrl+k');
    expect(roomsOverlay(s.m)?.room?.input.text).toBe('red ');
    expect(s.ctx.calls.some(c => c.name === 'stopRoom')).toBe(false);
    s.press('ctrl+x');
    expect(s.ctx.calls.filter(c => c.name === 'stopRoom').map(c => c.args)).toEqual([[ROOM.id]]);
    expect(roomsOverlay(s.m)?.room?.input.text).toBe('red ');
  });
  it('new group: resolves names, rejects unknown bots and a lead outside the group', async () => {
    expect(resolveMembers(onlineModel([A, B, C]), 'ana, B, zed')).toEqual({ ids: [A.id, B.id], unknown: ['zed'] });
    const s = setup(); s.press('M'); await settle(s.ctx); s.press('n');
    s.type('Dinner'); s.press('tab'); s.type('Ana, Zed'); s.press('enter');
    expect((s.m.overlays.at(-1) as any).error).toMatch(/Zed/);
    for (let i = 0; i < 3; i++) s.press('ctrl+a', 'ctrl+k'); // clear if supported; otherwise rebuild below
    const form = s.m.overlays.at(-1) as any;
    form.fields[1].value = { text: 'Ana, Bo', cursor: 7 }; form.fields[3].value = { text: 'Cy', cursor: 2 };
    s.press('enter');
    expect(form.error).toMatch(/lead must be one of the members/);
    form.fields[3].value = { text: 'Bo', cursor: 2 };
    s.press('enter'); await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'createRoom')?.args[0]).toEqual({ name: 'Dinner', maxHops: 3, memberIds: [A.id, B.id], leadAgentId: B.id });
  });
  it('delete asks first; hidden and a friendly toast on an older server', async () => {
    const s = setup(); s.press('M'); await settle(s.ctx); s.press('d');
    expect(s.m.overlays.at(-1)).toMatchObject({ kind: 'confirm' }); s.press('y'); await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'deleteRoom')?.args).toEqual(['r1']);
    const off = setup({ rooms: new ApiError(404, 'x', 'x') }, { rooms: false, usage: false });
    loadAll(off.m, off.ctx); await settle(off.ctx);
    expect(off.m.features.rooms).toBe(false);
    expect(commands(off.m).some((c) => c.id === 'rooms')).toBe(false);
    off.press('M'); expect(roomsOverlay(off.m)).toBeNull();
  });
});

const USAGE: Usage = { today: { tokens: 12_400, usd: 0.31, calls: 9 }, month: { tokens: 2_100_000, usd: 14.5, calls: 400 }, byBot: { [A.id]: { tokens: 1_900_000, usd: 13, calls: 300, name: 'Ana' }, [B.id]: { tokens: 200_000, usd: 1.5, calls: 100 } }, caps: { global: { dailyUsd: 5 }, bots: { [B.id]: { monthlyTokens: 500_000 } } }, pause: { all: false, bots: [] } };

describe('usage, caps and pause', () => {
  it('shows the actual daily and monthly bot totals; a legacy missing count is unknown', async () => {
    const s = setup({ usage: { ...USAGE, byBot: [
      { agentId: A.id, today: { tokens: 205, usd: 0.05, calls: 2 }, month: { tokens: 910, usd: 1.50, calls: 17 } },
      { agentId: B.id, today: { tokens: 230, usd: 0.02 }, month: { tokens: 303, usd: 0.70 } },
    ] } });
    s.press('U'); await settle(s.ctx);
    expect(s.screen()).toMatch(/Ana.+205.+2 calls.+910.+17 calls/);
    expect(s.screen()).toMatch(/Bo.+230.+303/);
    expect(s.screen()).not.toMatch(/undefined|NaN/);
  });
  it('does not open empty caps before the first read finishes or after an error', async () => {
    const s = setup({ usage: new ApiError(503, 'offline', 'Unavailable') });
    s.press('U', 'c');
    expect(s.m.overlays.at(-1)?.kind).toBe('usage');
    await settle(s.ctx);
    s.press('c');
    expect(s.m.overlays.at(-1)?.kind).toBe('usage');
    expect(s.ctx.calls.some(c => c.name === 'setCaps')).toBe(false);
  });
  it('pauses the highlighted bot instead of the hidden open chat', async () => {
    const s = setup({ setAgentPause: { all: false, bots: [B.id] } });
    s.m.cols = 80;
    s.m.openId = A.id;
    s.m.botCursor = B.id;
    s.m.focus = 'bots';
    s.press('P'); await settle(s.ctx);
    expect(s.ctx.calls.find(c => c.name === 'setAgentPause')?.args).toEqual([B.id, true]);
  });
  it('shows totals, per-bot rows and caps', async () => {
    const s = setup({ usage: USAGE }); s.press('U'); await settle(s.ctx);
    const t = s.screen();
    expect(t).toContain('Today  12k tokens · $0.31 · 9 calls'); expect(t).toContain('Month  2.1M tokens'); expect(t).toContain('$5.00/day'); expect(t).toContain('Ana'); expect(t).toContain('cap 500k tokens/month');
    expect(botRows(s.m, USAGE).map((r) => r.name)).toEqual(['Ana', 'Bo']);
    expect(capsLine(null)).toBe('no caps');
  });
  it('edits caps: validates numbers, empty clears, sends the right body', async () => {
    const s = setup({ usage: USAGE, setCaps: { ok: true } }); s.press('U'); await settle(s.ctx); s.press('c');
    const f = s.m.overlays.at(-1) as any; expect(f.fields[2].value.text).toBe('5');
    f.fields[0].value = { text: 'lots', cursor: 4 }; s.press('enter');
    expect(f.error).toMatch(/positive number/);
    f.fields[0].value = { text: '1,000,000', cursor: 9 }; s.press('enter'); await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'setCaps')?.args[0]).toEqual({ global: { dailyTokens: 1_000_000, monthlyTokens: null, dailyUsd: 5, monthlyUsd: null } });
    s.press('down', 'b'); const g = s.m.overlays.at(-1) as any; for (const x of g.fields) x.value = { text: '', cursor: 0 };
    s.press('enter'); await settle(s.ctx);
    expect(s.m.overlays.at(-1)).toMatchObject({ kind: 'confirm', danger: true });
    expect(s.ctx.calls.filter(c => c.name === 'setCaps')).toHaveLength(1);
    s.press('y'); await settle(s.ctx);
    expect(s.ctx.calls.filter((c) => c.name === 'setCaps')[1].args[0]).toEqual({ bots: { [B.id]: null } });
  });
  it('pauses the open bot (P) and every bot; pause_changed drives the markers', async () => {
    const s = setup({ setAgentPause: { all: false, bots: [A.id] }, setPause: { all: true, bots: [] } });
    s.m.openId = A.id; s.m.view = 'chat'; s.m.focus = 'chat';
    s.press('P'); await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'setAgentPause')?.args).toEqual([A.id, true]);
    expect(s.screen()).toContain('paused · P resumes');
    onEvent(s.m, { type: 'pause_changed', all: false, bots: [] }, s.ctx);
    expect(s.screen()).not.toContain('P resumes');
    onEvent(s.m, { type: 'pause_changed', all: true, bots: [] }, s.ctx);
    expect(s.screen()).toContain('all bots paused');
    s.press('U'); expect(usageOverlay(s.m)).toBeTruthy();
    s.press('P'); await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'setPause')?.args).toEqual([false]);
  });
  it('points to the open bot even when Esc would focus a different bot, and separates global resume', async () => {
    const s = setup({ usage: USAGE, setAgentPause: { all: false, bots: [] } });
    s.m.cols = 80;
    s.m.focus = 'input';
    s.m.botCursor = B.id;
    s.m.pause = { all: false, bots: [A.id] };
    expect(s.screen()).toContain('paused · S-tab then P');
    s.press('shift+tab', 'P');
    expect(s.ctx.calls.filter(c => c.name === 'setAgentPause').map(c => c.args)).toEqual([[A.id, false]]);
    await settle(s.ctx);
    onEvent(s.m, { type: 'pause_changed', all: true, bots: [A.id] }, s.ctx);
    expect(s.screen()).toContain('U then P');
    expect(commands(s.m).some(c => c.id === 'pause-bot')).toBe(false);
    s.press('U'); await settle(s.ctx);
    expect(s.screen()).toContain('P resume');
    s.press('p');
    expect(s.ctx.calls.filter(c => c.name === 'setAgentPause')).toHaveLength(1);
    expect(s.screen()).toContain('P to resume');
  });
  it('a refused run explains itself; an older server hides it all', async () => {
    const s = setup(); s.m.openId = A.id; s.m.view = 'chat';
    s.m.threads[`agent:${A.id}`] = { messages: [msg(A, 'assistant', 'Paused by you.', { meta: { kind: 'error', code: 'paused' } }), msg(A, 'assistant', 'Daily cap reached.', { meta: { kind: 'error', code: 'usage_cap' } })], loaded: true, hasMore: false, oldestId: null } as any;
    const t = s.screen();
    expect(t).toContain('P resumes this bot'); expect(t).toContain('A usage cap stopped this run');
    const off = setup({ pause: new ApiError(404, 'x', 'x') }, { rooms: false, usage: false });
    loadAll(off.m, off.ctx); await settle(off.ctx);
    off.press('U'); expect(usageOverlay(off.m)).toBeNull(); expect(off.m.toast?.text).toMatch(/no usage screen/);
    expect(commands(off.m).some((c) => c.id === 'pause-bot')).toBe(false);
  });
});

describe('first-run setup', () => {
  it('offers setup when needed; skip posts skip', async () => {
    const s = setup({ onboarding: { needed: true }, skipOnboarding: { ok: true } });
    checkOnboarding(s.m, s.ctx); await settle(s.ctx);
    expect(s.m.overlays.at(-1)).toMatchObject({ kind: 'picker' });
    expect(s.screen()).toContain('Welcome to Maestro');
    s.press('down', 'enter'); await settle(s.ctx);
    expect(s.ctx.calls.some((c) => c.name === 'skipOnboarding')).toBe(true);
  });
  it('the form validates zone and style, then completes and reloads', async () => {
    const s = setup({ onboarding: { needed: true }, completeOnboarding: { ok: true } });
    checkOnboarding(s.m, s.ctx); await settle(s.ctx); s.press('enter');
    const f = s.m.overlays.at(-1) as any; expect(f.title).toBe('Set up Maestro');
    f.fields[0].value = { text: 'Max', cursor: 3 }; f.fields[1].value = { text: 'Mars/Olympus', cursor: 12 };
    s.press('enter'); expect(f.error).toMatch(/not a time zone/);
    f.fields[1].value = { text: 'Europe/London', cursor: 13 }; f.fields[2].value = { text: 'chatty', cursor: 6 };
    s.press('enter'); expect(f.error).toMatch(/Style is one of/);
    f.fields[2].value = { text: 'Detailed', cursor: 8 };
    s.press('enter'); await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'completeOnboarding')?.args[0]).toEqual({ name: 'Max', timezone: 'Europe/London', style: 'detailed' });
    expect(s.m.overlays).toHaveLength(0);
    expect(validZone('Europe/London')).toBe(true);
  });
  it('stays quiet when not needed, when something else is on screen, or after asking once', async () => {
    const a = setup({ onboarding: { needed: false } }); checkOnboarding(a.m, a.ctx); await settle(a.ctx); expect(a.m.overlays).toHaveLength(0);
    const b = setup({ onboarding: { needed: true } }); b.m.overlays.push({ kind: 'help', scroll: 0 }); checkOnboarding(b.m, b.ctx); await settle(b.ctx); expect(b.m.overlays).toHaveLength(1);
    const c = setup({ onboarding: { needed: true } }); checkOnboarding(c.m, c.ctx); await settle(c.ctx); c.m.overlays.length = 0; checkOnboarding(c.m, c.ctx); await settle(c.ctx); expect(c.m.overlays).toHaveLength(0);
    const d = setup({ onboarding: new ApiError(404, 'x', 'x') }); checkOnboarding(d.m, d.ctx); await settle(d.ctx); expect(d.m.overlays).toHaveLength(0);
  });
});
