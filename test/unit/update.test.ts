import { describe, expect, it } from 'vitest';
import { ESC_TIMEOUT_MS, InputParser, key, type Key } from '../../src/term/input.js';
import { update, onEvent, onHello, tick } from '../../src/state/update.js';
import type { Model } from '../../src/state/model.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, msg, onlineModel, settle, NOW } from '../helpers/fixtures.js';

const A = agent('Shopping'), B = agent('Research'), C = agent('Writer');
const K = (id: string): Key => {
  const [mods, name] = id.includes('+') && id.length > 1 ? [id.split('+').slice(0, -1), id.split('+').pop()!] : [[], id];
  return key(name, { ctrl: mods.includes('ctrl'), alt: mods.includes('alt'), shift: mods.includes('shift') }, name.length === 1 && !mods.length ? name : undefined);
};
function setup(o: Parameters<typeof onlineModel>[1] = {}, responses: Record<string, unknown> = {}) {
  let m!: Model;
  m = onlineModel([A, B, C], o);
  const ctx = fakeCtx(() => m, responses);
  const press = (...ids: string[]) => { for (const id of ids) update(m, { type: 'key', key: K(id) }, ctx); };
  const type = (s: string) => { for (const ch of s) update(m, { type: 'key', key: key(ch, {}, ch) }, ctx); };
  const screen = () => view(m).toText();
  return { m, ctx, press, type, screen };
}

describe('ctrl+c', () => {
  it('stops a running reply first, then quits on a second press', async () => {
    const t = setup({ open: A.id, messages: { [A.id]: [msg(A, 'user', 'hi')] } });
    t.m.running.add(`agent:${A.id}`);
    t.press('ctrl+c');
    expect(t.ctx.calls.some((c) => c.name === 'stop' && c.args[0] === A.id)).toBe(true);
    expect(t.ctx.quitCode).toBeNull();
    t.m.running.delete(`agent:${A.id}`);
    t.press('ctrl+c');
    expect(t.ctx.quitCode).toBe(0);
  });
  it('clears typed input before arming quit, and disarms after 1.5 s', () => {
    const t = setup({ open: A.id });
    t.type('draft');
    t.press('ctrl+c');
    expect(t.m.input.text).toBe('');
    expect(t.ctx.quitCode).toBeNull();
    tick(t.m, NOW + 5000);
    t.press('ctrl+c');
    expect(t.ctx.quitCode).toBeNull();
    t.press('ctrl+c');
    expect(t.ctx.quitCode).toBe(0);
  });
  it('closes an overlay instead of quitting', () => {
    const t = setup();
    t.press('?');
    expect(t.m.overlays.at(-1)?.kind).toBe('help');
    t.press('ctrl+c');
    expect(t.m.overlays).toHaveLength(0);
    expect(t.ctx.quitCode).toBeNull();
  });
});

describe('navigation', () => {
  it('moves the bot cursor, opens with enter and goes back with esc', async () => {
    const t = setup();
    t.press('j');
    expect(t.m.botCursor).toBe(B.id);
    t.press('G');
    expect(t.m.botCursor).toBe(C.id);
    t.press('g', 'enter');
    expect(t.m.openId).toBe(A.id);
    expect(t.m.focus).toBe('input');
    await settle(t.ctx);
    expect(t.ctx.calls.some((c) => c.name === 'page' && c.args[0] === A.id)).toBe(true);
    t.press('escape');
    expect(t.m.focus).toBe('bots');
  });
  it('filters with / and opens the only match', () => {
    const t = setup();
    t.press('/'); t.type('writ');
    expect(t.screen()).toContain('Writer');
    expect(t.screen()).not.toContain('Research');
    t.press('enter');
    expect(t.m.openId).toBe(C.id);
  });
  it('tab cycles panes; digits switch views when not typing', () => {
    const t = setup({ open: A.id });
    t.press('tab');
    expect(t.m.focus).toBe('bots');
    t.press('tab');
    expect(t.m.focus).toBe('chat');
    t.press('4');
    expect(t.m.view).toBe('routines');
    t.press('escape');
    expect(t.m.view).toBe('chat');
  });
  it('keeps drafts per bot', () => {
    const t = setup({ open: A.id });
    t.type('for shopping');
    t.press('escape', 'j', 'enter');
    expect(t.m.openId).toBe(B.id);
    expect(t.m.input.text).toBe('');
    t.press('escape', 'k', 'enter');
    expect(t.m.input.text).toBe('for shopping');
  });
});

describe('composer', () => {
  it('sends, records history, supports newline and history recall', async () => {
    const t = setup({ open: A.id, messages: { [A.id]: [] } }, { send: {} });
    t.type('line one'); t.press('ctrl+j'); t.type('two');
    expect(t.m.input.text).toBe('line one\ntwo');
    t.press('enter');
    await settle(t.ctx);
    expect(t.ctx.calls.find((c) => c.name === 'send')?.args.slice(0, 2)).toEqual([A.id, 'line one\ntwo']);
    expect(t.m.input.text).toBe('');
    t.press('up');
    expect(t.m.input.text).toBe('line one\ntwo');
  });
  it('restores the text when the server rejects the send (409 busy)', async () => {
    const err = Object.assign(new Error('busy'), { status: 409 });
    const t = setup({ open: A.id, messages: { [A.id]: [] } }, { send: () => err });
    t.type('hello'); t.press('enter');
    await settle(t.ctx);
    expect(t.m.input.text).toBe('hello');
  });
  it('accepts bracketed paste as text, not keys', () => {
    const t = setup({ open: A.id });
    update(t.m, { type: 'paste', text: 'a\nb ?' }, t.ctx);
    expect(t.m.input.text).toBe('a\nb ?');
    expect(t.m.overlays).toHaveLength(0);
  });
  it('end jumps the transcript to the bottom once the cursor is at the end', () => {
    const t = setup({ open: A.id, messages: { [A.id]: Array.from({ length: 80 }, (_, i) => msg(A, i % 2 ? 'assistant' : 'user', `message ${i}`)) } });
    t.press('pageup');
    expect(t.m.chat[`agent:${A.id}`].scroll).toBeGreaterThan(0);
    expect(t.screen()).toMatch(/more lines? · end to jump down/);
    t.press('end');
    expect(t.m.chat[`agent:${A.id}`].scroll).toBe(0);
  });
});

describe('server events', () => {
  it('streams deltas into the open chat and counts unread for others', () => {
    const t = setup({ open: A.id, messages: { [A.id]: [msg(A, 'user', 'hi')], [B.id]: [] } });
    onEvent(t.m, { type: 'message', message: { ...msg(A, 'assistant', ''), id: 'r1', meta: { streaming: true } } } as never, t.ctx);
    onEvent(t.m, { type: 'delta', threadId: `agent:${A.id}`, messageId: 'r1', text: 'Hello **there**' } as never, t.ctx);
    expect(t.screen()).toContain('Hello there');
    onEvent(t.m, { type: 'message', message: msg(B, 'assistant', 'news for you', { createdAt: NOW + 1000 }) } as never, t.ctx);
    expect(t.m.unread[B.id] ?? 0).toBeGreaterThan(0);
  });
  it('pings the target bot on an agent message and shows approval badges', () => {
    const t = setup();
    onEvent(t.m, { type: 'agent_message.created', agentMessage: { id: 'am1', chainId: 'c', hop: 1, path: [A.id], fromAgentId: A.id, toAgentId: C.id, fromThreadId: `agent:${A.id}`, senderMessageId: null, targetMessageId: null, replyMessageId: null, message: 'hey', reply: null, error: null, note: null, status: 'queued', delivery: 'async', createdAt: NOW, updatedAt: NOW, finishedAt: null, readAt: null, replyReadAt: null } } as never, t.ctx);
    expect(t.m.agentUnread[C.id]).toBe(1);
    onEvent(t.m, { type: 'approval_request', approval: { id: 'ap1', agentId: B.id, threadId: `agent:${B.id}`, tool: 'shell', args: { command: 'ls /' }, reason: 'absolute path', createdAt: NOW, expiresAt: NOW + 600_000 } } as never, t.ctx);
    expect(t.screen()).toContain('⚠1');
    t.press('ctrl+p');
    expect(t.m.overlays.at(-1)?.kind).toBe('approvals');
    expect(t.screen()).toContain('ls /');
  });
});

describe('bot management', () => {
  it('pins, makes primary and moves sections locally', () => {
    const t = setup();
    t.press('j', 'p');
    expect(t.m.local.pins).toContain(B.id);
    t.press('*');
    expect(t.m.local.primary).toBe(B.id);
    expect(t.screen()).toContain('★');
  });
  it('opens the new-bot form and creates through the API', async () => {
    const t = setup({}, { createAgent: { ...agent('Tester') } });
    t.press('n');
    expect(t.m.overlays.at(-1)?.kind).toBe('form');
    t.type('Tester');
    t.press('enter');
    await settle(t.ctx);
    expect(t.ctx.calls.find((c) => c.name === 'createAgent')?.args[0]).toMatchObject({ name: 'Tester' });
  });
  it('asks before deleting', async () => {
    const t = setup({}, { deleteAgent: { ok: true } });
    t.press('x');
    expect(t.m.overlays.at(-1)?.kind).toBe('confirm');
    t.press('escape');
    expect(t.ctx.calls.some((c) => c.name === 'deleteAgent')).toBe(false);
  });
});

describe('mouse', () => {
  it('opens a bot when its row is clicked and scrolls the chat with the wheel', () => {
    const t = setup({ open: A.id, messages: { [A.id]: Array.from({ length: 60 }, (_, i) => msg(A, 'assistant', `line ${i}`)) } });
    const rows = t.screen().split('\n');
    const y = rows.findIndex((r) => r.includes('Writer'));
    const x = rows[y].indexOf('Writer');
    update(t.m, { type: 'mouse', action: 'down', button: 0, x, y }, t.ctx);
    expect(t.m.openId).toBe(C.id);
    update(t.m, { type: 'mouse', action: 'down', button: 0, x: 3, y: 3 }, t.ctx);
    const before = t.m.openId!;
    t.m.openId = A.id;
    update(t.m, { type: 'mouse', action: 'wheelup', button: 64, x: 100, y: 15 }, t.ctx);
    expect(t.m.chat[`agent:${A.id}`].scroll).toBeGreaterThan(0);
    void before;
  });
});

describe('views (regression: 5 then n created a bot instead of a memory)', () => {
  it('switching to a panel view focuses the panel so its keys apply', () => {
    let m!: Model;
    m = onlineModel([A, B]);
    const ctx = fakeCtx(() => m);
    update(m, { type: 'key', key: key('5', {}, '5') }, ctx);
    expect(m.view).toBe('memory');
    update(m, { type: 'key', key: key('n', {}, 'n') }, ctx);
    const o = m.overlays.at(-1);
    expect(o?.kind).toBe('form');
    expect((o as { title: string }).title).not.toMatch(/New bot/);
  });
});

describe('focus after overlays (regression: `/` ignored after denying from ^p while the bot is replying)', () => {
  const ap = { id: 'ap9', agentId: A.id, threadId: `agent:${A.id}`, tool: 'shell', args: { command: 'df -h /' }, reason: 'absolute path', createdAt: NOW, expiresAt: NOW + 600_000 };
  it('deny from ^p, esc, `/` opens the bot filter and typed text goes into it', async () => {
    const t = setup({ open: A.id, messages: { [A.id]: [msg(A, 'user', 'run: df -h /')] } });
    t.m.running.add(`agent:${A.id}`);
    t.m.focus = 'input';
    onEvent(t.m, { type: 'approval_request', approval: ap } as never, t.ctx);
    t.press('ctrl+p', 'n');
    await settle(t.ctx);
    onEvent(t.m, { type: 'approval_resolved', id: ap.id } as never, t.ctx);
    t.press('escape', 'escape', '/');
    expect(t.m.filter.active).toBe(true);
    t.type('Research');
    expect(t.m.filter.text.text).toBe('Research');
    expect(t.m.overlays.length).toBe(0);
  });

  it.each([
    ['help', ['?']], ['palette', ['ctrl+k']], ['approvals', ['ctrl+p']], ['model settings', ['alt+m']],
    ['new-bot form', ['escape', 'n']], ['attach pane', ['ctrl+g']], ['memory view', ['5']],
  ])('closing %s and going back to the list leaves `/` working', (_n, open) => {
    const t = setup({ open: A.id, messages: { [A.id]: [msg(A, 'user', 'hi')] } });
    t.m.focus = 'chat';
    t.press(...open);
    for (let i = 0; i < 4 && (t.m.overlays.length || t.m.focus !== 'bots'); i++) t.press('escape');
    expect(t.m.overlays).toEqual([]);
    expect(t.m.focus).toBe('bots');
    t.press('/');
    expect(t.m.filter.active).toBe(true);
  });
});


describe('ESC glued to the next key (regression: "\\x1b/" in one read became alt+/ and the typed name ran list keys)', () => {
  it.each([
    { delivery: 'one read', first: '\x1b\t', rest: '', gap: 0 },
    { delivery: 'split before timeout', first: '\x1b', rest: '\t', gap: 1 },
    { delivery: 'split after timeout', first: '\x1b', rest: '\t', gap: ESC_TIMEOUT_MS + 1 },
  ])('Esc then Tab in $delivery selects chat without editing the draft', ({ first, rest, gap }) => {
    const user = msg(A, 'user', 'When?', { meta: { recalled: [{ id: 'n', content: 'Tuesday at nine' }] } });
    const t = setup({ open: A.id, messages: { [A.id]: [user, msg(A, 'assistant', 'OK')] } });
    t.type('keep this');
    const parser = new InputParser();
    const events = [...parser.feed(first, NOW), ...parser.feed(rest + '[[e', NOW + gap)];
    for (const ev of events) update(t.m, ev, t.ctx);
    expect(t.m.input.text).toBe('keep this');
    expect(t.m.focus).toBe('chat');
    expect(t.screen()).toContain('Tuesday at nine');
    t.press('5');
    expect(t.m.view).toBe('memory');
  });
  it('keeps explicitly encoded Alt+Tab distinct from Esc then Tab', () => {
    const t = setup({ open: A.id });
    for (const ev of new InputParser().feed('\x1b[9;3u')) update(t.m, ev, t.ctx);
    expect(t.m.focus).toBe('input');
    expect(t.m.input.text).toBe('');
  });
  it('an unbound alt+char acts as escape then that char', () => {
    const t = setup({ open: A.id, messages: { [A.id]: [msg(A, 'user', 'hi')] } });
    t.m.focus = 'chat';
    t.press('alt+/');
    expect(t.m.focus).toBe('bots');
    expect(t.m.filter.active).toBe(true);
    t.type('Research');
    expect(t.m.filter.text.text).toBe('Research');
    expect(t.m.overlays).toEqual([]);
  });
  it('bound alt keys keep their meaning', () => {
    const t = setup({ open: A.id });
    t.m.focus = 'chat';
    t.press('alt+m', 'alt+enter');
    expect(t.m.focus).not.toBe('bots');
  });
});

describe('first-run onboarding (pick a CLI provider)', () => {
  it('moves with the arrow keys, tells a signed-out CLI how to sign in, and mock/decide-later work', async () => {
    const clis2 = { clis: [{ id: 'claude-code', label: 'Claude Code', installed: true, auth: { state: 'logged_out' }, login: 'claude  (then type /login)' }] };
    const prov = { providers: [{ id: 'mock', kind: 'mock', staticModels: ['mock'] }, { id: 'claude-code', label: 'Claude Code', kind: 'cli', staticModels: ['sonnet'] }], default: { provider: 'mock', model: 'mock' } };
    const open = async (keys: string[]) => {
      let m!: Model;
      m = onlineModel([A], {}); m.firstRun = true; m.conn.everOnline = false;
      const ctx = fakeCtx(() => m, { providers: prov, get: () => clis2, putSettings: (settings: object) => settings });
      onHello(m, { bootId: 'b', running: [], approvals: [], replay: 'exact' } as never, false, ctx);
      await settle(ctx);
      for (const k of keys) update(m, { type: 'key', key: K(k) }, ctx);
      await settle(ctx);
      return { m, ctx };
    };
    let r = await open(['down', 'enter']); // → Mock
    expect(r.ctx.calls.find((c) => c.name === 'putSettings')?.args[0]).toEqual({ provider: 'mock', model: 'mock' });
    r = await open(['down', 'down', 'enter']); // → Decide later: nothing is changed, but it isn't asked again
    expect(r.ctx.calls.some((c) => c.name === 'putSettings')).toBe(false);
    expect(r.m.local.onboarded).toBe(true);
    r = await open(['down', 'up', 'enter']); // down then up lands on Claude Code again
    expect(r.ctx.calls.find((c) => c.name === 'putSettings')?.args[0]).toEqual({ provider: 'claude-code', model: 'sonnet' });
    expect(r.m.toast?.text).toMatch(/Sign in first: claude {2}\(then type \/login\)/);
  });
  const providers = { providers: [{ id: 'mock', label: 'Mock', kind: 'mock', staticModels: ['mock'] }, { id: 'claude-code', label: 'Claude Code', kind: 'cli', staticModels: ['sonnet'] }, { id: 'codex', label: 'Codex CLI', kind: 'cli', staticModels: [] }], default: { provider: 'mock', model: 'mock' } };
  const clis = { clis: [{ id: 'codex', label: 'Codex CLI', installed: false }, { id: 'claude-code', label: 'Claude Code', installed: true, auth: { state: 'subscription', detail: 'Claude Max' } }, { id: 'cursor', label: 'Cursor CLI', installed: true, login: 'cursor-agent login', auth: { state: 'logged_out', detail: 'Not logged in' } }] };
  const hello = { bootId: 'b', running: [], approvals: [], replay: 'exact' };
  it('offers installed CLIs first, disables missing ones, and sets the provider', async () => {
    let m!: Model;
    m = onlineModel([A], {});
    m.firstRun = true; m.conn.everOnline = false;
    const ctx = fakeCtx(() => m, { providers, get: (p: string) => (p === '/api/cli' ? clis : []), putSettings: { provider: 'claude-code' } });
    onHello(m, hello as never, false, ctx);
    await settle(ctx);
    const o = m.overlays.at(-1) as { kind: string; items: { label: string; value: string; disabled?: string }[]; note?: string };
    expect(o.kind).toBe('picker');
    // installed + signed in, installed but signed out, then the missing one (disabled), mock, decide later
    expect(o.items.map((i) => i.value)).toEqual(['claude-code', 'cursor', 'codex', 'mock', '']);
    expect(o.items.map((i) => i.hint)).toEqual(['installed', 'installed · sign in first', undefined, 'current', undefined]);
    expect(o.items[2].disabled).toBe('not installed');
    expect(o.note).toMatch(/Found 2 coding-agent CLIs/);
    update(m, { type: 'key', key: K('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'putSettings')?.args[0]).toEqual({ provider: 'claude-code', model: 'sonnet' });
    expect(view(m).toText()).toContain('Default provider set to Claude Code.');
    expect(m.local.onboarded).toBe(true);
  });
  it('is skipped on servers without /api/cli, when a provider is ready, and when not a first run', async () => {
    for (const [first, get, def] of [[true, (p: string) => (p === '/api/cli' ? new ApiErr() : []), 'mock'], [true, () => clis, 'xai-cli'], [false, () => clis, 'mock']] as const) {
      let m!: Model;
      m = onlineModel([A], {});
      m.firstRun = first; m.conn.everOnline = false;
      const ctx = fakeCtx(() => m, { providers: { ...providers, providers: [...providers.providers, { id: 'xai-cli', kind: 'cli' }], default: { provider: def, model: '' } }, get });
      onHello(m, hello as never, false, ctx);
      await settle(ctx);
      expect(m.overlays).toEqual([]);
    }
  });
});
class ApiErr extends Error { status = 404; }
