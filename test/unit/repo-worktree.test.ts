import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { ChatTask, RepositoryWorkspace } from '../../src/api/types.js';
import { commands } from '../../src/state/commands.js';
import { openRepoTasks } from '../../src/state/repo-task.js';
import { act, onEvent, update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { helpLines } from '../../src/ui/overlays.js';
import { panelItems } from '../../src/ui/panels.js';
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

  it('states plain workspace facts without clipping at 80x24', async () => {
    const { ctx, press, screen } = session();
    await settle(ctx);
    press('w');
    await settle(ctx);
    const out = screen();
    expect(out).toContain('Allow-lists repos for all bots on this server, no restart.');
    expect(out).toContain('Normal chat is unchanged; bots touch repos only in a repo task.');
    expect(out).toContain('Isolated git worktree: source checkout untouched, cannot push.');
    expect(out).toContain('Start repo task');
    expect(out.split('\n').every((line) => line.length <= 80)).toBe(true);
  });

  it('shows exact post-registration parity copy and survives repositories_changed', async () => {
    const registered: RepositoryWorkspace = {
      id: 'ws2',
      path: '/srv/projects',
      kind: 'folder',
      repositories: [
        { id: 'alpha', name: 'alpha' },
        { id: 'beta', name: 'beta' },
      ],
    };
    const workspaces: RepositoryWorkspace[] = [
      { id: 'ws1', path: '/srv/repos', kind: 'folder', repositories: [{ id: 'demo', name: 'demo' }] },
    ];
    const { m, ctx, press, screen } = session({
      repositoryWorkspaces: () => ({ workspaces: [...workspaces] }),
      registerRepositoryWorkspace: () => {
        workspaces.push(registered);
        return { workspace: registered };
      },
    });
    await settle(ctx);
    press('w');
    await settle(ctx);
    press('n');
    for (const ch of '/srv/projects') press(ch);
    press('enter');
    await settle(ctx);

    const beforeEvent = screen();
    expect(beforeEvent).toContain('Registered. These repos are now available to all bots.');
    expect(beforeEvent).toContain('Chat is unchanged. Start a repo task to work on a repo.');
    expect(beforeEvent).toContain('No restart. Isolated git worktree: source untouched, cannot push.');
    expect(beforeEvent).toContain('Path: /srv/projects');
    expect(beforeEvent).toContain('Start repo task');
    expect(beforeEvent.split('\n').every((line) => line.length <= 80)).toBe(true);

    // Immediate SSE repositories_changed event must not clobber the confirmation view.
    onEvent(m, { type: 'repositories_changed' }, ctx);
    await settle(ctx);
    const afterEvent = screen();
    expect(afterEvent).toContain('Registered. These repos are now available to all bots.');
    expect(afterEvent).toContain('Chat is unchanged. Start a repo task to work on a repo.');
    expect(afterEvent).toContain('Path: /srv/projects');
    expect(afterEvent).toContain('alpha');
    expect(afterEvent).toContain('beta');
  });

  it('lists discovered git repos after registration and wires Start repo task into repo-task flow', async () => {
    const registered: RepositoryWorkspace = {
      id: 'ws2',
      path: '/srv/projects',
      kind: 'folder',
      repositories: [
        { id: 'alpha', name: 'alpha' },
        { id: 'beta', name: 'beta' },
      ],
    };
    const { ctx, press, screen, calls } = session({
      repositoryOptions: {
        repositories: ['alpha', 'beta'],
        blocked: null,
        modes: {
          alpha: { worktree: true, default: 'worktree' },
          beta: { worktree: true, default: 'worktree' },
        },
      },
      registerRepositoryWorkspace: { workspace: registered },
      startRepositoryTask: {
        task: {
          ...task,
          id: 'task-beta-001',
          taskNumber: 4,
          status: 'queued',
          prompt: 'Add unit tests',
          repository: { id: 'beta', branch: 'maestro/task-beta-001', baseCommit: 'b'.repeat(40), mode: 'worktree' },
        },
      },
    });
    await settle(ctx);
    press('w');
    await settle(ctx);
    press('n');
    for (const ch of '/srv/projects') press(ch);
    press('enter');
    await settle(ctx);

    const out = screen();
    expect(out).toContain('alpha');
    expect(out).toContain('beta');
    expect(out.match(/Start repo task/g)?.length ?? 0).toBeGreaterThanOrEqual(2);

    // Select second repo (beta) and start a repo task through checkout-mode picker + prompt form.
    press('down', 'enter');
    await settle(ctx);
    expect(calls('repositoryOptions').at(-1)?.args).toEqual([a.id, chatId]);
    // Confirm default checkout mode (worktree).
    press('enter');
    for (const ch of 'Add unit tests') press(ch);
    press('enter');
    await settle(ctx);
    expect(calls('startRepositoryTask')[0]?.args).toEqual([a.id, chatId, 'beta', 'Add unit tests', 'worktree']);
  });

  it('exposes Repository workspaces via /workspaces, command palette, 8 Settings, and help', async () => {
    const m = onlineModel([a], { open: a.id, cols: 80, rows: 24 });
    m.features.repositoryWorkspaces = true;
    const ctx = fakeCtx(() => m, {
      repositoryWorkspaces: { workspaces: [{ id: 'ws1', path: '/srv/repos', kind: 'folder', repositories: [{ id: 'demo', name: 'demo' }] }] },
    });
    const press = (...ids: string[]) => { for (const k of ids) update(m, { type: 'key', key: k.length === 1 ? printable(k) : key(k) }, ctx); };

    // 1. /workspaces slash command
    for (const ch of '/workspaces') press(ch);
    press('enter');
    await settle(ctx);
    expect(m.overlays.at(-1)).toMatchObject({ kind: 'admin', a: { screen: 'repository-workspaces' } });
    press('escape');
    expect(m.overlays).toHaveLength(0);

    // 2. Command palette entry
    const paletteCmd = commands(m).find((c) => c.id === 'repo-workspaces');
    expect(paletteCmd).toBeDefined();
    expect(paletteCmd?.key).toBe('/workspaces');
    act(m, 'repo-workspaces', ctx);
    await settle(ctx);
    expect(m.overlays.at(-1)).toMatchObject({ kind: 'admin', a: { screen: 'repository-workspaces' } });
    press('escape');
    expect(m.overlays).toHaveLength(0);

    // 3. 8 Settings entry (:open-workspaces)
    m.view = 'settings';
    m.focus = 'chat';
    const items = panelItems(m);
    const wsIdx = items.findIndex((it) => it.key === ':open-workspaces');
    expect(wsIdx).toBeGreaterThan(0);
    expect(items[wsIdx].header).toBe(false);
    m.panels.idx = wsIdx;
    press('enter');
    await settle(ctx);
    expect(m.overlays.at(-1)).toMatchObject({ kind: 'admin', a: { screen: 'repository-workspaces' } });

    // 4. Help overlay includes /workspaces and Workspaces
    const helpText = helpLines(m, 72).map((l) => l.map((s) => s.text).join('')).join('\n');
    expect(helpText).toContain('/workspaces');
    expect(helpText).toContain('Workspaces');
  });
});
