import fs from 'node:fs';
import path from 'node:path';
import { compareVersions, parseVersion, sha256File, type Channel } from './core.js';
import { platformTarget, readInstallRecord, resolveChannel, sweepStaleWindowsApps, type ServerLifecycle } from './service.js';
import { acquireUpdateLock, clearStagedUpdate, readStagedUpdate, readUpdateState, stagingRoot } from './state.js';
import { activate, ActivationError, releaseRecord, type BinaryProbe } from './transaction.js';

export { probeBinaryVersion, type BinaryProbe, type ProbeResult } from './transaction.js';

export interface ApplyStagedOpts {
  root: string;
  currentVersion?: string;
  channel?: Channel;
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
  | { status: 'applied'; from: string; to: string; newBin: string; restarted: boolean; installedAt: string }
  | { status: 'rolled-back'; from: string; failedVersion: string; reason: string; restarted: boolean };

export async function applyStagedUpdate(opts: ApplyStagedOpts): Promise<ApplyStagedResult> {
  const { root } = opts;
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now();
  const lock = acquireUpdateLock(root, { now, staleMs: opts.staleLockMs });
  if (!lock) return { status: 'locked' };
  try {
    const install = readInstallRecord(root);
    const staged = readStagedUpdate(root);
    if (!install || install.kind !== 'binary' || !staged) return { status: 'none' };

    const from = install.version;
    const channel = resolveChannel(opts.channel, env);
    const { failedVersion } = readUpdateState(root);
    const version = parseVersion(staged.version);
    const target = platformTarget(opts.platform, opts.arch);
    if (!version || staged.channel !== channel || (channel === 'stable' && version.pre.length)
      || compareVersions(staged.version, from) <= 0
      || (opts.currentVersion && compareVersions(staged.version, opts.currentVersion) <= 0)
      || (failedVersion && compareVersions(staged.version, failedVersion) === 0)
      || (staged.fromVersion && staged.fromVersion !== from)
      || (staged.installedAt && staged.installedAt !== install.installedAt)
      || staged.asset !== target.asset) {
      clearStagedUpdate(root);
      return { status: 'skipped', reason: `staged ${staged.version} no longer applies to ${from} on ${channel}` };
    }

    const base = path.resolve(stagingRoot(root));
    const stage = path.resolve(base, staged.dir);
    const bin = path.join(stage, 'app', 'bin', `termbot${target.exe}`);
    if (!stage.startsWith(base + path.sep) || !fs.existsSync(bin) || await sha256File(bin) !== staged.binarySha256) {
      clearStagedUpdate(root);
      return { status: 'corrupt', reason: 'staged binary missing or SHA-256 mismatch' };
    }
    if (staged.hasServer !== !install.noServer || staged.hasServer !== fs.existsSync(path.join(stage, 'server'))) {
      clearStagedUpdate(root);
      return { status: 'corrupt', reason: 'staged server does not match the installation' };
    }
    try {
      const next = releaseRecord(stage, target, staged.version, channel, !staged.hasServer, now);
      const result = await activate({ root, env, target, install, stage, next, now, server: opts.server, probe: opts.probe });
      if (target.os === 'windows') sweepStaleWindowsApps(root, new Set([next.appDir!, install.appDir ?? 'app']));
      return { status: 'applied', from, to: staged.version, installedAt: next.installedAt!, ...result };
    } catch (e) {
      if (e instanceof ActivationError && !e.recovered) throw e;
      clearStagedUpdate(root);
      if (!(e instanceof ActivationError)) return { status: 'corrupt', reason: (e as Error).message };
      return { status: 'rolled-back', from, failedVersion: staged.version, reason: e.message, restarted: e.restarted };
    }
  } finally {
    lock.release();
  }
}
