import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { serverPackage, start, status, stop } from '../server.js';
import { UpdateError, type Channel } from './core.js';
import type { InstallRecord } from './install.js';
import type { PlatformTarget } from './service.js';
import { readUpdateState, writeUpdateState } from './state.js';

export interface ServerLifecycle {
  status(env: NodeJS.ProcessEnv): Promise<{
    running: boolean; healthy?: boolean; compatible?: boolean; port?: number; url?: string; dataDir?: string;
  }>;
  stop(env: NodeJS.ProcessEnv): Promise<boolean>;
  start(env: NodeJS.ProcessEnv): Promise<string>;
}

export type ProbeResult = { ok: boolean; actual?: string; reason?: string };
export type BinaryProbe = (binPath: string, expectedVersion: string, timeoutMs?: number) => Promise<ProbeResult>;

export function probeBinaryVersion(binPath: string, expectedVersion: string, timeoutMs = 5000): Promise<ProbeResult> {
  return new Promise((resolve) => {
    execFile(binPath, ['--version'], {
      timeout: timeoutMs, windowsHide: true,
      env: { ...process.env, TERMBOT_NO_UPDATE_CHECK: '1', TERMBOT_AUTO_UPDATE: 'off' },
    }, (err, stdout, stderr) => {
      if (err) return resolve({ ok: false, reason: `probe failed: ${stderr?.trim() || err.message}` });
      const actual = stdout.trim();
      resolve(actual === expectedVersion ? { ok: true, actual }
        : { ok: false, actual, reason: `version mismatch (got "${actual}", expected "${expectedVersion}")` });
    });
  });
}

interface Activation {
  root: string;
  env: NodeJS.ProcessEnv;
  target: PlatformTarget;
  install: InstallRecord;
  stage: string;
  next: InstallRecord;
  rollback?: boolean;
  now: number;
  server?: ServerLifecycle;
  probe?: BinaryProbe;
  say?: (message: string) => void;
}

export function releaseRecord(
  stage: string, target: PlatformTarget, version: string, channel: Channel, noServer: boolean, now: number,
): InstallRecord {
  const serverVersion = noServer ? '' : serverPackage(path.join(stage, 'server'))?.version;
  return {
    kind: 'binary', version, channel, noServer, installedAt: new Date(now).toISOString(),
    os: target.os, arch: target.arch,
    server: { version: typeof serverVersion === 'string' ? serverVersion : '', ref: noServer ? '' : `release ${target.asset}` },
  };
}

export class ActivationError extends UpdateError {
  constructor(message: string, readonly restarted: boolean, readonly recovered: boolean) {
    super(message, 'io');
  }
}

const TRANSIENT_RENAME = new Set(['EBUSY', 'EPERM', 'EACCES']);

/** Windows can keep a directory locked briefly after the process exits. Retry only those errors. */
export async function renameWithRetry(from: string, to: string, attempts = 6): Promise<void> {
  let last: NodeJS.ErrnoException | undefined;
  for (let i = 0; i < attempts; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      last = error as NodeJS.ErrnoException;
      if (!TRANSIENT_RENAME.has(last.code ?? '')) throw error;
      if (i === attempts - 1) break;
      await new Promise((resolve) => setTimeout(resolve, 40 * 2 ** i));
    }
  }
  throw new Error(`Could not move ${from} to ${to}: ${last?.message ?? 'rename failed'}`);
}

function launcher(root: string, app: string, windows: boolean): string {
  if (windows) return `@echo off\r\nset "TERMBOT_ROOT=${root}"\r\n"${root}\\${app}\\bin\\termbot.exe" %*\r\n`;
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return `#!/bin/sh\nexport TERMBOT_ROOT=${quote(root)}\nexec ${quote(path.join(root, app, 'bin', 'termbot'))} "$@"\n`;
}

async function restart(server: ServerLifecycle, env: NodeJS.ProcessEnv) {
  await server.start(env);
  const check = await server.status(env);
  if (!check.running || !check.healthy) throw new Error('The bundled server did not pass its health check.');
  if (!check.compatible) throw new Error('The bundled server is incompatible with this client.');
  if (check.port && env.TERMBOT_SERVER_PORT && String(check.port) !== env.TERMBOT_SERVER_PORT) {
    throw new Error('The bundled server did not resume on its original port.');
  }
}

/** Caller holds update.lock. Reverse only completed moves, including the old rollback target. */
export async function activate(o: Activation): Promise<{ newBin: string; restarted: boolean }> {
  const { root, stage, target, install, next, rollback, now } = o;
  const windows = target.os === 'windows';
  const server = o.server ?? { start, status, stop };
  const env: NodeJS.ProcessEnv = { ...o.env, TERMBOT_ROOT: root };
  const previous = path.join(root, 'previous');
  const work = fs.mkdtempSync(path.join(root, '.activate-'));
  const backup = path.join(work, 'backup');
  const moves: [string, string][] = [];
  async function move(from: string, to: string) {
    await renameWithRetry(from, to);
    moves.push([from, to]);
  }
  const shim = path.join(root, 'bin', windows ? 'termbot.cmd' : 'termbot');
  const stagedServer = path.join(stage, 'server');
  const liveServer = path.join(root, 'server');
  const state = readUpdateState(root);
  let stopped = false;
  let attemptedStart = false;
  let keepWork = false;
  try {
    let app = 'app';
    if (windows) {
      if (rollback) app = next.appDir ?? 'app';
      else {
        app = `app-${next.version.replace(/[^0-9A-Za-z._-]/g, '_')}`;
        if (fs.existsSync(path.join(root, app))) app += `-${now}`;
        next.appDir = app;
      }
      if (!/^app(?:-[\w.-]+)?$/.test(app)) throw new Error(`Invalid app directory ${app}`);
    }
    const stagedApp = windows && rollback ? path.join(root, app) : path.join(stage, 'app');
    const bin = path.join('bin', `termbot${target.exe}`);
    const probe = await (o.probe ?? probeBinaryVersion)(path.join(stagedApp, bin), next.version, 5000);
    if (!probe.ok) throw new Error(probe.reason ?? 'Staged version probe failed.');
    if (!next.noServer && (!next.server?.version || serverPackage(stagedServer)?.version !== next.server.version)) {
      throw new Error('Missing or invalid staged Maestro server package.');
    }
    fs.mkdirSync(backup);
    fs.mkdirSync(path.dirname(shim), { recursive: true });
    fs.writeFileSync(path.join(work, 'launcher'), launcher(root, app, windows), { mode: 0o755 });
    if (!rollback) fs.writeFileSync(path.join(stage, 'install.json'), JSON.stringify(next, null, 2) + '\n');

    const before = install.noServer ? null : await server.status(env);
    if (before?.running) {
      const port = before.port ?? (before.url ? Number(new URL(before.url).port) : undefined);
      if (port) env.TERMBOT_SERVER_PORT = String(port);
      if (before.dataDir) env.TERMBOT_SERVER_DATA = before.dataDir;
      o.say?.('› Stopping bundled Maestro server');
      stopped = await server.stop(env);
      if (!stopped) throw new Error('Could not confirm the bundled server stopped.');
    }
    // The running Windows exe stays in its versioned directory. Switch its launcher instead.
    if (!windows) await move(path.join(root, 'app'), path.join(backup, 'app'));
    if (fs.existsSync(liveServer)) await move(liveServer, path.join(backup, 'server'));
    await move(path.join(root, 'install.json'), path.join(backup, 'install.json'));
    if (fs.existsSync(shim)) await move(shim, path.join(work, 'old-launcher'));
    if (!windows || !rollback) await move(stagedApp, path.join(root, app));
    if (!next.noServer) await move(stagedServer, liveServer);
    await move(path.join(stage, 'install.json'), path.join(root, 'install.json'));
    await move(path.join(work, 'launcher'), shim);
    if (stopped && !next.noServer) {
      o.say?.('› Restarting bundled Maestro server');
      attemptedStart = true;
      await restart(server, env);
    }
    if (fs.existsSync(previous)) await move(previous, path.join(work, 'old-previous'));
    await move(backup, previous);
    if (fs.existsSync(path.join(root, 'staging'))) await move(path.join(root, 'staging'), path.join(work, 'staging'));
    const from = install.version;
    writeUpdateState(root, rollback ? {
      version: 1, failedVersion: from, lastRollback: { from: next.version, failedVersion: from, reason: 'manual rollback', at: now },
    } : {
      version: 1, lastApplied: { from, to: next.version, at: now },
      ...(state.failedVersion && state.failedVersion !== next.version ? { failedVersion: state.failedVersion } : {}),
    });
    return { newBin: path.join(root, app, bin), restarted: attemptedStart };
  } catch (error) {
    let reason = (error as Error).message;
    let restarted = false;
    try {
      if (attemptedStart) await server.stop(env);
      for (const [from, to] of moves.reverse()) await renameWithRetry(to, from);
      if (stopped) {
        await restart(server, env);
        restarted = true;
      }
    } catch (recovery) {
      keepWork = true;
      reason += ` Recovery failed: ${(recovery as Error).message}. Check ${work} and 'termbot server logs'.`;
    }
    if (!rollback) {
      try {
        writeUpdateState(root, {
          ...state, failedVersion: next.version,
          lastRollback: { from: install.version, failedVersion: next.version, reason, at: now },
        });
      } catch (stateError) {
        reason += ` Could not record update failure: ${(stateError as Error).message}.`;
      }
    }
    throw new ActivationError(reason, restarted, !keepWork);
  } finally {
    if (!keepWork) {
      try { fs.rmSync(work, { recursive: true, force: true }); }
      catch { o.say?.(`Could not remove temporary update files in ${work}.`); }
    }
  }
}
