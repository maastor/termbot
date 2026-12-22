import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { runApp } from '../../src/app.js';
import { DEFAULT_CONFIG } from '../../src/config.js';
import { LocalStore } from '../../src/localstate.js';
import { Logger } from '../../src/log.js';
import { agent, CAPS } from '../helpers/fixtures.js';

const grok = agent('Grok'), nova = agent('Nova');
const main = { id: 'main', agentId: grok.id, threadId: `agent:${grok.id}`, title: 'Main chat', main: true, archived: false };
const atlas = { id: 'atlas', agentId: grok.id, threadId: 'chat:atlas', title: 'Atlas', main: false, archived: false };
const chats = { [grok.id]: [main, atlas] };
const approval = { id: 'review', agentId: grok.id, threadId: atlas.threadId, chatId: atlas.id, tool: 'read', args: {}, expiresAt: Date.now() + 60_000 };
const dest = `/api/agents/${grok.id}/chats/atlas/messages`;

interface Lists { agents?: unknown; chats?: unknown; features?: readonly string[]; agentChats?: unknown }
interface Session {
  keys: (text: string) => Promise<void>;
  restart: (lists?: Lists) => Promise<void>;
  changed: (type: 'agents_changed' | 'chats_changed') => Promise<void>;
  writes: { path: string; body: unknown }[];
  image: string;
}

async function drive(columns: number, test: (s: Session) => Promise<void>, chat = atlas.id) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-restart-'));
  const image = path.join(dir, 'note.png');
  fs.writeFileSync(image, Buffer.from('89504e47', 'hex'));
  const url = 'http://a', stateFile = path.join(dir, 'state');
  const store = new LocalStore(stateFile);
  const local = store.forServer(url);
  local.lastOpen = grok.id;
  local.selectedChat[grok.id] = chat;
  store.save(true);
  const stdin = new PassThrough(), stdout = Object.assign(new PassThrough(), { columns, rows: 36 });
  stdout.resume();
  const writes: Session['writes'] = [];
  let bootId = 'before', lists: Lists = {};
  let events: ReadableStreamDefaultController<Uint8Array>;
  const hello = () => events.enqueue(new TextEncoder().encode(`event: hello\ndata: ${JSON.stringify({
    bootId, lastEventId: bootId, running: [], approvals: [approval], replay: 'none',
  })}\n\n`));
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const { pathname } = new URL(String(input));
    if (pathname === '/api/health') return Response.json({
      ok: true, version: '0.4.0', apiVersion: 1, schemaVersion: 3, provider: 'mock', model: 'mock', checks: {},
      features: lists.features ?? ['multiple-chats'],
    });
    if (pathname === '/api/events') return new Response(new ReadableStream<Uint8Array>({
      start(c) { events = c; hello(); init?.signal?.addEventListener('abort', () => c.close(), { once: true }); },
    }));
    if (pathname === '/api/agents') return Response.json(await (lists.agents ?? [grok, nova]));
    if (pathname === '/api/chats') return Response.json(await (lists.chats ?? chats));
    if (pathname === `/api/agents/${grok.id}/chats`) return Response.json(await (lists.agentChats ?? chats[grok.id]));
    if (pathname === '/api/approvals') return Response.json([approval]);
    if (pathname.endsWith('/messages/page')) return Response.json({ messages: [], hasMore: false, oldestId: null });
    if (init?.method === 'POST' && (/\/messages$/.test(pathname) || pathname.startsWith('/api/approvals/'))) {
      writes.push({ path: pathname, body: JSON.parse(String(init.body)) });
      return Response.json({ ok: true });
    }
    return new Response('', { status: 404 });
  });
  const exits = new Set(process.listeners('exit'));
  const app = runApp({
    cfg: { ...DEFAULT_CONFIG }, log: new Logger(null), caps: CAPS, noAutoUpdate: true,
    url, configFile: path.join(dir, 'config'), stateFile, firstRun: false,
    stdin: stdin as unknown as NodeJS.ReadStream, stdout: stdout as unknown as NodeJS.WriteStream,
  });
  const restore = process.listeners('exit').find(fn => !exits.has(fn));
  const keys = async (text: string) => { stdin.write(text); await setImmediate(); };
  const changed: Session['changed'] = async type => {
    events.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type, agentId: grok.id })}\n\n`));
    await setImmediate();
  };
  const restart: Session['restart'] = async (next = {}) => {
    lists = next;
    bootId = 'after';
    hello();
    await setImmediate();
    expect(writes).toEqual([]);
  };
  try {
    await setImmediate();
    await keys('zz\r');
    expect(writes).toEqual([]);
    await test({ keys, restart, changed, writes, image });
  } finally {
    stdin.write('\x03\x03\x03');
    await app;
    if (restore) process.off('exit', restore);
    fetch.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('composer across a changed Maestro boot ID', () => {
  it.each([80, 144])('sends the attached draft to Atlas on exactly one Enter at %i columns', async cols => {
    await drive(cols, async ({ keys, restart, writes, image }) => {
      await keys(`hello yYnNpP\x18${image}\r`);
      await restart();
      await keys('\r');
      expect(writes).toEqual([{ path: dest, body: {
        content: 'hello yYnNpP', attachments: [{ type: 'image', name: 'note.png', dataUrl: 'data:image/png;base64,iVBORw==' }],
      } }]);
    });
  });

  it('waits for the bot when chat metadata arrives first', async () => {
    await drive(80, async ({ keys, restart, writes }) => {
      const agents = Promise.withResolvers<unknown>();
      await keys('atlas only');
      await restart({ agents: agents.promise });
      await keys('\r');
      agents.resolve([nova, grok]);
      await setImmediate();
      expect(writes).toEqual([]);
      await keys('\r');
      expect(writes).toEqual([{ path: dest, body: { content: 'atlas only' } }]);
    });
  });

  it.each([atlas, main])('never sends or queues Enter while waiting for $title metadata', async chat => {
    await drive(120, async ({ keys, restart, writes }) => {
      const delayed = Promise.withResolvers<unknown>();
      await keys('still editing');
      await restart({ chats: delayed.promise });
      await keys('\r\r');
      delayed.resolve(chats);
      await setImmediate();
      expect(writes).toEqual([]);
      await keys('\r');
      expect(writes).toEqual([{ path: chat.main ? `/api/agents/${grok.id}/messages` : dest, body: { content: 'still editing' } }]);
    }, chat.id);
  });

  it.each([
    ['missing bot', { agents: [nova] }],
    ['missing chat', { chats: { [grok.id]: [main] } }],
    ['archived chat', { chats: { [grok.id]: [main, { ...atlas, archived: true }] } }],
    ['different owner', { chats: { [grok.id]: [{ ...atlas, agentId: nova.id }] } }],
    ['different thread', { chats: { [grok.id]: [{ ...atlas, threadId: main.threadId }] } }],
    ['missing metadata', { chats: {} }],
    ['missing feature', { features: [] }],
  ] as const)('leaves the composer inactive for a %s', async (_, lists) => {
    await drive(120, async ({ keys, restart, writes }) => {
      await keys('atlas only');
      await restart(lists);
      await keys('zz\r');
      expect(writes).toEqual([]);
    });
  });

  it('rejects a stale summary if a newer chat list is pending when agents arrive', async () => {
    await drive(120, async ({ keys, restart, changed, writes }) => {
      const agents = Promise.withResolvers<unknown>(), latest = Promise.withResolvers<unknown>();
      await keys('atlas only');
      await restart({ agents: agents.promise, agentChats: latest.promise });
      await changed('chats_changed');
      agents.resolve([grok, nova]);
      await setImmediate();
      await keys('\r');
      latest.resolve([main]);
      await setImmediate();
      await keys('zz\r');
      expect(writes).toEqual([]);
    });
  });

  it('waits for the newer bot list if it changes while chat details load', async () => {
    await drive(120, async ({ keys, restart, changed, writes }) => {
      const delayed = Promise.withResolvers<unknown>(), latest = Promise.withResolvers<unknown>();
      const lists: Lists = { chats: delayed.promise };
      await keys('atlas only');
      await restart(lists);
      lists.agents = latest.promise;
      await changed('agents_changed');
      delayed.resolve(chats);
      await setImmediate();
      await keys('\r');
      latest.resolve([nova]);
      await setImmediate();
      expect(writes).toEqual([]);
    });
  });

  it('does not transfer input to Main when the restored chat disappears', async () => {
    await drive(120, async ({ keys, restart, changed, writes }) => {
      await keys('atlas only');
      await restart({ agentChats: [main] });
      await changed('chats_changed');
      await keys('zz\r');
      expect(writes).toEqual([]);
    });
  });

  it('does not take focus from a manually opened bot when Atlas arrives late', async () => {
    await drive(80, async ({ keys, restart, writes }) => {
      const delayed = Promise.withResolvers<unknown>();
      await keys('atlas only');
      await restart({ chats: delayed.promise });
      await keys('\x1b[B\rnova only');
      delayed.resolve(chats);
      await setImmediate();
      await keys('\r');
      expect(writes).toEqual([{ path: `/api/agents/${nova.id}/messages`, body: { content: 'nova only' } }]);
    });
  });

  it('does not transfer a delayed restore to a different server with matching IDs', async () => {
    await drive(120, async ({ keys, restart, writes }) => {
      const delayed = Promise.withResolvers<unknown>();
      await keys('atlas only');
      await restart({ chats: delayed.promise });
      await keys('\x0bchange server\r\x15http://b\r');
      delayed.resolve(chats);
      await setImmediate();
      await keys('\rnew server\r');
      expect(writes).toEqual([{ path: `/api/agents/${grok.id}/messages`, body: { content: 'new server' } }]);
    });
  });

  it.each([['a selected approval', '\x10\r'], ['an attachment form', '\x18'], ['the bot list', '\t']])(
    'never resumes input from %s', async (_, action) => {
      await drive(120, async ({ keys, restart, writes }) => {
        await keys(`draft${action}`);
        await restart();
        await keys('y\r');
        expect(writes).toEqual([]);
        await keys('\r');
        expect(writes).toEqual([{ path: dest, body: { content: 'draft' } }]);
      });
    });
});
