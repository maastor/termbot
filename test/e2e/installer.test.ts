/**
 * The one-line installer in a clean HOME: install (prebuilt binary and npm-tarball/source paths),
 * start termbot, which auto-starts the bundled server and connects, server commands, then uninstall.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { KEYS, Pty, ROOT, sleep } from '../harness/pty.js';
import { SERVER_DIR, freePort, serverAvailable } from '../harness/server.js';

const posix = process.platform !== 'win32';
const hasBun = spawnSync('bun', ['--version']).status === 0;
const tmps: string[] = [];
afterAll(() => {
  // a failed test must not leave the bundled server running
  for (const d of tmps) {
    try { const pid = JSON.parse(fs.readFileSync(path.join(d, '.termbot', 'run', 'server.json'), 'utf8')).pid; process.kill(pid, 'SIGKILL'); } catch { /* not started or already gone */ }
    fs.rmSync(d, { recursive: true, force: true });
  }
});

function cleanEnv(home: string, extra: Record<string, string> = {}) {
  const env: Record<string, string> = { HOME: home, PATH: `${path.dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`, LANG: 'en_US.UTF-8', TERMBOT_NO_UPDATE_CHECK: '1', ...extra };
  return env;
}

async function exercise(home: string, label: string) {
  const root = path.join(home, '.termbot');
  const bin = path.join(root, 'bin', 'termbot');
  expect(fs.existsSync(bin), `${label}: shim`).toBe(true);
  expect(fs.readFileSync(path.join(home, '.profile'), 'utf8')).toContain(`${root}/bin`);
  const port = await freePort();
  const env = cleanEnv(home, { TERMBOT_SERVER_PORT: String(port) });
  // the installed binary, as the user runs it: no server yet → it starts the bundled one
  const p = new Pty({ cmd: [bin], env: { ...env, TERMBOT_ROOT: undefined, TERMBOT_HOME: undefined, XDG_CONFIG_HOME: undefined, XDG_STATE_HOME: undefined } });
  try {
    await p.waitFor(/Starting Maestro|termBot/, 30_000);
    // Fresh server + no coding-agent CLI on PATH: the first-run picker appears. Choose Mock (6 CLIs, all missing, then Mock).
    await p.waitFor(/pick a brain for your bots|Pick a bot to start chatting/, 60_000);
    if (p.screen().includes('pick a brain')) {
      expect(p.screen()).toMatch(/No coding-agent CLIs found/);
      await p.keys(...Array(6).fill(KEYS.down), KEYS.enter);
      await p.waitFor(/Using the mock provider/, 8000);
    }
    await p.waitFor(/Pick a bot to start chatting/, 20_000); // connected: the server's default bot is listed
    expect(p.screen()).toContain('termBot');
    const st = spawnSync(bin, ['server', 'status'], { env, encoding: 'utf8' });
    expect(st.status, st.stdout).toBe(0);
    expect(st.stdout).toContain(`127.0.0.1:${port}`);
    await p.keys(KEYS.ctrl('c'), KEYS.ctrl('c'));
    await Promise.race([p.exited, sleep(5000)]);
  } finally { await p.kill(); }
  // the server keeps running for the web UI
  const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok).catch(() => false);
  expect(health, 'server still up after quitting termbot').toBe(true);
  const doc = spawnSync(bin, ['doctor'], { env, encoding: 'utf8' });
  expect(doc.stdout).toMatch(/install .*termbot/);
  expect(doc.stdout).toMatch(/bundled +server running/);
  const pid = JSON.parse(fs.readFileSync(path.join(root, 'run', 'server.json'), 'utf8')).pid as number;
  // re-run = upgrade in place (keeps data, stops the server first)
  return { root, pid, port, env };
}

function uninstall(home: string, root: string, pid: number) {
  const r = spawnSync('sh', [path.join(ROOT, 'install.sh'), '--uninstall'], { env: cleanEnv(home), encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  expect(fs.existsSync(root)).toBe(false);
  expect(fs.readFileSync(path.join(home, '.profile'), 'utf8')).not.toContain('termBot installer');
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  expect(alive, 'server stopped by uninstall').toBe(false);
}

const run = posix && serverAvailable() ? describe : describe.skip;

run('installer (install.sh) in a clean HOME', () => {
  it.runIf(hasBun)('prebuilt binary archive: install, auto-start, connect, re-run, uninstall', async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-rel-')); tmps.push(out);
    const target = `${process.platform === 'darwin' ? 'darwin' : 'linux'}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
    execFileSync('bun', ['scripts/build-binaries.ts', '--server', SERVER_DIR, '--targets', target, '--out', out], { cwd: ROOT, stdio: 'ignore' });
    const archive = path.join(out, `termbot-${target}.tar.gz`);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-home-')); tmps.push(home);

    // Unsigned release directory fails closed without --allow-unsigned
    const unsignedFail = spawnSync('sh', [path.join(ROOT, 'install.sh'), '--from', out], { env: cleanEnv(home), encoding: 'utf8' });
    expect(unsignedFail.status).not.toBe(0);
    expect(unsignedFail.stderr).toContain('--allow-unsigned');

    // Sign the built release folder with an ephemeral key and install via --from <signed-dir>
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const pubB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const pkgVer = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version as string;
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/release/sign.mjs'), '--dir', out, '--product', 'termbot', '--version', pkgVer], {
      env: { ...process.env, RELEASE_SIGNING_KEY: privPem }, stdio: 'pipe',
    });

    const i = spawnSync('sh', [path.join(ROOT, 'install.sh'), '--from', out], {
      env: cleanEnv(home, { TERMBOT_UPDATE_TRUSTED_KEYS: pubB64 }), encoding: 'utf8',
    });
    expect(i.status, i.stderr + i.stdout).toBe(0);
    expect(i.stdout).toContain('Ed25519 signature');
    expect(i.stdout).toContain('installed (binary)');
    const { root, pid } = await exercise(home, 'binary');
    // no Node.js used: the shim runs the compiled binary
    expect(fs.readFileSync(path.join(root, 'bin', 'termbot'), 'utf8')).toContain(`${root}/app/bin/termbot`);
    const again = spawnSync('sh', [path.join(ROOT, 'install.sh'), '--from', out], {
      env: cleanEnv(home, { TERMBOT_UPDATE_TRUSTED_KEYS: pubB64 }), encoding: 'utf8',
    });
    expect(again.status, again.stderr).toBe(0);
    expect(fs.readFileSync(path.join(home, '.profile'), 'utf8').match(/termBot installer/g)?.length).toBe(1);
    let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
    expect(alive, 'upgrade stops the old server').toBe(false);
    expect(fs.existsSync(path.join(root, 'data'))).toBe(true);

    // termbot update --from <signed-v2> + --rollback
    const signedV2 = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-rel-v2-')); tmps.push(signedV2);
    fs.copyFileSync(archive, path.join(signedV2, path.basename(archive)));
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/release/sign.mjs'), '--dir', signedV2, '--product', 'termbot', '--version', '9.9.9'], {
      env: { ...process.env, RELEASE_SIGNING_KEY: privPem }, stdio: 'pipe',
    });
    const upd = spawnSync(path.join(root, 'bin', 'termbot'), ['update', '--from', signedV2], {
      env: cleanEnv(home, { TERMBOT_UPDATE_TRUSTED_KEYS: pubB64 }), encoding: 'utf8',
    });
    expect(upd.status, upd.stderr + upd.stdout).toBe(0);
    expect(upd.stdout).toContain('Updated termBot to 9.9.9');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'install.json'), 'utf8')).version).toBe('9.9.9');

    const rb = spawnSync(path.join(root, 'bin', 'termbot'), ['update', '--rollback'], {
      env: cleanEnv(home), encoding: 'utf8',
    });
    expect(rb.status, rb.stderr + rb.stdout).toBe(0);
    expect(rb.stdout).toContain('Rolled back termBot');

    uninstall(home, root, pid);
  }, 300_000);

  it('npm tarball + server source: install with Node, auto-start, connect, uninstall', async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-src-')); tmps.push(work);
    const tgz = path.join(work, JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', work], { cwd: ROOT, encoding: 'utf8' }))[0].filename);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-home-')); tmps.push(home);
    const i = spawnSync('sh', [path.join(ROOT, 'install.sh'), '--source', '--from', tgz, '--server-from', SERVER_DIR], { env: cleanEnv(home), encoding: 'utf8' });
    expect(i.status, i.stderr + i.stdout).toBe(0);
    expect(i.stdout).toContain('installed (source)');
    const { root, pid } = await exercise(home, 'source');
    uninstall(home, root, pid);
  }, 600_000);
});
