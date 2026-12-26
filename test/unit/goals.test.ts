import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import type { Goal, GoalActivity, GoalDetailResponse, GoalsListResponse } from '../../src/api/types.js';
import { commands } from '../../src/state/commands.js';
import { termbotSlashCommands } from '../../src/state/composer.js';
import {
  formatGoalDetail,
  formatGoalRow,
  nextGoalStatus,
  openGoals,
} from '../../src/state/goals.js';
import { act, onEvent, update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const grok = agent('Grok');

const sampleGoals: Goal[] = [
  {
    id: 'goal-1',
    title: 'Ship durable goals',
    objective: 'Implement full termBot goals parity',
    status: 'active',
    progressNotes: 'API contract reviewed',
    nextActions: ['Add client methods', 'Add overlay tests'],
    agentId: grok.id,
    activityCount: 1,
    createdAt: NOW - 86_400_000 * 2,
    updatedAt: NOW - 3_600_000,
  },
  {
    id: 'goal-2',
    title: 'Audit prompts',
    objective: '',
    status: 'paused',
    progressNotes: '',
    nextActions: [],
    agentId: null,
    activityCount: 0,
    createdAt: NOW - 86_400_000 * 5,
    updatedAt: NOW - 86_400_000,
  },
  {
    id: 'goal-3',
    title: 'Archive old notes',
    objective: '',
    status: 'done',
    progressNotes: '',
    nextActions: [],
    agentId: null,
    activityCount: 2,
    createdAt: NOW - 86_400_000 * 9,
    updatedAt: NOW - 86_400_000 * 3,
  },
];

const sampleList: GoalsListResponse = {
  goals: sampleGoals,
  total: 3,
  limit: 50,
  offset: 0,
  proactive: false,
};

const sampleActivity: GoalActivity[] = [
  {
    id: 'act-1',
    goalId: 'goal-1',
    kind: 'note',
    summary: 'Wired API client and overlay',
    actor: 'user',
    createdAt: NOW - 30_000,
  },
];

const sampleDetail: GoalDetailResponse = {
  ...sampleGoals[0],
  activity: sampleActivity,
  proactive: false,
};

describe('Api goals methods & absent-endpoint handling', () => {
  function mockFetch(routes: Record<string, { status: number; body: unknown }>) {
    const seen: { method: string; path: string; header: string | null; body: unknown }[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const u = new URL(url);
      const headers = new Headers(init?.headers);
      const rawBody = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      seen.push({
        method: init?.method ?? 'GET',
        path: u.pathname + u.search,
        header: headers.get('x-maestro'),
        body: rawBody,
      });
      const hit = routes[u.pathname] ?? { status: 404, body: { error: 'Not found', code: 'http_404' } };
      return new Response(JSON.stringify(hit.body), {
        status: hit.status,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    return { fetchImpl, seen };
  }

  it('calls goals list, detail, create, update, delete, and activity endpoints with exact params and body keys', async () => {
    const { fetchImpl, seen } = mockFetch({
      '/api/goals': { status: 200, body: sampleList },
      '/api/goals/goal-1': { status: 200, body: sampleDetail },
      '/api/goals/goal-1/activity': {
        status: 200,
        body: { goalId: 'goal-1', activity: sampleActivity, total: 1, limit: 10, offset: 0 },
      },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });

    expect(await api.goals()).toEqual(sampleList);
    expect(await api.goals({ status: 'active', agentId: grok.id, q: 'ship', limit: 25, offset: 5 })).toEqual(sampleList);
    expect(await api.goal('goal-1')).toEqual(sampleDetail);
    await api.createGoal({ title: 'New goal', objective: undefined, status: 'active' });
    await api.updateGoal('goal-1', { status: 'paused', objective: undefined });
    await api.deleteGoal('goal-1');
    await api.goalActivity('goal-1', { limit: 10, offset: 0 });
    await api.addGoalActivity('goal-1', { summary: 'Did work', kind: 'note', actor: undefined });

    expect(seen).toEqual([
      { method: 'GET', path: '/api/goals', header: '1', body: undefined },
      { method: 'GET', path: `/api/goals?status=active&agentId=${encodeURIComponent(grok.id)}&q=ship&limit=25&offset=5`, header: '1', body: undefined },
      { method: 'GET', path: '/api/goals/goal-1', header: '1', body: undefined },
      { method: 'POST', path: '/api/goals', header: '1', body: { title: 'New goal', status: 'active' } },
      { method: 'PATCH', path: '/api/goals/goal-1', header: '1', body: { status: 'paused' } },
      { method: 'DELETE', path: '/api/goals/goal-1', header: '1', body: undefined },
      { method: 'GET', path: '/api/goals/goal-1/activity?limit=10&offset=0', header: '1', body: undefined },
      { method: 'POST', path: '/api/goals/goal-1/activity', header: '1', body: { summary: 'Did work', kind: 'note' } },
    ]);
  });

  it('normalizes raw array responses for goals() list', async () => {
    const { fetchImpl } = mockFetch({
      '/api/goals': { status: 200, body: [sampleGoals[0]] },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });
    expect(await api.goals({ limit: 20, offset: 0 })).toEqual({
      goals: [sampleGoals[0]],
      total: 1,
      limit: 20,
      offset: 0,
      proactive: false,
    });
  });

  it('returns null when absent/unavailable (404 http_404, 405, 503 unavailable), preserves 404 not_found on item endpoints, and propagates 500', async () => {
    const missing404 = mockFetch({});
    const api404 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: missing404.fetchImpl });
    expect(await api404.goals()).toBeNull();
    expect(await api404.goal('goal-1')).toBeNull();
    expect(await api404.goalActivity('goal-1')).toBeNull();

    const missing405 = mockFetch({
      '/api/goals': { status: 405, body: { error: 'Method not allowed' } },
      '/api/goals/goal-1': { status: 405, body: { error: 'Method not allowed' } },
      '/api/goals/goal-1/activity': { status: 405, body: { error: 'Method not allowed' } },
    });
    const api405 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: missing405.fetchImpl });
    expect(await api405.goals()).toBeNull();
    expect(await api405.goal('goal-1')).toBeNull();
    expect(await api405.goalActivity('goal-1')).toBeNull();

    const unavail503 = mockFetch({
      '/api/goals': { status: 503, body: { error: 'Goals disabled', code: 'unavailable' } },
      '/api/goals/goal-1': { status: 503, body: { error: 'Goals disabled', code: 'unavailable' } },
      '/api/goals/goal-1/activity': { status: 503, body: { error: 'Goals disabled', code: 'unavailable' } },
    });
    const api503 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: unavail503.fetchImpl });
    expect(await api503.goals()).toBeNull();
    expect(await api503.goal('goal-1')).toBeNull();
    expect(await api503.goalActivity('goal-1')).toBeNull();

    const notFoundItem = mockFetch({
      '/api/goals/missing': { status: 404, body: { error: 'Goal not found', code: 'not_found' } },
      '/api/goals/missing/activity': { status: 404, body: { error: 'Goal not found', code: 'not_found' } },
    });
    const apiNotFound = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: notFoundItem.fetchImpl });
    await expect(apiNotFound.goal('missing')).rejects.toThrow('Goal not found');
    await expect(apiNotFound.goalActivity('missing')).rejects.toThrow('Goal not found');

    const fail = mockFetch({
      '/api/goals': { status: 500, body: { error: 'Goals boom' } },
      '/api/goals/goal-1': { status: 500, body: { error: 'Goal detail boom' } },
      '/api/goals/goal-1/activity': { status: 500, body: { error: 'Activity boom' } },
    });
    const apiFail = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: fail.fetchImpl });
    await expect(apiFail.goals()).rejects.toThrow('Goals boom');
    await expect(apiFail.goal('goal-1')).rejects.toThrow('Goal detail boom');
    await expect(apiFail.goalActivity('goal-1')).rejects.toThrow('Activity boom');
  });
});

describe('goals formatting', () => {
  it('cycles statuses and formats rows and details', () => {
    expect(nextGoalStatus('active')).toBe('paused');
    expect(nextGoalStatus('paused')).toBe('done');
    expect(nextGoalStatus('done')).toBe('active');

    const activeRow = formatGoalRow(sampleGoals[0], NOW, 'Grok');
    expect(activeRow.tone).toBe('ok');
    expect(activeRow.label).toBe('Ship durable goals');
    expect(activeRow.detail).toContain('active');
    expect(activeRow.detail).toContain('Grok');
    expect(activeRow.detail).toContain('1 note');

    const pausedRow = formatGoalRow(sampleGoals[1], NOW);
    expect(pausedRow.tone).toBe('warn');
    expect(pausedRow.detail).toContain('0 notes');

    const doneRow = formatGoalRow(sampleGoals[2], NOW);
    expect(doneRow.tone).toBe('dim');
    expect(doneRow.detail).toContain('2 notes');

    const detail = formatGoalDetail(sampleDetail, { now: NOW, agentName: 'Grok' });
    expect(detail).toContain('ID:              goal-1');
    expect(detail).toContain('Title:           Ship durable goals');
    expect(detail).toContain('Status:          active');
    expect(detail).toContain('Bot:             Grok');
    expect(detail).toContain('Proactive:       off');
    expect(detail).toContain('Objective');
    expect(detail).toContain('Implement full termBot goals parity');
    expect(detail).toContain('Progress notes');
    expect(detail).toContain('API contract reviewed');
    expect(detail).toContain('Next actions');
    expect(detail).toContain('  - Add client methods');
    expect(detail).toContain('Activity (1)');
    expect(detail).toContain('[note] user: Wired API client and overlay');
  });
});

describe('goals overlay, slash commands & CRUD flows', () => {
  it('registers goals in command palette and slash commands, opens via /goals, /GOAL, /goals active, and palette action', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    expect(commands(m).some((c) => c.id === 'goals')).toBe(true);
    expect(termbotSlashCommands().some((c) => c.name === 'goals')).toBe(true);

    const ctx = fakeCtx(() => m, { goals: sampleList });
    m.input = { text: '/goals', cursor: 6 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const screen = view(m).toText();
    expect(screen).toContain('Goals');
    expect(screen).toContain('Ship durable goals');
    expect(screen).toContain('proactive: off');
    expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);

    update(m, { type: 'key', key: key('escape') }, ctx);
    m.input = { text: '/GOAL', cursor: 5 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(m.overlays.at(-1)?.kind).toBe('admin');

    update(m, { type: 'key', key: key('escape') }, ctx);
    m.input = { text: '/goals active', cursor: 13 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'goals').at(-1)?.args[0]).toEqual({ status: 'active', limit: 50 });

    update(m, { type: 'key', key: key('escape') }, ctx);
    act(m, 'goals', ctx);
    await settle(ctx);
    expect(m.overlays.at(-1)?.kind).toBe('admin');
  });

  it('inspects detail, creates goal with validation, adds activity note with validation, toggles status, filters, copies, and reloads on SSE', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, {
      goals: sampleList,
      goal: sampleDetail,
      createGoal: { ...sampleGoals[0], id: 'goal-new', title: 'Write docs' },
      addGoalActivity: { ...sampleActivity[0], id: 'act-2', summary: 'Checked edge cases' },
      updateGoal: { ...sampleGoals[0], status: 'paused' },
    });

    openGoals(m, ctx);
    await settle(ctx);

    // Inspect detail with Enter
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'goal')?.args[0]).toBe('goal-1');
    const detailTop = view(m).toText();
    expect(detailTop).toContain('Implement full termBot goals parity');
    expect(detailTop).toContain('API contract reviewed');
    expect(detailTop).toContain('Add client methods');
    update(m, { type: 'key', key: key('end') }, ctx);
    expect(view(m).toText()).toContain('Wired API client and overlay');
    update(m, { type: 'key', key: key('escape') }, ctx);

    // Create goal with blank title validation error, then valid title
    update(m, { type: 'key', key: printable('n') }, ctx);
    expect(m.overlays.at(-1)?.kind).toBe('form');
    update(m, { type: 'key', key: key('enter') }, ctx);
    expect(m.overlays.at(-1)?.kind).toBe('form');
    expect((m.overlays.at(-1) as { error?: string }).error).toBe('A title is needed.');
    expect(ctx.calls.some((c) => c.name === 'createGoal')).toBe(false);

    for (const ch of 'Write docs') update(m, { type: 'key', key: printable(ch) }, ctx);
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'createGoal')?.args[0]).toEqual({ title: 'Write docs' });
    expect(m.toast?.text).toContain('Created goal: Write docs');

    // Add note with blank validation error, then valid note
    update(m, { type: 'key', key: printable('a') }, ctx);
    expect(m.overlays.at(-1)?.kind).toBe('form');
    update(m, { type: 'key', key: key('enter') }, ctx);
    expect((m.overlays.at(-1) as { error?: string }).error).toBe('A note is needed.');
    expect(ctx.calls.some((c) => c.name === 'addGoalActivity')).toBe(false);

    for (const ch of 'Checked edge cases') update(m, { type: 'key', key: printable(ch) }, ctx);
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'addGoalActivity')?.args).toEqual([
      'goal-1',
      { summary: 'Checked edge cases', kind: 'note' },
    ]);
    expect(m.toast?.text).toBe('Added goal note.');

    // Toggle status with s
    update(m, { type: 'key', key: printable('s') }, ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'updateGoal')?.args).toEqual(['goal-1', { status: 'paused' }]);
    expect(m.toast?.text).toContain('→ paused');

    // Copy with y
    update(m, { type: 'key', key: printable('y') }, ctx);
    expect(ctx.copied.at(-1)).toContain('Title:           Ship durable goals');

    // Filter with f
    update(m, { type: 'key', key: printable('f') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'goals').at(-1)?.args[0]).toEqual({ status: 'active', limit: 50 });

    // SSE goals_changed reloads list
    const beforeSse = ctx.calls.filter((c) => c.name === 'goals').length;
    onEvent(m, { type: 'goals_changed', goalId: 'goal-1' }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'goals').length).toBe(beforeSse + 1);
  });

  it('degrades gracefully when goals endpoint is absent (null, 404, 405, 503) and displays 500 errors', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctxNull = fakeCtx(() => m);
    const origApi = ctxNull.api;
    ctxNull.api = new Proxy(origApi, {
      get(target, prop) {
        if (prop === 'goals') {
          return () => {
            const p = Promise.resolve(null);
            ctxNull.pending.push(p);
            return p;
          };
        }
        return (target as unknown as Record<PropertyKey, unknown>)[prop];
      },
    });
    act(m, 'goals', ctxNull);
    await settle(ctxNull);

    const screen = view(m).toText();
    expect(screen).toContain('Durable goals are not available');
    expect(screen).toContain('Endpoint unavailable');
    expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);

    // n and f are guarded when unavailable
    const callsBefore = ctxNull.calls.length;
    update(m, { type: 'key', key: printable('n') }, ctxNull);
    update(m, { type: 'key', key: printable('f') }, ctxNull);
    expect(m.overlays.at(-1)?.kind).toBe('admin');
    expect(ctxNull.calls.length).toBe(callsBefore);

    update(m, { type: 'key', key: key('escape') }, ctxNull);
    expect(m.overlays).toHaveLength(0);

    for (const err of [
      new ApiError(404, 'http_404', 'Not Found'),
      new ApiError(405, 'http_405', 'Method Not Allowed'),
      new ApiError(503, 'unavailable', 'Goals unavailable'),
    ]) {
      const ctxErr = fakeCtx(() => m, { goals: () => err });
      openGoals(m, ctxErr);
      await settle(ctxErr);
      expect(view(m).toText()).toContain('Endpoint unavailable');
      update(m, { type: 'key', key: key('escape') }, ctxErr);
    }

    const ctx500 = fakeCtx(() => m, { goals: () => new ApiError(500, 'http_500', 'Goals DB offline') });
    openGoals(m, ctx500);
    await settle(ctx500);
    expect(view(m).toText()).toContain('Goals DB offline');
  });
});
