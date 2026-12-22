/**
 * Real-server PTY E2E for Phase 2 Slice 4 against maestro@732ae58:
 * - Backups: schedule config, immediate on-disk backup, download, dry-run + confirmed restore, delete
 * - Computers: enable, add a loopback Cua connection, confirm a target, return to host, delete
 * - Channels (Telegram, disabled so zero live Telegram API calls): create with masked token (zero leak),
 *   add/toggle/trust chat, delete
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEYS, type Pty } from '../harness/pty.js';
import { serverAvailable } from '../harness/server.js';
import { launch, type Launch } from './env.js';

const run = serverAvailable() && process.platform !== 'win32' ? describe : describe.skip;

run('e2e: phase2 slice 4 (backups, computers, channels)', () => {
  let L: Launch;
  let p: Pty;
  let id = '';
  let mockTg: http.Server | null = null;
  let mockTgUrl = '';
  const cuaRequests: string[] = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-p2-s4-'));

  const api = <T>(method: string, route: string, body?: unknown) => L.api<T>(method, route, body);
  const openPalette = async (query: string) => {
    await p.keys(KEYS.esc, KEYS.esc, ':');
    await p.waitFor('Commands');
    await p.type(query);
    await p.keys(KEYS.enter);
  };

  beforeAll(async () => {
    mockTg = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url?.startsWith('/cua/')) {
        cuaRequests.push(`${req.method} ${req.url}`);
        if (req.method !== 'GET' || req.url !== '/cua/status') res.statusCode = 404;
        res.end(JSON.stringify({ os_type: 'linux' }));
        return;
      }
      if (req.url?.includes('/getMe')) {
        res.end(JSON.stringify({ ok: true, result: { id: 4242, is_bot: true, first_name: 'OpsTg', username: 'ops_tg_bot' } }));
        return;
      }
      res.end(JSON.stringify({ ok: true, result: [] }));
    });
    await new Promise<void>((r) => mockTg!.listen(0, '127.0.0.1', () => r()));
    const addr = mockTg.address() as { port: number };
    mockTgUrl = `http://127.0.0.1:${addr.port}`;

    L = await launch({
      agents: [{ name: 'Atlas', avatar: '🧭', title: 'Infra bot' }],
      serverEnv: { TELEGRAM_API_BASE: mockTgUrl, LLM_PROVIDER: 'mock' },
      pty: { cols: 120, rows: 36 },
    });
    p = L.pty;
    id = (await api<{ id: string; name: string }[]>('GET', '/api/agents')).find((a) => a.name === 'Atlas')!.id;
    await p.waitFor('Atlas');
    // Open Atlas so bot-scoped actions (assign computer) work
    await p.keys('/');
    await p.type('Atlas');
    await p.keys(KEYS.enter);
    await p.waitFor('Message Atlas');
    await p.keys(KEYS.esc);
  });

  afterAll(async () => {
    await L?.done();
    mockTg?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('backups: edits schedule, runs on-disk backup, downloads, dry-run+restores, and deletes', async () => {
    await openPalette('Backups & restore');
    await p.waitFor('Backups & restore');
    await p.waitFor('Scheduled backups: off');

    // Edit schedule (enable daily at 04:00, keep 5)
    await p.keys(KEYS.enter);
    await p.waitFor('Backup schedule');
    await p.keys(KEYS.backspace, 'y', KEYS.tab, KEYS.tab);
    for (let i = 0; i < 6; i++) await p.keys(KEYS.backspace);
    await p.type('04:00');
    await p.keys(KEYS.tab, KEYS.tab);
    for (let i = 0; i < 3; i++) await p.keys(KEYS.backspace);
    await p.type('5');
    await p.keys(KEYS.enter);
    await p.waitFor('Backup schedule saved', 10_000);

    // Run immediate on-disk backup (b)
    await p.keys('b');
    await p.waitFor('Saved maestro-', 15_000);
    const list = await api<{ backups: { name: string }[] }>('GET', '/api/backups');
    expect(list.backups.length).toBeGreaterThanOrEqual(1);

    // Download backup to local file (w)
    const dlPath = path.join(dir, 'downloaded.tar.gz');
    await p.keys('w');
    await p.waitFor('Download backup');
    for (let i = 0; i < 40; i++) await p.keys(KEYS.backspace);
    await p.type(dlPath);
    await p.keys(KEYS.enter);
    await p.waitFor('(no secrets).', 15_000);
    expect(fs.existsSync(dlPath)).toBe(true);

    // Restore from downloaded file (R -> dryRun preview -> confirm y)
    await p.keys('R');
    await p.waitFor('Restore from backup');
    await p.type(dlPath);
    await p.keys(KEYS.enter);
    await p.waitFor('Restore downloaded.tar.gz?', 15_000);
    await p.waitFor('safety backup is saved first');
    await p.keys('y');
    await p.waitFor('Restore complete.', 15_000);

    // Delete top saved backup (down to first file, d -> y)
    await p.keys(KEYS.down, 'd');
    await p.waitFor('Delete ');
    await p.keys('y');
    await p.waitFor('Deleted ', 10_000);
    await p.keys(KEYS.esc);
  });

  it('computers: confirms a loopback Cua target, returns to host, then deletes', async () => {
    const url = `${mockTgUrl}/cua`;
    const assignments = () => api<Record<string, string>>('GET', '/api/agents-computers');
    expect(await api('GET', '/api/health')).toMatchObject({ provider: 'mock' });
    await openPalette('Computers (sandboxed');
    await p.waitFor('Computers (text-only)');
    await p.waitFor('Computers feature: disabled');

    // Toggle global enabled
    await p.keys(KEYS.enter);
    await p.waitFor('Computers enabled.', 10_000);

    await p.keys('n');
    await p.waitFor('New computer backend');
    await p.keys(KEYS.down, KEYS.down, KEYS.enter);
    await p.waitFor('New cua computer');
    await p.type('lab-box');
    await p.keys(KEYS.tab);
    await p.type(url);
    await p.keys(KEYS.enter);
    await p.waitFor('Added computer lab-box.', 10_000);
    await p.waitFor('Cua server · running');
    const { computers } = await api<{ computers: { id: string }[] }>('GET', '/api/computers');
    expect(computers).toMatchObject([{
      name: 'lab-box', backend: 'cua', config: { url, lumeVm: '' }, managesLifecycle: false,
      status: { state: 'running', ref: url }, agents: [],
    }]);
    const box = computers[0].id;

    // Assign to open bot Atlas (a -> down to lab-box -> enter)
    await p.keys('a');
    await p.waitFor('Assign computer to Atlas');
    await p.keys(KEYS.down, KEYS.enter);
    await p.waitFor('Change target for Atlas?');
    expect(await assignments()).toEqual({});
    const probes = cuaRequests.length;
    await p.keys('y');
    await p.waitFor('Atlas: lab-box', 10_000);
    expect(await assignments()).toEqual({ [id]: box });
    expect(cuaRequests.length).toBeGreaterThan(probes);

    await p.keys(KEYS.enter);
    await p.waitFor('disabled · blocked');
    expect(await assignments()).toEqual({ [id]: box });
    await p.keys('a');
    await p.waitFor('Assign computer to Atlas');
    await p.keys(KEYS.up, KEYS.enter);
    await p.waitFor('Change target for Atlas?');
    await p.keys('y');
    await p.waitFor('Atlas: This machine', 10_000);
    expect(await assignments()).toEqual({});

    // Delete computer
    await p.keys(KEYS.down, 'd');
    await p.waitFor('Delete computer lab-box?');
    await p.keys('y');
    await p.waitFor('Deleted lab-box.', 10_000);
    expect(await api('GET', '/api/computers')).toMatchObject({ enabled: false, computers: [], assignments: {} });
    expect(new Set(cuaRequests)).toEqual(new Set(['GET /cua/status']));
    await p.keys(KEYS.esc);
  });

  it('channels: creates Telegram account with masked token (zero leak), manages chats, deletes', async () => {
    const SECRET_TOKEN = '123456789:AAFakeRealServerSecretToken999';
    await openPalette('Channels (Telegram');
    await p.waitFor('Channels (Telegram)');

    // Create disabled Telegram channel so it never hits live Telegram API
    await p.keys('n');
    await p.waitFor('New Telegram channel');
    // bot is prefilled with Atlas; tab to label
    await p.keys(KEYS.tab);
    await p.type('OpsTg');
    await p.keys(KEYS.tab);
    await p.type(SECRET_TOKEN);
    expect(p.screen()).not.toContain(SECRET_TOKEN);
    // tab to mode (polling), webhookUrl, unknownChats (pairing), enabled -> n
    await p.keys(KEYS.tab, KEYS.tab, KEYS.tab, KEYS.tab, KEYS.backspace, 'n', KEYS.enter);
    await p.waitFor('Telegram channel added.', 10_000);
    expect(p.screen()).not.toContain(SECRET_TOKEN);
    await p.waitFor('OpsTg');

    // Open chats sub-overlay, add chat, toggle trust, escape
    await p.keys(KEYS.enter);
    await p.waitFor('Chats · OpsTg');
    await p.keys('n');
    await p.waitFor('Add chat · OpsTg');
    await p.type('5551234');
    await p.keys(KEYS.enter);
    await p.waitFor('Added chat 5551234.', 10_000);
    await p.keys('t');
    await p.waitFor('trust set to owner.', 10_000);
    await p.keys(KEYS.esc);

    // Delete channel
    await p.keys('d');
    await p.waitFor('Delete channel OpsTg?');
    await p.keys('y');
    await p.waitFor('Deleted OpsTg.', 10_000);
    await p.keys(KEYS.esc);
  });
});
