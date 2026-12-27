import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HELP, doctor, parse } from '../../src/cli.js';
import { serverPaths } from '../../src/server.js';
import { readInstallRecord } from '../../src/update/service.js';
import { acquireUpdateLock } from '../../src/update/state.js';

const repo = path.resolve(import.meta.dirname, '../..');
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

// The server in this fixture is a file, never a process. Only the installer and
// fake CLI run, with a private HOME, install root and PATH, and no credentials.
function cli(version: string) {
  return `#!/bin/sh
set -eu
root="$TERMBOT_ROOT"
if [ "$1" = --version ]; then echo ${version}; exit 0; fi
echo "${version} $2" >> "$root/events"
case "$2" in
  status)
    [ -f "$root/run/server.json" ] || { echo stopped; exit 3; }
    if [ "${version}" = 0.4.0 ] && [ "\${FAIL:-}" = health ]; then echo "running at http://127.0.0.1:7782 but NOT answering"; exit 3; fi
    echo 'running at http://127.0.0.1:7782 (pid 12345)' ;;
  stop)
    [ "\${FAIL:-}" != stop ] || exit 12
    rm -f "$root/run/server.json"; echo stopped ;;
  start)
    [ "$TERMBOT_SERVER_PORT" = 7782 ] || exit 17
    if [ "${version}" = 0.4.0 ]; then
      [ ! -f "$root/server/maestro" ] && [ -f "$root/server/package.json" ] || exit 13
      [ "\${FAIL:-}" != start ] || exit 14
    else
      [ -f "$root/server/maestro" ] || exit 15
    fi
    [ "$(cat "$root/data/bots")" = keep ] || exit 16
    echo '{"port":7782}' > "$root/run/server.json" ;;
esac
`;
}

function fixture(running = true, version = '0.4.0') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-install-lifecycle-'));
  dirs.push(home);
  const root = path.join(home, 'test install');
  const release = path.join(home, 'release');
  const asset = `termbot-${process.platform}-${process.arch}.tar.gz`;
  for (const dir of ['server', 'data', 'app/bin', 'bin', 'run']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  const original = { kind: 'binary', version: '0.3.0', server: { version: '0.3.0', ref: 'release' } };
  fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify(original));
  fs.writeFileSync(path.join(root, 'data/bots'), 'keep');
  fs.writeFileSync(path.join(root, 'server/maestro'), 'previous server', { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'server/package.json'), JSON.stringify({ name: 'maestro', version: '0.3.0' }));
  fs.writeFileSync(path.join(root, 'app/bin/termbot'), cli('0.3.0'), { mode: 0o755 });
  const launcher = '#!/bin/sh\nexec "$TERMBOT_ROOT/app/bin/termbot" "$@"\n';
  fs.writeFileSync(path.join(root, 'bin/termbot'), launcher, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'events'), '');
  if (running) fs.writeFileSync(path.join(root, 'run/server.json'), '{"port":7782}');

  fs.mkdirSync(path.join(release, 'termbot/bin'), { recursive: true });
  fs.mkdirSync(path.join(release, 'termbot/server'), { recursive: true });
  fs.writeFileSync(path.join(release, 'termbot/bin/termbot'), cli(version), { mode: 0o755 });
  fs.writeFileSync(path.join(release, 'termbot/server/package.json'), JSON.stringify({ name: 'maestro', version: '0.4.0' }));
  execFileSync('tar', ['-czf', asset, 'termbot'], { cwd: release });
  const env = { PATH: process.env.PATH, HOME: home, TERMBOT_ROOT: root, TERMBOT_HOME: home, TERMBOT_NO_MODIFY_PATH: '1', TERMBOT_NO_UPDATE_CHECK: '1' };
  const run = (args: string[] = [], extra: Record<string, string> = {}) => spawnSync('sh', [
    path.join(repo, 'install.sh'), '--from', release, '--version', 'v0.4.0', ...args,
  ], { env: { ...env, ...extra }, cwd: home, encoding: 'utf8', timeout: 10_000 });
  const events = () => fs.readFileSync(path.join(root, 'events'), 'utf8').split('\n').filter(Boolean);
  const checkOld = () => {
    expect(JSON.parse(fs.readFileSync(path.join(root, 'install.json'), 'utf8'))).toEqual(original);
    expect(fs.readFileSync(path.join(root, 'bin/termbot'), 'utf8')).toBe(launcher);
    expect(fs.readFileSync(path.join(root, 'app/bin/termbot'), 'utf8')).toBe(cli('0.3.0'));
    expect(fs.readFileSync(path.join(root, 'server/maestro'), 'utf8')).toBe('previous server');
    expect(fs.readFileSync(path.join(root, 'data/bots'), 'utf8')).toBe('keep');
    expect(fs.existsSync(path.join(root, 'run/server.json'))).toBe(running);
    expect(fs.existsSync(path.join(root, 'update.lock'))).toBe(false);
  };
  return { root, env, run, events, checkOld };
}

describe.skipIf(process.platform === 'win32')('installer running-server lifecycle', () => {
  it('refuses to install while another updater holds a live lock', () => {
    const t = fixture();
    const lock = acquireUpdateLock(t.root, { now: 1 })!;
    try {
      const result = t.run(['--allow-unsigned']);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/in progress/);
      expect(t.events()).toEqual([]);
      expect(fs.existsSync(lock.path)).toBe(true);
    } finally { lock.release(); }
    t.checkOld();
  });

  it('leaves the running app and server in place when stop fails', () => {
    const t = fixture();
    const result = t.run(['--allow-unsigned'], { FAIL: 'stop' });
    expect(result.status).toBe(1);
    expect(t.events()).toContain('0.3.0 stop');
    expect(t.events()).not.toContain('0.4.0 start');
    t.checkOld();
  });

  it('leaves the service running when verification fails', () => {
    const t = fixture();
    const res = t.run();
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/unsigned/);
    expect(t.events()).not.toContain('0.3.0 stop');
    t.checkOld();
  });

  it('rejects the wrong staged version before stopping the service', () => {
    const t = fixture(true, '0.3.9');
    const res = t.run(['--allow-unsigned']);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/version/i);
    expect(t.events()).not.toContain('0.3.0 stop');
    t.checkOld();
  });

  it.each(['start', 'health'])('restores the prior launcher, metadata and running service after failed %s', (failure) => {
    const t = fixture();
    const res = t.run(['--allow-unsigned'], { FAIL: failure });
    expect(res.status, res.stderr).toBe(1);
    expect(t.events()).toContain('0.4.0 start');
    expect(t.events()).toContain('0.3.0 start');
    t.checkOld();
  });

  it.each([true, false])('preserves the service running state (%s) across a separate-server to multicall install', (running) => {
    const t = fixture(running);
    fs.mkdirSync(path.join(t.root, 'staging'));
    fs.writeFileSync(path.join(t.root, 'staging/staged.json'), 'obsolete');
    fs.writeFileSync(path.join(t.root, 'update-state.json'), 'obsolete');
    const res = t.run(['--allow-unsigned']);
    expect(res.status, res.stderr).toBe(0);
    expect(t.events().filter((x) => !x.endsWith('status'))).toEqual(running ? ['0.3.0 stop', '0.4.0 start'] : []);
    expect(fs.existsSync(path.join(t.root, 'run/server.json'))).toBe(running);
    expect(serverPaths(t.env).launch.kind).toBe('multicall');
    expect(readInstallRecord(t.root)?.version).toBe('0.4.0');
    expect(readInstallRecord(path.join(t.root, 'previous'))?.version).toBe('0.3.0');
    expect(fs.readFileSync(path.join(t.root, 'previous/server/maestro'), 'utf8')).toBe('previous server');
    expect(fs.existsSync(path.join(t.root, 'staging'))).toBe(false);
    expect(fs.existsSync(path.join(t.root, 'update-state.json'))).toBe(false);
    expect(fs.readFileSync(path.join(t.root, 'data/bots'), 'utf8')).toBe('keep');
    expect(fs.existsSync(path.join(t.root, 'update.lock'))).toBe(false);
  });

  it('lets an old updater restart the new app via the separate-server path', () => {
    const t = fixture(false);
    const server = path.join(t.root, 'server');
    const shim = path.join(server, 'maestro');
    fs.copyFileSync(path.join(repo, 'scripts/release/legacy-maestro.sh'), shim);
    fs.chmodSync(shim, 0o755);
    fs.writeFileSync(path.join(server, 'package.json'), JSON.stringify({ name: 'maestro', version: '0.4.0', termbotMulticall: true }));
    fs.writeFileSync(path.join(t.root, 'app/bin/termbot'), '#!/bin/sh\nprintf "%s\\n" "$1" "$MAESTRO_PACKAGE_ROOT" "$DATA_DIR" "$PORT"\n');
    const result = execFileSync(shim, [], {
      cwd: server, env: { ...t.env, PORT: '7782', DATA_DIR: path.join(t.root, 'data') }, encoding: 'utf8',
    });
    const [arg, assets, data, port] = result.trim().split('\n');
    expect(arg).toBe('__maestro-server');
    expect(fs.realpathSync(assets!)).toBe(fs.realpathSync(server));
    expect(data).toBe(path.join(t.root, 'data'));
    expect(port).toBe('7782');
    expect(serverPaths(t.env).launch.kind).toBe('multicall');
  });

  it('records client-only intent, removes the stale launcher target and retains it on reinstall', () => {
    const t = fixture(false);
    expect(t.run(['--allow-unsigned', '--no-server']).status).toBe(0);
    expect(readInstallRecord(t.root)?.noServer).toBe(true);
    expect(serverPaths(t.env).launch.kind).toBe('none');
    expect(t.run(['--allow-unsigned']).status).toBe(0);
    expect(serverPaths(t.env).launch.kind).toBe('none');
    expect(fs.existsSync(path.join(t.root, 'server'))).toBe(false);
    expect(t.run(['--allow-unsigned'], { TERMBOT_NO_SERVER: '0' }).status).toBe(0);
    expect(serverPaths(t.env).launch.kind).toBe('multicall');
  });
});

describe('client-only diagnostics', () => {
  it.each(['offline', 'empty', 'populated'])('checks Identity availability and accepts an intentional client-only install (%s)', async (mode) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-doctor-'));
    dirs.push(root);
    const env = { TERMBOT_ROOT: root, TERMBOT_HOME: root };
    fs.writeFileSync(path.join(root, 'install.json'), '\uFEFF' + JSON.stringify({ kind: 'binary', version: '0.4.0', noServer: true }));
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const route = new URL(String(input)).pathname;
      if (route === '/api/health') return Response.json({ version: '0.4.0', schemaVersion: 1, apiVersion: 1 });
      if (route === '/api/events') return new Response('event: hello\n\n');
      if (route === '/api/templates' && mode === 'populated') return Response.json([{ name: 'bot' }]);
      return Response.json([]);
    });
    try {
      const parsed = parse(mode === 'offline' ? ['doctor'] : ['doctor', '--server', 'http://example.test'], env);
      const lines: string[] = [];
      const code = await doctor(parsed, (line) => lines.push(line), env);
      const output = lines.join('\n');
      expect(code, output).toBe(0);
      expect(output).toContain('client-only');
      expect(output).not.toContain('Re-run the installer');
      if (mode === 'offline') expect(fetched).not.toHaveBeenCalled();
      else expect(output).toContain(mode === 'empty' ? 'identity no (no templates)' : 'identity yes');
    } finally { fetched.mockRestore(); }
  });

  it('reports fresh-install mock provider honestly without redundant mock · mock', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-doctor-mock-'));
    dirs.push(root);
    const env = { TERMBOT_ROOT: root, TERMBOT_HOME: root };
    fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify({ kind: 'binary', version: '0.4.0', noServer: true }));
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const route = new URL(String(input)).pathname;
      if (route === '/api/health') {
        return Response.json({
          ok: true, version: '0.4.0', schemaVersion: 1, apiVersion: 1, uptimeSec: 5,
          provider: 'mock', model: 'mock', checks: { provider: 'warn' },
        });
      }
      if (route === '/api/events') return new Response('event: hello\n\n');
      return Response.json([]);
    });
    try {
      const parsed = parse(['doctor', '--server', 'http://example.test'], env);
      const lines: string[] = [];
      const code = await doctor(parsed, (line) => lines.push(line), env);
      const output = lines.join('\n');
      expect(code, output).toBe(0);
      expect(output).toContain('mock (offline demo: pick a coding-agent CLI or add an API key in 8 Settings)');
      expect(output).not.toContain('mock · mock');
    } finally { fetched.mockRestore(); }
  });
});

describe('installer tar ownership flags', () => {
  it('passes --no-same-owner to every tar extraction in install.sh and install.ps1', () => {
    const extractRe = /\btar\b[^\n;|&]*\s-[A-Za-z]*x/g;
    const sh = fs.readFileSync(path.join(repo, 'install.sh'), 'utf8');
    const shMatches = sh.match(extractRe) ?? [];
    expect(shMatches).toHaveLength(3);
    for (const cmd of shMatches) expect(cmd).toContain('--no-same-owner');

    const ps1 = fs.readFileSync(path.join(repo, 'install.ps1'), 'utf8');
    const ps1Matches = ps1.match(extractRe) ?? [];
    expect(ps1Matches).toHaveLength(1);
    for (const cmd of ps1Matches) expect(cmd).toContain('--no-same-owner');
  });
});

describe('doctor exit codes', () => {
  it('returns 1 when explicit --server is unreachable', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-doctor-down-'));
    dirs.push(root);
    const env = { TERMBOT_ROOT: root, TERMBOT_HOME: root };
    const fetched = vi.spyOn(globalThis, 'fetch').mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
    );
    try {
      const lines: string[] = [];
      const code = await doctor(parse(['doctor', '--server', 'http://127.0.0.1:1'], env), (line) => lines.push(line), env);
      const output = lines.join('\n');
      expect(code, output).toBe(1);
      expect(output).toMatch(/✗\s+server/);
      expect(output).toContain('connection refused');
      expect(output).toMatch(/\b1 problem\b/);
    } finally { fetched.mockRestore(); }
  });

  it('returns 1 on no-server discover path', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-doctor-discover-'));
    dirs.push(root);
    const env = { TERMBOT_ROOT: root, TERMBOT_HOME: root };
    const fetched = vi.spyOn(globalThis, 'fetch').mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
    );
    try {
      const lines: string[] = [];
      const code = await doctor(parse(['doctor'], env), (line) => lines.push(line), env);
      const output = lines.join('\n');
      expect(code, output).toBe(1);
      expect(output).toMatch(/✗\s+server/);
      expect(output).toContain('no server on 127.0.0.1:7777–7787');
      expect(output).toMatch(/\b1 problem\b/);
    } finally { fetched.mockRestore(); }
  });

  it('returns 1 when bundled server is missing and server is unreachable', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-doctor-bundled-'));
    dirs.push(root);
    const env = { TERMBOT_ROOT: root, TERMBOT_HOME: root };
    fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify({ kind: 'binary', version: '0.6.1', noServer: false }));
    const fetched = vi.spyOn(globalThis, 'fetch').mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
    );
    try {
      const lines: string[] = [];
      const code = await doctor(parse(['doctor'], env), (line) => lines.push(line), env);
      const output = lines.join('\n');
      expect(code, output).toBe(1);
      expect(output).toMatch(/✗\s+bundled/);
      expect(output).toMatch(/\b2 problems\b/);
    } finally { fetched.mockRestore(); }
  });

  it('returns 0 when checks produce only warnings', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-doctor-warn-'));
    dirs.push(root);
    const env = { TERMBOT_ROOT: root, TERMBOT_HOME: root, NO_COLOR: '1' };
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const route = new URL(String(input)).pathname;
      if (route === '/api/health') {
        return Response.json({
          ok: true, version: '0.4.0', schemaVersion: 1, apiVersion: 1, uptimeSec: 5,
          provider: 'mock', model: 'mock', checks: { provider: 'warn' },
        });
      }
      if (route === '/api/events') return new Response('event: hello\n\n');
      return Response.json([]);
    });
    try {
      const lines: string[] = [];
      const code = await doctor(parse(['doctor', '--server', 'http://example.test'], env), (line) => lines.push(line), env);
      const output = lines.join('\n');
      expect(code, output).toBe(0);
      expect(output).toContain('All good');
      expect(output).toContain('warning');
    } finally { fetched.mockRestore(); }
  });

  it('documents exit 1 on problems in HELP', () => {
    expect(HELP).toContain('exit 1 on problems');
  });
});

const ps = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
const psArgs = ['-NoProfile', '-NonInteractive', '-Command'];
const canParse = spawnSync(ps, [...psArgs, 'exit 0']).status === 0;
it.runIf(canParse)('parses the entire Windows installer without executing it', () => {
  const result = spawnSync(ps, [...psArgs, "$ErrorActionPreference = 'Stop'; [void][scriptblock]::Create((Get-Content -Raw -LiteralPath ./install.ps1))"], {
    encoding: 'utf8', cwd: repo,
  });
  expect(result.status, result.stderr).toBe(0);
});
