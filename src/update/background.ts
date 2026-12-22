import fs from 'node:fs';
import path from 'node:path';
import { VERSION } from '../version.js';
import {
  compareVersions,
  fetchVerifiedManifest,
  parseVersion,
  sha256File,
  verifyAsset,
  type Channel,
  type Feed,
  type TrustedKey,
} from './core.js';
import { selectCandidateRelease, type UpdatePolicy } from './policy.js';
import {
  defaultDarwinPostInstall,
  extractArchive,
  feedFor,
  platformTarget,
  readInstallRecord,
  resolveExtractedRoot,
  trustedKeys,
  type DarwinPostInstallHook,
} from './service.js';
import {
  acquireUpdateLock,
  readStagedUpdate,
  readUpdateState,
  stagingRoot,
  writeStagedUpdate,
  writeUpdateState,
} from './state.js';

export const CHECK_INTERVAL_MS = 24 * 3600_000;

export interface StageBackgroundOpts {
  root: string;
  policy: UpdatePolicy;
  currentVersion?: string;
  env?: NodeJS.ProcessEnv;
  feed?: Feed;
  keys?: TrustedKey[];
  platform?: NodeJS.Platform;
  arch?: string;
  onDarwinPostInstall?: DarwinPostInstallHook;
  now?: number;
  forceCheck?: boolean;
  staleLockMs?: number;
}

export type StageBackgroundResult =
  | { status: 'disabled'; reason?: string }
  | { status: 'throttled'; channel: Channel; latest?: string }
  | { status: 'locked' }
  | { status: 'up-to-date'; channel: Channel }
  | { status: 'available'; channel: Channel; version: string }
  | { status: 'staged'; channel: Channel; version: string; reused?: boolean }
  | { status: 'failed'; channel: Channel; error: string };

function isEligibleVersion(
  version: string | undefined,
  current: string,
  channel: Channel,
  failedVersion?: string,
): version is string {
  if (!version) return false;
  const parsed = parseVersion(version);
  if (!parsed) return false;
  if (channel === 'stable' && parsed.pre.length > 0) return false;
  if (compareVersions(version, current) <= 0) return false;
  if (
    failedVersion
    && (version === failedVersion || (parseVersion(failedVersion) !== null && compareVersions(version, failedVersion) === 0))
  ) {
    return false;
  }
  return true;
}

/**
 * Non-blocking background release check, strict Ed25519 signature + SHA-256 verification,
 * and atomic staging under `<root>/staging/<version>/`.
 * Zero files are written into `<root>/staging/` until signature, product, version, size, and SHA-256 pass.
 */
export async function stageBackgroundUpdate(opts: StageBackgroundOpts): Promise<StageBackgroundResult> {
  const { root, policy } = opts;
  const channel = policy.channel;
  if (!policy.shouldCheck) return { status: 'disabled', reason: policy.disabledReason };

  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now();
  const lock = acquireUpdateLock(root, { now, staleMs: opts.staleLockMs });
  if (!lock) return { status: 'locked' };
  const workDir = path.join(root, `.bg-update-work-${process.pid}-${now}`);
  try {
    const install = readInstallRecord(root);
    const current = install?.kind === 'binary' ? install.version : opts.currentVersion ?? VERSION;
    const state = readUpdateState(root);
    const target = platformTarget(opts.platform, opts.arch);
    const staged = policy.shouldStage && install?.kind === 'binary' ? readStagedUpdate(root) : null;
    const existingStaged = staged && staged.channel === channel && staged.asset === target.asset
      && (!staged.fromVersion || staged.fromVersion === current)
      && (!staged.installedAt || staged.installedAt === install?.installedAt) ? staged : null;

    const lastChecked = state.lastCheckByChannel?.[channel] ?? 0;
    if (!opts.forceCheck && lastChecked > 0 && now - lastChecked < CHECK_INTERVAL_MS) {
      if (existingStaged && isEligibleVersion(existingStaged.version, current, channel, state.failedVersion)) {
        return { status: 'staged', channel, version: existingStaged.version, reused: true };
      }
      const cachedLatest = state.latestByChannel?.[channel];
      const latest = isEligibleVersion(cachedLatest, current, channel, state.failedVersion) ? cachedLatest : undefined;
      return latest ? { status: 'throttled', channel, latest } : { status: 'throttled', channel };
    }

    const feed = opts.feed ?? feedFor(env, current);
    const keys = opts.keys ?? trustedKeys(env);
    const releases = await feed.list();
    const candidate = selectCandidateRelease(releases, {
      channel,
      current,
      failedVersion: state.failedVersion,
    });

    const nextLatestByChannel = { ...(state.latestByChannel ?? {}) };
    if (candidate) nextLatestByChannel[channel] = candidate.version;
    else delete nextLatestByChannel[channel];
    const nextState = {
      ...state,
      lastCheckByChannel: { ...(state.lastCheckByChannel ?? {}), [channel]: now },
      latestByChannel: nextLatestByChannel,
    };
    writeUpdateState(root, nextState);

    if (!candidate) return { status: 'up-to-date', channel };
    if (!policy.shouldStage || install?.kind !== 'binary') return { status: 'available', channel, version: candidate.version };

    const safeVer = candidate.version.replace(/[^0-9A-Za-z._-]/g, '_');
    if (existingStaged && existingStaged.version === candidate.version && existingStaged.hasServer === !install.noServer) {
      const binPath = path.join(stagingRoot(root), existingStaged.dir, 'app', 'bin', `termbot${target.exe}`);
      if (fs.existsSync(binPath)) {
        const hash = await sha256File(binPath);
        if (hash === existingStaged.binarySha256) {
          return { status: 'staged', channel, version: candidate.version, reused: true };
        }
      }
    }

    // Download & verify strictly inside temp workDir BEFORE touching staging/.
    const verified = await fetchVerifiedManifest(feed, candidate, path.join(workDir, 'meta'), keys, 'termbot');
    const archiveFile = path.join(workDir, 'meta', target.asset);
    await feed.download(candidate, target.asset, archiveFile, { maxBytes: 512 << 20 });
    await verifyAsset(verified.manifest, target.asset, archiveFile);

    const extractDir = path.join(workDir, 'extract');
    await extractArchive(archiveFile, extractDir);
    const top = resolveExtractedRoot(extractDir, target.exe);

    const stagedDirRoot = stagingRoot(root);
    const finalStageDir = path.join(stagedDirRoot, safeVer);
    const tmpStageDir = path.join(workDir, 'prepared');
    fs.mkdirSync(tmpStageDir, { recursive: true });

    const srcServer = path.join(top, 'server');
    const hasServer = !install.noServer;
    if (!hasServer) fs.rmSync(srcServer, { recursive: true, force: true });
    if (hasServer && !fs.existsSync(path.join(srcServer, 'package.json'))) throw new Error('Missing staged server package.');
    if (hasServer) fs.renameSync(srcServer, path.join(tmpStageDir, 'server'));
    fs.renameSync(top, path.join(tmpStageDir, 'app'));

    const stagedBin = path.join(tmpStageDir, 'app', 'bin', `termbot${target.exe}`);
    if (!fs.existsSync(stagedBin)) {
      throw new Error(`Staged archive is missing bin/termbot${target.exe}.`);
    }
    const stagedMaestro = path.join(tmpStageDir, 'server', `maestro${target.exe}`);
    if (target.os !== 'windows') {
      fs.chmodSync(stagedBin, 0o755);
      if (hasServer && fs.existsSync(stagedMaestro)) fs.chmodSync(stagedMaestro, 0o755);
    }
    if (target.os === 'darwin') {
      const darwinHook = opts.onDarwinPostInstall ?? defaultDarwinPostInstall;
      await darwinHook({
        appDir: path.join(tmpStageDir, 'app'),
        serverDir: hasServer ? path.join(tmpStageDir, 'server') : null,
        termbotBin: stagedBin,
        maestroBin: hasServer && fs.existsSync(stagedMaestro) ? stagedMaestro : null,
      });
    }

    const manifestSha256 = await sha256File(path.join(workDir, 'meta', 'manifest.json'));
    const binarySha256 = await sha256File(stagedBin);

    fs.mkdirSync(stagedDirRoot, { recursive: true, mode: 0o700 });
    fs.rmSync(finalStageDir, { recursive: true, force: true });
    fs.renameSync(tmpStageDir, finalStageDir);

    // Clean stale sibling staging folders.
    for (const e of fs.readdirSync(stagedDirRoot, { withFileTypes: true })) {
      if (e.isDirectory() && e.name !== safeVer) {
        fs.rmSync(path.join(stagedDirRoot, e.name), { recursive: true, force: true });
      }
    }

    writeStagedUpdate(root, {
      schema: 1,
      fromVersion: current,
      installedAt: install.installedAt,
      version: candidate.version,
      tag: candidate.tag,
      channel,
      dir: safeVer,
      asset: target.asset,
      hasServer,
      manifestSha256,
      binarySha256,
      stagedAt: now,
    });

    return { status: 'staged', channel, version: candidate.version };
  } catch (e) {
    return { status: 'failed', channel, error: (e as Error).message };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); }
    finally { lock.release(); }
  }
}
