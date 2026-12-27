import assert from 'node:assert/strict';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser, type Page } from 'playwright-core';
import { KEYS, Pty, ROOT } from './pty.js';
import { freePort, SERVER_DIR, TestServer } from './server.js';

// Match the two verify.ts receipts. Neither driver exports its digest without starting a drive.
function fingerprint(root: string, ...inputs: string[]) {
  const hash = createHash('sha256');
  function visit(file: string) {
    const full = path.join(root, file);
    if (fs.statSync(full).isDirectory()) {
      for (const child of fs.readdirSync(full).sort()) visit(path.join(file, child));
    } else {
      hash.update(file).update('\0').update(createHash('sha256').update(fs.readFileSync(full)).digest());
    }
  }
  inputs.forEach(visit);
  return hash.digest('hex');
}

const read = (root: string, file: string) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
function builds() {
  return {
    client: {
      version: read(ROOT, 'package.json').version,
      sourceSha256: fingerprint(ROOT, 'package.json', 'package-lock.json', 'tsconfig.json', 'src', 'bin/termbot.js'),
      clientSha256: fingerprint(ROOT, 'bin/termbot.js', 'dist'),
    },
    maestro: {
      version: read(SERVER_DIR, 'package.json').version,
      sourceSha256: fingerprint(SERVER_DIR, 'package.json', 'package-lock.json', 'tsconfig.server.json',
        'tsconfig.desktop.json', 'tsconfig.web.json', 'vite.config.ts', 'server', 'desktop/src', 'web'),
      serverSha256: fingerprint(SERVER_DIR, 'dist/server'),
      webSha256: fingerprint(SERVER_DIR, 'dist/web'),
    },
  };
}

export async function until<T>(label: string, check: () => Promise<T | undefined>) {
  const deadline = Date.now() + 20_000;
  do {
    const result = await check();
    if (result !== undefined) return result;
    await delay(80);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

function fixture(root: string) {
  const source = path.join(root, 'synthetic repo');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  fs.mkdirSync(source);
  git(source, 'init', '-q', '-b', 'main', '--template=');
  fs.writeFileSync(path.join(source, 'code.txt'), 'original\n');
  git(source, 'add', 'code.txt');
  git(source, 'commit', '-qm', 'Synthetic base');
  const baseCommit = git(source, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(source, 'code.txt'), 'unsaved original\n');
  fs.writeFileSync(path.join(source, 'local.txt'), 'untracked\n');
  function snapshot(cwd: string) {
    const folder = fs.realpathSync(cwd);
    assert(folder.startsWith(root + path.sep), `Not a disposable checkout: ${folder}`);
    const local = path.join(folder, 'local.txt');
    return {
      folder, head: git(folder, 'rev-parse', 'HEAD'), branches: git(folder, 'branch', '--list'),
      remotes: git(folder, 'remote'), status: git(folder, 'status', '--porcelain'),
      code: fs.readFileSync(path.join(folder, 'code.txt'), 'utf8'),
      local: fs.existsSync(local) ? fs.readFileSync(local, 'utf8') : null,
    };
  }
  return { source, baseCommit, snapshot };
}

interface Journey {
  server: TestServer;
  terminal: Pty;
  web: Page;
  repo: ReturnType<typeof fixture>;
  chief: string;
  nova: string;
  restart: () => Promise<void>;
  action: (name: string) => void;
  capture: (name: string) => Promise<void>;
  save: (name: string, value: unknown) => void;
}

export async function pairedJourney(drive: (journey: Journey) => Promise<void>) {
  const chrome = process.env.CHROME_PATH;
  const output = path.join(ROOT, '.tmp', 'operator-journey');
  fs.mkdirSync(output, { recursive: true });
  const proof = fs.mkdtempSync(path.join(output, 'run-'));
  console.log(`Evidence: ${proof}`);
  const save = (name: string, value: unknown) => fs.writeFileSync(path.join(proof, name),
    typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
  const actions: string[] = [];
  const errors: string[] = [];
  const action = (name: string) => { actions.push(name); save('actions.json', actions); };
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'operator-journey-')));
  const env = { PATH: '/usr/bin:/bin', HOME: scratch, TMPDIR: scratch, LANG: 'en_US.UTF-8' };
  const servers: ChildProcess[] = [];
  let server: TestServer | undefined;
  let browser: Browser | undefined;
  let web: Page | undefined;
  let terminal: Pty | undefined;
  async function capture(name: string) {
    if (terminal) save(`${name}.pty.txt`, terminal.screen());
    if (web) {
      save(`${name}.aria.txt`, await web.locator('body').ariaSnapshot());
      await web.screenshot({ path: path.join(proof, `${name}.png`), animations: 'disabled' });
    }
  }
  try {
    process.chdir(scratch);
    process.env = { ...env };
    action(`Run ${process.argv.join(' ')} with CHROME_PATH=${chrome}, TERMBOT_SERVER_DIR=${SERVER_DIR}`);
    const [major, minor] = process.versions.node.split('.').map(Number);
    assert(major > 22 || (major === 22 && minor >= 13), 'Use Node 22.13 or newer');
    assert(chrome && fs.existsSync(chrome), 'Set CHROME_PATH to the Chrome executable');
    assert(!fs.existsSync(path.join(SERVER_DIR, '.env')), 'Use a Maestro checkout without .env');
    const built = builds();
    save('build.json', built);
    assert.deepEqual(built.client, read(ROOT, '.tmp/verify-termbot/build.json'), 'Stale termBot. Run verify-termbot/verify.ts build');
    assert.deepEqual(built.maestro, read(SERVER_DIR, 'test-results/verify-maestro/build.json'), 'Stale Maestro. Run verify-maestro/verify.ts build');
    execFileSync('python3', ['-c', 'import fcntl, pty, termios']);
    const bin = path.join(ROOT, 'bin/termbot.js');
    assert.equal(execFileSync(process.execPath, [bin, '--version'], { encoding: 'utf8' }).trim(), built.client.version);
    const repo = fixture(scratch);
    const source = repo.snapshot(repo.source);
    save('source.json', source);
    const srv = server = new TestServer(await freePort(), path.join(scratch, 'data'), {
      LLM_PROVIDER: 'mock', MAESTRO_DISABLE_UPDATE_CHECK: '1', SHELL_SANDBOX: 'auto',
      MAESTRO_REPOSITORIES: JSON.stringify({ demo: repo.source }),
    });
    async function start() {
      assert(!fs.existsSync(path.join(SERVER_DIR, '.env')));
      srv.log = '';
      const ready = srv.start();
      const proc = srv.proc!;
      proc.once('error', e => { srv.log += String(e); });
      servers.push(proc);
      await ready;
      await until('owned server announcement', async () => srv.log.includes(`maestro running at ${srv.url}`)
        && srv.log.includes(`data: ${srv.dataDir}`) ? true : undefined);
      assert(proc.pid && proc.exitCode === null && proc.signalCode === null);
      const health = await srv.api('GET', '/api/health');
      save(`server-${servers.length}.json`, { pid: proc.pid, url: srv.url, log: srv.log, health });
      assert(health.ok && health.checks.database === 'ok' && health.checks['web UI'] === 'ok');
      assert.equal(health.provider, 'mock');
      assert.equal(health.version, built.maestro.version);
    }
    await start();
    const agents = await srv.api('GET', '/api/agents');
    assert.equal(agents.length, 1);
    assert.equal(agents[0].name, 'Chief');
    const chief: string = agents[0].id;
    assert.deepEqual(await srv.api('GET', `/api/agents/${chief}/messages`), []);
    action('Seed Nova via POST /api/agents on the fresh mock server');
    const nova: string = (await srv.api('POST', '/api/agents', { name: 'Nova' })).id;
    assert(nova && chief && nova !== chief);
    const home = path.join(scratch, 'terminal');
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ version: 1, server: srv.url, updateCheck: false }));
    const cmd = [process.execPath, bin, '--server', srv.url, '--no-autostart', '--no-update-check'];
    const pty = terminal = new Pty({ cmd, cols: 144, rows: 54, env: { TERMBOT_HOME: home } });
    browser = await chromium.launch({ executablePath: chrome, env, headless: true,
      args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    const context = await browser.newContext({ viewport: { width: 1360, height: 860 }, serviceWorkers: 'block' });
    await context.route('**/*', route => new URL(route.request().url()).origin === srv.url ? route.continue() : route.abort());
    web = await context.newPage();
    web.setDefaultTimeout(12_000);
    web.on('pageerror', e => errors.push(e.message));
    web.on('response', r => { if (r.status() >= 400) errors.push(`${r.status()} ${new URL(r.url()).pathname}`); });
    save('doctor.json', { cmd, terminal: pty.proc.pid, url: srv.url, chief, nova, chrome, provider: 'mock', source });
    await web.goto(srv.url);
    assert.equal(new URL(web.url()).origin, srv.url);
    const composer = web.getByRole('combobox', { name: 'Message Chief', exact: true });
    await composer.waitFor();
    const settings = web.getByRole('dialog', { name: 'Settings' });
    if (await settings.isVisible()) await settings.getByRole('button', { name: 'Close dialog' }).click();
    assert(await composer.isEditable());
    await pty.waitFor('Nova');
    await pty.waitFor('enter open · / filter');
    await pty.keys(KEYS.enter);
    await pty.waitFor('Message Chief');
    await capture('before');
    async function restart() {
      action('Stop owned Maestro; leave both clients open and wait for the PTY to disconnect');
      await srv.stop();
      await pty.waitFor(/◌ reconnecting|Retrying in|✕ offline/, 15_000);
      save('offline.pty.txt', pty.screen());
      await start();
      await pty.waitFor('● connected', 20_000);
    }
    try {
      await drive({ server: srv, terminal: pty, web, repo, chief, nova, restart, action, capture, save });
    } finally {
      const end = { builds: builds(), source: repo.snapshot(repo.source) };
      save('end.json', end);
      assert.deepEqual(end.builds, built, 'Build changed during the journey. Rebuild and retry.');
      const { branches: endBranches, ...endTree } = end.source;
      const { branches: startBranches, ...startTree } = source;
      assert.deepEqual(endTree, startTree, 'Source checkout changed');
      assert.equal(startBranches, '* main');
      assert.match(endBranches, /^\+ maestro\/[a-z0-9]+\n\* main$/, 'Worktree task should add its branch on the source checkout');
    }
    await capture('after');
    await pty.keys(KEYS.ctrl('c'), KEYS.ctrl('c'));
    await until('terminal exit', async () => pty.exitCode ?? undefined);
    assert.equal(pty.exitCode, 0);
    assert.deepEqual(errors, []);
  } catch (error) {
    save('failure.txt', `${error instanceof Error ? error.stack : error}\n${server?.log ?? ''}`);
    await capture('failure').catch(() => {});
    throw error;
  } finally {
    const cleanup = await Promise.allSettled([terminal?.kill(), browser?.close()]);
    const child = server?.proc;
    if (child?.pid && child.exitCode === null && child.signalCode === null) await server!.stop();
    process.chdir(ROOT);
    fs.rmSync(scratch, { recursive: true, force: true });
    save('cleanup.json', { scratch, removed: !fs.existsSync(scratch), terminalExit: terminal?.exitCode,
      browserClose: cleanup[1].status, errors, servers: servers.map(({ pid, exitCode, signalCode }) => ({ pid, exitCode, signalCode })) });
    for (const result of cleanup) if (result.status === 'rejected') throw result.reason;
    assert(!fs.existsSync(scratch) && servers.every(p => !p.pid || p.exitCode !== null || p.signalCode !== null));
  }
  console.log(`PASS operator journey. Evidence: ${proof}`);
}
