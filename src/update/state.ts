import fs from 'node:fs';
import path from 'node:path';
import type { Channel } from './core.js';

export const DEFAULT_LOCK_STALE_MS = 30 * 60_000;

export interface UpdateLock {
  path: string;
  pid: number;
  startedAt: number;
  release(): void;
}

export interface UpdateStateFile {
  version: 1;
  lastCheckByChannel?: Partial<Record<Channel, number>>;
  latestByChannel?: Partial<Record<Channel, string>>;
  failedVersion?: string;
  lastApplied?: { from: string; to: string; at: number };
  lastRollback?: { from: string; failedVersion: string; reason: string; at: number };
}

export interface StagedUpdate {
  schema: 1;
  fromVersion?: string;
  installedAt?: string;
  version: string;
  tag: string;
  channel: Channel;
  dir: string;
  asset: string;
  hasServer: boolean;
  manifestSha256: string;
  binarySha256: string;
  stagedAt: number;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function writeFileAtomic0600(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Acquire exclusive `O_EXCL` update lock (`<root>/update.lock`).
 * A live PID owns its lock regardless of age. Give a just-created file time to be filled in.
 */
export function acquireUpdateLock(
  root: string,
  opts: { now?: number; staleMs?: number; pid?: number } = {},
): UpdateLock | null {
  const lockPath = path.join(root, 'update.lock');
  const now = opts.now ?? Date.now();
  const staleMs = opts.staleMs ?? DEFAULT_LOCK_STALE_MS;
  const pid = opts.pid ?? process.pid;
  const payload = JSON.stringify({ pid, startedAt: now });

  fs.mkdirSync(root, { recursive: true });

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      try {
        fs.writeSync(fd, payload + '\n');
      } finally {
        fs.closeSync(fd);
      }
      return {
        path: lockPath,
        pid,
        startedAt: now,
        release() {
          try {
            const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { pid?: number; startedAt?: number };
            if (cur.pid === pid && cur.startedAt === now) fs.rmSync(lockPath, { force: true });
          } catch {
            /* already removed */
          }
        },
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      if (attempt > 0) return null;
      let stale = false;
      try {
        const raw = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { pid?: unknown; startedAt?: unknown };
        if (typeof raw.pid !== 'number' || !Number.isInteger(raw.pid) || raw.pid <= 0) throw new Error('invalid lock');
        stale = !isPidAlive(raw.pid);
      } catch {
        try { stale = now - fs.statSync(lockPath).mtimeMs > staleMs; }
        catch { return null; }
      }
      if (!stale) return null;
      try {
        fs.rmSync(lockPath, { force: true });
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function updateStatePath(root: string): string {
  return path.join(root, 'update-state.json');
}

export function readUpdateState(root: string): UpdateStateFile {
  try {
    const raw = JSON.parse(fs.readFileSync(updateStatePath(root), 'utf8')) as Partial<UpdateStateFile>;
    if (raw && typeof raw === 'object') {
      return {
        version: 1,
        ...(raw.lastCheckByChannel && typeof raw.lastCheckByChannel === 'object' ? { lastCheckByChannel: raw.lastCheckByChannel } : {}),
        ...(raw.latestByChannel && typeof raw.latestByChannel === 'object' ? { latestByChannel: raw.latestByChannel } : {}),
        ...(typeof raw.failedVersion === 'string' ? { failedVersion: raw.failedVersion } : {}),
        ...(raw.lastApplied && typeof raw.lastApplied === 'object' ? { lastApplied: raw.lastApplied } : {}),
        ...(raw.lastRollback && typeof raw.lastRollback === 'object' ? { lastRollback: raw.lastRollback } : {}),
      };
    }
  } catch {
    /* missing or corrupt */
  }
  return { version: 1 };
}

export function writeUpdateState(root: string, state: UpdateStateFile): void {
  writeFileAtomic0600(updateStatePath(root), { ...state, version: 1 });
}

export function stagingRoot(root: string): string {
  return path.join(root, 'staging');
}

export function stagedMetaPath(root: string): string {
  return path.join(stagingRoot(root), 'staged.json');
}

export function readStagedUpdate(root: string): StagedUpdate | null {
  try {
    const raw = JSON.parse(fs.readFileSync(stagedMetaPath(root), 'utf8')) as Partial<StagedUpdate>;
    if (
      raw?.schema === 1
      && typeof raw.version === 'string'
      && typeof raw.tag === 'string'
      && (raw.channel === 'stable' || raw.channel === 'latest')
      && typeof raw.dir === 'string'
      && raw.dir.length > 0
      && !raw.dir.includes('..')
      && !raw.dir.includes('/')
      && !raw.dir.includes('\\')
      && typeof raw.asset === 'string'
      && typeof raw.hasServer === 'boolean'
      && typeof raw.manifestSha256 === 'string'
      && typeof raw.binarySha256 === 'string'
      && typeof raw.stagedAt === 'number'
    ) {
      return raw as StagedUpdate;
    }
  } catch {
    /* absent or invalid */
  }
  return null;
}

export function writeStagedUpdate(root: string, staged: StagedUpdate): void {
  writeFileAtomic0600(stagedMetaPath(root), staged);
}

export function clearStagedUpdate(root: string): void {
  fs.rmSync(stagingRoot(root), { recursive: true, force: true });
}
