/** npm pack → global install into a clean prefix → run the installed binary. */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT } from '../harness/pty.js';
import { TestServer, serverAvailable } from '../harness/server.js';

describe('install: npm pack + global install', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-install-'));
  const prefix = path.join(dir, 'prefix');
  let bin = '';
  let tgz = '';
  beforeAll(() => {
    execFileSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'ignore' });
    const out = execFileSync('npm', ['pack', '--json', '--pack-destination', dir], { cwd: ROOT, encoding: 'utf8' });
    tgz = path.join(dir, JSON.parse(out)[0].filename);
    execFileSync('npm', ['install', '-g', '--prefix', prefix, '--no-audit', '--no-fund', tgz], { cwd: dir, stdio: 'ignore', env: { ...process.env, npm_config_loglevel: 'error' } });
    bin = path.join(prefix, process.platform === 'win32' ? 'termbot.cmd' : 'bin/termbot');
  }, 180_000);
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('the tarball ships only what is needed', () => {
    const list = execFileSync('tar', ['-tzf', tgz], { encoding: 'utf8' }).split('\n');
    expect(list).toContain('package/bin/termbot.js');
    expect(list).toContain('package/dist/cli.js');
    expect(list).toContain('package/docs/termbot.1');
    expect(list.some((f) => f.startsWith('package/test/') || f.startsWith('package/src/') || f.includes('.tmp/'))).toBe(false);
  });

  const env = () => ({ ...process.env, TERMBOT_HOME: fs.mkdtempSync(path.join(dir, 'home-')), TERMBOT_NO_UPDATE_CHECK: '1', TERMBOT_DISCOVERY_PORTS: 'none' });
  it('--help and --version', () => {
    const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    const help = spawnSync(bin, ['--help'], { encoding: 'utf8', env: env() });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('termbot doctor');
    const ver = spawnSync(bin, ['--version'], { encoding: 'utf8', env: env() });
    expect(ver.status).toBe(0);
    expect(ver.stdout.trim()).toContain(v);
  });

  it('non-interactive start explains itself and exits 2; bad flags exit 2', () => {
    const r = spawnSync(bin, [], { encoding: 'utf8', env: env(), input: '' });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/interactive terminal/);
    expect(spawnSync(bin, ['--theme', 'neon'], { encoding: 'utf8', env: env() }).status).toBe(2);
  });

  it('doctor fails without a server and passes with one', async () => {
    const down = spawnSync(bin, ['doctor', '--server', 'http://127.0.0.1:1'], { encoding: 'utf8', env: env() });
    expect(down.status).toBe(1);
    expect(down.stdout).toMatch(/✗\s+server/);
    expect(down.stdout).toMatch(/\b1 problem\b/);
    if (!serverAvailable()) return;
    const srv = new TestServer();
    await srv.start();
    try {
      const ok = spawnSync(bin, ['doctor'], { encoding: 'utf8', env: { ...env(), TERMBOT_URL: srv.url } });
      expect(ok.stdout).toMatch(/server/i);
      expect(ok.stdout).toMatch(/mock/);
      expect(ok.status, ok.stdout).toBe(0);
    } finally { await srv.stop(); srv.cleanup(); }
  });
});
