/**
 * The one-line installer in a clean HOME: install (prebuilt binary and npm-tarball/source paths),
 * start termbot, which auto-starts the bundled server and connects, server commands, then uninstall.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Api } from '../../src/api/client.js';
import { KEYS, Pty, ROOT, sleep } from '../harness/pty.js';
import { SERVER_DIR, freePort, serverAvailable } from '../harness/server.js';

const posix = process.platform !== 'win32';
const pkgVer = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version as string;
const installer = path.join(ROOT, 'install.sh');
const templateIds = ['assistant', 'coder', 'researcher', 'trading-journal', 'writer'];
const templateFiles = [
  ...templateIds.flatMap(id => ['bot.json', 'SOUL.md', 'AGENTS.md'].map(file => `templates/${id}/${file}`)),
  'templates/coder/skills/code-review/SKILL.md', 'templates/researcher/skills/source-check/SKILL.md',
];
const tmps: string[] = [];
function temp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-installer-'));
  tmps.push(dir);
  return dir;
}
afterEach(() => {
  while (tmps.length) {
    const home = tmps.pop()!;
    const root = path.join(home, '.termbot');
    if (fs.existsSync(path.join(root, 'run/server.json'))) {
      spawnSync(path.join(root, 'bin/termbot'), ['server', 'stop'], { env: cleanEnv(home), timeout: 12_000 });
      expect(fs.existsSync(path.join(root, 'run/server.json')), `server cleanup in ${root}`).toBe(false);
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
});

function cleanEnv(home: string, extra: Record<string, string> = {}) {
  // Maestro also looks for CLIs outside PATH on macOS. Never run the host's installed agents.
  const missing = path.join(home, 'no-cli');
  const env: Record<string, string> = {
    HOME: home, PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, LANG: 'en_US.UTF-8',
    TMPDIR: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_DATA_HOME: path.join(home, '.local/share'), XDG_STATE_HOME: path.join(home, '.local/state'),
    CLAUDE_CODE_BIN: missing, CURSOR_AGENT_BIN: missing, GEMINI_CLI_BIN: missing,
    CODEX_BIN: missing, GROK_BIN: missing, ANTIGRAVITY_BIN: missing,
    TERMBOT_NO_UPDATE_CHECK: '1', MAESTRO_DISABLE_UPDATE_CHECK: '1', MAESTRO_ONBOARDING: 'on', LLM_PROVIDER: 'mock',
    DO_NOT_TRACK: '1', npm_config_update_notifier: 'false', npm_config_globalconfig: '/dev/null', ...extra,
  };
  return env;
}

// Auto-start must never discover or configure an unrelated local Maestro.
async function reserveDiscoveryPorts() {
  const listeners: net.Server[] = [];
  const close = () => { for (const server of listeners) server.close(); };
  try {
    for (let port = 7777; port <= 7787; port++) {
      const server = net.createServer(socket => socket.destroy());
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject).listen(port, '127.0.0.1', resolve);
      });
      listeners.push(server);
    }
    return close;
  } catch (error) {
    close();
    throw error;
  }
}

function stopped(pid: number) {
  expect(() => process.kill(pid, 0), `server ${pid} still running`).toThrow(/ESRCH/);
}

function checkArchive(archive: string, prefix: string) {
  const entries = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).split('\n');
  const files = entries.filter(name => name.startsWith(`${prefix}templates/`) && !name.endsWith('/'));
  expect(files.sort()).toEqual(templateFiles.map(file => prefix + file).sort());
}

async function exercise(home: string, label: string) {
  const root = path.join(home, '.termbot');
  const bin = path.join(root, 'bin', 'termbot');
  expect(fs.existsSync(bin), `${label}: shim`).toBe(true);
  expect(fs.readFileSync(path.join(home, '.profile'), 'utf8')).toContain(`${root}/bin`);
  const port = await freePort();
  const env = cleanEnv(home, { TERMBOT_SERVER_PORT: String(port), PATH: '/usr/bin:/bin', TERM: 'xterm-256color' });
  const api = new Api({
    baseUrl: `http://127.0.0.1:${port}`,
    // Synchronous reinstalls replace the process on this port before pooled sockets can close.
    fetchImpl: (url, init) => fetch(url, { ...init, headers: { ...init?.headers, connection: 'close' } }),
  });
  const cmd = ['/usr/bin/env', '-i', ...Object.entries(env).map(([k, v]) => `${k}=${v}`), bin];
  const releasePorts = await reserveDiscoveryPorts();
  let p: Pty | undefined;
  try {
    p = new Pty({ cmd });
    await p.waitFor(/pick a brain for your bots/, 60_000);
    expect(p.raw).toContain('Starting Maestro');
    expect(p.screen()).toMatch(/No coding-agent CLIs found/);
    await p.keys(KEYS.end, KEYS.up, KEYS.enter);
    await p.waitFor(/Using the mock provider/, 8000);
    await p.waitFor('Welcome to Maestro');
    const setup = await api.onboarding();
    expect(setup.needed).toBe(true);
    expect(setup.templates?.map(t => t.id)).toEqual(templateIds);
    await p.keys(KEYS.esc);
    await p.waitFor(/Pick a bot to start chatting/, 20_000);
    expect(p.screen()).toContain('termBot');
    const st = spawnSync(bin, ['server', 'status'], { env, encoding: 'utf8' });
    expect(st.status, st.stdout).toBe(0);
    expect(st.stdout).toContain(`127.0.0.1:${port}`);
    await p.keys('n');
    expect(await p.waitFor('New bot: start from a template')).toContain('Coder');
    await p.keys(KEYS.esc, KEYS.ctrl('c'), KEYS.ctrl('c'));
    expect(await Promise.race([p.exited, sleep(5000)])).toBe(0);
    await p.kill();

    // Esc defers setup. Return to the same install and create a bot in the first-run wizard.
    p = new Pty({ cmd });
    await p.waitFor('Welcome to Maestro');
    await p.keys(KEYS.enter);
    await p.waitFor('First bot name');
    await p.keys(KEYS.tab, KEYS.tab, KEYS.tab, KEYS.tab);
    await p.type('InstallCoder');
    await p.keys(KEYS.enter);
    expect(await p.waitFor('Template for InstallCoder')).toMatch(/\bCoder\s+Software engineer\b/);
    await p.keys(KEYS.down, KEYS.enter);
    await p.waitFor('Message InstallCoder');
    await p.keys(KEYS.esc, KEYS.tab, '8');
    const identity = await p.waitFor(/SOUL\.md\s+Soul/);
    expect(identity).toContain('8 Identity');
    expect(identity).toMatch(/AGENTS\.md\s+Operating rules/);
    await p.keys(KEYS.ctrl('c'), KEYS.ctrl('c'));
    expect(await Promise.race([p.exited, sleep(5000)])).toBe(0);
  } finally {
    releasePorts();
    await p?.kill();
  }
  // the server keeps running for the web UI
  expect((await api.health()).provider, 'server still up after quitting termbot').toBe('mock');
  const doc = spawnSync(bin, ['doctor', '--server', `http://127.0.0.1:${port}`], { env, encoding: 'utf8' });
  expect(doc.status, doc.stderr + doc.stdout).toBe(0);
  expect(doc.stdout).toMatch(/install .*termbot/);
  expect(doc.stdout).toMatch(/bundled +server running/);
  expect(doc.stdout).toMatch(/provider +mock\b/);
  expect(doc.stdout).toMatch(/\bidentity yes\b/);
  expect(doc.stdout).toMatch(label === 'binary' ? /self-contained binary \(Bun / : /node +v\d+/);
  const created = (await api.agents()).filter(a => a.name === 'InstallCoder');
  expect(created).toHaveLength(1);
  const id = created[0]!.id;
  const { files } = await api.identity(id);
  for (const file of ['SOUL.md', 'AGENTS.md']) {
    const content = fs.readFileSync(path.join(SERVER_DIR, 'templates/coder', file), 'utf8');
    expect(content.trim()).not.toBe('');
    expect(files).toContainEqual(expect.objectContaining({ file, content, source: 'bot' }));
  }
  expect(await api.botSkills(id)).toContainEqual(expect.objectContaining({ name: 'code-review', scope: 'bot', enabled: true }));
  const editedSoul = 'Keep this custom identity across installs.\n';
  await api.putIdentity(id, 'SOUL.md', editedSoul, files.find(f => f.file === 'SOUL.md')!.hash);
  const preference = spawnSync(bin, ['update', '--auto', 'off', '--json'], { env, encoding: 'utf8' });
  expect(preference.status, preference.stderr + preference.stdout).toBe(0);
  expect(JSON.parse(preference.stdout)).toMatchObject({ autoUpdate: 'off', updateChannel: 'stable' });
  const config = path.join(home, '.config/termbot/config.json');
  const data = path.join(root, 'data');
  fs.writeFileSync(path.join(data, 'installer-marker'), 'preserve me');
  const running = async () => {
    const run = JSON.parse(fs.readFileSync(path.join(root, 'run/server.json'), 'utf8'));
    expect(run).toMatchObject({ port, dataDir: data });
    const status = spawnSync(bin, ['server', 'status'], { env, encoding: 'utf8' });
    expect(status.status, status.stderr + status.stdout).toBe(0);
    expect(status.stdout).toContain(`running at http://127.0.0.1:${port} (pid ${run.pid})`);
    expect(execFileSync(bin, ['--version'], { env, encoding: 'utf8' }).trim()).toBe(pkgVer);
    expect(JSON.parse(fs.readFileSync(config, 'utf8')).autoUpdate).toBe('off');
    expect(fs.readFileSync(path.join(data, 'installer-marker'), 'utf8')).toBe('preserve me');
    expect(fs.existsSync(path.join(root, 'update.lock'))).toBe(false);
    expect((await api.templates()).map(t => t.id)).toEqual(templateIds);
    expect((await api.onboarding()).status).toBe('done');
    expect(await api.agents()).toContainEqual(expect.objectContaining({ id, name: 'InstallCoder' }));
    expect((await api.identity(id)).files.find(f => f.file === 'SOUL.md')?.content).toBe(editedSoul);
    for (const file of templateFiles) {
      const installed = path.join(root, 'server', file);
      expect(fs.lstatSync(installed).isFile(), file).toBe(true);
      expect(fs.readFileSync(installed).equals(fs.readFileSync(path.join(SERVER_DIR, file))), file).toBe(true);
    }
    return run.pid as number;
  };
  return { root, bin, running, pid: await running() };
}

function uninstall(home: string, root: string, pid: number) {
  const r = spawnSync('sh', [installer, '--uninstall'], { env: cleanEnv(home), encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  expect(fs.existsSync(root)).toBe(false);
  expect(fs.readFileSync(path.join(home, '.profile'), 'utf8')).not.toContain('termBot installer');
  stopped(pid);
}

const run = posix && serverAvailable() ? describe : describe.skip;

run('installer (install.sh) in a clean HOME', () => {
  it('prebuilt binary: install, auto-start, re-run, reject mismatch, force, roll back and uninstall', async () => {
    const out = temp();
    const home = temp();
    const target = `${process.platform === 'darwin' ? 'darwin' : 'linux'}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
    execFileSync('bun', ['scripts/build-binaries.ts', '--server', SERVER_DIR, '--targets', target, '--out', out], {
      cwd: ROOT, env: cleanEnv(home, { PATH: process.env.PATH! }), stdio: 'pipe',
    });
    const archive = path.join(out, `termbot-${target}.tar.gz`);
    checkArchive(archive, 'termbot/server/');

    // Unsigned release directory fails closed without --allow-unsigned
    const unsignedFail = spawnSync('sh', [installer, '--from', out], { env: cleanEnv(home), encoding: 'utf8' });
    expect(unsignedFail.status).toBe(1);
    expect(unsignedFail.stdout).toContain(`Verified ${path.basename(archive)} checksum (SHA256SUMS)`);
    expect(unsignedFail.stderr).toContain('--allow-unsigned');

    // Sign the built release folder with an ephemeral key and install via --from <signed-dir>
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const pubB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const sign = (dir: string, version: string) => execFileSync(process.execPath, [
      path.join(ROOT, 'scripts/release/sign.mjs'), '--dir', dir, '--product', 'termbot', '--version', version,
    ], {
      env: cleanEnv(home, { RELEASE_SIGNING_KEY: privPem }), stdio: 'pipe',
    });
    sign(out, pkgVer);

    const env = cleanEnv(home, { TERMBOT_UPDATE_TRUSTED_KEYS: pubB64 });
    const install = () => spawnSync('sh', [installer, '--from', out], { env, encoding: 'utf8' });
    const i = install();
    expect(i.status, i.stderr + i.stdout).toBe(0);
    expect(i.stdout).toContain('Ed25519 signature');
    expect(i.stdout).toContain('installed (binary)');
    const { root, bin, pid, running } = await exercise(home, 'binary');
    // no Node.js used: the shim runs the compiled binary
    expect(fs.readFileSync(path.join(root, 'bin', 'termbot'), 'utf8')).toContain(`${root}/app/bin/termbot`);
    const again = install();
    expect(again.status, again.stderr).toBe(0);
    expect(fs.readFileSync(path.join(home, '.profile'), 'utf8').match(/termBot installer/g)?.length).toBe(1);
    stopped(pid);
    const reinstalled = await running();
    const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
    const before = read('install.json');
    const previous = read('previous/install.json');
    const launcher = read('bin/termbot');
    expect(JSON.parse(before)).toMatchObject({ version: pkgVer, kind: 'binary', noServer: false });
    expect(JSON.parse(read('app/build.json'))).toMatchObject({ termbot: pkgVer, target, multicall: true });

    const mismatch = temp();
    fs.copyFileSync(archive, path.join(mismatch, path.basename(archive)));
    sign(mismatch, '9.9.9');
    const update = (...args: string[]) => spawnSync(bin, ['update', ...args], { env, encoding: 'utf8' });
    const rejected = update('--from', mismatch);
    expect(rejected.status, rejected.stderr + rejected.stdout).toBe(1);
    expect(rejected.stderr).toContain(`version mismatch (got "${pkgVer}", expected "9.9.9")`);
    expect(read('install.json')).toBe(before);
    expect(read('previous/install.json')).toBe(previous);
    expect(read('bin/termbot')).toBe(launcher);
    expect(JSON.parse(read('update-state.json')).failedVersion).toBe('9.9.9');
    expect(await running()).toBe(reinstalled);

    // Same version, distinct file trees: prove both swaps, not just a successful exit.
    fs.writeFileSync(path.join(root, 'app/before-force'), 'old app');
    const forced = update('--from', out, '--force', '--json');
    expect(forced.status, forced.stderr + forced.stdout).toBe(0);
    expect(JSON.parse(forced.stdout)).toMatchObject({ changed: true, from: pkgVer, to: pkgVer, restarted: true });
    stopped(reinstalled);
    const updated = await running();
    const after = read('install.json');
    expect(JSON.parse(after)).toMatchObject({ version: pkgVer, kind: 'binary', channel: 'stable' });
    expect(read('previous/install.json')).toBe(before);
    expect(read('previous/app/before-force')).toBe('old app');
    expect(fs.existsSync(path.join(root, 'app/before-force'))).toBe(false);

    const rollback = update('--rollback', '--json');
    expect(rollback.status, rollback.stderr + rollback.stdout).toBe(0);
    expect(JSON.parse(rollback.stdout)).toMatchObject({ rollback: true, changed: true, to: pkgVer, restarted: true });
    stopped(updated);
    expect(read('install.json')).toBe(before);
    expect(read('previous/install.json')).toBe(after);
    expect(read('app/before-force')).toBe('old app');
    uninstall(home, root, await running());
  }, 300_000);

  it('npm tarball + server source: install with Node, auto-start, connect, uninstall', async () => {
    const work = temp();
    const home = temp();
    const env = cleanEnv(home);
    const offline = process.env.npm_config_offline ?? process.env.NPM_CONFIG_OFFLINE;
    if (offline) env.npm_config_offline = offline;
    if (process.env.TERMBOT_TEST_NPM_CACHE) env.npm_config_cache = process.env.TERMBOT_TEST_NPM_CACHE;
    // npm pack runs prepare. Compile a private snapshot so the shared dist stays untouched.
    for (const item of ['package.json', 'tsconfig.json', 'src', 'bin', 'docs/termbot.1', 'README.md', 'LICENSE', 'CHANGELOG.md']) {
      fs.cpSync(path.join(ROOT, item), path.join(work, item), { recursive: true });
    }
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(work, 'node_modules'), 'dir');
    const packed = execFileSync('npm', ['pack', '--json'], { cwd: work, env, encoding: 'utf8' });
    const tgz = path.join(work, JSON.parse(packed)[0].filename);
    const server = path.join(work, 'maestro.tar.gz');
    execFileSync('tar', [
      '-czf', server, '--exclude=node_modules', '--exclude=.env*', '--exclude=.npmrc',
      'package.json', 'package-lock.json', 'server', 'web', 'desktop', 'skills', ...templateFiles,
      'tsconfig.server.json', 'tsconfig.desktop.json', 'vite.config.ts',
    ], { cwd: SERVER_DIR, env: { ...env, COPYFILE_DISABLE: '1' } });
    checkArchive(server, '');
    const i = spawnSync('sh', [installer, '--source', '--from', tgz, '--server-from', server], { env, encoding: 'utf8' });
    expect(i.status, i.stderr + i.stdout).toBe(0);
    expect(i.stdout).toContain('installed (source)');
    const { root, bin, pid, running } = await exercise(home, 'source');
    const install = fs.readFileSync(path.join(root, 'install.json'), 'utf8');
    expect(JSON.parse(install)).toMatchObject({ kind: 'source', version: pkgVer, noServer: false });
    const rollback = spawnSync(bin, ['update', '--rollback', '--json'], { env, encoding: 'utf8' });
    expect(rollback.status, rollback.stderr + rollback.stdout).toBe(1);
    expect(JSON.parse(rollback.stdout)).toMatchObject({ code: 'unsupported' });
    expect(fs.readFileSync(path.join(root, 'install.json'), 'utf8')).toBe(install);
    expect(await running()).toBe(pid);
    uninstall(home, root, pid);
  }, 600_000);
});
