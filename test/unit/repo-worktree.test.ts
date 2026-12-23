import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { ChatTask } from '../../src/api/types.js';
import { openRepoTasks } from '../../src/state/repo-task.js';
import { update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const a = agent('Alex');
const chatId = '123456789abc';
const id = 'abcdefgh1234';
const task: ChatTask = {
  id, agentId: a.id, parentThreadId: `chat:${chatId}`, taskNumber: 2, threadId: `ptask:${id}`,
  title: 'demo · Fix output', originMessageId: 'origin', prompt: 'Fix output', status: 'done',
  repository: { id: 'demo', branch: `maestro/${id}`, baseCommit: 'a'.repeat(40), mode: 'worktree' },
  workspaceDir: `/test/tasks/${id}`, summary: '', result: '', error: null, depth: 1, resumeAttempts: 0, maxResumes: 1,
  hadExternalSideEffect: false, awaitingHuman: 'none', wakeStatus: 'none', wakeMessageId: null,
  createdAt: NOW, startedAt: NOW, updatedAt: NOW, finishedAt: NOW,
};

function session(extra: Record<string, unknown> = {}) {
  const m = onlineModel([a], { open: a.id, cols: 80, rows: 24 });
  m.features.multipleChats = true;
  m.features.parallelTasks = true;
  m.features.repositoryWorktree = true;
  m.features.repositoryWorkspaces = true;
  m.local.selectedChat[a.id] = chatId;
  const ctx = fakeCtx(() => m, {
    repositoryOptions: { repositories: ['demo'], blocked: null, modes: { demo: { worktree: true, default: 'worktree' } } },
    chatTasks: [task],
    repositoryWorkspaces: { workspaces: [{ id: 'ws1', path: '/srv/repos', kind: 'folder', repositories: [{ id: 'demo', name: 'demo' }] }] },
    registerRepositoryWorkspace: { workspace: { id: 'ws2', path: '/srv/other', kind: 'repo', repositories: [] } },
    removeRepositoryWorkspace: { ok: true },
    cleanupRepositoryTask: { ok: true, removed: true },
    startRepositoryTask: { task: { ...task, status: 'queued', taskNumber: 3 } },
    ...extra,
  });
  const press = (...ids: string[]) => { for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx); };
  openRepoTasks(m, ctx);
  return { m, ctx, press, screen: () => view(m).toText(), calls: (name: string) => ctx.calls.filter((c) => c.name === name) };
}

describe('repository worktrees and workspaces', () => {
  it('shows task mode, registers a workspace, and cleans a finished worktree at 80x24', async () => {
    const { m, ctx, press, screen, calls } = session();
    await settle(ctx);
    expect(screen()).toContain('worktree');
    expect(screen().split('\n').every((line) => line.length <= 80)).toBe(true);
    press('w');
    await settle(ctx);
    expect(screen()).toContain('/srv/repos');
    press('n');
    for (const ch of '/srv/other') press(ch);
    press('enter');
    await settle(ctx);
    expect(calls('registerRepositoryWorkspace')[0]?.args).toEqual(['/srv/other']);
    press('escape');
    press('c');
    await settle(ctx);
    expect(calls('cleanupRepositoryTask')[0]?.args).toEqual([a.id, chatId, id]);
    void m;
  });

  it('starts with the worktree default when the server supports it', async () => {
    const { ctx, press, calls } = session({ chatTasks: [] });
    await settle(ctx);
    press('n', 'enter');
    expect(view).toBeTruthy();
    press('enter');
    for (const ch of 'Fix output') press(ch);
    press('enter');
    await settle(ctx);
    expect(calls('startRepositoryTask')[0]?.args).toEqual([a.id, chatId, 'demo', 'Fix output', 'worktree']);
  });

  it('does not offer cleanup for clone tasks', async () => {
    await fc.assert(fc.asyncProperty(fc.constantFrom('clone' as const, undefined), async (mode) => {
      const clone = { ...task, repository: { ...task.repository!, mode } };
      const { ctx, press } = session({ chatTasks: [clone] });
      await settle(ctx);
      press('c');
      expect(ctx.calls.filter((c) => c.name === 'cleanupRepositoryTask')).toHaveLength(0);
    }), { numRuns: 4 });
  });
});
