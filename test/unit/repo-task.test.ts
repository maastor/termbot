import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import type { ChatTask, RepositoryReview } from '../../src/api/types.js';
import { adminOverlay } from '../../src/state/admin.js';
import { openRepoTasks } from '../../src/state/repo-task.js';
import { update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const a = agent('Alex'), b = agent('Bob');
const chatId = '123456789abc';
const id = 'abcdefgh1234';
const task: ChatTask = {
  id, agentId: a.id, parentThreadId: `chat:${chatId}`, taskNumber: 2, threadId: `ptask:${id}`,
  title: 'demo · Fix output', originMessageId: 'origin', prompt: 'Fix output', status: 'running',
  repository: { id: 'demo', branch: `maestro/${id}`, baseCommit: 'a'.repeat(40) }, workspaceDir: `/test/tasks/${id}`,
  summary: '', result: '', error: null, depth: 1, resumeAttempts: 0, maxResumes: 1,
  hadExternalSideEffect: false, awaitingHuman: 'none', wakeStatus: 'none', wakeMessageId: null,
  createdAt: NOW, startedAt: NOW, updatedAt: NOW, finishedAt: null,
};
const review: RepositoryReview = {
  taskId: id, changes: [{ status: 'M', path: 'code.txt' }], diff: '-old\n+new\x1b[31m\n', checks: 'unknown', pullRequest: null,
  commands: [{ command: 'test -f missing', status: 'ok', exitCode: 1, output: 'exit_code: 1', createdAt: NOW }],
};

function session(responses: Record<string, unknown> = {}) {
  const m = onlineModel([a, b], { open: a.id, cols: 80, rows: 24 });
  m.features.multipleChats = true;
  m.features.parallelTasks = true;
  m.local.selectedChat[a.id] = chatId;
  const ctx = fakeCtx(() => m, {
    repositoryOptions: { repositories: ['demo'], blocked: null }, chatTasks: [task],
    chatTaskDetail: { task, steers: [], messages: [], files: [] }, repositoryReview: review, ...responses,
  });
  const press = (...ids: string[]) => {
    for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx);
  };
  openRepoTasks(m, ctx);
  return { m, ctx, press, screen: () => view(m).toText(), calls: (name: string) => ctx.calls.filter((c) => c.name === name) };
}

describe('repository task panel', () => {
  it('selects only a configured ID, captures its original chat, and submits once', async () => {
    const pending = Promise.withResolvers<{ task: ChatTask }>();
    const { m, ctx, press, screen, calls } = session({ startRepositoryTask: pending.promise });
    await settle(ctx);
    expect(screen()).toContain('n new');
    press('n');
    expect(screen()).toContain('demo');
    press('enter');
    m.openId = b.id;
    update(m, { type: 'paste', text: 'Fix output' }, ctx);
    press('enter', 'enter');
    expect(calls('startRepositoryTask').map((c) => c.args)).toEqual([[a.id, chatId, 'demo', 'Fix output']]);
    pending.resolve({ task });
    await settle(ctx);
    expect(m.overlays.at(-1)?.kind).toBe('admin');
    expect(screen()).toContain('#2 running');
    expect(calls('send')).toHaveLength(0);
  });

  it('reviews a stable row across updates, reports a failed command without inventing CI, and steers that task', async () => {
    let rows = [task, { ...task, id: 'other', agentId: b.id }, { ...task, id: 'plain', repository: undefined }];
    const { m, ctx, press, calls, screen } = session({ chatTasks: () => rows, steerChatTask: { task } });
    await settle(ctx);
    expect(adminOverlay(m)?.rows.map((r) => r.id)).toEqual([id]);
    rows = [{ ...task, id: 'abcdefgh1235', taskNumber: 3 }, task];
    press('r');
    await settle(ctx);
    expect(adminOverlay(m)?.idx).toBe(1);
    press('enter');
    await settle(ctx);
    expect(screen()).toContain(`maestro/${id}`);
    press('y');
    for (const text of ['PR not linked', 'Checks unknown', 'exit 1', 'M code.txt', '-old\n+new']) expect(ctx.copied[0]).toContain(text);
    expect(ctx.copied[0]).not.toContain('\x1b');
    expect(calls('repositoryReview')[0].args).toEqual([a.id, chatId, id]);
    press('escape', 's');
    update(m, { type: 'paste', text: 'Cover edge cases' }, ctx);
    press('enter');
    await settle(ctx);
    expect(calls('steerChatTask')[0].args).toEqual([a.id, chatId, id, 'Cover edge cases', 'steer']);
  });

  it('records terminal feedback without steering or running the task again', async () => {
    const finished = { ...task, status: 'done' };
    const { m, ctx, press, calls, screen } = session({
      chatTasks: [finished], saveRepositoryNote: { ok: true },
      chatTaskDetail: { task: finished, steers: [], messages: [{ meta: { kind: 'repository_review' }, content: 'Review the edge case' }] },
    });
    await settle(ctx);
    press('s');
    expect(screen()).toContain('Review note');
    update(m, { type: 'paste', text: 'Review the edge case' }, ctx);
    press('enter');
    await settle(ctx);
    expect(calls('saveRepositoryNote')[0].args).toEqual([a.id, chatId, id, 'Review the edge case']);
    expect(calls('steerChatTask')).toHaveLength(0);
    expect(calls('startRepositoryTask')).toHaveLength(0);
    press('enter');
    await settle(ctx);
    press('y');
    expect(ctx.copied[0]).toContain('Review notes\nReview the edge case');
  });

  it('will not start for guests or missing configuration and tolerates older servers', async () => {
    for (const options of [
      { repositories: [], blocked: null }, { repositories: ['demo'], blocked: 'Requires This machine' },
      new ApiError(404, 'not_found', 'unavailable'),
    ]) {
      const { m, ctx, press, calls } = session({ repositoryOptions: options });
      await settle(ctx);
      press('n');
      expect(m.overlays.at(-1)?.kind).toBe('admin');
      expect(calls('startRepositoryTask')).toHaveLength(0);
    }
  });

  it('does not reopen a dismissed review or show another task’s diff', async () => {
    const pending = Promise.withResolvers<RepositoryReview>();
    const { m, ctx, press, screen } = session({ repositoryReview: pending.promise });
    await settle(ctx);
    press('enter', 'escape');
    pending.resolve({ ...review, taskId: 'wrong' });
    await settle(ctx);
    expect(m.overlays.at(-1)?.kind).toBe('admin');
    press('enter');
    await settle(ctx);
    expect(screen()).toContain('Task changed');
    expect(screen()).not.toContain('code.txt');
  });

  it('uses scoped API URLs and sends no path, branch, or computer', async () => {
    const requests: unknown[] = [];
    const api = new Api({
      baseUrl: 'http://local.invalid', fetchImpl: async (url, init) => {
        requests.push([init?.method, String(url), init?.body && JSON.parse(String(init.body))]);
        return new Response('{}');
      },
    });
    await api.repositoryOptions(a.id, chatId);
    await api.startRepositoryTask(a.id, chatId, 'demo', 'Fix output');
    await api.repositoryReview(a.id, chatId, id);
    await api.saveRepositoryNote(a.id, chatId, id, 'A note');
    const base = `http://local.invalid/api/agents/${a.id}/chats/${chatId}`;
    expect(requests).toEqual([
      ['GET', `${base}/repositories`, undefined],
      ['POST', `${base}/repository-tasks`, { repositoryId: 'demo', prompt: 'Fix output' }],
      ['GET', `${base}/tasks/${id}/review`, undefined],
      ['POST', `${base}/tasks/${id}/review`, { content: 'A note' }],
    ]);
  });
});
