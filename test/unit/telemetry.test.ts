import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import type {
  TelemetryEvent,
  TelemetryFlushResult,
  TelemetryQueueSnapshot,
  TelemetrySnapshotResult,
  TelemetryStatus,
} from '../../src/api/types.js';
import { SETTINGS_SCREENS } from '../../src/state/apikeys.js';
import { commands } from '../../src/state/commands.js';
import { termbotSlashCommands } from '../../src/state/composer.js';
import {
  formatTelemetryPrivacyDetail,
  formatTelemetryQueueDetail,
  isTelemetryStatus,
  openTelemetry,
  telemetryView,
} from '../../src/state/telemetry.js';
import { act, onEvent, update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { panelItems } from '../../src/ui/panels.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const grok = agent('Grok');

const sampleStatus: TelemetryStatus = {
  enabled: false,
  doNotTrack: false,
  effectiveEnabled: false,
  endpointConfigured: false,
  endpoint: null,
  queuedCount: 0,
  maxQueueSize: 200,
  lastSentAt: null,
  lastError: null,
  version: '0.6.1',
  os: { platform: 'linux', arch: 'x64' },
  schemaVersion: 1,
};

const sampleEvent: TelemetryEvent = {
  schemaVersion: 1,
  kind: 'feature_usage',
  bucketHour: '2026-12-26T23:00:00Z',
  version: '0.6.1',
  os: { platform: 'linux', arch: 'x64' },
  featureCounts: { agents: 1, goals: 2, turns: 5 },
};

const sampleQueue: TelemetryQueueSnapshot = {
  events: [sampleEvent],
  count: 1,
  maxQueueSize: 200,
};

describe('Api telemetry methods & absent-endpoint handling', () => {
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

  it('calls all telemetry endpoints with exact methods, CSRF header, and body', async () => {
    const snapRes: TelemetrySnapshotResult = { queued: true, event: sampleEvent, status: { ...sampleStatus, enabled: true, effectiveEnabled: true, queuedCount: 1 } };
    const flushRes: TelemetryFlushResult = { ok: true, sent: 1, remaining: 0, status: { ...sampleStatus, enabled: true, effectiveEnabled: true, endpointConfigured: true, endpoint: 'https://telemetry.example/ingest', queuedCount: 0, lastSentAt: NOW } };
    const { fetchImpl, seen } = mockFetch({
      '/api/telemetry': { status: 200, body: sampleStatus },
      '/api/telemetry/settings': { status: 200, body: { ...sampleStatus, enabled: true, effectiveEnabled: true } },
      '/api/telemetry/queue': { status: 200, body: sampleQueue },
      '/api/telemetry/snapshot': { status: 200, body: snapRes },
      '/api/telemetry/flush': { status: 200, body: flushRes },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });

    expect(await api.telemetry()).toEqual(sampleStatus);
    expect((await api.putTelemetrySettings(true)).enabled).toBe(true);
    expect(await api.telemetryQueue()).toEqual(sampleQueue);
    await api.clearTelemetryQueue();
    expect(await api.recordTelemetrySnapshot()).toEqual(snapRes);
    expect(await api.flushTelemetry()).toEqual(flushRes);

    expect(seen).toEqual([
      { method: 'GET', path: '/api/telemetry', header: '1', body: undefined },
      { method: 'PUT', path: '/api/telemetry/settings', header: '1', body: { enabled: true } },
      { method: 'GET', path: '/api/telemetry/queue', header: '1', body: undefined },
      { method: 'DELETE', path: '/api/telemetry/queue', header: '1', body: undefined },
      { method: 'POST', path: '/api/telemetry/snapshot', header: '1', body: {} },
      { method: 'POST', path: '/api/telemetry/flush', header: '1', body: {} },
    ]);
  });

  it('returns null when absent/unavailable (404, 405, 503 telemetry_unavailable, 503 unavailable) and propagates 500', async () => {
    for (const resp of [
      { status: 404, body: { error: 'Not Found', code: 'http_404' } },
      { status: 405, body: { error: 'Method Not Allowed' } },
      { status: 503, body: { error: 'Telemetry service is not initialized.', code: 'telemetry_unavailable' } },
      { status: 503, body: { error: 'Unavailable', code: 'unavailable' } },
    ]) {
      const { fetchImpl } = mockFetch({ '/api/telemetry': resp, '/api/telemetry/queue': resp });
      const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });
      expect(await api.telemetry()).toBeNull();
      expect(await api.telemetryQueue()).toBeNull();
    }

    const fail = mockFetch({ '/api/telemetry': { status: 500, body: { error: 'Telemetry boom' } } });
    const apiFail = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: fail.fetchImpl });
    await expect(apiFail.telemetry()).rejects.toThrow('Telemetry boom');
  });
});

describe('telemetry formatting', () => {
  it('validates status shape and formats rows, queue JSON, and privacy summary', () => {
    expect(isTelemetryStatus(sampleStatus)).toBe(true);
    expect(isTelemetryStatus({ messages: [] })).toBe(false);

    const formatted = telemetryView({ ...sampleStatus, doNotTrack: true, enabled: true }, NOW);
    expect(formatted.head[0]).toContain('blocked by DO_NOT_TRACK');
    expect(formatted.rows.map((r) => r.id)).toEqual(['toggle', 'inspect', 'clear', 'snapshot', 'flush', 'privacy']);

    expect(formatTelemetryQueueDetail(sampleStatus, { events: [], count: 0, maxQueueSize: 200 }, NOW)).toContain('Local telemetry queue is empty.');
    const queueDetail = formatTelemetryQueueDetail(sampleStatus, sampleQueue, NOW);
    expect(queueDetail).toContain('"feature_usage"');
    expect(queueDetail).toContain('"goals": 2');

    const privacy = formatTelemetryPrivacyDetail(sampleStatus, NOW);
    expect(privacy).toContain('NO telemetry by default');
    expect(privacy).toContain('DO_NOT_TRACK');
    expect(privacy).toContain('docs/PRIVACY.md');
  });
});

describe('telemetry overlay & Settings wiring', () => {
  it('opens from 8 Settings (:open-telemetry), /telemetry, and command palette', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 120, rows: 36 });
    expect(SETTINGS_SCREENS.some((s) => s.key === ':open-telemetry')).toBe(true);
    expect(commands(m).some((c) => c.id === 'telemetry')).toBe(true);
    expect(termbotSlashCommands().some((c) => c.name === 'telemetry')).toBe(true);

    m.panels.settings = {
      provider: 'mock',
      model: 'mock',
      shellApproval: 'ask',
      timezone: 'UTC',
      maxSteps: '10',
      workspaceDir: '/tmp/ws',
      skillsDir: '/tmp/skills',
      tools: [],
      telemetryEnabled: false,
    };
    const ctx = fakeCtx(() => m, { telemetry: sampleStatus });

    m.view = 'settings';
    m.focus = 'chat';
    const items = panelItems(m);
    const idx = items.findIndex((r) => r.key === ':open-telemetry');
    expect(idx).toBeGreaterThan(0);
    expect(items[idx].cols.map((c) => c.text).join('')).toContain('off');

    m.panels.idx = idx;
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(m.overlays.at(-1)?.kind).toBe('admin');
    expect(view(m).toText()).toContain('Telemetry & privacy');

    update(m, { type: 'key', key: key('escape') }, ctx);
    m.input = { text: '/telemetry', cursor: 10 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(m.overlays.at(-1)?.kind).toBe('admin');

    update(m, { type: 'key', key: key('escape') }, ctx);
    act(m, 'telemetry', ctx);
    await settle(ctx);
    expect(m.overlays.at(-1)?.kind).toBe('admin');
  });

  it('toggles, snapshots, inspects exact queue JSON, flushes, clears with confirm, opens privacy, and handles SSE telemetry_changed', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    m.panels.settings = {
      provider: 'mock',
      model: 'mock',
      shellApproval: 'ask',
      timezone: 'UTC',
      maxSteps: '10',
      workspaceDir: '/tmp/ws',
      skillsDir: '/tmp/skills',
      tools: [],
      telemetryEnabled: false,
    };
    let status: TelemetryStatus = {
      ...sampleStatus,
      endpointConfigured: true,
      endpoint: 'https://telemetry.example/ingest',
    };
    let events: TelemetryEvent[] = [];

    const ctx = fakeCtx(() => m, {
      telemetry: () => ({ ...status }),
      putTelemetrySettings: (enabled: boolean) => {
        status = { ...status, enabled, effectiveEnabled: enabled && !status.doNotTrack };
        return { ...status };
      },
      recordTelemetrySnapshot: () => {
        events = [...events, sampleEvent];
        status = { ...status, queuedCount: events.length };
        return { queued: true, event: sampleEvent, status: { ...status } };
      },
      telemetryQueue: () => ({ events: [...events], count: events.length, maxQueueSize: status.maxQueueSize }),
      flushTelemetry: () => {
        const sent = events.length;
        events = [];
        status = { ...status, queuedCount: 0, lastSentAt: NOW };
        return { ok: true, sent, remaining: 0, status: { ...status } };
      },
      clearTelemetryQueue: () => {
        const cleared = events.length;
        events = [];
        status = { ...status, queuedCount: 0 };
        return { cleared, status: { ...status } };
      },
    });

    openTelemetry(m, ctx);
    await settle(ctx);
    expect(view(m).toText().split('\n').every((line) => line.length <= 80)).toBe(true);

    // Clear when empty shows toast and skips DELETE
    update(m, { type: 'key', key: printable('c') }, ctx);
    expect(m.toast?.text).toContain('already empty');
    expect(ctx.calls.some((c) => c.name === 'clearTelemetryQueue')).toBe(false);

    // Toggle on (space)
    update(m, { type: 'key', key: key('space') }, ctx);
    await settle(ctx);
    expect(status.enabled).toBe(true);
    expect(m.panels.settings.telemetryEnabled).toBe(true);

    // Queue snapshot (s)
    update(m, { type: 'key', key: printable('s') }, ctx);
    await settle(ctx);
    expect(status.queuedCount).toBe(1);

    // Inspect queue (i) shows exact JSON
    update(m, { type: 'key', key: printable('i') }, ctx);
    await settle(ctx);
    expect(view(m).toText()).toContain('feature_usage');
    expect(view(m).toText()).toContain('2026-12-26T23:00:00Z');
    update(m, { type: 'key', key: key('escape') }, ctx);

    // Clear with confirm modal (c then y)
    update(m, { type: 'key', key: printable('c') }, ctx);
    expect(m.overlays.at(-1)?.kind).toBe('confirm');
    update(m, { type: 'key', key: printable('y') }, ctx);
    await settle(ctx);
    expect(status.queuedCount).toBe(0);
    expect(m.toast?.text).toContain('Cleared 1 queued event');

    // Queue another snapshot and flush (f)
    update(m, { type: 'key', key: printable('s') }, ctx);
    await settle(ctx);
    update(m, { type: 'key', key: printable('f') }, ctx);
    await settle(ctx);
    expect(status.queuedCount).toBe(0);
    expect(m.toast?.text).toContain('Sent 1 anonymous event');

    // Privacy detail row
    update(m, { type: 'key', key: key('end') }, ctx);
    update(m, { type: 'key', key: key('enter') }, ctx);
    expect(view(m).toText()).toContain('NO telemetry by default');
    update(m, { type: 'key', key: key('escape') }, ctx);

    // SSE telemetry_changed updates status in place
    onEvent(m, { type: 'telemetry_changed', status: { ...status, enabled: false, effectiveEnabled: false, queuedCount: 3 } }, ctx);
    expect(m.panels.settings.telemetryEnabled).toBe(false);
    expect(view(m).toText()).toContain('3/200');
  });

  it('blocks toggle, snapshot, and flush when DO_NOT_TRACK is active', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const dntStatus: TelemetryStatus = {
      ...sampleStatus,
      enabled: true,
      doNotTrack: true,
      effectiveEnabled: false,
      endpointConfigured: true,
      endpoint: 'https://telemetry.example/ingest',
      queuedCount: 2,
    };
    const ctx = fakeCtx(() => m, { telemetry: dntStatus });
    openTelemetry(m, ctx);
    await settle(ctx);
    expect(view(m).toText()).toContain('DO_NOT_TRACK');

    update(m, { type: 'key', key: printable('t') }, ctx);
    expect(m.toast?.text).toContain('DO_NOT_TRACK');
    update(m, { type: 'key', key: printable('s') }, ctx);
    expect(m.toast?.text).toContain('DO_NOT_TRACK');
    update(m, { type: 'key', key: printable('f') }, ctx);
    expect(m.toast?.text).toContain('DO_NOT_TRACK');
    expect(ctx.calls.some((c) => ['putTelemetrySettings', 'recordTelemetrySnapshot', 'flushTelemetry'].includes(c.name))).toBe(false);
  });

  it('degrades gracefully when telemetry endpoint is absent on old servers and guards all actions', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    for (const err of [
      null,
      new ApiError(404, 'http_404', 'Not Found'),
      new ApiError(405, 'http_405', 'Method Not Allowed'),
      new ApiError(503, 'telemetry_unavailable', 'Telemetry disabled'),
    ]) {
      const ctx = fakeCtx(() => m, { telemetry: () => err });
      if (err === null) {
        const orig = ctx.api;
        ctx.api = new Proxy(orig, {
          get(target, prop) {
            if (prop === 'telemetry') {
              return () => {
                const p = Promise.resolve(null);
                ctx.pending.push(p);
                return p;
              };
            }
            return (target as unknown as Record<PropertyKey, unknown>)[prop];
          },
        });
      }
      openTelemetry(m, ctx);
      await settle(ctx);
      const screen = view(m).toText();
      expect(screen).toContain('Telemetry settings are not available');
      expect(screen).toContain('Endpoint unavailable');
      const callsBefore = ctx.calls.length;
      update(m, { type: 'key', key: printable('t') }, ctx);
      update(m, { type: 'key', key: printable('i') }, ctx);
      update(m, { type: 'key', key: printable('c') }, ctx);
      update(m, { type: 'key', key: printable('s') }, ctx);
      update(m, { type: 'key', key: printable('f') }, ctx);
      expect(ctx.calls.length).toBe(callsBefore);
      update(m, { type: 'key', key: key('escape') }, ctx);
    }
  });
});
