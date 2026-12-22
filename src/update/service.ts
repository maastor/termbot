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
import { loadConfig } from '../config.js';
import { paths } from '../paths.js';
import { rootDir } from '../server.js';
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
import { readInstallRecord, type InstallRecord } from './install.js';
import { acquireUpdateLock } from './state.js';
import { activate, releaseRecord, type BinaryProbe, type ServerLifecycle } from './transaction.js';

export { readInstallRecord, type InstallRecord, type ServerLifecycle };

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

export interface DarwinPostInstallPaths {
  appDir: string;
  serverDir: string | null;
  termbotBin: string;
  maestroBin: string | null;
}

export type DarwinPostInstallHook = (paths: DarwinPostInstallPaths, warn?: (line: string) => void) => Promise<void> | void;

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
  probe?: BinaryProbe;
  expectedInstall?: { version: string; installedAt: string };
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
const MAX_PAX_BYTES = 64 * 1024;
const MAX_GNU_LONGNAME_BYTES = 4096;

function safeMemberPath(name: string): string {
  const n = name.replace(/^\.\//, '');
  if (!n || n.includes('\0') || n.includes('\\') || /^[a-zA-Z]:/.test(n) || n.startsWith('/')) {
    throw new UpdateError(`Unsafe path in release archive: ${JSON.stringify(name)}`, 'io');
  }
  const parts = n.split('/').filter(Boolean);
  if (!parts.length || parts.some((p) => p === '..' || p === '.')) {
    throw new UpdateError(`Unsafe path in release archive: ${JSON.stringify(name)}`, 'io');
  }
  return parts.join('/');
}

function resolveAppRel(rec: InstallRecord | null): string {
  if (!rec?.appDir) return 'app';
  return safeMemberPath(rec.appDir);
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
  let gnuLongName: string | null = null;
  let metaBuf: { kind: 'pax' | 'gnu'; left: number; pad: number; data: Buffer[] } | null = null;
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
        if (metaBuf) {
          const n = Math.min(metaBuf.left, buf.length);
          metaBuf.data.push(buf.subarray(0, n));
          metaBuf.left -= n;
          buf = buf.subarray(n);
          if (metaBuf.left) break;
          const text = Buffer.concat(metaBuf.data).toString('utf8');
          if (metaBuf.kind === 'pax') {
            const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(text);
            paxPath = m ? m[1] : null;
          } else {
            gnuLongName = text.replace(/\0.*$/s, '');
          }
          skip = metaBuf.pad;
          metaBuf = null;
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
        const modeRaw = h.subarray(100, 108).toString('ascii').replace(/\0.*$/, '').trim();
        const mode = modeRaw && /^[0-7]+$/.test(modeRaw) ? parseInt(modeRaw, 8) : 0o644;
        const sizeRaw = h.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
        if (sizeRaw && !/^[0-7]+$/.test(sizeRaw)) {
          throw new UpdateError('Corrupt release archive (invalid tar entry size).', 'io');
        }
        const size = sizeRaw ? parseInt(sizeRaw, 8) : 0;
        if (!Number.isSafeInteger(size) || size < 0) {
          throw new UpdateError('Corrupt release archive (invalid tar entry size).', 'io');
        }
        const prefix = h.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
        const base = h.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
        const name = paxPath ?? gnuLongName ?? (prefix ? `${prefix}/${base}` : base);
        const pad = (TAR_BLOCK - (size % TAR_BLOCK)) % TAR_BLOCK;
        if (type === 'x') {
          if (size > MAX_PAX_BYTES) throw new UpdateError('Release archive pax header is too large.', 'io');
          metaBuf = { kind: 'pax', left: size, pad, data: [] };
          continue;
        }
        if (type === 'L') {
          if (size === 0 || size > MAX_GNU_LONGNAME_BYTES) {
            throw new UpdateError('Release archive GNU longname header has invalid size.', 'io');
          }
          metaBuf = { kind: 'gnu', left: size, pad, data: [] };
          continue;
        }
        paxPath = null;
        gnuLongName = null;
        if (type === 'g') {
          if (size > MAX_PAX_BYTES) throw new UpdateError('Release archive global pax header is too large.', 'io');
          skip = size + pad;
          continue;
        }
        if (type === '5') {
          const rel = safeMemberPath(name.replace(/\/+$/, ''));
          const full = path.join(resolvedDest, rel);
          if (!full.startsWith(resolvedDest + path.sep)) {
            throw new UpdateError(`Unsafe path in release archive: ${name}`, 'io');
          }
          fs.mkdirSync(full, { recursive: true });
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
  if (cur || metaBuf || (!ended && entries === 0)) {
    throw new UpdateError('Release archive is truncated or empty.', 'io');
  }
}

interface ZipEntry {
  rel: string;
  isDir: boolean;
  method: number;
  compSize: number;
  uncompSize: number;
  dataStart: number;
  fileMode: number;
}

function extractZipArchive(
  archiveFile: string,
  dest: string,
  limits: { maxBytes: number; maxEntries: number },
): void {
  const stat = fs.statSync(archiveFile);
  if (stat.size > limits.maxBytes) {
    throw new UpdateError(`Release archive exceeds maximum size (${limits.maxBytes} bytes).`, 'io');
  }
  const buf = fs.readFileSync(archiveFile);
  const resolvedDest = path.resolve(dest);
  fs.mkdirSync(resolvedDest, { recursive: true });

  // Locate End of Central Directory (EOCD: 0x06054b50)
  const minEocd = Math.max(0, buf.length - 22 - 65535);
  let eocdOff = -1;
  for (let i = buf.length - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocdOff = i;
        break;
      }
    }
  }
  if (eocdOff < 0) throw new UpdateError('Corrupt zip release archive (missing EOCD).', 'io');

  const cdCount = buf.readUInt16LE(eocdOff + 10);
  const cdSize = buf.readUInt32LE(eocdOff + 12);
  const cdOff = buf.readUInt32LE(eocdOff + 16);
  if (cdCount === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
    throw new UpdateError('Unsupported ZIP64 release archive.', 'io');
  }
  if (cdCount > limits.maxEntries) {
    throw new UpdateError(`Release archive has too many entries (> ${limits.maxEntries}).`, 'io');
  }
  if (cdOff + cdSize > eocdOff) {
    throw new UpdateError('Corrupt zip release archive (central directory out of bounds).', 'io');
  }

  // Pass 1: inspect & validate EVERY central-directory entry before writing any file.
  const entries: ZipEntry[] = [];
  let pos = cdOff;
  const cdEnd = cdOff + cdSize;
  let declaredBytes = 0;

  for (let i = 0; i < cdCount; i++) {
    if (pos + 46 > cdEnd || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new UpdateError('Corrupt zip release archive (invalid central directory header).', 'io');
    }
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const extAttrs = buf.readUInt32LE(pos + 38);
    const localOff = buf.readUInt32LE(pos + 42);

    if (pos + 46 + nameLen + extraLen + commentLen > cdEnd) {
      throw new UpdateError('Corrupt zip release archive (truncated entry metadata).', 'io');
    }
    if ((flags & 1) !== 0) {
      throw new UpdateError('Encrypted zip release archives are not supported.', 'io');
    }
    if (method !== 0 && method !== 8) {
      throw new UpdateError(`Unsupported zip compression method (${method}).`, 'io');
    }
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOff === 0xffffffff) {
      throw new UpdateError('Unsupported ZIP64 entry in release archive.', 'io');
    }

    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    const unixType = (extAttrs >>> 16) & 0o170000;
    if (unixType === 0o120000 || (unixType !== 0 && unixType !== 0o100000 && unixType !== 0o040000)) {
      throw new UpdateError(`Release archive entry "${rawName}" has disallowed file type (symlinks/special files are not allowed).`, 'io');
    }
    const isDir = rawName.endsWith('/') || unixType === 0o040000;
    const rel = safeMemberPath(isDir ? rawName.replace(/\/+$/, '') : rawName);
    const full = path.join(resolvedDest, rel);
    if (!full.startsWith(resolvedDest + path.sep)) {
      throw new UpdateError(`Unsafe path in release archive: ${JSON.stringify(rawName)}`, 'io');
    }

    declaredBytes += uncompSize;
    if (declaredBytes > limits.maxBytes) {
      throw new UpdateError(`Release archive exceeds maximum unpacked size (${limits.maxBytes} bytes).`, 'io');
    }

    if (localOff + 30 > cdOff || buf.readUInt32LE(localOff) !== 0x04034b50) {
      throw new UpdateError(`Corrupt zip release archive (invalid local header for ${rawName}).`, 'io');
    }
    const localNameLen = buf.readUInt16LE(localOff + 26);
    const localExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > cdOff) {
      throw new UpdateError(`Corrupt zip release archive (data out of bounds for ${rawName}).`, 'io');
    }

    const unixMode = (extAttrs >>> 16) & 0o777;
    const fileMode = (unixMode & 0o111) !== 0 ? 0o755 : 0o644;
    entries.push({ rel, isDir, method, compSize, uncompSize, dataStart, fileMode });
  }

  // Pass 2: extract validated entries with actual decompressed size enforcement.
  let actualBytes = 0;
  for (const e of entries) {
    const full = path.join(resolvedDest, e.rel);
    if (e.isDir) {
      fs.mkdirSync(full, { recursive: true });
      continue;
    }
    const comp = buf.subarray(e.dataStart, e.dataStart + e.compSize);
    let data: Buffer;
    if (e.method === 0) {
      data = comp;
    } else {
      const remaining = limits.maxBytes - actualBytes;
      if (e.uncompSize > 0 && remaining <= 0) {
        throw new UpdateError(`Release archive exceeds maximum unpacked size (${limits.maxBytes} bytes).`, 'io');
      }
      // Cap peak allocation at min(remaining, e.uncompSize); allow 1-byte probe for valid 0-byte deflated entries even when remaining === 0.
      const maxOutputLength = e.uncompSize === 0 ? 1 : Math.min(remaining, e.uncompSize);
      try {
        data = zlib.inflateRawSync(comp, { maxOutputLength });
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === 'ERR_BUFFER_TOO_LARGE') {
          if (e.uncompSize === 0 || remaining >= e.uncompSize) {
            throw new UpdateError(`Corrupt zip release archive (${e.rel}: unpacked size exceeds declared size).`, 'io');
          }
          throw new UpdateError(`Release archive exceeds maximum unpacked size (${limits.maxBytes} bytes).`, 'io');
        }
        throw new UpdateError(`Corrupt zip release archive (${e.rel}): ${(err as Error).message}`, 'io');
      }
    }
    if (data.length !== e.uncompSize) {
      throw new UpdateError(`Corrupt zip release archive (${e.rel}: unpacked size mismatch).`, 'io');
    }
    actualBytes += data.length;
    if (actualBytes > limits.maxBytes) {
      throw new UpdateError(`Release archive exceeds maximum unpacked size (${limits.maxBytes} bytes).`, 'io');
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, data, { flag: 'wx', mode: e.fileMode });
  }
}

export async function extractArchive(
  archiveFile: string,
  dest: string,
  limits: { maxBytes: number; maxEntries: number } = { maxBytes: 1024 ** 3, maxEntries: 100_000 },
): Promise<void> {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  if (archiveFile.endsWith('.zip')) {
    extractZipArchive(archiveFile, dest, limits);
    return;
  }
  await extractTarStream(
    fs.createReadStream(archiveFile).pipe(zlib.createGunzip()),
    dest,
    limits,
  );
}

// ---------- macOS post-install hook & shim ----------
export function defaultDarwinPostInstall(
  p: DarwinPostInstallPaths,
  warn: (line: string) => void = (m) => { process.stderr.write(`${m}\n`); },
): void {
  if (!fs.existsSync(p.termbotBin)) {
    throw new UpdateError(`Staged macOS binary is missing: ${p.termbotBin}`, 'io');
  }
  const dirs = [p.appDir, ...(p.serverDir ? [p.serverDir] : [])];
  for (const d of dirs) {
    try {
      execFileSync('xattr', ['-dr', 'com.apple.quarantine', d], { stdio: 'pipe' });
    } catch (e: unknown) {
      const err = e as { stderr?: Buffer | string; message?: string };
      const stderr = typeof err.stderr === 'string' ? err.stderr : err.stderr?.toString('utf8') ?? '';
      if (!/No such xattr/i.test(stderr)) {
        throw new UpdateError(`Failed to clear macOS quarantine attribute on ${d}: ${stderr.trim() || err.message || String(e)}`, 'io');
      }
    }
  }
  try {
    execFileSync('codesign', ['--force', '--sign', '-', '--identifier', 'dev.maastor.termbot', p.termbotBin], {
      stdio: 'pipe',
    });
  } catch (e) {
    warn(`warning: macOS codesign skipped for termbot (${(e as Error).message}); using build-time embedded ad-hoc signature.`);
  }
  if (p.maestroBin && fs.existsSync(p.maestroBin)) {
    try {
      execFileSync('codesign', ['--force', '--sign', '-', '--identifier', 'dev.maastor.maestro', p.maestroBin], {
        stdio: 'pipe',
      });
    } catch (e) {
      warn(`warning: macOS codesign skipped for maestro (${(e as Error).message}); using build-time embedded ad-hoc signature.`);
    }
  }
}

export function sweepStaleWindowsApps(root: string, keepRels: Set<string>): void {
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('app-')) continue;
      if (keepRels.has(entry.name)) continue;
      try {
        fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
      } catch {
        /* ignore EBUSY/EPERM on still-open binaries; cleaned on a later run */
      }
    }
  } catch {
    /* ignore */
  }
}

export function resolveChannel(opt: Channel | undefined, env: NodeJS.ProcessEnv): Channel {
  if (opt) return opt;
  const fromEnv = env.TERMBOT_UPDATE_CHANNEL?.trim();
  if (isChannel(fromEnv)) return fromEnv;
  return loadConfig(paths(env).config).config.updateChannel;
}

export function resolveExtractedRoot(extractDir: string, exe: string): string {
  if (fs.existsSync(path.join(extractDir, 'bin', `termbot${exe}`))) return extractDir;
  const entries = fs.readdirSync(extractDir);
  if (entries.length === 1) {
    const nested = path.join(extractDir, entries[0]!);
    if (fs.existsSync(path.join(nested, 'bin', `termbot${exe}`))) return nested;
  }
  throw new UpdateError(`Release archive does not contain bin/termbot${exe}.`, 'manifest');
}

/**
 * Executes `termbot update` (check, signed install from feed or `--from`, or `--rollback`).
 * Throws `UpdateError` with a clear message and error code on failure.
 */
export async function runUpdate(o: RunUpdateOpts = {}): Promise<RunUpdateResult> {
  const env = o.env ?? process.env;
  const root = o.root ? path.resolve(o.root) : rootDir(env);
  const lock = acquireUpdateLock(root);
  if (!lock) throw new UpdateError('Another install or update is in progress (update.lock).', 'io');
  try {
    return await runLockedUpdate(o, env, root);
  } catch (e) {
    if (e instanceof UpdateError) throw e;
    throw new UpdateError((e as Error).message, 'io');
  } finally {
    lock.release();
  }
}

async function runLockedUpdate(o: RunUpdateOpts, env: NodeJS.ProcessEnv, root: string): Promise<RunUpdateResult> {
  const effectiveEnv: NodeJS.ProcessEnv = { ...env, TERMBOT_ROOT: root };
  const say = o.say ?? (() => {});
  const darwinHook = o.onDarwinPostInstall ?? defaultDarwinPostInstall;
  const target = platformTarget(o.platform, o.arch);
  const install = readInstallRecord(root);
  const channel = resolveChannel(o.channel, effectiveEnv);
  const current = install?.version || VERSION;
  if (o.expectedInstall && (current !== o.expectedInstall.version || install?.installedAt !== o.expectedInstall.installedAt)) {
    throw new UpdateError('The active installation changed since the update. Refusing to overwrite it.', 'io');
  }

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
    const curInstall = ensureBinaryInstall();
    const prevDir = path.join(root, 'previous');
    const prevInstall = readInstallRecord(prevDir);
    const prevApp = target.os === 'windows' ? path.join(root, resolveAppRel(prevInstall)) : path.join(prevDir, 'app');
    const prevServer = path.join(prevDir, 'server');
    if (!fs.existsSync(prevApp) || prevInstall?.kind !== 'binary') {
      throw new UpdateError('There is no previous version to roll back to.', 'none');
    }

    // Run macOS quarantine strip + best-effort codesign on previous binaries BEFORE swapping them live.
    if (target.os === 'darwin') {
      const prevTermbotBin = path.join(prevApp, 'bin', `termbot${target.exe}`);
      const prevMaestroBin = path.join(prevServer, `maestro${target.exe}`);
      say('› Applying macOS quarantine removal and ad-hoc signature');
      await darwinHook(
        {
          appDir: prevApp,
          serverDir: fs.existsSync(prevServer) ? prevServer : null,
          termbotBin: prevTermbotBin,
          maestroBin: fs.existsSync(prevMaestroBin) ? prevMaestroBin : null,
        },
        say,
      );
    }

    const { restarted } = await activate({
      root, env, target, install: curInstall, stage: prevDir, next: prevInstall,
      rollback: true, now: Date.now(), server: o.server, probe: o.probe, say,
    });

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
    const currentInstall = ensureBinaryInstall();

    try {
      say('› Unpacking verified archive');
      const extractDir = path.join(staging, 'extract');
      await extractArchive(archiveFile, extractDir);
      const top = resolveExtractedRoot(extractDir, target.exe);

      const stagedServerSrc = path.join(top, 'server');
      const hasArchiveServer = fs.existsSync(stagedServerSrc) && fs.statSync(stagedServerSrc).isDirectory();
      const shouldUpdateServer = !currentInstall.noServer;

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
      const stagedMaestroBin = path.join(stageServer, `maestro${target.exe}`);
      if (target.os !== 'windows') {
        fs.chmodSync(stagedTermbotBin, 0o755);
        if (shouldUpdateServer && fs.existsSync(stagedMaestroBin)) fs.chmodSync(stagedMaestroBin, 0o755);
      }

      // Run macOS quarantine strip + best-effort codesign on staged binaries BEFORE touching live install.
      if (target.os === 'darwin') {
        say('› Applying macOS quarantine removal and ad-hoc signature');
        await darwinHook(
          {
            appDir: stageApp,
            serverDir: shouldUpdateServer ? stageServer : null,
            termbotBin: stagedTermbotBin,
            maestroBin: shouldUpdateServer && fs.existsSync(stagedMaestroBin) ? stagedMaestroBin : null,
          },
          say,
        );
      }

      const now = Date.now();
      const next = releaseRecord(staging, target, manifest.version, channel, !shouldUpdateServer, now);
      const { restarted } = await activate({
        root, env, target, install: currentInstall, stage: staging, next, now, server: o.server, probe: o.probe, say,
      });
      if (target.os === 'windows') {
        sweepStaleWindowsApps(root, new Set([resolveAppRel(next), resolveAppRel(currentInstall)]));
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
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
