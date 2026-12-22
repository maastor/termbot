import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { EventStream } from '../../src/api/events.js';
import type { ChatTask, Hello } from '../../src/api/types.js';
import { runApp } from '../../src/app.js';
import { DEFAULT_CONFIG } from '../../src/config.js';
import { Logger } from '../../src/log.js';
import { serverKey } from '../../src/localstate.js';
import { loadAllChats, loadThreadTasks } from '../../src/state/chats.js';
import { ed } from '../../src/state/editor.js';
import { act, loadThread, onEvent, onReset, syncSidebarOnConnect, update } from '../../src/state/update.js';
import { key } from '../../src/term/input.js';
import { agent, CAPS, fakeCtx, msg, onlineModel, settle } from '../helpers/fixtures.js';

const a = agent('Alpha'), b = agent('Bravo');
const threadId = `agent:${a.id}`;
const hello: Hello = { bootId: 'boot', lastEventId: 'boot.1.1', running: [], approvals: [], replay: 'none' };
const health = { ok: true, version: '0.4.0', apiVersion: 1, schemaVersion: 3, uptimeSec: 1, provider: 'mock', model: 'mock', checks: {}, features: [] };

async function drive(respond: (url: string) => Response | Promise<Response>, test: (input: PassThrough, calls: string[]) => Promise<void>) {
  const calls: string[] = [];
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    calls.push(String(input));
    return respond(String(input));
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-connection-'));
  const stdin = new PassThrough(), stdout = new PassThrough();
  stdout.resume();
  const app = runApp({
    cfg: { ...DEFAULT_CONFIG }, log: new Logger(null), caps: CAPS, noAutoUpdate: true,
    url: 'http://a', configFile: path.join(dir, 'config'), stateFile: path.join(dir, 'state'), firstRun: false,
    stdin: stdin as unknown as NodeJS.ReadStream, stdout: stdout as unknown as NodeJS.WriteStream,
  });
  try {
    await test(stdin, calls);
  } finally {
    stdin.write('\x03\x03\x03');
    await app;
    fetch.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('connection ownership', () => {
  it('keeps server path case distinct without splitting hostname aliases', () => {
    expect(serverKey('http://SERVER/A/')).toBe(serverKey('http://server/A'));
    expect(serverKey('http://server/A')).not.toBe(serverKey('http://server/a'));
  });
  it('ignores retries during health, and an old health response cannot open a second stream on the new URL', async () => {
    const pending = Promise.withResolvers<Response>();
    await drive((url) => {
      if (url === 'http://a/api/health') return pending.promise;
      if (url.endsWith('/health')) return Response.json(health);
      return new Response('', { status: 404 });
    }, async (stdin, calls) => {
      stdin.write('rrs\x01\x0bhttp://b\r');
      await setImmediate();
      pending.resolve(Response.json(health));
      await setImmediate();
      expect(calls.filter((c) => c.endsWith('/events'))).toEqual(['http://b/api/events']);
      expect(calls.filter((c) => c.endsWith('/health'))).toEqual(['http://a/api/health', 'http://b/api/health']);
    });
  });

  it('never starts previews against B when the A agent list arrives after switching', async () => {
    const pending = Promise.withResolvers<Response>();
    await drive((url) => {
      if (url.endsWith('/health')) return Response.json(health);
      if (url.endsWith('/events')) return new Response(`event: hello\ndata: ${JSON.stringify(hello)}\n\n`);
      if (url.endsWith('/agents')) return url.startsWith('http://a/') ? pending.promise : Response.json([b]);
      return new Response('', { status: 404 });
    }, async (stdin, calls) => {
      await setImmediate();
      stdin.write('\x0bchange server\r\x15http://b\r');
      await setImmediate();
      pending.resolve(Response.json([a]));
      await setImmediate();
      expect(calls).toContain('http://a/api/agents');
      expect(calls.some((url) => url.startsWith(`http://b/api/agents/${b.id}/messages`))).toBe(true);
      expect(calls.some((url) => url.includes(a.id))).toBe(false);
    });
  });

  it('renegotiates on boot change before any further data requests', async () => {
    let healthReads = 0;
    const events = [hello, { ...hello, bootId: 'new', replay: 'exact' }].map((h) => `event: hello\ndata: ${JSON.stringify(h)}\n\n`).join('');
    await drive((url) => {
      if (url.endsWith('/health')) return Response.json(++healthReads === 1 ? health : { ...health, apiVersion: 99 });
      if (url.endsWith('/events')) return new Response(events);
      return new Response('', { status: 404 });
    }, async (_, calls) => {
      await setImmediate();
      expect(healthReads).toBe(2);
      expect(calls.at(-1)).toBe('http://a/api/health');
      expect(calls.filter((url) => url.endsWith('/events'))).toHaveLength(1);
    });
  });

  it('owns one SSE attempt and ignores bytes delivered after close, even mid-chunk', async () => {
    const pending = Promise.withResolvers<Response>();
    const seen: string[] = [];
    let attempts = 0;
    const stream = new EventStream('http://a', {
      hello() { seen.push('hello'); stream.close(); }, event(e) { seen.push(e.type); }, reset() {}, status() {},
    }, { fetchImpl: async () => { attempts++; return pending.promise; } });
    stream.start(); stream.start();
    pending.resolve(new Response(`event: hello\ndata: ${JSON.stringify(hello)}\n\nid: late\ndata: {"type":"agents_changed"}\n\n`));
    await setImmediate();
    stream.close();
    expect(attempts).toBe(1);
    expect(seen).toEqual(['hello']);
    expect(stream.lastEventId).not.toBe('late');
  });

  it('discards both open and cached histories on reset', async () => {
    const m = onlineModel([a, b], { open: a.id, messages: { [a.id]: [msg(a, 'user', 'old')], [b.id]: [msg(b, 'user', 'removed')] } });
    m.lastBootId = 'before';
    const ctx = fakeCtx(() => m, { agents: [a, b], health, rooms: [] });
    onReset(m, ctx);
    await settle(ctx);
    expect(m.threads[threadId].messages).toEqual([]);
    expect(m.threads[`agent:${b.id}`]?.loaded).toBeFalsy();
  });
});

describe('snapshot ownership', () => {
  it('does not abandon a selected chat while the newer per-agent list is pending', async () => {
    const m = onlineModel([a], { open: a.id });
    m.features.multipleChats = true;
    m.local.selectedChat[a.id] = 'side';
    m.input = ed('unfinished side draft');
    const newer = Promise.withResolvers<unknown>();
    const ctx = fakeCtx(() => m, { allChats: { [a.id]: [{ id: 'main' }] }, agentChats: newer.promise });
    loadAllChats(m, ctx);
    onEvent(m, { type: 'chats_changed', agentId: a.id }, ctx);
    await setImmediate();
    newer.resolve([{ id: 'main' }, { id: 'side' }]);
    await settle(ctx);
    expect(m.local.selectedChat[a.id]).toBe('side');
    expect(m.input.text).toBe('unfinished side draft');
  });

  it('drops a removed bot and its delayed history without a cached chat summary', async () => {
    const m = onlineModel([a, b], { open: a.id });
    const pending = Promise.withResolvers<unknown>();
    const ctx = fakeCtx(() => m, { agents: [b], page: (id: string) => id === a.id ? pending.promise : { messages: [] } });
    loadThread(m, a.id, ctx);
    onEvent(m, { type: 'agents_changed' }, ctx);
    await setImmediate();
    pending.resolve({ messages: [msg(a, 'user', 'stale')] });
    await settle(ctx);
    expect(m.openId).toBeNull();
    expect(m.threads[threadId]).toBeUndefined();
    expect(m.previews[a.id]).toBeUndefined();
  });
  it('merges streamed updates and deletion of an unseen row into a delayed message page', async () => {
    const old = msg(a, 'assistant', 'old'), removed = msg(a, 'user', 'removed'), kept = msg(a, 'user', 'kept');
    const m = onlineModel([a], { open: a.id });
    const ctx = fakeCtx(() => m, { page: { messages: [old, removed, kept], hasMore: false } });
    loadThread(m, a.id, ctx);
    onEvent(m, { type: 'message_updated', message: { ...old, content: 'live' } }, ctx);
    onEvent(m, { type: 'delta', threadId, messageId: old.id, text: '!' }, ctx);
    onEvent(m, { type: 'message_deleted', threadId: '', id: removed.id }, ctx);
    await settle(ctx);
    expect(m.threads[threadId].messages.map((x) => x.content)).toEqual(['live!', 'kept']);
  });

  it('never restores older pages or active tasks after confirmed clear', async () => {
    const m = onlineModel([a], { open: a.id });
    m.features.parallelTasks = true;
    const page = Promise.withResolvers<unknown>(), tasks = Promise.withResolvers<unknown>();
    const ctx = fakeCtx(() => m, { page: page.promise, chatTasks: tasks.promise, clear: { ok: true } });
    loadThread(m, a.id, ctx);
    loadThreadTasks(m, a.id, 'main', ctx);
    act(m, 'clear-chat', ctx);
    update(m, { type: 'key', key: key('y') }, ctx);
    await setImmediate();
    page.resolve({ messages: [msg(a, 'user', 'deleted')] });
    tasks.resolve([{ id: 'old', parentThreadId: threadId, status: 'running' }]);
    await settle(ctx);
    expect(m.threads[threadId].messages).toEqual([]);
    expect(m.chatTasks[threadId] ?? []).toEqual([]);
  });

  it('keeps terminal task events and higher sidebar revisions against pending HTTP reads', async () => {
    const m = onlineModel([a], { open: a.id });
    m.features.parallelTasks = m.features.sidebarSync = true;
    const task = { id: 't', agentId: a.id, parentThreadId: threadId, status: 'running', taskNumber: 1 } as ChatTask;
    const sidebar = { revision: 1, primary: null, pins: [], sections: {}, sectionOrder: [], updatedAt: 1 };
    const ctx = fakeCtx(() => m, { chatTasks: [task], sidebar });
    loadThreadTasks(m, a.id, 'main', ctx);
    syncSidebarOnConnect(m, ctx);
    onEvent(m, { type: 'chat_task.completed', task: { ...task, status: 'done' } }, ctx);
    onEvent(m, { type: 'sidebar_changed', sidebar: { ...sidebar, revision: 2, pins: [a.id] } }, ctx);
    await settle(ctx);
    expect(m.chatTasks[threadId][0].status).toBe('done');
    expect(m.local.pins).toEqual([a.id]);
  });

  it('does not erase room read marks during bot refresh', async () => {
    const m = onlineModel([a]);
    m.local.lastRead['room:r'] = 71;
    const ctx = fakeCtx(() => m, { agents: [a] });
    onEvent(m, { type: 'agents_changed' }, ctx);
    await settle(ctx);
    expect(m.local.lastRead['room:r']).toBe(71);
  });
});
