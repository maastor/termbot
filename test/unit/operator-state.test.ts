import { setImmediate } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { AgentMessage } from '../../src/api/types.js';
import { switchChat } from '../../src/state/chats.js';
import { ed } from '../../src/state/editor.js';
import { activeThread } from '../../src/state/model.js';
import { checkOnboarding } from '../../src/state/onboarding.js';
import { act, loadAll, loadPanel, loadRun, onEvent, openAgent, update } from '../../src/state/update.js';
import { key } from '../../src/term/input.js';
import { panelItems } from '../../src/ui/panels.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, msg, onlineModel, settle } from '../helpers/fixtures.js';

const a = agent('Ada'), b = agent('Bob');
const image = { name: 'only-in-main.png', dataUrl: 'data:image/png;base64,AAAA', size: 3 };
const layered = { override: {}, agentOverride: { effort: 'high' }, effective: { providerId: 'demo', model: 'demo', effortLevels: ['low', 'high'] } };

function setup(responses: Record<string, unknown> = {}) {
  const m = onlineModel([a, b], { open: a.id, cols: 150, messages: { [a.id]: [] } });
  const ctx = fakeCtx(() => m, { agents: [a, b], get: layered, ...responses });
  const calls = (name: string) => ctx.calls.filter((c) => c.name === name);
  const press = (...keys: string[]) => {
    for (const id of keys) update(m, { type: 'key', key: key(id, {}, id.length === 1 ? id : undefined) }, ctx);
  };
  return { m, ctx, calls, press };
}

describe('startup and forms', () => {
  it('finishes provider selection before personalization and does not record a failed settings write', async () => {
    const { m, ctx, calls, press } = setup({
      providers: { providers: [{ id: 'mock', kind: 'mock' }], default: { provider: 'mock' } },
      get: { clis: [] }, onboarding: { needed: true }, putSettings: new ApiError(503, 'busy', 'try again'),
    });
    m.firstRun = true;
    loadAll(m, ctx);
    await settle(ctx);
    expect(m.overlays).toHaveLength(1);
    expect(m.overlays[0]).toMatchObject({ kind: 'picker', title: expect.stringContaining('termBot') });
    expect(calls('onboarding')).toHaveLength(0);
    press('enter');
    await settle(ctx);
    expect(m.local.onboarded).toBeFalsy();
    expect(m.toast?.text).toContain('try again');
    expect(m.overlays).toHaveLength(1);
    press('end', 'enter');
    await settle(ctx);
    expect(m.overlays.at(-1)).toMatchObject({ title: expect.stringContaining('Maestro') });
    expect(calls('putSettings')).toHaveLength(1);
  });

  it('does not pop a replacement dialog or double-submit an outstanding routine', async () => {
    const write = Promise.withResolvers<unknown>();
    const { m, ctx, calls, press } = setup({ createRoutine: write.promise });
    act(m, 'new-routine', ctx);
    press('n', 'tab', 'tab', 'p', 'enter', 'enter', 'escape');
    act(m, 'new-agent', ctx);
    write.resolve({});
    await settle(ctx);
    expect(calls('createRoutine')).toHaveLength(1);
    expect(m.overlays.at(-1)).toMatchObject({ kind: 'form', title: 'New bot' });
    expect(m.view).toBe('chat');
  });

  it('sends the selected template with a first bot name and does not announce unconfirmed creation', async () => {
    const { m, ctx, calls, press } = setup({
      onboarding: { needed: true, templates: [{ id: 'coder', name: 'Coder' }] },
      completeOnboarding: { status: 'done', wroteUserMd: true },
    });
    checkOnboarding(m, ctx);
    await settle(ctx);
    press('enter', 'tab', 'tab', 'tab', 'tab', 'A', 'enter');
    expect(m.overlays.at(-1)).toMatchObject({ kind: 'picker', items: [{ value: 'coder' }] });
    expect(calls('completeOnboarding')).toHaveLength(0);
    press('enter');
    await settle(ctx);
    expect(calls('completeOnboarding')[0].args[0]).toMatchObject({ template: 'coder', botName: 'A' });
    expect(m.toast?.text).toMatch(/not confirm/i);
  });
});

describe('scoped panels', () => {
  it('rejects skills until this bot loads and treats cancelling the editor as no write', async () => {
    const pending = Promise.withResolvers<unknown>();
    const skill = { name: 'ada-only', scope: 'bot', description: '', body: 'old' };
    const { m, ctx, calls, press } = setup({ botSkills: (id: string) => id === a.id ? [skill] : pending.promise });
    m.features.identity = true;
    act(m, 'view-skills', ctx);
    await settle(ctx);
    press('n', 's', 'enter');
    await settle(ctx);
    expect(calls('saveBotSkill')).toHaveLength(0);
    openAgent(m, b.id, ctx);
    act(m, 'view-skills', ctx);
    press('x', 'y');
    pending.resolve([]);
    await settle(ctx);
    expect(calls('deleteBotSkill')).toHaveLength(0);
    expect(m.panels.skills).toEqual([]);
  });

  it('discards a late directory result, including its ability to delete a row', async () => {
    const old = Promise.withResolvers<unknown>();
    const { m, ctx, calls, press } = setup({ workspace: (path: string) => path === 'old' ? old.promise : { type: 'dir', path, entries: [] } });
    m.panels.filesPath = 'old';
    act(m, 'view-files', ctx);
    m.panels.filesPath = 'new';
    loadPanel(m, ctx);
    await setImmediate();
    old.resolve({ type: 'dir', path: 'old', entries: [{ name: 'wrong', dir: false, size: 0, mtime: 1 }] });
    await settle(ctx);
    press('x', 'y');
    expect(calls('deleteFile')).toHaveLength(0);
    expect(m.panels.files?.path).toBe('new');
  });

  it('cannot issue a full-layer PUT based on another chat or reopen a dismissed picker', async () => {
    const providers = Promise.withResolvers<unknown>();
    const { m, ctx, calls, press } = setup({ providers: providers.promise });
    m.features.multipleChats = true;
    loadRun(m, a.id, ctx);
    await settle(ctx);
    act(m, 'run-settings', ctx);
    press('enter', 'escape');
    providers.resolve({ providers: [] });
    await settle(ctx);
    expect(m.overlays).toHaveLength(0);
    switchChat(m, a.id, 'side', ctx);
    act(m, 'pick-effort', ctx);
    press('enter');
    await settle(ctx);
    expect(calls('put')).toHaveLength(0);
    act(m, 'pick-effort', ctx);
    press('down', 'enter');
    expect(calls('put')).toHaveLength(1);
  });

  it('keeps header actions on the displayed chat when the sidebar cursor points elsewhere', () => {
    const { m, ctx } = setup();
    m.focus = 'bots'; m.botCursor = b.id;
    m.features.multipleChats = true;
    const hit = view(m).hits.regions.find((r) => r.action.kind === 'header-chats')!;
    update(m, { type: 'mouse', action: 'down', button: 0, x: hit.rect.x, y: hit.rect.y }, ctx);
    expect(m.overlays.at(-1)).toMatchObject({ kind: 'chats', agentId: a.id });
  });

  it('keeps a panel on focus changes and rejects a delayed global model picker after navigation', async () => {
    const models = Promise.withResolvers<unknown>();
    const { m, ctx, press, calls } = setup({ providers: { providers: [{ id: 'demo', label: 'Demo' }], default: { provider: 'demo', model: 'demo' } }, providerModels: models.promise });
    act(m, 'view-settings', ctx);
    await setImmediate();
    press('tab', 'tab');
    expect(m.view).toBe('settings');
    expect(m.focus).toBe('chat');
    m.panels.idx = panelItems(m).findIndex((row) => row.key === 'demo');
    press('m', 'escape');
    expect(calls('providerModels')).toHaveLength(1);
    models.resolve(['one']);
    await settle(ctx);
    expect(m.view).toBe('chat');
    expect(m.overlays).toHaveLength(0);
  });
});

describe('thread-owned drafts', () => {
  it('does not recall a side chat prompt into Main or attach late files to the wrong bot', async () => {
    const { m, ctx, press } = setup();
    m.features.multipleChats = m.features.parallelTasks = true;
    switchChat(m, a.id, 'side', ctx);
    m.input = ed('private'); press('enter');
    await settle(ctx);
    act(m, 'attach-file', ctx);
    press('a', 'enter');
    switchChat(m, a.id, 'main', ctx);
    await settle(ctx);
    press('up');
    expect(m.input.text).toBe('');
    expect(m.attachments).toEqual([]);
    switchChat(m, a.id, 'side', ctx);
    press('up');
    expect(m.input.text).toBe('private');
    expect(m.attachments.map((x) => x.name)).toEqual(['a']);
  });
  it('restores attachments and text only to the failed thread and warns on uncertain delivery', async () => {
    const send = Promise.withResolvers<unknown>();
    const { m, ctx, press } = setup({ send: send.promise });
    m.features.multipleChats = true;
    m.input = ed('a'); m.attachments = [image];
    press('enter');
    switchChat(m, a.id, 'side', ctx);
    press('b');
    send.reject(new ApiError(0, 'offline', 'timed out'));
    await settle(ctx);
    expect(m.input.text).toBe('b');
    expect(m.attachments).toEqual([]);
    expect(m.toast?.text).toMatch(/uncertain|unknown/i);
    switchChat(m, a.id, 'main', ctx);
    expect(m.input.text).toBe('a');
    expect(m.attachments).toEqual([image]);
    press('enter');
    expect(m.overlays.at(-1)).toMatchObject({ kind: 'confirm' });
  });

  it('keeps a newer draft and retries only the rejected payload once', async () => {
    const send = Promise.withResolvers<unknown>();
    const { m, ctx, press, calls } = setup({ send: send.promise });
    m.features.parallelTasks = true;
    m.input = ed('first'); m.attachments = [image];
    press('enter');
    m.input = ed('next');
    send.reject(new ApiError(400, 'bad', 'rejected'));
    await settle(ctx);
    act(m, 'retry', ctx); act(m, 'retry', ctx);
    expect(calls('send')).toHaveLength(2);
    expect(calls('send')[1].args).toEqual(calls('send')[0].args);
    expect(m.input.text).toBe('next');
  });

  it('does not send the current draft image when retrying a past text message', () => {
    const { m, ctx, calls } = setup();
    m.threads[activeThread(m)!].messages = [msg(a, 'user', 'previous')];
    m.input = ed('private'); m.attachments = [image];
    act(m, 'retry', ctx);
    expect(calls('send')[0].args).toEqual([a.id, 'previous', []]);
    expect(m.attachments).toEqual([image]);
  });

  it('routes Q to Main, leaves existing drafts intact and ignores finished questions', () => {
    const { m, ctx } = setup();
    m.features.multipleChats = true;
    m.features.messagingV2 = true;
    m.input = ed('keep me');
    switchChat(m, a.id, 'side', ctx);
    m.input = ed('side');
    const question = { id: 'q', intent: 'question', replyTo: 'root', workThreadId: `agent:${a.id}`, status: 'queued', fromAgentId: b.id, toAgentId: a.id } as AgentMessage;
    m.agentMessages = [question];
    act(m, 'answer-question', ctx);
    expect(activeThread(m)).toBe(`agent:${a.id}`);
    expect(m.input.text).toBe('keep me');
    m.input = ed('');
    onEvent(m, { type: 'agent_message.updated', agentMessage: { ...question, status: 'replied' } }, ctx);
    act(m, 'answer-question', ctx);
    expect(m.input.text).toBe('');
  });

  it('a second Ctrl+C exits without issuing a second stop before its SSE acknowledgement', () => {
    const { m, press, calls, ctx } = setup();
    m.running.add(activeThread(m)!);
    press('ctrl+c', 'ctrl+c');
    expect(calls('stop')).toHaveLength(1);
    expect(ctx.quitCode).toBe(0);
  });
});
