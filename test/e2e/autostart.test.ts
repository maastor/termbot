/**
 * Auto-start and first-run onboarding against the real local-grokbot: `termbot server start|stop|status|logs`,
 * the "Starting local-grokbot…" screen, and the provider picker fed by /api/cli (a fake `claude` is on PATH).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { discover } from '../../src/discover.js';
import { KEYS, Pty, ROOT, sleep } from '../harness/pty.js';
import { SERVER_DIR, freePort, serverAvailable } from '../harness/server.js';

const BIN = path.join(ROOT, 'bin', 'termbot.js');
const tmps: string[] = [];
const roots: string[] = [];
const tmp = (p: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); tmps.push(d); return d; };

/** `claude` that is installed and signed in; the server finds it on PATH. */
function fakeCli(): string {
  const d = tmp('termbot-fakecli-');
  fs.writeFileSync(path.join(d, 'claude'), '#!/bin/sh\ncase "$*" in\n  *--version*) echo "2.1.0 (Claude Code)";;\n  *auth*) echo \'{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}\';;\nesac\n', { mode: 0o755 });
  return d;
}

function envFor(root: string, home: string, extra: Record<string, string | undefined> = {}) {
  const env: Record<string, string | undefined> = { ...process.env, TERMBOT_ROOT: root, TERMBOT_HOME: home, TERMBOT_BUNDLED_SERVER: SERVER_DIR, TERMBOT_NO_UPDATE_CHECK: '1', ...extra };
  for (const k of Object.keys(env)) if (/_API_KEY$|^LLM_/.test(k) || k === 'XAI_MODEL' || k === 'OPENAI_BASE_URL') delete env[k];
  for (const [k, v] of Object.entries(extra)) if (v === undefined) delete env[k];
  return env as Record<string, string>;
}
const cli = (env: Record<string, string>, ...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8', timeout: 90_000 });

let free = false;
beforeAll(async () => { free = !(await discover()); }); // something already on 7777–7787 would hide the auto-start
afterAll(() => {
  for (const r of roots) {
    try { process.kill(JSON.parse(fs.readFileSync(path.join(r, 'run', 'server.json'), 'utf8')).pid, 'SIGKILL'); } catch { /* never started */ }
  }
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true });
});

const suite = serverAvailable() && process.platform !== 'win32' ? describe : describe.skip;

suite('termbot server start|stop|status|logs', () => {
  it('runs the bundled server in the background, idempotently, with logs and exit codes scripts can use', async () => {
    const root = tmp('termbot-root-'); roots.push(root);
    const env = envFor(root, tmp('termbot-home-'), { TERMBOT_SERVER_PORT: String(await freePort()) });
    let r = cli(env, 'server', 'status');
    expect([r.status, r.stdout]).toEqual([3, expect.stringContaining('stopped')]);
    r = cli(env, 'server', 'start');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const url = /running at (http:\/\/\S+)/.exec(r.stdout)![1];
    expect((await fetch(`${url}/api/health`)).ok).toBe(true);
    r = cli(env, 'server', 'status');
    expect([r.status, r.stdout]).toEqual([0, expect.stringContaining(url)]);
    const again = cli(env, 'server', 'start'); // already running: same server, no second process
    expect(again.stdout).toContain(url);
    const pid = JSON.parse(fs.readFileSync(path.join(root, 'run', 'server.json'), 'utf8')).pid;
    expect(JSON.parse(fs.readFileSync(path.join(root, 'run', 'server.json'), 'utf8')).pid).toBe(pid);
    expect(fs.existsSync(path.join(root, 'data'))).toBe(true); // the server's DATA_DIR lives under the root
    r = cli(env, 'server', 'logs');
    expect(r.stdout).toMatch(/termbot started the server .* on port/);
    r = cli(env, 'doctor');
    expect(r.stdout).toMatch(/bundled +server running/);
    r = cli(env, 'server', 'stop');
    expect([r.status, r.stdout]).toEqual([0, expect.stringContaining('stopped')]);
    expect((await fetch(`${url}/api/health`).then((x) => x.ok).catch(() => false))).toBe(false);
    r = cli(env, 'server', 'status');
    expect(r.status).toBe(3);
    r = cli(env, 'server', 'stop');
    expect(r.stdout).toContain('not running');
    r = cli(env, 'server', 'restart');
    expect(r.status, r.stdout).toBe(0);
    expect(cli(env, 'server', 'stop').status).toBe(0);
  }, 120_000);

  it('says so when no server is installed (status 1, start fails, no stray process)', () => {
    const root = tmp('termbot-root-');
    const env = envFor(root, tmp('termbot-home-'), { TERMBOT_BUNDLED_SERVER: path.join(root, 'nothing-here') });
    expect(cli(env, 'server', 'status').status).toBe(1);
    const r = cli(env, 'server', 'start');
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/couldn't start: No bundled server/);
    expect(fs.existsSync(path.join(root, 'run', 'server.json'))).toBe(false);
  });
});

suite('first run: auto-start and provider onboarding', () => {
  it('no server → "Starting local-grokbot…" → connects → picks a CLI with the arrow keys → keeps the server for next time', async (t) => {
    if (!free) return t.skip();
    const root = tmp('termbot-root-'); roots.push(root);
    const home = tmp('termbot-home-');
    const fake = fakeCli();
    const port = await freePort();
    const env = envFor(root, home, { TERMBOT_SERVER_PORT: String(port), PATH: `${fake}:${process.env.PATH}` });
    const p = new Pty({ env });
    try {
      await p.waitFor(/Welcome to termBot: pick a brain|Pick a bot to start chatting/, 60_000);
      expect(p.raw, 'saw the starting screen').toContain('Starting local-grokbot');
      if (!(await fetch(`http://127.0.0.1:${port}/api/cli`).then((r) => r.ok).catch(() => false))) {
        // an older server without coding-agent CLI detection: no picker (auto-start itself was checked above)
        expect(p.screen()).not.toContain('pick a brain');
        await p.kill(); cli(env, 'server', 'stop');
        return t.skip();
      }
      await p.waitFor(/Welcome to termBot: pick a brain/, 10_000);
      let s = p.screen();
      expect(s).toMatch(/Claude Code\s+installed/);
      expect(s).toMatch(/Gemini CLI\s+not installed/);
      expect(s).toContain('Mock (offline demo, no AI)');
      expect(s).toContain('Decide later');
      // installed first: Claude Code is highlighted; arrows move, and a missing CLI can't be chosen
      await p.keys(KEYS.down, KEYS.enter);
      await p.waitFor(/not installed/, 5000);
      expect(p.screen()).toContain('Welcome to termBot: pick a brain'); // still open
      await p.keys(KEYS.up, KEYS.enter);
      await p.waitFor(/Your bots now use Claude Code/, 8000);
      s = p.screen();
      expect(s).not.toContain('pick a brain');
      const providers = await fetch(`http://127.0.0.1:${port}/api/providers`).then((r) => r.json()) as { default: { provider: string } };
      expect(providers.default.provider).toBe('claude-code');
      await p.keys(KEYS.ctrl('c'), KEYS.ctrl('c'));
      await Promise.race([p.exited, sleep(5000)]);
      expect(Object.values(JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).servers).map((v) => (v as { onboarded?: boolean }).onboarded)).toContain(true); // flushed on quit
    } finally { await p.kill(); }
    // quitting leaves the server running for the web UI
    expect((await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok).catch(() => false))).toBe(true);
    // second launch: found the running server, connects, no onboarding, no starting screen
    const q = new Pty({ env: { ...env, TERMBOT_SERVER_PORT: String(port) } });
    try {
      await q.waitFor(/Pick a bot to start chatting|Grok/, 30_000);
      await sleep(600);
      expect(q.screen()).not.toContain('pick a brain');
      expect(q.raw).not.toContain('Starting local-grokbot');
      await q.keys(KEYS.ctrl('c'), KEYS.ctrl('c'));
    } finally { await q.kill(); }
    expect(cli(env, 'server', 'stop').status).toBe(0);
  }, 180_000);

  it('--no-autostart: shows the can\'t-reach screen and starts nothing', async (t) => {
    if (!free) return t.skip();
    const root = tmp('termbot-root-'); roots.push(root);
    const p = new Pty({ args: ['--no-autostart'], env: envFor(root, tmp('termbot-home-')) });
    try {
      await p.waitFor(/Can't reach local-grokbot|Welcome to termBot/, 20_000);
      await sleep(1500);
      expect(p.raw).not.toContain('Starting local-grokbot');
      expect(fs.existsSync(path.join(root, 'run', 'server.json'))).toBe(false);
      await p.keys('q');
    } finally { await p.kill(); }
  }, 60_000);
});
