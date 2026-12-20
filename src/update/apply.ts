import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { start as defaultStartServer, status as defaultServerStatus, stop as defaultStopServer } from '../server.js';
import { VERSION } from '../version.js';
import { compareVersions, sha256File } from './core.js';
import {
  readInstallRecord,
  readServerVersion,
  replaceDirAtomic,
  sweepStaleWindowsApps,
  writeShim,
  platformTarget,
  type InstallRecord,
  type ServerLifecycle,
} from './service.js';
import {
  acquireUpdateLock,
  clearStagedUpdate,
  readStagedUpdate,
  readUpdateState,
  stagingRoot,
  writeUpdateState,
} from './state.js';

export type ProbeResult = { ok: boolean; actual?: string; reason?: string };
export type BinaryProbe = (binPath: string, expectedVersion: string, timeoutMs?: number) => Promise<ProbeResult>;

export interface ApplyStagedOpts {
  root: string;
  currentVersion?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  server?: ServerLifecycle;
  probe?: BinaryProbe;
  now?: number;
  staleLockMs?: number;
}

export type ApplyStagedResult =
  | { status: 'none' }
  | { status: 'locked' }
  | { status: 'skipped'; reason: string }
  | { status: 'corrupt'; reason: string }
  | { status: 'applied'; from: string; to: string; newBin: string; restarted: boolean }
  | { status: 'rolled-back'; from: string; failedVersion: string; reason: string; restarted: boolean };

const DEFAULT_SERVER: ServerLifecycle = {
  status: defaultServerStatus,
  stop: defaultStopServer,
  start: defaultStartServer,
};

function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function resolveAppRel(rec: InstallRecord | null): string {
  if (!rec?.appDir || rec.appDir.includes('..') || path.isAbsolute(rec.appDir)) return 'app';
  return rec.appDir;
}

export function probeBinaryVersion(
  binPath: string,
  expectedVersion: string,
  timeoutMs = 5000,
): Promise<ProbeResult> {
  return new Promise((resolve) => {
    execFile(
      binPath,
      ['--version'],
      {
        timeout: timeoutMs,
        windowsHide: true,
        env: { ...process.env, TERMBOT_NO_UPDATE_CHECK: '1', TERMBOT_AUTO_UPDATE: 'off' },
      },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, reason: `probe failed: ${stderr?.trim() || err.message}` });
          return;
        }
        const actual = String(stdout ?? '').trim();
        if (compareVersions(actual, expectedVersion) !== 0) {
          resolve({ ok: false, actual, reason: `version mismatch (got "${actual}", expected "${expectedVersion}")` });
          return;
        }
        resolve({ ok: true, actual });
      },
    );
  });
}

function restoreFromPrevious(root: string, target: ReturnType<typeof platformTarget>, hadServer: boolean, prevAppRel: string): void {
  const prevDir = path.join(root, 'previous');
  const curServer = path.join(root, 'server');
  const curInstallFile = path.join(root, 'install.json');
  const prevServer = path.join(prevDir, 'server');
  const prevInstallFile = path.join(prevDir, 'install.json');

  if (target.os === 'windows') {
    if (hadServer && fs.existsSync(prevServer)) {
      fs.rmSync(curServer, { recursive: true, force: true });
      fs.renameSync(prevServer, curServer);
    }
    if (fs.existsSync(prevInstallFile)) {
      fs.copyFileSync(prevInstallFile, curInstallFile);
    }
    writeShim(root, target, prevAppRel);
    fs.rmSync(prevDir, { recursive: true, force: true });
    return;
  }

  const prevApp = path.join(prevDir, 'app');
  const curApp = path.join(root, 'app');
  if (fs.existsSync(prevApp)) {
    replaceDirAtomic(prevApp, curApp);
  }
  if (hadServer && fs.existsSync(prevServer)) {
    replaceDirAtomic(prevServer, curServer);
  }
  if (fs.existsSync(prevInstallFile)) {
    fs.copyFileSync(prevInstallFile, curInstallFile);
  }
  writeShim(root, target);
  fs.rmSync(prevDir, { recursive: true, force: true });
}

/**
 * Apply a verified staged update on launch, run post-swap `--version` probe, and roll back
 * automatically to `<root>/previous` (recording `failedVersion`) on any failure.
 * Never touches `<root>/data/`.
 */
export async function applyStagedUpdate(opts: ApplyStagedOpts): Promise<ApplyStagedResult> {
  const { root } = opts;
  const env = opts.env ?? process.env;
  const effectiveEnv: NodeJS.ProcessEnv = { ...env, TERMBOT_ROOT: root };
  const target = platformTarget(opts.platform, opts.arch);
  const now = opts.now ?? Date.now();
  const server = opts.server ?? DEFAULT_SERVER;
  const probe = opts.probe ?? probeBinaryVersion;

  const install = readInstallRecord(root);
  if (!install || install.kind !== 'binary') return { status: 'none' };

  if (target.os === 'windows') {
    const keep = new Set<string>([resolveAppRel(install)]);
    const prevRec = readInstallRecord(path.join(root, 'previous'));
    if (prevRec) keep.add(resolveAppRel(prevRec));
    sweepStaleWindowsApps(root, keep);
  }

  const staged = readStagedUpdate(root);
  if (!staged) return { status: 'none' };

  const current = opts.currentVersion ?? install.version ?? VERSION;
  const state = readUpdateState(root);

  if (compareVersions(staged.version, current) <= 0) {
    clearStagedUpdate(root);
    return { status: 'skipped', reason: `staged ${staged.version} is not newer than ${current}` };
  }
  if (state.failedVersion && compareVersions(staged.version, state.failedVersion) === 0) {
    clearStagedUpdate(root);
    return { status: 'skipped', reason: `skipping previously failed version ${staged.version}` };
  }

  const lock = acquireUpdateLock(root, { now, staleMs: opts.staleLockMs });
  if (!lock) return { status: 'locked' };

  const stageBase = path.resolve(stagingRoot(root));
  const stageVerDir = path.resolve(stageBase, staged.dir);
  const prevStage = path.join(root, `.previous-apply-${process.pid}-${now}`);

  try {
    if (!stageVerDir.startsWith(stageBase + path.sep)) {
      clearStagedUpdate(root);
      return { status: 'corrupt', reason: 'staged directory escapes staging root' };
    }
    const stagedApp = path.join(stageVerDir, 'app');
    const stagedServer = path.join(stageVerDir, 'server');
    const stagedBin = path.join(stagedApp, 'bin', `termbot${target.exe}`);
    if (!fs.existsSync(stagedBin)) {
      clearStagedUpdate(root);
      return { status: 'corrupt', reason: `staged binary missing (${stagedBin})` };
    }
    const actualHash = await sha256File(stagedBin);
    if (actualHash !== staged.binarySha256) {
      clearStagedUpdate(root);
      return { status: 'corrupt', reason: 'staged binary SHA-256 mismatch' };
    }

    const wasRunning = (await server.status(effectiveEnv)).running;
    if (wasRunning) await server.stop(effectiveEnv);

    const curApp = path.join(root, 'app');
    const curServer = path.join(root, 'server');
    const curInstallFile = path.join(root, 'install.json');
    const shouldUpdateServer = staged.hasServer && fs.existsSync(stagedServer);
    const prevAppRel = resolveAppRel(install);
    const safeVer = staged.version.replace(/[^0-9A-Za-z._-]/g, '_');

    let newAppDir = curApp;
    let newAppRel = 'app';
    let previousCommitted = false;

    fs.mkdirSync(prevStage, { recursive: true });
    try {
      if (target.os === 'windows') {
        newAppRel = `app-${safeVer}`;
        if (newAppRel === prevAppRel || fs.existsSync(path.join(root, newAppRel))) {
          newAppRel = `app-${safeVer}-${now}`;
        }
        newAppDir = path.join(root, newAppRel);
        fs.renameSync(stagedApp, newAppDir);
        if (shouldUpdateServer && fs.existsSync(curServer)) {
          fs.renameSync(curServer, path.join(prevStage, 'server'));
        }
        if (shouldUpdateServer) fs.renameSync(stagedServer, curServer);
        writeJsonAtomic(path.join(prevStage, 'install.json'), { ...install, appDir: prevAppRel });
      } else {
        if (fs.existsSync(curApp)) fs.renameSync(curApp, path.join(prevStage, 'app'));
        if (shouldUpdateServer && fs.existsSync(curServer)) {
          fs.renameSync(curServer, path.join(prevStage, 'server'));
        }
        if (fs.existsSync(curInstallFile)) fs.copyFileSync(curInstallFile, path.join(prevStage, 'install.json'));
        fs.renameSync(stagedApp, curApp);
        if (shouldUpdateServer) fs.renameSync(stagedServer, curServer);
      }
      replaceDirAtomic(prevStage, path.join(root, 'previous'));
      previousCommitted = true;
      writeShim(root, target, newAppRel);
      const serverVer = fs.existsSync(curServer) ? readServerVersion(curServer) : '';
      writeJsonAtomic(curInstallFile, {
        version: staged.version,
        kind: 'binary',
        channel: staged.channel,
        installedAt: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        os: target.os,
        arch: target.arch,
        ...(target.os === 'windows' ? { appDir: newAppRel } : {}),
        server: shouldUpdateServer
          ? { version: serverVer, ref: `release ${staged.asset}` }
          : (install.server ?? { version: serverVer, ref: '' }),
      } satisfies InstallRecord);
    } catch (e) {
      const reason = `swap failed: ${(e as Error).message}`;
      try {
        if (previousCommitted) {
          restoreFromPrevious(root, target, shouldUpdateServer, prevAppRel);
        } else {
          if (fs.existsSync(path.join(prevStage, 'app'))) replaceDirAtomic(path.join(prevStage, 'app'), curApp);
          if (shouldUpdateServer && fs.existsSync(path.join(prevStage, 'server'))) {
            replaceDirAtomic(path.join(prevStage, 'server'), curServer);
          }
          if (fs.existsSync(path.join(prevStage, 'install.json'))) {
            fs.copyFileSync(path.join(prevStage, 'install.json'), curInstallFile);
          }
        }
      } catch { /* best effort */ }
      if (target.os === 'windows' && newAppDir !== curApp) {
        try { fs.rmSync(newAppDir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
      clearStagedUpdate(root);
      writeUpdateState(root, {
        ...state,
        failedVersion: staged.version,
        lastRollback: { from: current, failedVersion: staged.version, reason, at: now },
      });
      let restarted = false;
      if (wasRunning) {
        try { await server.start(effectiveEnv); restarted = true; } catch { /* caller warned */ }
      }
      return { status: 'rolled-back', from: current, failedVersion: staged.version, reason, restarted };
    }

    const newBin = path.join(newAppDir, 'bin', `termbot${target.exe}`);
    const probeRes = await probe(newBin, staged.version, 5000);
    if (!probeRes.ok) {
      const reason = probeRes.reason ?? 'post-swap health probe failed';
      restoreFromPrevious(root, target, shouldUpdateServer, prevAppRel);
      if (target.os === 'windows' && newAppDir !== curApp) {
        try { fs.rmSync(newAppDir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
      clearStagedUpdate(root);
      writeUpdateState(root, {
        ...state,
        failedVersion: staged.version,
        lastRollback: { from: current, failedVersion: staged.version, reason, at: now },
      });
      let restarted = false;
      if (wasRunning) {
        try { await server.start(effectiveEnv); restarted = true; } catch { /* caller warned */ }
      }
      return { status: 'rolled-back', from: current, failedVersion: staged.version, reason, restarted };
    }

    clearStagedUpdate(root);
    writeUpdateState(root, {
      ...state,
      failedVersion: undefined,
      lastApplied: { from: current, to: staged.version, at: now },
    });
    let restarted = false;
    if (wasRunning) {
      try { await server.start(effectiveEnv); restarted = true; } catch { /* best effort */ }
    }
    return { status: 'applied', from: current, to: staged.version, newBin, restarted };
  } finally {
    fs.rmSync(prevStage, { recursive: true, force: true });
    lock.release();
  }
}
