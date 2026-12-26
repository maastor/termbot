/** Usage evals view (GET /api/usage/evals/runs, /api/usage/evals/runs/:id, /api/usage/evals/cases). */
import { ApiError } from '../api/client.js';
import type { EvalCaseView, EvalRunDetail, EvalRunSummary } from '../api/types.js';
import { ago } from '../ui/format.js';
import { openAdmin } from './admin.js';
import { focusedBotId, type AdminRow, type AdminState, type Model, type Overlay } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { formatLatency } from './traces.js';
import { fmtTokens } from './usage.js';
import { agentById, errText, run, toast, type Ctx } from './update.js';

export const EVALS_RUNS_LIMIT = 20;
export type EvalsTab = 'runs' | 'cases';

export interface EvalsAdminState extends AdminState {
  tab: EvalsTab;
  filterAgentId?: string | null;
  runs?: EvalRunSummary[];
  cases?: EvalCaseView[];
}

function fmtIso(ts: number | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return 'unknown';
  return new Date(ts).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, 'Z');
}

export function formatEvalRunRow(item: EvalRunSummary, now: number): AdminRow {
  const provider = item.provider?.trim() || 'unknown';
  const model = item.model?.trim() || 'unknown';
  const failed = item.status === 'failed' || item.failedCases > 0;
  const detail = [
    `${item.passedCases}/${item.totalCases} passed`,
    `avg ${Math.round(item.avgScore)}%`,
    formatLatency(item.durationMs),
    item.status,
    ago(item.startedAt, now),
  ].filter(Boolean).join(' · ');
  return {
    id: `run:${item.id}`,
    label: `${provider}/${model}`,
    detail,
    tone: failed ? 'err' : 'ok',
    data: item,
  };
}

export function formatEvalCaseRow(c: EvalCaseView, now: number): AdminRow {
  const detail = [
    c.agentName || c.agentId,
    `pass >=${Math.round(c.rubric.passThreshold)}%`,
    c.rubric.expectedStatus,
    ...(c.sourceTraceId ? [`trace:${c.sourceTraceId}`] : []),
    ago(c.updatedAt, now),
  ].filter(Boolean).join(' · ');
  return {
    id: `case:${c.id}`,
    label: c.name || c.id,
    detail,
    tone: 'ok',
    data: c,
  };
}

export function formatEvalRunDetail(
  item: EvalRunSummary | EvalRunDetail,
  opts: { now: number; loading?: boolean; error?: string },
): string {
  const lines: string[] = [
    `Run ID:         ${item.id}`,
    `Provider:       ${item.provider || 'unknown'}`,
    `Model:          ${item.model || 'unknown'}`,
    `Status:         ${item.status}`,
    `Passed:         ${item.passedCases}/${item.totalCases} (${item.failedCases} failed)`,
    `Average score:  ${Math.round(item.avgScore)}%`,
    `Duration:       ${formatLatency(item.durationMs)}`,
    `Started:        ${fmtIso(item.startedAt)} (${ago(item.startedAt, opts.now)})`,
    `Finished:       ${fmtIso(item.finishedAt)}`,
    '',
  ];

  if (opts.loading) {
    lines.push('Results', '  Loading per-case results…');
    return lines.join('\n');
  }
  if (opts.error) {
    lines.push('Results', `  ${opts.error}`);
    return lines.join('\n');
  }
  if (!('results' in item) || !Array.isArray(item.results)) {
    lines.push('Results', '  Run detail unavailable.');
    return lines.join('\n');
  }

  lines.push(`Results (${item.results.length})`);
  if (!item.results.length) {
    lines.push('  No case results recorded.');
    return lines.join('\n');
  }
  for (const r of item.results) {
    lines.push('');
    lines.push(`  [${r.status}] ${r.caseName || r.caseId} — ${Math.round(r.score)}% (threshold ${Math.round(r.passThreshold)}%)`);
    lines.push(`    Bot: ${r.agentName || r.agentId} · ${formatLatency(r.latencyMs)} · tok ${fmtTokens(r.totalTokens)}${r.traceId ? ` · trace ${r.traceId}` : ''}`);
    if (r.error) lines.push(`    Error: ${r.error}`);
    for (const c of r.criteria ?? []) {
      lines.push(`    ${c.passed ? 'ok' : 'fail'} ${c.label} (${Math.round(c.score)}%, w${c.weight}): ${c.detail}`);
    }
    if (r.outputPreview) lines.push(`    Output: ${r.outputPreview.replace(/\s+/g, ' ').trim()}`);
  }
  return lines.join('\n');
}

export function formatEvalCaseDetail(c: EvalCaseView, now: number): string {
  const r = c.rubric;
  const lines: string[] = [
    `Case ID:         ${c.id}`,
    `Name:            ${c.name || c.id}`,
    `Bot:             ${c.agentName || c.agentId}`,
    ...(c.sourceTraceId ? [`Source trace:    ${c.sourceTraceId}`] : []),
    ...(c.description ? [`Description:     ${c.description}`] : []),
    `Created:         ${fmtIso(c.createdAt)} (${ago(c.createdAt, now)})`,
    `Updated:         ${fmtIso(c.updatedAt)} (${ago(c.updatedAt, now)})`,
    '',
    'Prompt',
    `  ${c.prompt}`,
    '',
    'Rubric',
    `  Expected status:  ${r.expectedStatus}`,
    `  Pass threshold:   ${Math.round(r.passThreshold)}%`,
    `  Must include:     ${r.mustInclude.length ? r.mustInclude.join(', ') : 'none'}`,
    `  Must not include: ${r.mustNotInclude.length ? r.mustNotInclude.join(', ') : 'none'}`,
    `  Expected tools:   ${r.expectedTools.length ? r.expectedTools.join(', ') : 'none'}`,
    `  Max latency:      ${r.maxLatencyMs !== null ? formatLatency(r.maxLatencyMs) : 'none'}`,
    `  Max tokens:       ${r.maxTokens !== null ? r.maxTokens.toLocaleString('en-US') : 'none'}`,
  ];
  return lines.join('\n');
}

const UNAVAILABLE_HEAD = ['Usage evals are not available on this Maestro server yet. Update Maestro to inspect eval runs and cases.'];
const UNAVAILABLE_EMPTY = 'Endpoint unavailable (GET /api/usage/evals/runs, /api/usage/evals/cases).';

function rebuildRows(m: Model, state: EvalsAdminState, keepId?: string) {
  const runs = state.runs ?? [];
  const cases = state.cases ?? [];
  const agentId = state.filterAgentId ?? undefined;
  const scopeLabel = agentId ? (agentById(m, agentId)?.name ?? agentId) : 'all bots';
  state.rows = state.tab === 'runs'
    ? runs.map((r) => formatEvalRunRow(r, m.now))
    : cases.map((c) => formatEvalCaseRow(c, m.now));
  const at = keepId ? state.rows.findIndex((r) => r.id === keepId) : -1;
  state.idx = at >= 0 ? at : Math.min(state.idx, Math.max(0, state.rows.length - 1));
  state.head = [
    `Tab: ${state.tab} · ${runs.length} run${runs.length === 1 ? '' : 's'} · ${cases.length} case${cases.length === 1 ? '' : 's'} · scope: ${scopeLabel}`,
    'enter inspects detail · t runs/cases · f bot/all cases · y copy',
  ];
  state.empty = state.tab === 'runs'
    ? 'No eval runs recorded yet. Press t to inspect cases.'
    : agentId
      ? `No eval cases for ${scopeLabel}. Press f for all bots.`
      : 'No eval cases defined yet.';
}

export function openEvals(m: Model, ctx: Ctx, opts: { tab?: EvalsTab; agentId?: string | null } = {}) {
  openAdmin(m, ctx, {
    screen: 'evals',
    title: 'Usage evals',
    empty: 'No eval runs recorded yet.',
    tab: opts.tab ?? 'runs',
    filterAgentId: opts.agentId ?? null,
    keys: [
      {
        keys: ['enter', 'i'],
        label: 'enter inspect',
        needsRow: true,
        run(m, ctx, row, admin) {
          const state = admin as EvalsAdminState;
          if (!row?.data) return;
          if (state.tab === 'cases') {
            const c = row.data as EvalCaseView;
            m.overlays.push({
              kind: 'detail',
              title: `Eval case · ${c.name || c.id}`,
              text: formatEvalCaseDetail(c, m.now),
              scroll: 0,
            });
            return;
          }
          const summary = row.data as EvalRunSummary;
          const detailOverlay: Extract<Overlay, { kind: 'detail' }> = {
            kind: 'detail',
            title: `Eval run · ${summary.id}`,
            text: formatEvalRunDetail(summary, { now: m.now, loading: true }),
            scroll: 0,
          };
          m.overlays.push(detailOverlay);
          const current = claim(state, 'detail');
          const owned = whileCurrent(ctx, () => current() && m.overlays.includes(detailOverlay));
          run(
            owned,
            ctx.api.evalRun(summary.id),
            (m, detail) => {
              if (!current() || !m.overlays.includes(detailOverlay)) return;
              if (detail === null) {
                detailOverlay.text = formatEvalRunDetail(summary, {
                  now: m.now,
                  error: 'Run detail unavailable (GET /api/usage/evals/runs/:id).',
                });
                return;
              }
              detailOverlay.text = formatEvalRunDetail(detail, { now: m.now });
            },
            (m, e) => {
              if (!current() || !m.overlays.includes(detailOverlay)) return;
              detailOverlay.text = formatEvalRunDetail(summary, {
                now: m.now,
                error: e instanceof ApiError && (e.status === 404 || e.status === 405)
                  ? 'Run detail unavailable (GET /api/usage/evals/runs/:id).'
                  : errText(e),
              });
            },
          );
        },
      },
      {
        keys: ['t'],
        label: 't runs/cases',
        run(m, _ctx, _row, admin) {
          const state = admin as EvalsAdminState;
          if (!state.runs || !state.cases) return;
          state.tab = state.tab === 'runs' ? 'cases' : 'runs';
          state.idx = 0;
          rebuildRows(m, state);
        },
      },
      {
        keys: ['f'],
        label: 'f bot/all',
        run(m, ctx, _row, admin) {
          const state = admin as EvalsAdminState;
          const target = focusedBotId(m);
          if (!target && !state.filterAgentId) {
            toast(m, 'Open or select a bot to filter eval cases.', 'info');
            return;
          }
          if (state.tab === 'runs') {
            state.tab = 'cases';
            state.filterAgentId = target ?? state.filterAgentId ?? null;
          } else {
            state.filterAgentId = state.filterAgentId ? null : target;
          }
          state.reload?.(m, ctx, state);
        },
      },
      {
        keys: ['y'],
        label: 'y copy',
        needsRow: true,
        run(m, ctx, row, admin) {
          const state = admin as EvalsAdminState;
          if (!row?.data) return;
          if (state.tab === 'cases') {
            ctx.copy(formatEvalCaseDetail(row.data as EvalCaseView, m.now));
            toast(m, 'Copied eval case.', 'ok');
          } else {
            ctx.copy(formatEvalRunDetail(row.data as EvalRunSummary, { now: m.now }));
            toast(m, 'Copied eval run.', 'ok');
          }
        },
      },
    ],
    reload(m, ctx, admin) {
      const state = admin as EvalsAdminState;
      const current = claim(state, 'rows');
      const owned = whileCurrent(ctx, () => current() && m.overlays.some((o) => o.kind === 'admin' && o.a === state));
      state.loading = true;
      state.error = undefined;
      const agentId = state.filterAgentId ?? undefined;
      const keepId = state.rows[state.idx]?.id;
      run(
        owned,
        Promise.all([
          ctx.api.evalRuns({ limit: EVALS_RUNS_LIMIT }),
          ctx.api.evalCases(agentId ? { agentId } : {}),
        ]),
        (m, [runs, cases]) => {
          if (!current()) return;
          state.loading = false;
          if (runs === null || cases === null) {
            state.runs = undefined;
            state.cases = undefined;
            state.rows = [];
            state.idx = 0;
            state.error = undefined;
            state.head = UNAVAILABLE_HEAD;
            state.empty = UNAVAILABLE_EMPTY;
            return;
          }
          if (!Array.isArray(runs) || !Array.isArray(cases)) {
            state.runs = undefined;
            state.cases = undefined;
            state.rows = [];
            state.idx = 0;
            state.head = undefined;
            state.error = 'Unexpected response from usage evals endpoint.';
            return;
          }
          state.runs = runs;
          state.cases = cases;
          rebuildRows(m, state, keepId);
          state.error = undefined;
        },
        (_m, e) => {
          if (!current()) return;
          state.loading = false;
          state.runs = undefined;
          state.cases = undefined;
          state.rows = [];
          state.idx = 0;
          if (e instanceof ApiError && (e.status === 404 || e.status === 405)) {
            state.error = undefined;
            state.head = UNAVAILABLE_HEAD;
            state.empty = UNAVAILABLE_EMPTY;
            return;
          }
          state.head = undefined;
          state.error = errText(e);
        },
      );
    },
  } as Parameters<typeof openAdmin>[2] & { tab: EvalsTab; filterAgentId?: string | null });
}
