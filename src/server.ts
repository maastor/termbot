/**
 * The bundled Maestro installed by install.sh / install.ps1 under ~/.termbot.
 *
 *   ~/.termbot/server        server assets (package.json, dist/web/, skills/) or legacy binary / source checkout
 *   ~/.termbot/data          server DATA_DIR (kept across upgrades and uninstall --keep-data)
 *   ~/.termbot/logs          server.log (+ server.log.1)
 *   ~/.termbot/run           server.json: { pid, port, url, startedAt }
 *
 * termbot starts it in the background when it finds no server, and leaves it running for the web UI.
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { negotiateCapabilities } from './api/capabilities.js';
import { isMaestroHealth } from './discover.js';
import { envVar } from './env.js';
import { readInstallRecord, type InstallRecord } from './update/install.js';
import { VERSION } from './version.js';

export interface RunFile { pid: number; port: number; url: string; startedAt: number; dataDir?: string }
export interface ServerStatus {
  installed: boolean; running: boolean; healthy: boolean; compatible: boolean;
  pid?: number; port?: number; url?: string; dataDir?: string; dir: string; log: string;
}

export type ServerLaunch =
  | { kind: 'legacy-binary'; cmd: string; args: []; entry: string }
  | { kind: 'node'; cmd: string; args: [string]; entry: string }
  | { kind: 'multicall'; cmd: string; args: ['__maestro-server']; entry: string }
  | { kind: 'none'; cmd: ''; args: []; entry: string };

export function rootDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.TERMBOT_ROOT || path.join(os.homedir(), '.termbot'));
}

function isCompiled(): boolean {
  return Boolean((globalThis as Record<string, unknown>).__TERMBOT_MULTICALL__);
}

function resolveMulticallBinary(root: string, ext: string, record: InstallRecord | null): string | null {
  // The updater can still be executing the old Windows app after switching the launcher.
  if (!record) return isCompiled() ? process.execPath : null;
  if (record.kind !== 'binary') return null;
  const appRel = record.appDir || 'app';
  if (appRel.includes('..') || path.isAbsolute(appRel)) return null;
  const candidate = path.join(root, appRel, 'bin', `termbot${ext}`);
  return fs.existsSync(candidate) ? candidate : null;
}

export function serverPackage(dir: string) {
  const pkgPath = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: unknown; version?: unknown; termbotMulticall?: unknown };
    return raw?.name === 'maestro' || raw?.name === 'local-grokbot' ? raw : null;
  } catch {
    return null;
  }
}

export function serverPaths(env: NodeJS.ProcessEnv = process.env) {
  const root = rootDir(env);
  const record = readInstallRecord(root);
  const ext = process.platform === 'win32' ? '.exe' : '';
  let dir = path.resolve(env.TERMBOT_BUNDLED_SERVER || path.join(root, 'server'));

  if (!record && !env.TERMBOT_BUNDLED_SERVER && isCompiled() && !serverPackage(dir)) {
    const sibling = path.resolve(path.dirname(process.execPath), '..', 'server');
    if (serverPackage(sibling)) dir = sibling;
  }

  // Legacy release archives shipped a separate server/maestro[.exe] (or local-grokbot[.exe]).
  const legacyExe = [`maestro${ext}`, `local-grokbot${ext}`]
    .map((n) => path.join(dir, n))
    .find((f) => fs.existsSync(f));
  const nodeEntry = path.join(dir, 'dist', 'server', 'index.js');
  const pkgEntry = path.join(dir, 'package.json');
  const pkg = serverPackage(dir);

  let launch: ServerLaunch;
  if (record?.noServer) {
    launch = { kind: 'none', cmd: '', args: [], entry: nodeEntry };
  } else if (legacyExe && pkg?.termbotMulticall !== true) {
    launch = { kind: 'legacy-binary', cmd: legacyExe, args: [], entry: legacyExe };
  } else if (fs.existsSync(nodeEntry)) {
    launch = { kind: 'node', cmd: process.execPath, args: [nodeEntry], entry: nodeEntry };
  } else if (pkg) {
    const mcBin = resolveMulticallBinary(root, ext, record);
    launch = mcBin
      ? { kind: 'multicall', cmd: mcBin, args: ['__maestro-server'], entry: pkgEntry }
      : { kind: 'none', cmd: '', args: [], entry: nodeEntry };
  } else {
    launch = { kind: 'none', cmd: '', args: [], entry: nodeEntry };
  }

  const binary = launch.kind === 'legacy-binary' || launch.kind === 'multicall';
  const exe = launch.kind === 'legacy-binary' || launch.kind === 'multicall' ? launch.cmd : path.join(dir, `maestro${ext}`);
  return {
    root,
    dir,
    binary,
    exe,
    launch,
    entry: launch.entry,
    data: env.TERMBOT_SERVER_DATA || path.join(root, 'data'),
    logs: path.join(root, 'logs'),
    log: path.join(root, 'logs', 'server.log'),
    run: path.join(root, 'run', 'server.json'),
    install: path.join(root, 'install.json'),
  };
}

export const bundledInstalled = (env: NodeJS.ProcessEnv = process.env) => serverPaths(env).launch.kind !== 'none';

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

export function readRun(env: NodeJS.ProcessEnv = process.env): RunFile | null {
  try {
    const r = JSON.parse(fs.readFileSync(serverPaths(env).run, 'utf8')) as RunFile;
    return typeof r.pid === 'number' && typeof r.url === 'string' ? r : null;
  } catch { return null; }
}

async function health(url: string, timeoutMs = 1500) {
  try {
    const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    const h = r.ok ? await r.json() : null;
    // Maestro can return HTTP 200 while the database is down. Provider setup is optional.
    return isMaestroHealth(h) && h.ok === true && h.checks?.database === 'ok' ? h : null;
  } catch { return null; }
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

async function pickPort(env: NodeJS.ProcessEnv): Promise<number> {
  const want = Number(envVar(env, 'SERVER_PORT'));
  if (want > 0) return want;
  for (let p = 7777; p <= 7787; p++) if (await portFree(p)) return p;
  throw new Error('Ports 7777–7787 are all in use. Set TERMBOT_SERVER_PORT to another port.');
}

export async function status(env: NodeJS.ProcessEnv = process.env): Promise<ServerStatus> {
  const p = serverPaths(env);
  const r = readRun(env);
  const running = !!r && alive(r.pid);
  const h = running && r ? await health(r.url) : null;
  const compat = h && negotiateCapabilities(h, readInstallRecord(p.root)?.version ?? VERSION);
  return {
    installed: p.launch.kind !== 'none', running, healthy: !!h,
    compatible: compat?.kind === 'compatible' || compat?.kind === 'legacy-compatible',
    pid: running ? r!.pid : undefined, url: r?.url, port: r?.port, dataDir: r?.dataDir ?? p.data,
    dir: p.dir, log: p.log,
  };
}

function rotate(file: string) {
  try { if (fs.statSync(file).size > 5 * 1024 * 1024) fs.renameSync(file, `${file}.1`); } catch { /* no log yet */ }
}

/** Start the bundled server (or return the one already running) and wait until it answers. */
export async function start(env: NodeJS.ProcessEnv = process.env, waitMs = 60_000): Promise<string> {
  const p = serverPaths(env);
  if (p.launch.kind === 'none') throw new Error(`No bundled server at ${p.dir}. Install it with the termBot installer, or start Maestro yourself.`);
  const cur = readRun(env);
  if (cur && alive(cur.pid)) {
    if (await health(cur.url)) return cur.url;
    throw new Error(`The server is running but did not pass its health check. See ${p.log}`);
  }
  const port = await pickPort(env);
  for (const d of [p.data, p.logs, path.dirname(p.run)]) fs.mkdirSync(d, { recursive: true });
  rotate(p.log);
  const fd = fs.openSync(p.log, 'a');
  fs.writeSync(fd, `\n--- termbot started the server ${new Date().toISOString()} on port ${port} ---\n`);
  const child = spawn(p.launch.cmd, [...p.launch.args], {
    cwd: p.dir,
    env: {
      ...env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: p.data,
      MAESTRO_PACKAGE_ROOT: p.dir,
      NODE_ENV: 'production',
    },
    detached: true,
    stdio: ['ignore', fd, fd],
    windowsHide: true,
  });
  fs.closeSync(fd);
  const url = `http://127.0.0.1:${port}`;
  let exited: number | null = null;
  let spawnError: Error | undefined;
  child.once('error', (error) => { spawnError = error; });
  child.once('exit', (c) => { exited = c ?? -1; });
  if (!child.pid) throw new Error(`Could not launch ${p.launch.cmd}. See ${p.log}`);
  const run: RunFile = { pid: child.pid, port, url, startedAt: Date.now(), dataDir: p.data };
  child.unref();
  try {
    fs.writeFileSync(p.run, JSON.stringify(run));
    while (Date.now() - run.startedAt < waitMs) {
      if (spawnError) throw spawnError;
      if (exited !== null) throw new Error(`The server exited (code ${exited}). See ${p.log}`);
      if (await health(url, 1000) && alive(run.pid)) return url;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`The server did not pass its health check within ${Math.round(waitMs / 1000)} s. See ${p.log}`);
  } catch (e) {
    if (readRun(env)?.pid === run.pid) await stop(env);
    else child.kill();
    throw e;
  }
}

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

async function waitUntil(check: () => boolean | Promise<boolean>, tries: number, ms: number): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    if (await check()) return true;
    await sleep(ms);
  }
  return check();
}

/** Windows does not deliver SIGTERM to a process tree. Kill the recorded PID and its children. */
export function taskkillTree(pid: number, force: boolean): Promise<void> {
  return new Promise((resolve) => {
    execFile('taskkill', ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])], { windowsHide: true }, () => resolve());
  });
}

/** Test seam so Windows tree-kill can be mocked on Linux. */
export const windowsStop = { taskkillTree };

export async function stop(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const p = serverPaths(env);
  const r = readRun(env);
  if (!r || !alive(r.pid)) { fs.rmSync(p.run, { force: true }); return false; }
  if (process.platform === 'win32') {
    // Kill the tree while the parent PID is still alive, or child processes keep server/ locked.
    await windowsStop.taskkillTree(r.pid, false);
    if (!(await waitUntil(() => !alive(r.pid), 40, 125))) await windowsStop.taskkillTree(r.pid, true);
    if (!(await waitUntil(() => !alive(r.pid), 16, 125))) throw new Error(`Could not stop the server (pid ${r.pid}). See ${p.log}`);
  } else {
    try { process.kill(-r.pid, 'SIGTERM'); } catch { try { process.kill(r.pid, 'SIGTERM'); } catch { /* gone */ } }
    if (!(await waitUntil(() => !alive(r.pid), 40, 125))) {
      try { process.kill(r.pid, 'SIGKILL'); } catch { /* gone */ }
    }
    if (!(await waitUntil(() => !alive(r.pid), 16, 125))) throw new Error(`Could not stop the server (pid ${r.pid}). See ${p.log}`);
  }
  if (r.port && !(await waitUntil(() => portFree(r.port), 16, 125))) {
    throw new Error(`The server stopped but port ${r.port} is still in use. See ${p.log}`);
  }
  fs.rmSync(p.run, { force: true });
  return true;
}

export function tail(file: string, lines = 200): string {
  try {
    const s = fs.readFileSync(file, 'utf8').split('\n');
    return s.slice(-lines - 1).join('\n');
  } catch { return ''; }
}
