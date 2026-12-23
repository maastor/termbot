import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stop, windowsStop } from '../../src/server.js';
import { renameWithRetry } from '../../src/update/transaction.js';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-stop-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'run'));
  return root;
}

describe('bundled server stop and Windows rename', () => {
  it('stops a live server process and waits until its directory can be renamed', async () => {
    const root = tempRoot();
    const dir = path.join(root, 'server');
    fs.mkdirSync(dir);
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: dir, detached: true, stdio: 'ignore' });
    child.unref();
    expect(child.pid).toBeTruthy();
    fs.writeFileSync(path.join(root, 'run', 'server.json'), JSON.stringify({ pid: child.pid, port: 0, url: 'http://127.0.0.1:9', startedAt: Date.now() }));
    expect(await stop({ TERMBOT_ROOT: root })).toBe(true);
    expect(() => process.kill(child.pid!, 0)).toThrow();
    fs.renameSync(dir, path.join(root, 'server-moved'));
    expect(fs.existsSync(path.join(root, 'server-moved'))).toBe(true);
  });

  it('on Windows kills the process tree with taskkill and waits for exit', async () => {
    const root = tempRoot();
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    child.unref();
    fs.writeFileSync(path.join(root, 'run', 'server.json'), JSON.stringify({ pid: child.pid, port: 0, url: 'http://127.0.0.1:9', startedAt: Date.now() }));
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const calls: Array<[number, boolean]> = [];
    vi.spyOn(windowsStop, 'taskkillTree').mockImplementation(async (pid, force) => {
      calls.push([pid, force]);
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    });
    try {
      expect(await stop({ TERMBOT_ROOT: root })).toBe(true);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
    expect(calls.some(([pid]) => pid === child.pid)).toBe(true);
    expect(() => process.kill(child.pid!, 0)).toThrow();
  });

  it('retries a transient EBUSY rename and fails cleanly when the lock stays', async () => {
    const root = tempRoot();
    const from = path.join(root, 'server');
    const to = path.join(root, 'backup');
    fs.mkdirSync(from);
    const real = fs.renameSync.bind(fs);
    let fails = 2;
    vi.spyOn(fs, 'renameSync').mockImplementation((src, dest) => {
      if (fails-- > 0) throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' });
      return real(src, dest);
    });
    await renameWithRetry(from, to);
    expect(fs.existsSync(to)).toBe(true);

    fs.mkdirSync(from);
    vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('resource busy or locked'), { code: 'EPERM' });
    });
    await expect(renameWithRetry(from, path.join(root, 'still-locked'), 3)).rejects.toThrow(/Could not move/);
  });
});
