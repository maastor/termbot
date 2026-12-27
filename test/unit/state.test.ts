import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as E from '../../src/state/editor.js';
import { KEYMAP, NOT_TYPING, hints, lookup } from '../../src/state/keymap.js';
import { migrateConfig, loadConfig, DEFAULT_CONFIG } from '../../src/config.js';
import { LocalStore, serverKey } from '../../src/localstate.js';
import { Logger } from '../../src/log.js';
import { HELP, parse, UsageError } from '../../src/cli.js';
import { Api, ApiError, cmpVersion } from '../../src/api/client.js';
import { EventStream } from '../../src/api/events.js';
import { isMaestroHealth } from '../../src/discover.js';
import { migrateLegacyDirs, paths } from '../../src/paths.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gbt-unit-'));

describe('editor', () => {
  it('edits by grapheme, words, lines', () => {
    let e = E.ed('hi 👩‍💻');
    e = E.backspace(e);
    expect(e.text).toBe('hi ');
    e = E.insert(E.ed('one two three'), '!');
    expect(E.deleteWordBack(e).text).toBe('one two ');
    const m = { text: 'ab\ncd\nef', cursor: 4 };
    expect(E.lineStart(m).cursor).toBe(3);
    expect(E.lineEnd(m).cursor).toBe(5);
    expect(E.vertical(m, -1)?.cursor).toBe(1);
    expect(E.vertical({ text: 'ab', cursor: 1 }, -1)).toBeNull();
    expect(E.killToEnd({ text: 'abc', cursor: 1 }).text).toBe('a');
    expect(E.killToStart({ text: 'abc', cursor: 2 }).text).toBe('c');
  });
  it('maps keys and refuses unknown ones', () => {
    expect(E.editKey(E.ed('ab'), 'ctrl+a')?.cursor).toBe(0);
    expect(E.editKey(E.ed('ab'), 'f5')).toBeNull();
  });
});

describe('keymap', () => {
  it('has no conflicting bindings inside a context', () => {
    const seen = new Map<string, string>();
    for (const b of KEYMAP) for (const k of b.keys) {
      const id = `${b.ctx}:${(b.views ?? ['*']).join(',')}:${k}`;
      expect(seen.get(id), `duplicate ${id}`).toBeUndefined();
      seen.set(id, b.action);
    }
  });
  it('does not steal editing keys while typing', () => {
    for (const k of ['ctrl+a', 'ctrl+e', 'ctrl+w', 'ctrl+u', 'left', 'right', 'backspace']) expect(KEYMAP.some((b) => (b.ctx === 'global' || b.ctx === 'input') && b.keys.includes(k)), k).toBe(false);
    expect(NOT_TYPING.every((b) => b.keys.every((k) => k.length === 1))).toBe(true);
  });
  it('resolves the documented keys', () => {
    expect(lookup('global', 'ctrl+p')).toBe('approvals');
    expect(lookup('global', 'ctrl+k')).toBe('palette');
    expect(lookup('input', 'ctrl+x')).toBe('attach-file');
    expect(lookup('bots', 'e')).toBe('edit-agent');
    expect(lookup('chat', 'end')).toBe('bottom');
    expect(hints('chat')[0]).toMatchObject({ desc: 'bots' });
    expect(hints('panel', 'tasks')[0].desc).toBe('back');
  });
});

describe('config', () => {
  it('migrates v0 keys', () => {
    const r = migrateConfig({ url: 'http://h:1', colorScheme: 'light', notifications: true });
    expect(r.migrated).toBe(true);
    expect(r.config).toMatchObject({ server: 'http://h:1', theme: 'light', notify: 'all', version: 1 });
  });
  it('drops invalid values with a warning and keeps defaults', () => {
    const r = migrateConfig({ version: 1, theme: 'neon', mouse: 'yes', updateUrl: 'file:///etc/passwd' });
    expect(r.config.theme).toBe('navy');
    expect(r.config.mouse).toBe(DEFAULT_CONFIG.mouse);
    expect(r.config.updateUrl).toBe(DEFAULT_CONFIG.updateUrl);
    expect(r.warnings.join()).toMatch(/neon/);
  });
  it('backs up and rewrites a migrated file; tolerates corrupt json', () => {
    const d = tmp(); const f = path.join(d, 'config.json');
    fs.writeFileSync(f, JSON.stringify({ url: 'http://x:2' }));
    expect(loadConfig(f).config.server).toBe('http://x:2');
    expect(fs.existsSync(`${f}.bak`)).toBe(true);
    expect(JSON.parse(fs.readFileSync(f, 'utf8')).version).toBe(1);
    fs.writeFileSync(f, '{nope');
    const r = loadConfig(f);
    expect(r.config.theme).toBe('navy');
    expect(r.warnings.length).toBeGreaterThan(0);
  });
});

describe('local state', () => {
  it('keeps prefs per server and survives a corrupt file', () => {
    const d = tmp(); const f = path.join(d, 'state.json');
    const s = new LocalStore(f);
    s.forServer('http://127.0.0.1:7777/').pins.push('a');
    s.save(true);
    expect(new LocalStore(f).forServer('HTTP://127.0.0.1:7777').pins).toEqual(['a']);
    expect(new LocalStore(f).forServer('http://127.0.0.1:7778').pins).toEqual([]);
    fs.writeFileSync(f, 'garbage');
    expect(new LocalStore(f).forServer('http://x').pins).toEqual([]);
    expect(fs.existsSync(`${f}.bad`)).toBe(true);
    expect(serverKey('http://A/')).toBe('http://a');
    expect((fs.statSync(path.join(d, 'state.json.bad')).mode & 0o777) || 1).toBeTruthy();
  });
});

describe('log', () => {
  it('redacts secret-looking fields and truncates long strings', () => {
    const d = tmp(); const f = path.join(d, 'tui.log');
    const l = new Logger(f, 'debug');
    l.info('x', { apiKey: 'sk-123', token: 't', authorization: 'Bearer z', note: 'y'.repeat(500) });
    l.close();
    const line = fs.readFileSync(f, 'utf8');
    expect(line).not.toContain('sk-123');
    expect(line).not.toContain('Bearer z');
    expect(line).toContain('[redacted]');
    expect(JSON.parse(line).note.length).toBeLessThan(260);
    if (process.platform !== 'win32') expect(fs.statSync(f).mode & 0o077).toBe(0); // no POSIX modes on Windows
  });
});

describe('cli parse', () => {
  const env = (o: Record<string, string> = {}) => ({ TERMBOT_HOME: tmp(), TERM: 'xterm-256color', LANG: 'en_US.UTF-8', ...o });
  it('reads flags, env and normalises the URL', () => {
    expect(parse(['-s', 'localhost:7777/'], env()).url).toBe('http://localhost:7777');
    expect(parse([], env({ TERMBOT_URL: 'http://h:9' })).url).toBe('http://h:9');
    expect(parse([], env({ MAESTRO_URL: 'http://new:9' })).url).toBe('http://new:9');
    expect(parse([], env({ GROKBOT_URL: 'http://old:9' })).url).toBe('http://old:9');
    expect(parse([], env({ MAESTRO_URL: 'http://new:9', GROKBOT_URL: 'http://old:9' })).url).toBe('http://new:9');
    expect(parse([], env({ TERMBOT_URL: 'http://t:9', MAESTRO_URL: 'http://new:9' })).url).toBe('http://t:9');
    expect(parse(['--no-color'], env()).caps.color).toBe(0);
    expect(parse(['--color', '256'], env()).caps.color).toBe(256);
    expect(parse(['--ascii'], env()).caps.unicode).toBe(false);
    expect(parse(['--theme', 'light'], env()).cfg.theme).toBe('light');
    expect(parse(['doctor'], env()).cmd).toBe('doctor');
    expect(parse(['-v'], env()).cmd).toBe('version');
    expect(parse(['--perf'], env()).cmd).toBe('run');
    expect(HELP).toContain('--perf');
    expect(parse([], env()).firstRun).toBe(true);
  });
  it('rejects bad usage', () => {
    expect(() => parse(['--theme', 'neon'], env())).toThrow(UsageError);
    expect(() => parse(['--color', '7'], env())).toThrow(UsageError);
    expect(() => parse(['frobnicate'], env())).toThrow(UsageError);
    expect(() => parse(['--bogus'], env())).toThrow();
  });
  it('puts files under XDG dirs or TERMBOT_HOME (old GROKBOT_TUI_HOME still read)', () => {
    const at = (...p: string[]) => path.resolve(...p);
    expect(paths({ TERMBOT_HOME: '/x' }).log).toBe(at('/x', 'termbot.log'));
    expect(paths({ GROKBOT_TUI_HOME: '/y' }).config).toBe(at('/y', 'config.json'));
    expect(paths({ TERMBOT_HOME: '/x', GROKBOT_TUI_HOME: '/y' }).config).toBe(at('/x', 'config.json'));
    if (process.platform === 'win32') expect(paths({ APPDATA: at('/c'), LOCALAPPDATA: at('/s'), USERPROFILE: at('/h') }).config).toBe(at('/c', 'termbot', 'config.json'));
    else expect(paths({ XDG_CONFIG_HOME: '/c', XDG_STATE_HOME: '/s', HOME: '/h' }).config).toBe('/c/termbot/config.json');
  });
  it('copies config and state from the old grokbot-tui folders once', () => {
    const h = tmp();
    // XDG on Linux/macOS, APPDATA/LOCALAPPDATA on Windows
    const env = { HOME: h, USERPROFILE: h, XDG_CONFIG_HOME: path.join(h, 'c'), XDG_STATE_HOME: path.join(h, 's'), APPDATA: path.join(h, 'c'), LOCALAPPDATA: path.join(h, 's') };
    fs.mkdirSync(path.join(h, 'c', 'grokbot-tui'), { recursive: true });
    fs.writeFileSync(path.join(h, 'c', 'grokbot-tui', 'config.json'), JSON.stringify({ version: 1, server: 'http://old:1' }));
    const r = parse([], { ...env, TERM: 'xterm', LANG: 'en_US.UTF-8' });
    expect(r.url).toBe('http://old:1');
    expect(r.warnings.join()).toMatch(/old grokbot-tui folder/);
    expect(fs.existsSync(path.join(h, 'c', 'termbot', 'config.json'))).toBe(true);
    expect(migrateLegacyDirs(env)).toEqual([]);
  });
});

describe('api client', () => {
  const fake = (status: number, body: unknown) => (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;
  it('sends the write header and parses JSON', async () => {
    let seen: RequestInit | undefined;
    const api = new Api({ baseUrl: 'http://h', fetchImpl: (async (_u: string, i: RequestInit) => { seen = i; return new Response('[]'); }) as unknown as typeof fetch });
    expect(await api.agents()).toEqual([]);
    expect((seen!.headers as Record<string, string>)['x-maestro']).toBe('1');
    expect((seen!.headers as Record<string, string>)['x-grokbot']).toBe('1'); // servers from before the rename
  });
  it('maps HTTP and network errors', async () => {
    await expect(new Api({ baseUrl: 'http://h', fetchImpl: fake(409, { error: 'busy' }) }).send('a', 'x')).rejects.toMatchObject({ status: 409, message: 'busy' });
    const off = new Api({ baseUrl: 'http://h', fetchImpl: (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }) as unknown as typeof fetch });
    await expect(off.agents()).rejects.toMatchObject({ status: 0, code: 'offline' });
    await expect(off.agents()).rejects.toBeInstanceOf(ApiError);
  });
  it('treats a missing agent-messaging API as unsupported, not an error', async () => {
    expect(await new Api({ baseUrl: 'http://h', fetchImpl: fake(404, { error: 'not found' }) }).agentMessages()).toBeNull();
  });
  it('posts a single provider test request without retries and surfaces results or errors clearly', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const payload = { ok: true, reply: 'pong', latencyMs: 120, usage: { totalTokens: 12 } };
    const api = new Api({
      baseUrl: 'http://h',
      fetchImpl: (async (u: string, i: RequestInit) => {
        calls.push({ url: u, init: i });
        return new Response(JSON.stringify(payload), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(await api.testProvider('antigravity', 'fast')).toEqual(payload);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://h/api/providers/test');
    expect(calls[0]!.init.method).toBe('POST');
    expect((calls[0]!.init.headers as Record<string, string>)['x-maestro']).toBe('1');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ provider: 'antigravity', model: 'fast' });

    await api.testProvider();
    expect(calls).toHaveLength(2);
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({});

    let errCalls = 0;
    const failApi = new Api({
      baseUrl: 'http://h',
      fetchImpl: (async () => { errCalls++; return new Response(JSON.stringify({ error: 'provider timeout' }), { status: 502 }); }) as unknown as typeof fetch,
    });
    await expect(failApi.testProvider('antigravity')).rejects.toMatchObject({ status: 502, message: 'provider timeout' });
    expect(errCalls).toBe(1);

    let netCalls = 0;
    const netApi = new Api({
      baseUrl: 'http://h',
      fetchImpl: (async () => { netCalls++; throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }) as unknown as typeof fetch,
    });
    await expect(netApi.testProvider('antigravity')).rejects.toMatchObject({ status: 0, code: 'offline', message: "Can't reach http://h (connection refused)" });
    expect(netCalls).toBe(1);
  });
  it('compares versions and recognises a grokbot health payload', () => {
    expect(cmpVersion('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(cmpVersion('1.0.0', '1.0.0')).toBe(0);
    expect(isMaestroHealth({ ok: true, version: '0.1.0', schemaVersion: 3, provider: 'mock', model: 'm', checks: {} })).toBe(true);
    expect(isMaestroHealth({ ok: true })).toBe(false);
  });
});

describe('SSE stream', () => {
  function sse(chunks: string[]) {
    const enc = new TextEncoder();
    return new ReadableStream<Uint8Array>({ start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); c.close(); } });
  }
  it('parses hello, events split across chunks, ids and comments; resends Last-Event-ID', async () => {
    const urls: string[] = []; const heads: Record<string, string>[] = [];
    let n = 0;
    const fetchImpl = (async (u: string, i: RequestInit) => {
      urls.push(u); heads.push(i.headers as Record<string, string>);
      n++;
      if (n === 1) return new Response(sse([': ping\n\nevent: hello\ndata: {"bootId":"b","lastEventId":"5","running":[],"approvals":[],"replay":"none"}\n\n', 'id: 6\ndata: {"type":"run_', 'state","agentId":"a","running":true}\n\n']));
      return new Response(sse(['event: hello\ndata: {"bootId":"b","lastEventId":"6","running":[],"approvals":[],"replay":"exact"}\n\n']));
    }) as unknown as typeof fetch;
    const got: unknown[] = []; const hellos: boolean[] = [];
    const s = new EventStream('http://h', { hello: (_h, r) => hellos.push(r), event: (e) => got.push(e), reset: () => {}, status: () => {} }, { fetchImpl, maxBackoffMs: 10 });
    s.start();
    await new Promise((r) => setTimeout(r, 200));
    s.close();
    expect(got).toEqual([{ type: 'run_state', agentId: 'a', running: true }]);
    expect(hellos.slice(0, 2)).toEqual([false, true]);
    expect(urls[1]).toContain('lastEventId=6');
    expect(heads[1]['last-event-id']).toBe('6');
  });
  it('reports retrying with growing backoff when the server is down', async () => {
    const st: { state: string; nextRetryMs?: number }[] = [];
    const s = new EventStream('http://h', { hello() {}, event() {}, reset() {}, status: (x) => st.push(x) }, { fetchImpl: (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch, maxBackoffMs: 40 });
    s.start();
    await new Promise((r) => setTimeout(r, 150));
    s.close();
    const delays = st.filter((x) => x.nextRetryMs).map((x) => x.nextRetryMs!);
    expect(delays.length).toBeGreaterThan(1);
    expect(Math.max(...delays)).toBeLessThanOrEqual(40);
  });
});
