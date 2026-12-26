import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import type { EvalCaseView, EvalRunDetail, EvalRunSummary } from '../../src/api/types.js';
import { commands } from '../../src/state/commands.js';
import { termbotSlashCommands } from '../../src/state/composer.js';
import {
  formatEvalCaseDetail,
  formatEvalCaseRow,
  formatEvalRunDetail,
  formatEvalRunRow,
  openEvals,
} from '../../src/state/evals.js';
import { act, update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const grok = agent('Grok');

const sampleRuns: EvalRunSummary[] = [
  {
    id: 'eval-run-1',
    provider: 'mock',
    model: 'mock',
    status: 'completed',
    totalCases: 2,
    passedCases: 2,
    failedCases: 0,
    avgScore: 95,
    startedAt: NOW - 120_000,
    finishedAt: NOW - 118_500,
    durationMs: 1500,
  },
  {
    id: 'eval-run-2',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    status: 'failed',
    totalCases: 2,
    passedCases: 1,
    failedCases: 1,
    avgScore: 55,
    startedAt: NOW - 300_000,
    finishedAt: NOW - 295_000,
    durationMs: 5000,
  },
];

const sampleRunDetail: EvalRunDetail = {
  ...sampleRuns[0],
  results: [
    {
      id: 'res-1',
      runId: 'eval-run-1',
      caseId: 'case-1',
      caseName: 'Greeting check',
      agentId: grok.id,
      agentName: 'Grok',
      traceId: 'trace-1',
      status: 'pass',
      score: 100,
      passThreshold: 70,
      passed: true,
      outputPreview: 'Hello! How can I help?',
      latencyMs: 650,
      totalTokens: 210,
      toolCalls: [],
      criteria: [
        { kind: 'status', label: 'Run status', weight: 25, passed: true, score: 100, detail: 'Status matched "ok".' },
        { kind: 'mustInclude', label: 'Must include', weight: 35, passed: true, score: 100, detail: 'All substrings matched.' },
      ],
      error: null,
      createdAt: NOW - 119_000,
    },
  ],
};

const sampleCases: EvalCaseView[] = [
  {
    id: 'case-1',
    name: 'Greeting check',
    description: 'Ensures polite greeting',
    sourceTraceId: 'trace-0',
    agentId: grok.id,
    agentName: 'Grok',
    prompt: 'Say hello concisely.',
    rubric: {
      expectedStatus: 'ok',
      mustInclude: ['hello'],
      mustNotInclude: ['error'],
      expectedTools: [],
      maxLatencyMs: 5000,
      maxTokens: 1000,
      passThreshold: 70,
      weights: {},
    },
    createdAt: NOW - 86_400_000,
    updatedAt: NOW - 3_600_000,
  },
];

describe('Api eval methods & absent-endpoint handling', () => {
  function mockFetch(routes: Record<string, { status: number; body: unknown }>) {
    const seen: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const u = new URL(url);
      seen.push(u.pathname + u.search);
      const hit = routes[u.pathname] ?? { status: 404, body: { error: 'Not found' } };
      return new Response(JSON.stringify(hit.body), {
        status: hit.status,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    return { fetchImpl, seen };
  }

  it('calls cases, runs, and run detail endpoints with query params', async () => {
    const { fetchImpl, seen } = mockFetch({
      '/api/usage/evals/cases': { status: 200, body: { cases: sampleCases } },
      '/api/usage/evals/runs': { status: 200, body: { runs: sampleRuns } },
      '/api/usage/evals/runs/eval-run-1': { status: 200, body: sampleRunDetail },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });

    expect(await api.evalCases({ agentId: grok.id })).toEqual(sampleCases);
    expect(await api.evalCases()).toEqual(sampleCases);
    expect(await api.evalRuns({ limit: 15 })).toEqual(sampleRuns);
    expect(await api.evalRun('eval-run-1')).toEqual(sampleRunDetail);
    expect(seen).toEqual([
      `/api/usage/evals/cases?agentId=${encodeURIComponent(grok.id)}`,
      '/api/usage/evals/cases',
      '/api/usage/evals/runs?limit=15',
      '/api/usage/evals/runs/eval-run-1',
    ]);
  });

  it('returns null on 404/405 and propagates 500 errors', async () => {
    const missing = mockFetch({ '/api/usage/evals/runs': { status: 405, body: { error: 'No' } } });
    const apiMissing = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: missing.fetchImpl });
    expect(await apiMissing.evalCases()).toBeNull();
    expect(await apiMissing.evalRuns()).toBeNull();
    expect(await apiMissing.evalRun('eval-run-1')).toBeNull();

    const fail = mockFetch({
      '/api/usage/evals/cases': { status: 500, body: { error: 'Cases boom' } },
      '/api/usage/evals/runs': { status: 500, body: { error: 'Runs boom' } },
      '/api/usage/evals/runs/eval-run-1': { status: 500, body: { error: 'Detail boom' } },
    });
    const apiFail = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: fail.fetchImpl });
    await expect(apiFail.evalCases()).rejects.toThrow('Cases boom');
    await expect(apiFail.evalRuns()).rejects.toThrow('Runs boom');
    await expect(apiFail.evalRun('eval-run-1')).rejects.toThrow('Detail boom');
  });
});

describe('usage evals formatting', () => {
  it('formats run rows, case rows, run detail, and case detail', () => {
    const okRow = formatEvalRunRow(sampleRuns[0], NOW);
    expect(okRow.id).toBe('run:eval-run-1');
    expect(okRow.label).toBe('mock/mock');
    expect(okRow.tone).toBe('ok');
    expect(okRow.detail).toContain('2/2 passed');
    expect(okRow.detail).toContain('avg 95%');

    const failRow = formatEvalRunRow(sampleRuns[1], NOW);
    expect(failRow.tone).toBe('err');
    expect(failRow.detail).toContain('1/2 passed');

    const caseRow = formatEvalCaseRow(sampleCases[0], NOW);
    expect(caseRow.id).toBe('case:case-1');
    expect(caseRow.label).toBe('Greeting check');
    expect(caseRow.detail).toContain('Grok');
    expect(caseRow.detail).toContain('pass >=70%');
    expect(caseRow.detail).toContain('trace:trace-0');

    const runDetail = formatEvalRunDetail(sampleRunDetail, { now: NOW });
    expect(runDetail).toContain('Run ID:         eval-run-1');
    expect(runDetail).toContain('Results (1)');
    expect(runDetail).toContain('[pass] Greeting check');
    expect(runDetail).toContain('Run status (100%, w25)');
    expect(runDetail).toContain('Hello! How can I help?');

    const caseDetail = formatEvalCaseDetail(sampleCases[0], NOW);
    expect(caseDetail).toContain('Case ID:         case-1');
    expect(caseDetail).toContain('Say hello concisely.');
    expect(caseDetail).toContain('Must include:     hello');
    expect(caseDetail).toContain('Must not include: error');
    expect(caseDetail).toContain('Max latency:      5.00s');
    expect(caseDetail).toContain('Max tokens:       1,000');
  });
});

describe('usage evals overlay & commands', () => {
  it('registers evals in command palette and slash commands, supports runs/cases toggle, detail inspection, copy, and bot filter', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    expect(commands(m).some((c) => c.id === 'evals')).toBe(true);
    expect(termbotSlashCommands().some((c) => c.name === 'evals')).toBe(true);

    const ctx = fakeCtx(() => m, {
      evalRuns: sampleRuns,
      evalCases: sampleCases,
      evalRun: sampleRunDetail,
    });
    m.input = { text: '/evals', cursor: 6 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);

    const runsScreen = view(m).toText();
    expect(runsScreen).toContain('Usage evals');
    expect(runsScreen).toContain('mock/mock');
    expect(runsScreen).toContain('anthropic/claude-sonnet-4-5');
    expect(runsScreen.split('\n').every((line) => line.length <= 80)).toBe(true);

    // Inspect first run with Enter -> fetches evalRun(id)
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'evalRun')?.args).toEqual(['eval-run-1']);
    const runDetailScreen = view(m).toText();
    expect(runDetailScreen).toContain('Eval run');
    expect(runDetailScreen).toContain('Greeting check');

    // Close detail, copy run, switch to cases tab with t, inspect case
    update(m, { type: 'key', key: key('escape') }, ctx);
    update(m, { type: 'key', key: printable('y') }, ctx);
    expect(ctx.copied.at(-1)).toContain('Run ID:         eval-run-1');

    update(m, { type: 'key', key: printable('t') }, ctx);
    expect(view(m).toText()).toContain('Greeting check');
    update(m, { type: 'key', key: key('enter') }, ctx);
    expect(view(m).toText()).toContain('Say hello concisely.');

    // Close case detail, filter cases by focused bot with f
    update(m, { type: 'key', key: key('escape') }, ctx);
    update(m, { type: 'key', key: printable('f') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'evalCases').at(-1)?.args[0]).toEqual({ agentId: grok.id });
  });

  it('opens directly on cases tab via /evals cases', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, { evalRuns: sampleRuns, evalCases: sampleCases });
    m.input = { text: '/evals cases', cursor: 12 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(view(m).toText()).toContain('Tab: cases');
    expect(view(m).toText()).toContain('Greeting check');
  });

  it('degrades gracefully when eval endpoints are absent (null or 404), when evalRun returns null, and on 500 errors', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctxNull = fakeCtx(() => m);
    const origApi = ctxNull.api;
    ctxNull.api = new Proxy(origApi, {
      get(target, prop) {
        if (prop === 'evalRuns' || prop === 'evalCases' || prop === 'evalRun') {
          return () => {
            const p = Promise.resolve(null);
            ctxNull.pending.push(p);
            return p;
          };
        }
        return (target as unknown as Record<PropertyKey, unknown>)[prop];
      },
    });
    act(m, 'evals', ctxNull);
    await settle(ctxNull);

    const screen = view(m).toText();
    expect(screen).toContain('Usage evals are not available');
    expect(screen).toContain('Endpoint unavailable');
    expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);

    update(m, { type: 'key', key: key('escape') }, ctxNull);
    expect(m.overlays).toHaveLength(0);

    // evalRun returning null shows graceful message in detail overlay
    const ctxDetailNull = fakeCtx(() => m, { evalRuns: sampleRuns, evalCases: sampleCases });
    const orig2 = ctxDetailNull.api;
    ctxDetailNull.api = new Proxy(orig2, {
      get(target, prop) {
        if (prop === 'evalRun') {
          return () => {
            const p = Promise.resolve(null);
            ctxDetailNull.pending.push(p);
            return p;
          };
        }
        return (target as unknown as Record<PropertyKey, unknown>)[prop];
      },
    });
    openEvals(m, ctxDetailNull);
    await settle(ctxDetailNull);
    update(m, { type: 'key', key: key('enter') }, ctxDetailNull);
    await settle(ctxDetailNull);
    expect(view(m).toText()).toContain('Run detail unavailable');
    update(m, { type: 'key', key: key('escape') }, ctxDetailNull);

    const ctx404 = fakeCtx(() => m, {
      evalRuns: () => new ApiError(404, 'http_404', 'Not Found'),
      evalCases: () => new ApiError(404, 'http_404', 'Not Found'),
    });
    openEvals(m, ctx404);
    await settle(ctx404);
    expect(view(m).toText()).toContain('Endpoint unavailable');

    const ctx500 = fakeCtx(() => m, {
      evalRuns: () => new ApiError(500, 'http_500', 'Eval DB offline'),
      evalCases: sampleCases,
    });
    openEvals(m, ctx500);
    await settle(ctx500);
    expect(view(m).toText()).toContain('Eval DB offline');
  });
});
