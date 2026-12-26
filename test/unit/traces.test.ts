import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import type { RunTrace } from '../../src/api/types.js';
import {
  explainTokenSource,
  formatLatency,
  formatRunTraceDetail,
  formatRunTraceRow,
  openTraces,
} from '../../src/state/traces.js';
import { act, update } from '../../src/state/update.js';
import { commands } from '../../src/state/commands.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const grok = agent('Grok');

const sampleRuns: RunTrace[] = [
  {
    id: 'run-ok-1',
    agentId: grok.id,
    threadId: `agent:${grok.id}`,
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    tokens: { system: 420, history: 900, tools: 180, output: 300, total: 1800, source: 'reported' },
    latencyMs: 1240,
    toolCalls: [
      { name: 'read_file', latencyMs: 45, status: 'ok' },
      { name: 'run_shell', latencyMs: 310, status: 'ok' },
    ],
    failureClass: 'none',
    startedAt: NOW - 120_000,
  },
  {
    id: 'run-fail-2',
    agentId: grok.id,
    provider: 'openai',
    model: 'gpt-4o-2026-08',
    tokens: { system: 300, history: 500, tools: 0, output: 0, total: 800, source: 'estimated' },
    latencyMs: 450,
    toolCalls: 0,
    failureClass: 'rate_limit',
    error: '429 Too Many Requests',
    startedAt: NOW - 300_000,
  },
];

describe('Api.runs contract & fallback', () => {
  function mockFetch(routes: Record<string, { status: number; body: unknown }>) {
    const seen: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(url).pathname;
      seen.push(pathname + new URL(url).search);
      const hit = routes[pathname] ?? { status: 404, body: { error: 'Not found' } };
      return new Response(JSON.stringify(hit.body), {
        status: hit.status,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    return { fetchImpl, seen };
  }

  it('reads GET /api/usage/traces (Maestro shape) and normalizes breakdown/resolvedModel and query params', async () => {
    const { fetchImpl, seen } = mockFetch({ '/api/usage/traces': { status: 200, body: { traces: [{ id:'run-ok-1', provider:'anthropic', resolvedModel:'claude-sonnet-4-5', tokens:{ total:1800, source:'provider', breakdown:{system:420,history:900,tools:180,output:300} }, latencyMs:1240, toolCalls:[], failureClass:null, startedAt:NOW }], taxonomy:[] } } });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });
    const res = await api.runs({ agentId: grok.id, limit: 25 });
    expect(res).toHaveLength(1);
    expect(res?.[0].model).toBe('claude-sonnet-4-5');
    expect(res?.[0].tokens).toMatchObject({system:420,history:900,tools:180,output:300,total:1800});
    expect(res?.[0].id).toBe('run-ok-1');
    expect(seen).toEqual([`/api/usage/traces?agentId=${encodeURIComponent(grok.id)}&limit=25`]);
  });

  it('falls back to GET /api/runs when /api/usage/traces returns 404', async () => {
    const { fetchImpl, seen } = mockFetch({
      '/api/runs': { status: 200, body: { runs: [sampleRuns[0]] } },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });
    const res = await api.runs({ limit: 10 });
    expect(res).toHaveLength(1);
    expect(res?.[0].model).toBe('claude-sonnet-4-5');
    expect(seen).toEqual(['/api/usage/traces?limit=10', '/api/runs?limit=10']);
  });

  it('returns null gracefully when both endpoints are absent (404)', async () => {
    const { fetchImpl, seen } = mockFetch({});
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });
    const res = await api.runs();
    expect(res).toBeNull();
    expect(seen).toEqual(['/api/usage/traces', '/api/runs']);
  });

  it('propagates 500 errors instead of masking them as absent', async () => {
    const { fetchImpl } = mockFetch({ '/api/usage/traces': { status: 500, body: { error: 'DB down' } } });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });
    await expect(api.runs()).rejects.toThrow('DB down');
  });
});

describe('per-run trace formatting & token explanation', () => {
  it('explains token sources clearly', () => {
    expect(explainTokenSource('reported')).toContain('exact counts reported by the model provider');
    expect(explainTokenSource('estimated')).toContain('estimated locally');
    expect(explainTokenSource('hybrid')).toContain('provider total combined with locally estimated');
    expect(explainTokenSource(undefined)).toContain('Unknown source');
  });

  it('formats latency, row summary, and full detail with all required fields', () => {
    const m = onlineModel([grok], { open: grok.id });
    expect(formatLatency(450)).toBe('450ms');
    expect(formatLatency(1240)).toBe('1.24s');
    expect(formatLatency(null)).toBe('n/a');

    const rowOk = formatRunTraceRow(sampleRuns[0], NOW);
    expect(rowOk.label).toBe('anthropic/claude-sonnet-4-5');
    expect(rowOk.tone).toBe('ok');
    expect(rowOk.detail).toContain('tok 1.8k (reported)');
    expect(rowOk.detail).toContain('1.24s');
    expect(rowOk.detail).toContain('2 tools');
    expect(rowOk.detail).toContain('ok');

    const rowFail = formatRunTraceRow(sampleRuns[1], NOW);
    expect(rowFail.tone).toBe('err');
    expect(rowFail.detail).toContain('fail:rate_limit');

    const detail = formatRunTraceDetail(m, sampleRuns[0]);
    expect(detail).toContain('Provider:       anthropic');
    expect(detail).toContain('Resolved model: claude-sonnet-4-5');
    expect(detail).toContain('Latency:        1.24s (1240 ms)');
    expect(detail).toContain('Failure class:  none');
    expect(detail).toContain('System:       420');
    expect(detail).toContain('History:      900');
    expect(detail).toContain('Tools:        180');
    expect(detail).toContain('Output:       300');
    expect(detail).toContain('Total:        1,800');
    expect(detail).toContain('Source:       reported');
    expect(detail).toContain('Explanation:  reported: exact counts reported by the model provider.');
    expect(detail).toContain('Tool calls (2)');
    expect(detail).toContain('read_file');
    expect(detail).toContain('run_shell');
  });

  it('labels internal event routine runs in trace row and detail', () => {
    const m = onlineModel([grok], { open: grok.id });
    const eventRun: RunTrace = {
      ...sampleRuns[0],
      id: 'run_ev_1',
      routineName: 'Triage',
      triggerKind: 'event',
      eventType: 'task_completed',
      provenance: 'internal',
    };
    const row = formatRunTraceRow(eventRun, NOW);
    expect(row.detail).toContain('event:task_completed (internal)');
    const detail = formatRunTraceDetail(m, eventRun);
    expect(detail).toContain('Routine:        Triage');
    expect(detail).toContain('Trigger:        event:task_completed (internal)');
  });
});

describe('per-run trace overlay & commands', () => {
  it('registers traces in command palette and opens via /traces slash command', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    expect(commands(m).some((c) => c.id === 'traces')).toBe(true);

    const ctx = fakeCtx(() => m, { runs: sampleRuns });
    m.input = { text: '/traces', cursor: 7 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);

    expect(ctx.calls.filter((c) => c.name === 'runs')).toHaveLength(1);
    expect(ctx.calls.find((c) => c.name === 'runs')?.args[0]).toEqual({ agentId: grok.id, limit: 50 });

    const screen = view(m).toText();
    expect(screen).toContain('Run traces');
    expect(screen).toContain('anthropic/claude-sonnet-4-5');
    expect(screen).toContain('fail:rate_limit');
    expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);

    // Inspect first run with Enter
    update(m, { type: 'key', key: key('enter') }, ctx);
    const detailScreen = view(m).toText();
    expect(detailScreen).toContain('Run trace');
    expect(detailScreen).toContain('Resolved model: claude-sonnet-4-5');
    expect(detailScreen).toContain('Explanation:');

    // Copy detail with y
    update(m, { type: 'key', key: printable('y') }, ctx);
    expect(ctx.copied.at(-1)).toContain('Provider:       anthropic');

    // Close detail, toggle scope to all bots with f
    update(m, { type: 'key', key: key('escape') }, ctx);
    update(m, { type: 'key', key: printable('f') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'runs').at(-1)?.args[0]).toEqual({ limit: 50 });
  });

  it('degrades gracefully when trace endpoint is absent (null or 404)', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m);
    const origApi = ctx.api;
    ctx.api = new Proxy(origApi, {
      get(target, prop) {
        if (prop === 'runs') {
          return () => {
            const p = Promise.resolve(null);
            ctx.pending.push(p);
            return p;
          };
        }
        return (target as unknown as Record<PropertyKey, unknown>)[prop];
      },
    });
    act(m, 'traces', ctx);
    await settle(ctx);

    const screen = view(m).toText();
    expect(screen).toContain('Run traces are not available');
    expect(screen).toContain('Endpoint unavailable');
    expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);

    // Esc closes cleanly back to chat
    update(m, { type: 'key', key: key('escape') }, ctx);
    expect(m.overlays).toHaveLength(0);

    // Also handles ApiError 404 directly
    const ctx404 = fakeCtx(() => m, { runs: () => new ApiError(404, 'http_404', 'Not Found') });
    openTraces(m, ctx404);
    await settle(ctx404);
    expect(view(m).toText()).toContain('Endpoint unavailable');
  });
});
