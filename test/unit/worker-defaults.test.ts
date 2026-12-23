import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { ChatTask } from '../../src/api/types.js';
import { openChatTasksOverlay } from '../../src/state/chats.js';
import { openWorkerDefaults, workerLabel } from '../../src/state/worker-defaults.js';
import { update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const grok = agent('Grok');
const defaults = { model: '', effort: '', bots: { [grok.id]: { model: '', effort: '' } } };
const task: ChatTask = {
  id: 'abcdefgh1234', agentId: grok.id, parentThreadId: `agent:${grok.id}`, taskNumber: 1, threadId: 'ptask:abcdefgh1234',
  title: 'Write notes', originMessageId: 'o', prompt: 'Write notes', status: 'done', workspaceDir: '/tmp/t',
  summary: '', result: '', error: null, depth: 1, resumeAttempts: 0, maxResumes: 1,
  hadExternalSideEffect: false, awaitingHuman: 'none', wakeStatus: 'none', wakeMessageId: null,
  createdAt: NOW, startedAt: NOW, updatedAt: NOW, finishedAt: NOW,
  worker: { model: 'grok-4', effort: 'high', source: 'bot' },
};

describe('worker model and effort', () => {
  it('hides the screen when the server does not advertise worker-model', () => {
    const m = onlineModel([grok], { open: grok.id });
    const ctx = fakeCtx(() => m);
    openWorkerDefaults(m, ctx);
    expect(ctx.calls.some((c) => c.name === 'workerDefaults')).toBe(false);
  });

  it('edits the global worker model and shows the resolved worker on a task at 80x24', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    m.features.workerModel = true;
    m.features.parallelTasks = true;
    m.conn.health = { ...m.conn.health!, features: ['worker-model', 'parallel-tasks'] };
    m.chatTasks[`agent:${grok.id}`] = [task];
    const ctx = fakeCtx(() => m, {
      workerDefaults: defaults,
      putWorkerDefaults: { ...defaults, model: 'grok-4' },
      chatTasks: [task],
      chatTaskDetail: { task, steers: [], messages: [], files: [] },
    });
    openWorkerDefaults(m, ctx);
    await settle(ctx);
    expect(view(m).toText()).toContain('Global model');
    expect(view(m).toText().split('\n').every((line) => line.length <= 80)).toBe(true);
    update(m, { type: 'key', key: key('enter') }, ctx);
    for (const ch of 'grok-4') update(m, { type: 'key', key: printable(ch) }, ctx);
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'putWorkerDefaults')?.args[0]).toEqual({ model: 'grok-4' });
    m.overlays = [];
    openChatTasksOverlay(m, ctx, task.id, grok.id);
    await settle(ctx);
    expect(view(m).toText()).toContain('grok-4');
    expect(view(m).toText()).toContain('bot');
  });

  it('labels every resolved source', () => {
    fc.assert(fc.property(fc.constantFrom('task', 'bot', 'global', 'parent'), (source) => {
      expect(workerLabel({ model: 'm', effort: 'low', source })).toBe(`m · low · ${source}`);
    }), { numRuns: 8 });
  });
});
