/**
 * The bundled Maestro installed by install.sh / install.ps1 under ~/.termbot.
 *
 *   ~/.termbot/server        server checkout, built (dist/server/index.js)
 *   ~/.termbot/data          server DATA_DIR (kept across upgrades and uninstall --keep-data)
 *   ~/.termbot/logs          server.log (+ server.log.1)
 *   ~/.termbot/run           server.json: { pid, port, url, startedAt }
 *
 * termbot starts it in the background when it finds no server, and leaves it running for the web UI.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { envVar } from './env.js';

export interface RunFile { pid: number; port: number; url: string; startedAt: number }
export interface ServerStatus { installed: boolean; running: boolean; healthy: boolean; pid?: number; url?: string; dir: string; log: string }

export function rootDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.TERMBOT_ROOT || path.join(os.homedir(), '.termbot'));
}
export function serverPaths(env: NodeJS.ProcessEnv = process.env) {
  const root = rootDir(env);
  const dir = path.resolve(env.TERMBOT_BUNDLED_SERVER || path.join(root, 'server'));
  // Release archives ship a self-contained server binary (Node not needed); source installs ship dist/.
  // Release archives before the rename shipped the server as local-grokbot[.exe]; both are found.
  const ext = process.platform === 'win32' ? '.exe' : '';
  const exe = [`maestro${ext}`, `local-grokbot${ext}`].map((n) => path.join(dir, n)).find((f) => fs.existsSync(f)) ?? path.join(dir, `maestro${ext}`);
  const binary = fs.existsSync(exe);
  return { root, dir, binary, exe, entry: binary ? exe : path.join(dir, 'dist', 'server', 'index.js'), data: path.join(root, 'data'), logs: path.join(root, 'logs'), log: path.join(root, 'logs', 'server.log'), run: path.join(root, 'run', 'server.json'), install: path.join(root, 'install.json') };
}

export const bundledInstalled = (env: NodeJS.ProcessEnv = process.env) => fs.existsSync(serverPaths(env).entry);

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

export function readRun(env: NodeJS.ProcessEnv = process.env): RunFile | null {
  try {
    const r = JSON.parse(fs.readFileSync(serverPaths(env).run, 'utf8')) as RunFile;
    return typeof r.pid === 'number' && typeof r.url === 'string' ? r : null;
  } catch { return null; }
}

async function healthy(url: string, timeoutMs = 1500): Promise<boolean> {
  try {
    const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok;
  } catch { return false; }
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
  return { installed: fs.existsSync(p.entry), running, healthy: running && !!r && (await healthy(r.url)), pid: running ? r!.pid : undefined, url: r?.url, dir: p.dir, log: p.log };
}

function rotate(file: string) {
  try { if (fs.statSync(file).size > 5 * 1024 * 1024) fs.renameSync(file, `${file}.1`); } catch { /* no log yet */ }
}

/** Start the bundled server (or return the one already running) and wait until it answers. */
export async function start(env: NodeJS.ProcessEnv = process.env, waitMs = 60_000): Promise<string> {
  const p = serverPaths(env);
  if (!fs.existsSync(p.entry)) throw new Error(`No bundled server at ${p.dir}. Install it with the termBot installer, or start Maestro yourself.`);
  const cur = readRun(env);
  if (cur && alive(cur.pid) && (await healthy(cur.url))) return cur.url;
  const port = await pickPort(env);
  for (const d of [p.data, p.logs, path.dirname(p.run)]) fs.mkdirSync(d, { recursive: true });
  rotate(p.log);
  const fd = fs.openSync(p.log, 'a');
  fs.writeSync(fd, `\n--- termbot started the server ${new Date().toISOString()} on port ${port} ---\n`);
  const child = spawn(p.binary ? p.exe : process.execPath, p.binary ? [] : [p.entry], {
    cwd: p.dir,
    env: { ...env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: env.TERMBOT_SERVER_DATA || p.data, NODE_ENV: 'production' },
    detached: true,
    stdio: ['ignore', fd, fd],
    windowsHide: true,
  });
  fs.closeSync(fd);
  const url = `http://127.0.0.1:${port}`;
  const run: RunFile = { pid: child.pid!, port, url, startedAt: Date.now() };
  fs.writeFileSync(p.run, JSON.stringify(run));
  child.unref();
  const t0 = Date.now();
  let exited: number | null = null;
  child.once('exit', (c) => { exited = c ?? -1; });
  while (Date.now() - t0 < waitMs) {
    if (exited !== null) throw new Error(`The server exited (code ${exited}). See ${p.log}`);
    if (await healthy(url, 1000)) return url;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`The server didn't answer within ${Math.round(waitMs / 1000)} s. See ${p.log}`);
}

export async function stop(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const p = serverPaths(env);
  const r = readRun(env);
  if (!r || !alive(r.pid)) { fs.rmSync(p.run, { force: true }); return false; }
  try { process.kill(process.platform === 'win32' ? r.pid : -r.pid, 'SIGTERM'); } catch { try { process.kill(r.pid, 'SIGTERM'); } catch { /* gone */ } }
  for (let i = 0; i < 40 && alive(r.pid); i++) await new Promise((res) => setTimeout(res, 125));
  if (alive(r.pid)) { try { process.kill(r.pid, 'SIGKILL'); } catch { /* gone */ } }
  fs.rmSync(p.run, { force: true });
  return true;
}

export function tail(file: string, lines = 200): string {
  try {
    const s = fs.readFileSync(file, 'utf8').split('\n');
    return s.slice(-lines - 1).join('\n');
  } catch { return ''; }
}
