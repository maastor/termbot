/**
 * Signed self-updates for termBot (`termbot update`).
 *
 * Uses the shared Ed25519 manifest verifier and feeds in `./core.ts` (kept identical to Maestro's
 * `server/update/core.ts`). Verifies the Ed25519 signature, product, version, archive size, and
 * SHA-256 BEFORE unpacking anything, swaps `~/.termbot/app` and `~/.termbot/server` atomically
 * (keeping `~/.termbot/previous` for `--rollback` and never touching `~/.termbot/data`), runs
 * macOS quarantine-strip + ad-hoc `codesign` on Darwin, and stops/restarts the bundled server if
 * it was running.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { rootDir, start as defaultStartServer, status as defaultServerStatus, stop as defaultStopServer } from '../server.js';
import { VERSION } from '../version.js';
import {
  checkForUpdate,
  compareVersions,
  fetchVerifiedManifest,
  GitHubFeed,
  isChannel,
  keyIdOf,
  pickRelease,
  StaticFeed,
  tokenFromEnv,
  UpdateError,
  verifyAsset,
  verifyManifest,
  type Channel,
  type Feed,
  type Manifest,
  type TrustedKey,
} from './core.js';
import { RELEASE_KEYS } from './keys.js';

export const PRODUCT = 'termbot';
export const DEFAULT_REPO = 'maastor/termbot';

export type TargetOs = 'linux' | 'darwin' | 'windows';
export type TargetArch = 'x64' | 'arm64';

export interface PlatformTarget {
  os: TargetOs;
  arch: TargetArch;
  asset: string;
  exe: string;
}

export interface InstallRecord {
  version: string;
  kind: string;
  installedAt?: string;
  channel?: Channel;
  os?: string;
  arch?: string;
  server?: { version?: string; ref?: string };
}

export interface ServerLifecycle {
  status(env: NodeJS.ProcessEnv): Promise<{ running: boolean }>;
  stop(env: NodeJS.ProcessEnv): Promise<boolean>;
  start(env: NodeJS.ProcessEnv): Promise<string>;
}

export interface DarwinPostInstallPaths {
  appDir: string;
  serverDir: string | null;
  termbotBin: string;
  maestroBin: string | null;
}

export type DarwinPostInstallHook = (paths: DarwinPostInstallPaths) => Promise<void> | void;

export interface RunUpdateOpts {
  env?: NodeJS.ProcessEnv;
  root?: string;
  channel?: Channel;
  version?: string;
  checkOnly?: boolean;
  force?: boolean;
  rollback?: boolean;
  from?: string;
  feed?: Feed;
  keys?: TrustedKey[];
  platform?: NodeJS.Platform;
  arch?: string;
  server?: ServerLifecycle;
  onDarwinPostInstall?: DarwinPostInstallHook;
  say?: (line: string) => void;
}

export interface RunUpdateResult {
  changed: boolean;
  available: boolean;
  from: string;
  to: string | null;
  channel: Channel;
  restarted: boolean;
  rollback?: boolean;
  message: string;
}

export function platformTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): PlatformTarget {
  let osName: TargetOs;
  if (platform === 'darwin') osName = 'darwin';
  else if (platform === 'linux') osName = 'linux';
  else if (platform === 'win32') osName = 'windows';
  else throw new UpdateError(`Unsupported operating system: ${platform}.`, 'unsupported');

  let archName: TargetArch;
  if (arch === 'arm64') archName = 'arm64';
  else if (arch === 'x64') archName = 'x64';
  else throw new UpdateError(`Unsupported CPU architecture: ${arch}.`, 'unsupported');

  const ext = osName === 'windows' ? 'zip' : 'tar.gz';
  const exe = osName === 'windows' ? '.exe' : '';
  return { os: osName, arch: archName, asset: `termbot-${osName}-${archName}.${ext}`, exe };
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function readInstallRecord(dir: string): InstallRecord | null {
  const raw = readJson(path.join(dir, 'install.json'));
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.kind !== 'string') return null;
  return {
    version: typeof r.version === 'string' ? r.version : '0.0.0',
    kind: r.kind,
    installedAt: typeof r.installedAt === 'string' ? r.installedAt : undefined,
    channel: isChannel(r.channel) ? r.channel : undefined,
    os: typeof r.os === 'string' ? r.os : undefined,
    arch: typeof r.arch === 'string' ? r.arch : undefined,
    server: r.server && typeof r.server === 'object' ? (r.server as { version?: string; ref?: string }) : undefined,
  };
}

function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

export function trustedKeys(env: NodeJS.ProcessEnv = process.env): TrustedKey[] {
  const extra = (env.TERMBOT_UPDATE_TRUSTED_KEYS ?? '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)
    .map((publicKey) => ({ id: keyIdOf(publicKey), publicKey, comment: 'TERMBOT_UPDATE_TRUSTED_KEYS' }));
  return [...RELEASE_KEYS, ...extra];
}

export function feedFor(env: NodeJS.ProcessEnv = process.env, version: string = VERSION): Feed {
  const url = env.TERMBOT_UPDATE_URL?.trim();
  if (url) return new StaticFeed(url);
  return new GitHubFeed({
    repo: env.TERMBOT_UPDATE_REPO?.trim() || DEFAULT_REPO,
    apiBase: env.TERMBOT_UPDATE_GITHUB_API?.trim() || undefined,
    token: tokenFromEnv(env, ['TERMBOT_UPDATE_TOKEN', 'TERMBOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']),
    useGh: env.TERMBOT_UPDATE_USE_GH === '0' ? false : 'auto',
    userAgent: `termbot/${version}`,
  });
}

// ---------- safe archive extraction ----------
const TAR_BLOCK = 512;

function safeMemberPath(name: string): string {
  const n = name.replace(/^\.\//, '');
  if (!n || n.includes('\0') || n.includes('\\') || /^[a-zA-Z]:/.test(n) || n.startsWith('/')) {
    throw new UpdateError(`Unsafe path in release archive: ${JSON.stringify(name)}`, 'io');
  }
  const parts = n.split('/').filter(Boolean);
  if (parts.some((p) => p === '..' || p === '.')) {
    throw new UpdateError(`Unsafe path in release archive: ${JSON.stringify(name)}`, 'io');
  }
  return parts.join('/');
}

async function extractTarStream(
  input: Readable,
  dest: string,
  limits: { maxBytes: number; maxEntries: number },
): Promise<void> {
  fs.mkdirSync(dest, { recursive: true });
  const resolvedDest = path.resolve(dest);
  let buf: Buffer = Buffer.alloc(0);
  let bytes = 0;
  let entries = 0;
  let cur: { fd: number; left: number; pad: number } | null = null;
  let skip = 0;
  let paxPath: string | null = null;
  let paxBuf: { left: number; pad: number; data: Buffer[] } | null = null;
  let ended = false;

  const openFile = (name: string, mode: number): number => {
    const rel = safeMemberPath(name);
    const full = path.join(resolvedDest, rel);
    if (!full.startsWith(resolvedDest + path.sep)) {
      throw new UpdateError(`Unsafe path in release archive: ${name}`, 'io');
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const fileMode = (mode & 0o111) !== 0 ? 0o755 : 0o644;
    return fs.openSync(full, 'wx', fileMode);
  };

  try {
    for await (const chunk of input) {
      buf = buf.length ? Buffer.concat([buf, chunk as Buffer]) : (chunk as Buffer);
      for (;;) {
        if (ended) {
          buf = Buffer.alloc(0);
          break;
        }
        if (skip) {
          const n = Math.min(skip, buf.length);
          buf = buf.subarray(n);
          skip -= n;
          if (skip) break;
          continue;
        }
        if (cur) {
          const n = Math.min(cur.left, buf.length);
          if (n) {
            fs.writeSync(cur.fd, buf.subarray(0, n));
            cur.left -= n;
            buf = buf.subarray(n);
          }
          if (cur.left) break;
          fs.closeSync(cur.fd);
          skip = cur.pad;
          cur = null;
          continue;
        }
        if (paxBuf) {
          const n = Math.min(paxBuf.left, buf.length);
          paxBuf.data.push(buf.subarray(0, n));
          paxBuf.left -= n;
          buf = buf.subarray(n);
          if (paxBuf.left) break;
          const text = Buffer.concat(paxBuf.data).toString('utf8');
          const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(text);
          paxPath = m ? m[1] : null;
          skip = paxBuf.pad;
          paxBuf = null;
          continue;
        }
        if (buf.length < TAR_BLOCK) break;
        const h = buf.subarray(0, TAR_BLOCK);
        buf = buf.subarray(TAR_BLOCK);
        if (h.every((b) => b === 0)) {
          ended = true;
          continue;
        }
        let sum = 0;
        for (let i = 0; i < TAR_BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
        const expected = parseInt(h.subarray(148, 156).toString('ascii').replace(/\0.*$/, '').trim(), 8);
        if (sum !== expected) throw new UpdateError('Corrupt release archive (bad tar header checksum).', 'io');
        if (++entries > limits.maxEntries) {
          throw new UpdateError(`Release archive has too many entries (> ${limits.maxEntries}).`, 'io');
        }
        const type = String.fromCharCode(h[156] || 48);
        const mode = parseInt(h.subarray(100, 108).toString('ascii').replace(/\0.*$/, '').trim() || '644', 8);
        const size = parseInt(h.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim() || '0', 8);
        const prefix = h.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
        const base = h.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
        const name = paxPath ?? (prefix ? `${prefix}/${base}` : base);
        const pad = (TAR_BLOCK - (size % TAR_BLOCK)) % TAR_BLOCK;
        if (type === 'x') {
          if (size > 64 * 1024) throw new UpdateError('Release archive pax header is too large.', 'io');
          paxBuf = { left: size, pad, data: [] };
          continue;
        }
        paxPath = null;
        if (type === 'g') {
          skip = size + pad;
          continue;
        }
        if (type === '5') {
          const rel = safeMemberPath(name);
          fs.mkdirSync(path.join(resolvedDest, rel), { recursive: true });
          continue;
        }
        if (type !== '0') {
          throw new UpdateError(`Release archive entry type "${type}" (${name}) is not allowed.`, 'io');
        }
        bytes += size;
        if (bytes > limits.maxBytes) {
          throw new UpdateError(`Release archive exceeds maximum unpacked size (${limits.maxBytes} bytes).`, 'io');
        }
        cur = { fd: openFile(name, mode), left: size, pad };
        if (!size) {
          fs.closeSync(cur.fd);
          skip = pad;
          cur = null;
        }
      }
    }
  } finally {
    if (cur) fs.closeSync(cur.fd);
  }
  if (cur || paxBuf || (!ended && entries === 0)) {
    throw new UpdateError('Release archive is truncated or empty.', 'io');
  }
}

async function extractArchive(archiveFile: string, dest: string): Promise<void> {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  if (archiveFile.endsWith('.zip')) {
    try {
      execFileSync('tar', ['-xf', archiveFile, '-C', dest], { stdio: 'pipe', windowsHide: true });
    } catch {
      try {
        execFileSync('unzip', ['-q', archiveFile, '-d', dest], { stdio: 'pipe', windowsHide: true });
      } catch (e) {
        throw new UpdateError(`Could not unpack ${path.basename(archiveFile)}: ${(e as Error).message}`, 'io');
      }
    }
    return;
  }
  await extractTarStream(
    fs.createReadStream(archiveFile).pipe(zlib.createGunzip()),
    dest,
    { maxBytes: 1024 ** 3, maxEntries: 100_000 },
  );
}

// ---------- macOS post-install hook & shim ----------
export function defaultDarwinPostInstall(p: DarwinPostInstallPaths): void {
  const dirs = [p.appDir, ...(p.serverDir ? [p.serverDir] : [])];
  for (const d of dirs) {
    try {
      execFileSync('xattr', ['-dr', 'com.apple.quarantine', d], { stdio: 'ignore' });
    } catch {
      /* xattr missing or attribute absent */
    }
  }
  try {
    execFileSync('codesign', ['--force', '--sign', '-', '--identifier', 'dev.maastor.termbot', p.termbotBin], {
      stdio: 'pipe',
    });
  } catch (e) {
    throw new UpdateError(`macOS ad-hoc codesign failed for termbot: ${(e as Error).message}`, 'io');
  }
  if (p.maestroBin && fs.existsSync(p.maestroBin)) {
    try {
      execFileSync('codesign', ['--force', '--sign', '-', '--identifier', 'dev.maastor.maestro', p.maestroBin], {
        stdio: 'pipe',
      });
    } catch (e) {
      throw new UpdateError(`macOS ad-hoc codesign failed for maestro: ${(e as Error).message}`, 'io');
    }
  }
}

function writeShim(root: string, target: PlatformTarget): void {
  const binDir = path.join(root, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  if (target.os === 'windows') {
    const dest = path.join(binDir, 'termbot.cmd');
    const tmp = `${dest}.new-${process.pid}`;
    const body = `@echo off\r\nrem termBot launcher (installer)\r\nset "TERMBOT_ROOT=${root}"\r\n"${root}\\app\\bin\\termbot.exe" %*\r\n`;
    fs.writeFileSync(tmp, body, 'ascii');
    fs.renameSync(tmp, dest);
    return;
  }
  const dest = path.join(binDir, 'termbot');
  const tmp = `${dest}.new-${process.pid}`;
  const body = `#!/bin/sh\n# termBot launcher # added by the termBot installer\nexport TERMBOT_ROOT="${root}"\nexec "${root}/app/bin/termbot" "$@"\n`;
  fs.writeFileSync(tmp, body, { mode: 0o755 });
  fs.renameSync(tmp, dest);
}

function readServerVersion(serverDir: string): string {
  const pkg = readJson(path.join(serverDir, 'package.json'));
  return pkg && typeof pkg === 'object' && typeof (pkg as Record<string, unknown>).version === 'string'
    ? ((pkg as Record<string, unknown>).version as string)
    : '';
}

function replaceDirAtomic(src: string, dest: string): void {
  const old = `${dest}.old-${process.pid}`;
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.existsSync(dest)) fs.renameSync(dest, old);
  fs.renameSync(src, dest);
  fs.rmSync(old, { recursive: true, force: true });
}

function resolveChannel(opt: Channel | undefined, env: NodeJS.ProcessEnv, install: InstallRecord | null): Channel {
  if (opt) return opt;
  const fromEnv = env.TERMBOT_UPDATE_CHANNEL?.trim();
  if (isChannel(fromEnv)) return fromEnv;
  if (install?.channel) return install.channel;
  return 'stable';
}

function resolveExtractedRoot(extractDir: string, exe: string): string {
  if (fs.existsSync(path.join(extractDir, 'bin', `termbot${exe}`))) return extractDir;
  const entries = fs.readdirSync(extractDir);
  if (entries.length === 1) {
    const nested = path.join(extractDir, entries[0]!);
    if (fs.existsSync(path.join(nested, 'bin', `termbot${exe}`))) return nested;
  }
  throw new UpdateError(`Release archive does not contain bin/termbot${exe}.`, 'manifest');
}

const DEFAULT_SERVER: ServerLifecycle = {
  status: defaultServerStatus,
  stop: defaultStopServer,
  start: defaultStartServer,
};

/**
 * Executes `termbot update` (check, signed install from feed or `--from`, or `--rollback`).
 * Throws `UpdateError` with a clear message and error code on failure.
 */
export async function runUpdate(o: RunUpdateOpts = {}): Promise<RunUpdateResult> {
  const env = o.env ?? process.env;
  const root = o.root ? path.resolve(o.root) : rootDir(env);
  const effectiveEnv: NodeJS.ProcessEnv = { ...env, TERMBOT_ROOT: root };
  const say = o.say ?? (() => {});
  const server = o.server ?? DEFAULT_SERVER;
  const darwinHook = o.onDarwinPostInstall ?? defaultDarwinPostInstall;
  const target = platformTarget(o.platform, o.arch);
  const install = readInstallRecord(root);
  const channel = resolveChannel(o.channel, effectiveEnv, install);
  const current = install?.version || VERSION;

  // Validate install kind when mutating (install or rollback)
  const ensureBinaryInstall = (): InstallRecord => {
    if (!install) {
      throw new UpdateError(
        `This copy of termBot wasn't installed by the termBot installer (no install.json in ${root}). Reinstall with install.sh / install.ps1, or update with npm/git.`,
        'unsupported',
      );
    }
    if (install.kind !== 'binary') {
      throw new UpdateError(
        `This copy of termBot is a ${install.kind} install and cannot self-update in place. Re-run install.sh / install.ps1 (or update from source) instead.`,
        'unsupported',
      );
    }
    return install;
  };

  // ---- rollback ----
  if (o.rollback) {
    ensureBinaryInstall();
    const prevDir = path.join(root, 'previous');
    const prevApp = path.join(prevDir, 'app');
    const prevInstall = readInstallRecord(prevDir);
    if (!fs.existsSync(prevApp) || !prevInstall) {
      throw new UpdateError('There is no previous version to roll back to.', 'none');
    }

    const wasRunning = (await server.status(effectiveEnv)).running;
    if (wasRunning) {
      say('› Stopping bundled Maestro server');
      await server.stop(effectiveEnv);
    }

    const swapDir = path.join(root, `.rollback-swap-${process.pid}-${Date.now()}`);
    const curApp = path.join(root, 'app');
    const curServer = path.join(root, 'server');
    const prevServer = path.join(prevDir, 'server');
    const curInstallFile = path.join(root, 'install.json');
    const prevInstallFile = path.join(prevDir, 'install.json');

    let swappedApp = false;
    let swappedServer = false;
    try {
      fs.mkdirSync(swapDir, { recursive: true });
      if (fs.existsSync(curApp)) fs.renameSync(curApp, path.join(swapDir, 'app'));
      fs.renameSync(prevApp, curApp);
      swappedApp = true;
      if (fs.existsSync(path.join(swapDir, 'app'))) fs.renameSync(path.join(swapDir, 'app'), prevApp);

      if (fs.existsSync(prevServer)) {
        if (fs.existsSync(curServer)) fs.renameSync(curServer, path.join(swapDir, 'server'));
        fs.renameSync(prevServer, curServer);
        swappedServer = true;
        if (fs.existsSync(path.join(swapDir, 'server'))) fs.renameSync(path.join(swapDir, 'server'), prevServer);
      }

      if (fs.existsSync(curInstallFile)) fs.renameSync(curInstallFile, path.join(swapDir, 'install.json'));
      fs.renameSync(prevInstallFile, curInstallFile);
      if (fs.existsSync(path.join(swapDir, 'install.json'))) {
        fs.renameSync(path.join(swapDir, 'install.json'), prevInstallFile);
      }
    } catch (e) {
      // Best-effort undo if rollback failed partway
      if (swappedApp && fs.existsSync(curApp) && !fs.existsSync(prevApp)) {
        try { fs.renameSync(curApp, prevApp); } catch { /* best effort */ }
        if (fs.existsSync(path.join(swapDir, 'app'))) {
          try { fs.renameSync(path.join(swapDir, 'app'), curApp); } catch { /* best effort */ }
        }
      }
      if (swappedServer && fs.existsSync(curServer) && !fs.existsSync(prevServer)) {
        try { fs.renameSync(curServer, prevServer); } catch { /* best effort */ }
        if (fs.existsSync(path.join(swapDir, 'server'))) {
          try { fs.renameSync(path.join(swapDir, 'server'), curServer); } catch { /* best effort */ }
        }
      }
      throw new UpdateError(`Rollback failed: ${(e as Error).message}`, 'io');
    } finally {
      fs.rmSync(swapDir, { recursive: true, force: true });
    }

    const termbotBin = path.join(curApp, 'bin', `termbot${target.exe}`);
    const maestroBin = path.join(curServer, `maestro${target.exe}`);
    if (target.os === 'darwin') {
      await darwinHook({
        appDir: curApp,
        serverDir: fs.existsSync(curServer) ? curServer : null,
        termbotBin,
        maestroBin: fs.existsSync(maestroBin) ? maestroBin : null,
      });
    }
    writeShim(root, target);

    let restarted = false;
    if (wasRunning) {
      say('› Restarting bundled Maestro server');
      await server.start(effectiveEnv);
      restarted = true;
    }

    return {
      changed: true,
      available: false,
      from: current,
      to: prevInstall.version,
      channel,
      restarted,
      rollback: true,
      message: `Rolled back termBot to ${prevInstall.version} (was ${current}).${restarted ? ' Bundled server restarted.' : ''}`,
    };
  }

  const keys = o.keys ?? trustedKeys(effectiveEnv);
  const workDir = path.join(root, `.update-work-${process.pid}-${Date.now()}`);

  try {
    let manifest: Manifest;
    let archiveFile: string;

    if (o.from) {
      // ---- signed local release folder ----
      const fromDir = path.resolve(o.from);
      if (!fs.existsSync(fromDir) || !fs.statSync(fromDir).isDirectory()) {
        throw new UpdateError(`--from must be a signed release folder containing manifest.json, manifest.json.sig and ${target.asset}.`, 'io');
      }
      const mfPath = path.join(fromDir, 'manifest.json');
      const sfPath = path.join(fromDir, 'manifest.json.sig');
      if (!fs.existsSync(mfPath) || !fs.existsSync(sfPath)) {
        throw new UpdateError(`${fromDir} has no signed manifest (expected manifest.json and manifest.json.sig).`, 'signature');
      }
      say(`› Verifying signed release in ${fromDir}`);
      manifest = verifyManifest(
        fs.readFileSync(mfPath),
        fs.readFileSync(sfPath, 'utf8'),
        keys,
        { product: PRODUCT, ...(o.version ? { version: o.version.replace(/^v/, '') } : {}) },
      );

      const cmp = compareVersions(manifest.version, current);
      if (o.checkOnly) {
        const available = cmp > 0;
        const msg = available
          ? `termBot ${manifest.version} is available in ${fromDir} (current: ${current}).`
          : cmp === 0
            ? `Already on termBot ${current}.`
            : `${manifest.version} is older than ${current}; pass --force to downgrade.`;
        return { changed: false, available, from: current, to: manifest.version, channel, restarted: false, message: msg };
      }

      ensureBinaryInstall();
      if (cmp === 0 && !o.force) {
        return { changed: false, available: false, from: current, to: current, channel, restarted: false, message: `Already on termBot ${current}.` };
      }
      if (cmp < 0 && !o.force) {
        return { changed: false, available: false, from: current, to: manifest.version, channel, restarted: false, message: `${manifest.version} is older than ${current}; pass --force to downgrade.` };
      }

      archiveFile = path.join(fromDir, target.asset);
      if (!fs.existsSync(archiveFile)) {
        throw new UpdateError(`${fromDir} does not contain ${target.asset}.`, 'none');
      }
      say(`› Verifying ${target.asset}`);
      await verifyAsset(manifest, target.asset, archiveFile);
    } else {
      // ---- remote feed (GitHub Releases or StaticFeed) ----
      const feed = o.feed ?? feedFor(effectiveEnv, current);

      if (o.checkOnly && !o.version) {
        const res = await checkForUpdate({ feed, channel, current, product: PRODUCT, keys, workDir });
        if (!res.available) {
          const note = res.latest ? `Already on the newest ${channel} release (${current}).` : `No ${channel} release yet.`;
          return { changed: false, available: false, from: current, to: res.latest, channel, restarted: false, message: note };
        }
        const suffix = !install || install.kind !== 'binary'
          ? ' (not a binary install: re-run install.sh / install.ps1 to update)'
          : ' Run `termbot update` to install.';
        return {
          changed: false,
          available: true,
          from: current,
          to: res.latest,
          channel,
          restarted: false,
          message: `termBot ${res.latest} is available on ${channel} (current: ${current}).${suffix}`,
        };
      }

      const releases = await feed.list();
      const rel = o.version
        ? releases.find((r) => compareVersions(r.version, o.version!) === 0) ?? null
        : pickRelease(releases, channel);
      if (!rel) {
        throw new UpdateError(o.version ? `There is no release ${o.version}.` : `No ${channel} release yet.`, 'none');
      }

      const cmp = compareVersions(rel.version, current);
      if (o.checkOnly) {
        const v = await fetchVerifiedManifest(feed, rel, path.join(workDir, rel.tag), keys, PRODUCT);
        const available = cmp > 0;
        return {
          changed: false,
          available,
          from: current,
          to: v.manifest.version,
          channel,
          restarted: false,
          message: available
            ? `termBot ${v.manifest.version} is available (current: ${current}).`
            : cmp === 0
              ? `Already on termBot ${current}.`
              : `${v.manifest.version} is older than ${current}; pass --force to downgrade.`,
        };
      }

      ensureBinaryInstall();
      if (cmp === 0 && !o.force) {
        return { changed: false, available: false, from: current, to: current, channel, restarted: false, message: `Already on the newest ${channel} release (${current}).` };
      }
      if (cmp < 0 && !o.force) {
        return { changed: false, available: false, from: current, to: rel.version, channel, restarted: false, message: `${rel.version} is older than ${current}; pass --force to downgrade.` };
      }

      say(`› Verifying the ${rel.version} release`);
      const verified = await fetchVerifiedManifest(feed, rel, path.join(workDir, rel.tag), keys, PRODUCT);
      manifest = verified.manifest;
      archiveFile = path.join(verified.dir, target.asset);
      say(`› Downloading ${target.asset}`);
      await feed.download(rel, target.asset, archiveFile, { maxBytes: 512 << 20 });
      say(`› Verifying ${target.asset}`);
      await verifyAsset(manifest, target.asset, archiveFile);
    }

    // ---- unpack into staging on the same filesystem as root ----
    const staging = path.join(root, `.update-staging-${process.pid}-${Date.now()}`);
    const prevStage = path.join(root, `.previous-staging-${process.pid}-${Date.now()}`);
    const curApp = path.join(root, 'app');
    const curServer = path.join(root, 'server');
    const curInstallFile = path.join(root, 'install.json');

    try {
      say('› Unpacking verified archive');
      const extractDir = path.join(staging, 'extract');
      await extractArchive(archiveFile, extractDir);
      const top = resolveExtractedRoot(extractDir, target.exe);

      const stagedServerSrc = path.join(top, 'server');
      const hasArchiveServer = fs.existsSync(stagedServerSrc) && fs.statSync(stagedServerSrc).isDirectory();
      const shouldUpdateServer =
        hasArchiveServer && (fs.existsSync(curServer) || Boolean(install?.server?.version || install?.server?.ref));

      const stageServer = path.join(staging, 'server');
      if (hasArchiveServer) {
        if (shouldUpdateServer) fs.renameSync(stagedServerSrc, stageServer);
        else fs.rmSync(stagedServerSrc, { recursive: true, force: true });
      }
      const stageApp = path.join(staging, 'app');
      fs.renameSync(top, stageApp);

      const stagedTermbotBin = path.join(stageApp, 'bin', `termbot${target.exe}`);
      if (!fs.existsSync(stagedTermbotBin)) {
        throw new UpdateError(`Release archive is missing bin/termbot${target.exe}.`, 'manifest');
      }
      if (target.os !== 'windows') {
        fs.chmodSync(stagedTermbotBin, 0o755);
        const stagedMaestro = path.join(stageServer, 'maestro');
        if (shouldUpdateServer && fs.existsSync(stagedMaestro)) fs.chmodSync(stagedMaestro, 0o755);
      }

      // Stop bundled server if running before swapping binaries.
      const wasRunning = (await server.status(effectiveEnv)).running;
      if (wasRunning) {
        say('› Stopping bundled Maestro server');
        await server.stop(effectiveEnv);
      }

      // Back up existing app, server, and install.json, then swap new dirs in atomically.
      fs.mkdirSync(prevStage, { recursive: true });
      let appMovedOut = false;
      let serverMovedOut = false;
      let appMovedIn = false;
      let serverMovedIn = false;

      try {
        if (fs.existsSync(curApp)) {
          fs.renameSync(curApp, path.join(prevStage, 'app'));
          appMovedOut = true;
        }
        if (shouldUpdateServer && fs.existsSync(curServer)) {
          fs.renameSync(curServer, path.join(prevStage, 'server'));
          serverMovedOut = true;
        }
        if (fs.existsSync(curInstallFile)) {
          fs.copyFileSync(curInstallFile, path.join(prevStage, 'install.json'));
        }

        fs.renameSync(stageApp, curApp);
        appMovedIn = true;
        if (shouldUpdateServer) {
          fs.renameSync(stageServer, curServer);
          serverMovedIn = true;
        }
      } catch (e) {
        // Restore prior state on swap failure
        if (appMovedIn) fs.rmSync(curApp, { recursive: true, force: true });
        if (appMovedOut && fs.existsSync(path.join(prevStage, 'app'))) {
          try { fs.renameSync(path.join(prevStage, 'app'), curApp); } catch { /* best effort */ }
        }
        if (serverMovedIn) fs.rmSync(curServer, { recursive: true, force: true });
        if (serverMovedOut && fs.existsSync(path.join(prevStage, 'server'))) {
          try { fs.renameSync(path.join(prevStage, 'server'), curServer); } catch { /* best effort */ }
        }
        throw new UpdateError(`Failed to swap updated files into ${root}: ${(e as Error).message}`, 'io');
      }

      // Publish backup as ~/.termbot/previous
      replaceDirAtomic(prevStage, path.join(root, 'previous'));

      // Run macOS quarantine strip + ad-hoc codesign on Darwin
      const liveTermbotBin = path.join(curApp, 'bin', `termbot${target.exe}`);
      const liveMaestroBin = path.join(curServer, `maestro${target.exe}`);
      if (target.os === 'darwin') {
        say('› Applying macOS quarantine removal and ad-hoc signature');
        await darwinHook({
          appDir: curApp,
          serverDir: fs.existsSync(curServer) ? curServer : null,
          termbotBin: liveTermbotBin,
          maestroBin: fs.existsSync(liveMaestroBin) ? liveMaestroBin : null,
        });
      }

      // Refresh launcher shim and install.json
      writeShim(root, target);
      const serverVer = fs.existsSync(curServer) ? readServerVersion(curServer) : '';
      const nextRecord: InstallRecord = {
        version: manifest.version,
        kind: 'binary',
        channel,
        installedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        os: target.os,
        arch: target.arch,
        server: shouldUpdateServer
          ? { version: serverVer, ref: `release ${target.asset}` }
          : (install?.server ?? { version: serverVer, ref: '' }),
      };
      writeJsonAtomic(curInstallFile, nextRecord);

      let restarted = false;
      if (wasRunning) {
        say('› Restarting bundled Maestro server');
        await server.start(effectiveEnv);
        restarted = true;
      }

      return {
        changed: true,
        available: true,
        from: current,
        to: manifest.version,
        channel,
        restarted,
        message: `Updated termBot to ${manifest.version} (was ${current}).${restarted ? ' Bundled server restarted.' : ''} Previous version kept for 'termbot update --rollback'.`,
      };
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
      fs.rmSync(prevStage, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
