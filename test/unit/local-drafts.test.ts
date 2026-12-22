import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { switchChat } from '../../src/state/chats.js';
import { ed } from '../../src/state/editor.js';
import { LocalDrafts } from '../../src/state/local-drafts.js';
import { field, form, update } from '../../src/state/update.js';
import { InputParser } from '../../src/term/input.js';
import { panelItems } from '../../src/ui/panels.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const bot = agent('Ana');
const chat = { id: 'side', agentId: bot.id, title: 'Later', threadId: 'chat:side', main: false, archived: false,
  createdAt: 5, updatedAt: 6, lastMessageAt: null, preview: '', messageCount: 0, running: false };
const room = { id: 'side', name: 'Group', memberIds: [bot.id], leadAgentId: bot.id, createdAt: 3, updatedAt: 3, maxHops: 1 };
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-drafts-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function start(url = 'http://LOCALHOST:80/Server/', createdAt = bot.createdAt) {
  const m = onlineModel([{ ...bot, createdAt }], { open: bot.id });
  m.conn.url = url;
  m.features.multipleChats = m.features.rooms = m.features.parallelTasks = true;
  m.chats[bot.id] = [chat];
  const drafts = m.localDrafts = new LocalDrafts(path.join(dir, 'state.json'), url);
  const ctx = fakeCtx(() => m, { send: { ok: true, threadId: `agent:${bot.id}` } });
  const parser = new InputParser();
  function type(keys: string) {
    for (const event of [...parser.feed(keys), ...parser.flush()]) update(m, event, ctx);
    drafts.sync(m);
  }
  function toggle() {
    m.view = 'settings';
    m.focus = 'chat';
    m.panels.idx = panelItems(m).findIndex(item => item.key === ':local-drafts');
    expect(view(m).toText()).toContain('Recover text drafts');
    type('\r');
    expect(m.overlays.at(-1)?.kind).toBe('confirm');
    type('y');
    type('\x1b');
  }
  function group(createdAt = room.createdAt) {
    const target = { ...room, createdAt };
    const input = { view: { room: target, messages: [], typing: [] }, tasks: [], input: ed(), scroll: 0 };
    m.rooms = [target];
    m.overlays.push({ kind: 'rooms', idx: 0, rooms: m.rooms, room: input });
    drafts.sync(m);
    return input;
  }
  drafts.sync(m);
  return { m, type, toggle, group, ctx, drafts };
}

describe('local text recovery', () => {
  it('requires explicit confirmation, restores only the matching server and bot, and erases immediately', () => {
    const a = start();
    a.type('private');
    expect(start().m.input.text).toBe('');
    expect(fs.readdirSync(dir)).toEqual([]);
    a.toggle();
    expect(a.drafts.enabled).toBe(true);
    a.type('\x03\x03');
    expect(a.ctx.quitCode).toBe(0);
    expect(a.m.input.text).toBe('private');
    const b = start('http://localhost/Server');
    expect(b.m.input.text).toBe('private');
    expect(b.ctx.calls).toEqual([]);
    expect(start('http://localhost/server').m.input.text).toBe('');
    expect(start(undefined, bot.createdAt + 1).m.input.text).toBe('');
    b.toggle();
    expect(b.m.input.text).toBe('private');
    a.type(' stale');
    expect(start().drafts.enabled).toBe(false);
    expect(start().m.input.text).toBe('');
    expect(b.ctx.calls).toEqual([]);
  });

  it('keeps the latest revision per destination across two processes, clears, and independent groups', () => {
    const a = start();
    a.toggle();
    a.type('first');
    const b = start();
    b.type(' version');
    a.type(' conflicting');
    a.group();
    a.type('group only');
    expect(start().m.input.text).toBe('first version');
    expect(start().group().input.text).toBe('group only');
    expect(start().group(9).input.text).toBe('');
    a.type('\x03');
    b.type('\x15');
    a.type(' stale');
    expect(start().m.input.text).toBe('');
    expect(start().group().input.text).toBe('group only');
    b.toggle();
    b.toggle();
    a.type(' old consent');
    expect(start().group().input.text).toBe('');
  });

  it('can still discard an attached draft without quitting, including a recovered image-only draft', () => {
    const a = start();
    a.toggle();
    a.m.attachments = [{ name: 'image.png', dataUrl: 'data:image/png;base64,AA==', size: 1 }];
    a.drafts.sync(a.m);
    const b = start();
    b.type('\x03n');
    expect(view(b.m).toText()).toContain('Reattach 1 image');
    b.type('\x03y');
    expect(b.ctx.quitCode).toBeNull();
    expect(view(start().m).toText()).not.toContain('Reattach');
    a.type('\x03y');
    expect(a.m.attachments).toHaveLength(0);
  });

  it('preserves the next edit across a late acknowledgement and an older session quitting', async () => {
    const a = start();
    a.toggle();
    a.type('first');
    const b = start();
    a.type('\rsecond');
    await settle(a.ctx);
    a.drafts.sync(a.m);
    b.type('\x03\x03');
    expect(start().m.input.text).toBe('second');
    expect(a.ctx.calls.filter(c => c.name === 'send').map(c => c.args)).toEqual([[bot.id, 'first', []]]);
    expect(b.ctx.calls).toEqual([]);
  });

  it('requires an exact unarchived chat and never replaces newer edits while waiting for ownership', () => {
    const a = start();
    a.toggle();
    switchChat(a.m, bot.id, chat.id, a.ctx);
    a.type('side only');
    const side = () => {
      const b = start();
      delete b.m.chats[bot.id];
      switchChat(b.m, bot.id, chat.id, b.ctx);
      b.drafts.sync(b.m);
      expect(b.m.input.text).toBe('');
      return b;
    };
    for (const rows of [[{ ...chat, archived: true }], [{ ...chat, agentId: 'other' }], [{ ...chat, createdAt: 8 }], [chat, chat]]) {
      const b = side();
      b.m.chats[bot.id] = rows;
      b.drafts.sync(b.m);
      expect(b.m.input.text).toBe('');
    }
    const b = side();
    b.m.chats[bot.id] = [chat];
    b.drafts.sync(b.m);
    expect(b.m.input.text).toBe('side only');
    const c = side();
    c.type('new draft');
    c.m.chats[bot.id] = [chat];
    c.drafts.sync(c.m);
    expect(c.m.input.text).toBe('new draft');
    expect(c.ctx.calls.some(call => call.name === 'send')).toBe(false);
  });

  it('stores no image bytes, paths, secret fields or commands, and does not send a recovered caption alone', async () => {
    const a = start();
    a.toggle();
    a.type('caption');
    a.m.attachments = [{ name: 'private.png', dataUrl: 'data:image/png;base64,AAAA', size: 3 }];
    form(a.m, 'Secret', [field('key', 'Password', '', { mask: true })], () => {});
    a.type('never store this');
    const files = path.join(dir, 'state.json.drafts');
    const file = path.join(files, fs.readdirSync(files)[0], 'text.json');
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).toContain('caption');
    expect(raw).not.toMatch(/never store|private\.png|base64/);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const b = start();
    expect(view(b.m).toText()).toContain('Reattach 1 image');
    b.type('\ry');
    expect(b.ctx.calls).toEqual([]);
    b.type('\r');
    await settle(b.ctx);
    expect(b.ctx.calls.filter(c => c.name === 'send').map(c => c.args)).toEqual([[bot.id, 'caption', []]]);
    expect(start().m.input.text).toBe('');
    b.type('/btw secret question');
    expect(fs.readFileSync(file, 'utf8')).not.toContain('secret question');
  });
});
