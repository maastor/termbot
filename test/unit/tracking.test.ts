import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import type {
  TrackedActivity,
  TrackedItem,
  TrackedItemDetailResponse,
  TrackingListResponse,
  TrackingReminderCheckResult,
} from '../../src/api/types.js';
import { commands } from '../../src/state/commands.js';
import { termbotSlashCommands } from '../../src/state/composer.js';
import {
  formatTrackingDetail,
  formatTrackingRow,
  nextTrackingStatus,
  openTracking,
  parseDueInput,
} from '../../src/state/tracking.js';
import { act, onEvent, update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const grok = agent('Grok');

const sampleItems: TrackedItem[] = [
  {
    id: 'trk-1',
    kind: 'delivery',
    title: 'Espresso grinder package',
    status: 'open',
    dueAt: NOW - 1_800_000,
    notes: 'Carrier: DHL',
    goalId: 'goal-1',
    remindedDueAt: NOW - 1_800_000,
    remindedAt: NOW - 600_000,
    isDue: true,
    activityCount: 1,
    createdAt: NOW - 86_400_000 * 2,
    updatedAt: NOW - 600_000,
  },
  {
    id: 'trk-2',
    kind: 'reservation',
    title: 'Dinner at 7pm',
    status: 'open',
    dueAt: NOW + 3_600_000 * 4,
    notes: '',
    goalId: null,
    remindedDueAt: null,
    remindedAt: null,
    isDue: false,
    activityCount: 0,
    createdAt: NOW - 86_400_000,
    updatedAt: NOW - 3_600_000,
  },
  {
    id: 'trk-3',
    kind: 'reminder',
    title: 'Renew passport',
    status: 'done',
    dueAt: null,
    notes: '',
    goalId: null,
    remindedDueAt: null,
    remindedAt: null,
    isDue: false,
    activityCount: 2,
    createdAt: NOW - 86_400_000 * 5,
    updatedAt: NOW - 86_400_000,
  },
];

const sampleList: TrackingListResponse = {
  items: sampleItems,
  total: 3,
  limit: 50,
  offset: 0,
};

const sampleActivity: TrackedActivity[] = [
  {
    id: 'tact-1',
    itemId: 'trk-1',
    kind: 'reminder',
    summary: 'Item is due now',
    actor: 'reminder:due',
    createdAt: NOW - 600_000,
  },
];

const sampleDetail: TrackedItemDetailResponse = {
  ...sampleItems[0],
  activity: sampleActivity,
};

const sampleCheckResult: TrackingReminderCheckResult = {
  at: NOW,
  createdCount: 1,
  entries: sampleActivity,
  goalActivityIds: ['gact-1'],
};

describe('Api tracking methods & absent-endpoint handling', () => {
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

  it('calls tracking list, detail, create, update, delete, activity, and reminders check with strict allowlisted bodies', async () => {
    const { fetchImpl, seen } = mockFetch({
      '/api/tracking': { status: 200, body: sampleList },
      '/api/tracking/trk-1': { status: 200, body: sampleDetail },
      '/api/tracking/trk-1/activity': {
        status: 200,
        body: { itemId: 'trk-1', activity: sampleActivity, total: 1, limit: 10, offset: 0 },
      },
      '/api/tracking/reminders/check': { status: 200, body: sampleCheckResult },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });

    expect(await api.trackingItems()).toEqual(sampleList);
    expect(
      await api.trackingItems({
        kind: 'delivery',
        status: 'open',
        goalId: 'goal-1',
        due: 'due',
        q: 'grinder',
        limit: 25,
        offset: 5,
      }),
    ).toEqual(sampleList);
    expect(await api.trackingItem('trk-1')).toEqual(sampleDetail);
    await api.createTrackingItem({
      kind: 'delivery',
      title: 'New package',
      status: 'open',
      dueAt: NOW + 3_600_000,
      notes: 'Tracking 123',
      goalId: 'goal-1',
      ...({ extra: 'strip-me' } as Record<string, unknown>),
    });
    await api.updateTrackingItem('trk-1', {
      status: 'done',
      notes: undefined,
      ...({ bogus: true } as Record<string, unknown>),
    });
    await api.deleteTrackingItem('trk-1');
    await api.trackingActivity('trk-1', { limit: 10, offset: 0 });
    await api.addTrackingActivity('trk-1', {
      summary: 'Left at front desk',
      kind: 'note',
      actor: undefined,
      ...({ unknownField: 42 } as Record<string, unknown>),
    });
    expect(await api.checkTrackingReminders()).toEqual(sampleCheckResult);

    expect(seen).toEqual([
      { method: 'GET', path: '/api/tracking', header: '1', body: undefined },
      {
        method: 'GET',
        path: '/api/tracking?kind=delivery&status=open&goalId=goal-1&due=due&q=grinder&limit=25&offset=5',
        header: '1',
        body: undefined,
      },
      { method: 'GET', path: '/api/tracking/trk-1', header: '1', body: undefined },
      {
        method: 'POST',
        path: '/api/tracking',
        header: '1',
        body: {
          kind: 'delivery',
          title: 'New package',
          status: 'open',
          dueAt: NOW + 3_600_000,
          notes: 'Tracking 123',
          goalId: 'goal-1',
        },
      },
      { method: 'PATCH', path: '/api/tracking/trk-1', header: '1', body: { status: 'done' } },
      { method: 'DELETE', path: '/api/tracking/trk-1', header: '1', body: undefined },
      { method: 'GET', path: '/api/tracking/trk-1/activity?limit=10&offset=0', header: '1', body: undefined },
      { method: 'POST', path: '/api/tracking/trk-1/activity', header: '1', body: { summary: 'Left at front desk', kind: 'note' } },
      { method: 'POST', path: '/api/tracking/reminders/check', header: '1', body: {} },
    ]);
  });

  it('normalizes raw array responses for trackingItems() list', async () => {
    const { fetchImpl } = mockFetch({
      '/api/tracking': { status: 200, body: [sampleItems[0]] },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });
    expect(await api.trackingItems({ limit: 20, offset: 0 })).toEqual({
      items: [sampleItems[0]],
      total: 1,
      limit: 20,
      offset: 0,
    });
  });

  it('returns null when absent/unavailable (404 http_404, 405, 503 unavailable), preserves 404 not_found on item endpoints, and propagates 500', async () => {
    const missing404 = mockFetch({});
    const api404 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: missing404.fetchImpl });
    expect(await api404.trackingItems()).toBeNull();
    expect(await api404.trackingItem('trk-1')).toBeNull();
    expect(await api404.trackingActivity('trk-1')).toBeNull();

    const missing405 = mockFetch({
      '/api/tracking': { status: 405, body: { error: 'Method not allowed' } },
      '/api/tracking/trk-1': { status: 405, body: { error: 'Method not allowed' } },
      '/api/tracking/trk-1/activity': { status: 405, body: { error: 'Method not allowed' } },
    });
    const api405 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: missing405.fetchImpl });
    expect(await api405.trackingItems()).toBeNull();
    expect(await api405.trackingItem('trk-1')).toBeNull();
    expect(await api405.trackingActivity('trk-1')).toBeNull();

    const unavail503 = mockFetch({
      '/api/tracking': { status: 503, body: { error: 'Tracking disabled', code: 'unavailable' } },
      '/api/tracking/trk-1': { status: 503, body: { error: 'Tracking disabled', code: 'unavailable' } },
      '/api/tracking/trk-1/activity': { status: 503, body: { error: 'Tracking disabled', code: 'unavailable' } },
    });
    const api503 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: unavail503.fetchImpl });
    expect(await api503.trackingItems()).toBeNull();
    expect(await api503.trackingItem('trk-1')).toBeNull();
    expect(await api503.trackingActivity('trk-1')).toBeNull();

    const notFoundItem = mockFetch({
      '/api/tracking/missing': { status: 404, body: { error: 'Tracked item not found', code: 'not_found' } },
      '/api/tracking/missing/activity': { status: 404, body: { error: 'Tracked item not found', code: 'not_found' } },
    });
    const apiNotFound = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: notFoundItem.fetchImpl });
    await expect(apiNotFound.trackingItem('missing')).rejects.toThrow('Tracked item not found');
    await expect(apiNotFound.trackingActivity('missing')).rejects.toThrow('Tracked item not found');

    const fail = mockFetch({
      '/api/tracking': { status: 500, body: { error: 'Tracking boom' } },
      '/api/tracking/trk-1': { status: 500, body: { error: 'Tracking detail boom' } },
      '/api/tracking/trk-1/activity': { status: 500, body: { error: 'Tracking activity boom' } },
      '/api/tracking/reminders/check': { status: 500, body: { error: 'Reminder check boom' } },
    });
    const apiFail = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: fail.fetchImpl });
    await expect(apiFail.trackingItems()).rejects.toThrow('Tracking boom');
    await expect(apiFail.trackingItem('trk-1')).rejects.toThrow('Tracking detail boom');
    await expect(apiFail.trackingActivity('trk-1')).rejects.toThrow('Tracking activity boom');
    await expect(apiFail.checkTrackingReminders()).rejects.toThrow('Reminder check boom');
  });
});

describe('tracking formatting and validation helpers', () => {
  it('cycles statuses and parses due inputs accurately', () => {
    expect(nextTrackingStatus('open')).toBe('done');
    expect(nextTrackingStatus('done')).toBe('cancelled');
    expect(nextTrackingStatus('cancelled')).toBe('open');

    expect(parseDueInput('', NOW)).toEqual({ ok: true, value: undefined });
    expect(parseDueInput('   ', NOW)).toEqual({ ok: true, value: undefined });
    expect(parseDueInput('+2h', NOW)).toEqual({ ok: true, value: NOW + 2 * 3_600_000 });
    expect(parseDueInput('+3d', NOW)).toEqual({ ok: true, value: NOW + 3 * 86_400_000 });
    expect(parseDueInput('2026-12-31', NOW)).toEqual({ ok: true, value: Date.UTC(2026, 11, 31) });
    expect(parseDueInput('2026-12-31 18:30', NOW)).toEqual({ ok: true, value: Date.UTC(2026, 11, 31, 18, 30) });
    expect(parseDueInput('2026-12-31T18:30:15+02:00', NOW)).toEqual({
      ok: true,
      value: Date.parse('2026-12-31T18:30:15+02:00'),
    });

    expect(parseDueInput('2026-02-31', NOW).ok).toBe(false);
    expect(parseDueInput('2026-12-31 25:00', NOW).ok).toBe(false);
    expect(parseDueInput('+0h', NOW).ok).toBe(false);
    expect(parseDueInput('tomorrow-ish', NOW).ok).toBe(false);
  });

  it('formats rows and details including due state, reminded timestamp, notes, and activity', () => {
    const dueRow = formatTrackingRow(sampleItems[0], NOW);
    expect(dueRow.tone).toBe('warn');
    expect(dueRow.label).toBe('Espresso grinder package');
    expect(dueRow.detail).toContain('delivery');
    expect(dueRow.detail).toContain('open');
    expect(dueRow.detail).toContain('DUE');
    expect(dueRow.detail).toContain('1 entry');

    const openRow = formatTrackingRow(sampleItems[1], NOW);
    expect(openRow.tone).toBe('ok');
    expect(openRow.detail).toContain('due in 4h');
    expect(openRow.detail).toContain('0 entries');

    const doneRow = formatTrackingRow(sampleItems[2], NOW);
    expect(doneRow.tone).toBe('dim');
    expect(doneRow.detail).toContain('2 entries');

    const detail = formatTrackingDetail(sampleDetail, { now: NOW });
    expect(detail).toContain('ID:              trk-1');
    expect(detail).toContain('Title:           Espresso grinder package');
    expect(detail).toContain('Kind:            delivery');
    expect(detail).toContain('Status:          open');
    expect(detail).toContain('· DUE');
    expect(detail).toContain('Goal ID:         goal-1');
    expect(detail).toContain('Reminded:');
    expect(detail).toContain('Notes');
    expect(detail).toContain('Carrier: DHL');
    expect(detail).toContain('Activity (1)');
    expect(detail).toContain('[reminder] reminder:due: Item is due now');
  });
});

describe('tracking overlay, slash commands & CRUD flows', () => {
  it('registers tracking in command palette and slash commands and opens via /tracking variants and palette action', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    expect(commands(m).some((c) => c.id === 'tracking')).toBe(true);
    expect(termbotSlashCommands().some((c) => c.name === 'tracking')).toBe(true);

    const ctx = fakeCtx(() => m, { trackingItems: sampleList });
    m.input = { text: '/tracking', cursor: 9 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const screen = view(m).toText();
    expect(screen).toContain('Tracking');
    expect(screen).toContain('Espresso grinder package');
    expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);

    update(m, { type: 'key', key: key('escape') }, ctx);
    m.input = { text: '/TRACK', cursor: 6 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(m.overlays.at(-1)?.kind).toBe('admin');

    for (const [cmd, expected] of [
      ['/tracking open', { status: 'open', limit: 50 }],
      ['/tracking delivery', { kind: 'delivery', limit: 50 }],
      ['/tracking due', { due: 'due', limit: 50 }],
      ['/tracking open delivery', { status: 'open', kind: 'delivery', limit: 50 }],
    ] as const) {
      update(m, { type: 'key', key: key('escape') }, ctx);
      m.input = { text: cmd, cursor: cmd.length };
      update(m, { type: 'key', key: key('enter') }, ctx);
      await settle(ctx);
      expect(ctx.calls.filter((c) => c.name === 'trackingItems').at(-1)?.args[0]).toEqual(expected);
    }

    update(m, { type: 'key', key: key('escape') }, ctx);
    act(m, 'tracking', ctx);
    await settle(ctx);
    expect(m.overlays.at(-1)?.kind).toBe('admin');
  });

  it('inspects detail, validates and creates items, adds activity note, toggles status, cycles filters, checks reminders, copies, and reloads on SSE', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, {
      trackingItems: sampleList,
      trackingItem: sampleDetail,
      createTrackingItem: { ...sampleItems[0], id: 'trk-new', title: 'Book flight' },
      addTrackingActivity: { ...sampleActivity[0], id: 'tact-2', kind: 'note', summary: 'Confirmed seat', actor: 'user' },
      updateTrackingItem: { ...sampleItems[0], status: 'done' },
      checkTrackingReminders: sampleCheckResult,
    });

    const typeText = (text: string) => {
      for (const ch of text) update(m, { type: 'key', key: printable(ch) }, ctx);
    };
    const clearField = (len: number) => {
      for (let i = 0; i < len; i++) update(m, { type: 'key', key: key('backspace') }, ctx);
    };

    openTracking(m, ctx);
    await settle(ctx);

    // Inspect detail with Enter
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'trackingItem')?.args[0]).toBe('trk-1');
    const detailTop = view(m).toText();
    expect(detailTop).toContain('Carrier: DHL');
    expect(detailTop).toContain('goal-1');
    update(m, { type: 'key', key: key('end') }, ctx);
    expect(view(m).toText()).toContain('Item is due now');
    update(m, { type: 'key', key: key('escape') }, ctx);

    // Create item: validate kind, title, dueAt, goalId, then submit valid
    update(m, { type: 'key', key: printable('n') }, ctx);
    expect(m.overlays.at(-1)?.kind).toBe('form');
    clearField('reminder'.length);
    typeText('invalidkind');
    update(m, { type: 'key', key: key('enter') }, ctx);
    expect((m.overlays.at(-1) as { error?: string }).error).toContain('Kind must be');
    clearField('invalidkind'.length);
    typeText('delivery');

    // Blank title
    update(m, { type: 'key', key: key('tab') }, ctx);
    update(m, { type: 'key', key: key('enter') }, ctx);
    expect((m.overlays.at(-1) as { error?: string }).error).toBe('A title is needed.');
    typeText('Book flight');

    // Invalid due
    update(m, { type: 'key', key: key('tab') }, ctx);
    typeText('2026-02-31');
    update(m, { type: 'key', key: key('enter') }, ctx);
    expect((m.overlays.at(-1) as { error?: string }).error).toBe('Invalid calendar date.');
    clearField('2026-02-31'.length);
    typeText('+2h');

    // Notes
    update(m, { type: 'key', key: key('tab') }, ctx);
    typeText('Window seat');

    // Invalid goalId
    update(m, { type: 'key', key: key('tab') }, ctx);
    typeText('bad goal id!');
    update(m, { type: 'key', key: key('enter') }, ctx);
    expect((m.overlays.at(-1) as { error?: string }).error).toContain('Goal ID must be');
    clearField('bad goal id!'.length);
    typeText('goal-1');

    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'createTrackingItem')?.args[0]).toEqual({
      kind: 'delivery',
      title: 'Book flight',
      dueAt: NOW + 2 * 3_600_000,
      notes: 'Window seat',
      goalId: 'goal-1',
    });
    expect(m.toast?.text).toContain('Created tracked item: Book flight');

    // Add note with blank validation error, then valid note
    update(m, { type: 'key', key: printable('a') }, ctx);
    expect(m.overlays.at(-1)?.kind).toBe('form');
    update(m, { type: 'key', key: key('enter') }, ctx);
    expect((m.overlays.at(-1) as { error?: string }).error).toBe('A note is needed.');
    expect(ctx.calls.some((c) => c.name === 'addTrackingActivity')).toBe(false);

    typeText('Confirmed seat');
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'addTrackingActivity')?.args).toEqual([
      'trk-1',
      { summary: 'Confirmed seat', kind: 'note' },
    ]);
    expect(m.toast?.text).toBe('Added tracking note.');

    // Toggle status with s
    update(m, { type: 'key', key: printable('s') }, ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'updateTrackingItem')?.args).toEqual(['trk-1', { status: 'done' }]);
    expect(m.toast?.text).toContain('→ done');

    // Copy with y
    update(m, { type: 'key', key: printable('y') }, ctx);
    expect(ctx.copied.at(-1)).toContain('Title:           Espresso grinder package');

    // Filter status (f), kind (t), due (d)
    update(m, { type: 'key', key: printable('f') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'trackingItems').at(-1)?.args[0]).toEqual({ status: 'open', limit: 50 });

    update(m, { type: 'key', key: printable('t') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'trackingItems').at(-1)?.args[0]).toEqual({ status: 'open', kind: 'reservation', limit: 50 });

    update(m, { type: 'key', key: printable('d') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'trackingItems').at(-1)?.args[0]).toEqual({
      status: 'open',
      kind: 'reservation',
      due: 'due',
      limit: 50,
    });

    // Check due reminders with c
    update(m, { type: 'key', key: printable('c') }, ctx);
    await settle(ctx);
    expect(ctx.calls.some((c) => c.name === 'checkTrackingReminders')).toBe(true);
    expect(m.toast?.text).toBe('Logged 1 due reminder.');

    // SSE tracking_changed reloads list
    const beforeSse = ctx.calls.filter((c) => c.name === 'trackingItems').length;
    onEvent(m, { type: 'tracking_changed', itemId: 'trk-1' }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'trackingItems').length).toBe(beforeSse + 1);
  });

  it('degrades gracefully when tracking endpoint is absent (null, 404, 405, 503) and displays 500 errors', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctxNull = fakeCtx(() => m);
    const origApi = ctxNull.api;
    ctxNull.api = new Proxy(origApi, {
      get(target, prop) {
        if (prop === 'trackingItems') {
          return () => {
            const p = Promise.resolve(null);
            ctxNull.pending.push(p);
            return p;
          };
        }
        return (target as unknown as Record<PropertyKey, unknown>)[prop];
      },
    });
    act(m, 'tracking', ctxNull);
    await settle(ctxNull);

    const screen = view(m).toText();
    expect(screen).toContain('Tracking is not available');
    expect(screen).toContain('Endpoint unavailable');
    expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);

    // n, f, t, d, c are guarded when unavailable
    const callsBefore = ctxNull.calls.length;
    for (const ch of ['n', 'f', 't', 'd', 'c']) {
      update(m, { type: 'key', key: printable(ch) }, ctxNull);
    }
    expect(m.overlays.at(-1)?.kind).toBe('admin');
    expect(ctxNull.calls.length).toBe(callsBefore);

    update(m, { type: 'key', key: key('escape') }, ctxNull);
    expect(m.overlays).toHaveLength(0);

    for (const err of [
      new ApiError(404, 'http_404', 'Not Found'),
      new ApiError(405, 'http_405', 'Method Not Allowed'),
      new ApiError(503, 'unavailable', 'Tracking unavailable'),
    ]) {
      const ctxErr = fakeCtx(() => m, { trackingItems: () => err });
      openTracking(m, ctxErr);
      await settle(ctxErr);
      expect(view(m).toText()).toContain('Endpoint unavailable');
      update(m, { type: 'key', key: key('escape') }, ctxErr);
    }

    const ctx500 = fakeCtx(() => m, { trackingItems: () => new ApiError(500, 'http_500', 'Tracking DB offline') });
    openTracking(m, ctx500);
    await settle(ctx500);
    expect(view(m).toText()).toContain('Tracking DB offline');
  });
});
