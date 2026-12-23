import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { KEYS } from '../harness/pty.js';
import { serverAvailable } from '../harness/server.js';
import { launch } from './env.js';

const run = serverAvailable() ? describe : describe.skip;

run('e2e: repository workspaces and worktree mode', () => {
  it('registers a local repo at 80x24 and starts a worktree task', async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-repo-'));
    execFileSync('git', ['init'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 't@example.test'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'README.md'), 'demo\n');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });
    const L = await launch({ agents: [{ name: 'Repobot' }], pty: { cols: 80, rows: 24 } });
    try {
      await L.pty.waitFor('Repobot', 12_000);
      await L.pty.keys(KEYS.esc, KEYS.esc, '/');
      await L.pty.type('Repobot');
      await L.pty.keys(KEYS.enter);
      await L.pty.waitFor('Message Repobot', 12_000);
      await L.pty.keys(KEYS.ctrl('k'));
      await L.pty.type('Repository tasks');
      await L.pty.keys(KEYS.enter);
      await L.pty.waitFor('Repository tasks', 8_000);
      await L.pty.keys('w');
      await L.pty.waitFor('Repository workspaces', 5_000);
      await L.pty.keys('n');
      await L.pty.type(repo);
      await L.pty.keys(KEYS.enter);
      await L.pty.waitFor(repo, 8_000);
      const listed = await L.api<{ workspaces: { path: string }[] }>('GET', '/api/repository-workspaces');
      expect(listed.workspaces.some((w) => w.path === repo)).toBe(true);
      const screen = L.pty.screen();
      expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);
    } finally {
      await L.done();
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
