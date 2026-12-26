/** Per-run observability trace view (MT-73): provider, resolved model, tokens with explanation, latency, tool calls, failure class. */
import { ApiError } from '../api/client.js';
import type { RunTrace, RunTraceTokens, RunTraceToolCall } from '../api/types.js';
import { ago } from '../ui/format.js';
import { routineRunLabel } from '../ui/badges.js';
import { openAdmin } from './admin.js';
import { focusedBotId, type AdminRow, type AdminState, type Model } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { fmtTokens } from './usage.js';
import { agentById, errText, run, toast, type Ctx } from './update.js';

export const TRACES_LIMIT = 50;

export interface TracesAdminState extends AdminState {
  filterAgentId?: string | null;
  traces?: RunTrace[];
}

export function normalizeStartedAt(startedAt: number | string | null | undefined): number | null {
  if (typeof startedAt === 'number' && Number.isFinite(startedAt)) return startedAt;
  if (typeof startedAt === 'string' && startedAt.trim()) {
    const asNum = Number(startedAt);
    if (Number.isFinite(asNum)) return asNum;
    const parsed = Date.parse(startedAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function formatLatency(latencyMs: number | null | undefined): string {
  if (typeof latencyMs !== 'number' || !Number.isFinite(latencyMs) || latencyMs < 0) return 'n/a';
  if (latencyMs < 1000) return `${Math.round(latencyMs)}ms`;
  if (latencyMs < 60_000) return `${(latencyMs / 1000).toFixed(latencyMs >= 10_000 ? 1 : 2)}s`;
  const mins = Math.floor(latencyMs / 60_000);
  const secs = Math.round((latencyMs % 60_000) / 1000);
  return `${mins}m${secs}s`;
}

export function toolCallCount(toolCalls: RunTrace['toolCalls']): number {
  if (typeof toolCalls === 'number' && Number.isFinite(toolCalls)) return Math.max(0, Math.floor(toolCalls));
  if (Array.isArray(toolCalls)) return toolCalls.length;
  return 0;
}

export function formatToolCallsSummary(toolCalls: RunTrace['toolCalls']): string {
  const n = toolCallCount(toolCalls);
  return `${n} tool${n === 1 ? '' : 's'}`;
}

export function formatToolCallsDetail(toolCalls: RunTrace['toolCalls']): string[] {
  if (Array.isArray(toolCalls)) {
    if (!toolCalls.length) return ['0'];
    return toolCalls.map((tc, i) => {
      if (typeof tc === 'string') return `  ${i + 1}. ${tc}`;
      const item = tc as RunTraceToolCall;
      const name = item.name || item.tool || item.id || 'tool';
      const parts = [
        item.status ? item.status : '',
        typeof item.latencyMs === 'number' ? formatLatency(item.latencyMs) : '',
        item.error ? `error: ${item.error}` : '',
      ].filter(Boolean);
      return `  ${i + 1}. ${name}${parts.length ? ` (${parts.join(' · ')})` : ''}`;
    });
  }
  if (typeof toolCalls === 'number' && Number.isFinite(toolCalls)) return [String(Math.max(0, Math.floor(toolCalls)))];
  return ['0'];
}

export function explainTokenSource(source: string | null | undefined): string {
  const raw = (source ?? '').trim();
  const key = raw.toLowerCase();
  if (!key) return 'Unknown source (server did not specify whether counts were reported or estimated).';
  if (key === 'reported' || key === 'provider' || key === 'exact' || key === 'usage') {
    return `${raw}: exact counts reported by the model provider.`;
  }
  if (key === 'estimated' || key === 'approx' || key === 'approximate' || key === 'heuristic') {
    return `${raw}: estimated locally from message and tool sizes (provider did not return full breakdown).`;
  }
  if (key === 'hybrid' || key === 'mixed' || key === 'partial') {
    return `${raw}: provider total combined with locally estimated bucket breakdown.`;
  }
  return `${raw}: token accounting source reported by Maestro.`;
}

function tokenNum(v: number | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
}

export function resolvedTotalTokens(tokens: RunTraceTokens | null | undefined): number | null {
  if (!tokens) return null;
  const total = tokenNum(tokens.total);
  if (total !== null) return total;
  const parts = [tokens.system, tokens.history, tokens.tools, tokens.output].map(tokenNum).filter((n): n is number => n !== null);
  return parts.length ? parts.reduce((a, b) => a + b, 0) : null;
}

export function hasFailure(failureClass: string | null | undefined): boolean {
  const v = (failureClass ?? '').trim().toLowerCase();
  return !!v && v !== 'none' && v !== 'ok';
}

export function formatFailureClass(failureClass: string | null | undefined): string {
  const v = (failureClass ?? '').trim();
  return v || 'none';
}

export function formatRunTraceRow(trace: RunTrace, now: number): AdminRow {
  const provider = trace.provider?.trim() || 'unknown';
  const model = trace.model?.trim() || 'unknown';
  const total = resolvedTotalTokens(trace.tokens);
  const src = trace.tokens?.source?.trim();
  const tokText = total === null ? 'tok n/a' : `tok ${fmtTokens(total)}${src ? ` (${src})` : ''}`;
  const latency = formatLatency(trace.latencyMs);
  const tools = formatToolCallsSummary(trace.toolCalls);
  const failed = hasFailure(trace.failureClass);
  const failText = failed ? `fail:${formatFailureClass(trace.failureClass)}` : 'ok';
  const started = normalizeStartedAt(trace.startedAt);
  const when = started !== null ? ago(started, now) : '';
  const triggerLabel = routineRunLabel(trace);
  const detail = [
    ...(failed ? [failText] : []),
    ...(triggerLabel ? [triggerLabel] : []),
    tokText,
    latency,
    tools,
    ...(failed ? [] : [failText]),
    when,
  ].filter(Boolean).join(' · ');
  return {
    id: trace.id,
    label: `${provider}/${model}`,
    detail,
    tone: failed ? 'err' : 'ok',
    data: trace,
  };
}

export function formatRunTraceDetail(m: Model, trace: RunTrace): string {
  const started = normalizeStartedAt(trace.startedAt);
  const startedIso = started !== null ? new Date(started).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, 'Z') : 'unknown';
  const startedRel = started !== null ? ` (${ago(started, m.now)})` : '';
  const botName = trace.agentName || (trace.agentId ? agentById(m, trace.agentId)?.name : undefined);
  const provider = trace.provider?.trim() || 'unknown';
  const model = trace.model?.trim() || 'unknown';
  const latencyStr = typeof trace.latencyMs === 'number' && Number.isFinite(trace.latencyMs)
    ? `${formatLatency(trace.latencyMs)} (${Math.round(trace.latencyMs)} ms)`
    : 'n/a';
  const failure = formatFailureClass(trace.failureClass);
  const tok = trace.tokens;
  const fmtBucket = (v: number | undefined) => {
    const n = tokenNum(v);
    return n === null ? 'n/a' : n.toLocaleString('en-US');
  };
  const total = resolvedTotalTokens(tok);
  const totalStr = total === null ? 'n/a' : total.toLocaleString('en-US');
  const toolLines = formatToolCallsDetail(trace.toolCalls);
  const count = toolCallCount(trace.toolCalls);

  const triggerLabel = routineRunLabel(trace);
  const lines: string[] = [
    `Run ID:         ${trace.id}`,
    ...(botName ? [`Bot:            ${botName}`] : trace.agentId ? [`Bot ID:         ${trace.agentId}`] : []),
    ...(trace.threadId ? [`Thread:         ${trace.threadId}`] : []),
    ...(trace.routineName || trace.routineId ? [`Routine:        ${trace.routineName || trace.routineId}`] : []),
    ...(triggerLabel ? [`Trigger:        ${triggerLabel}`] : []),
    `Started:        ${startedIso}${startedRel}`,
    `Provider:       ${provider}`,
    `Resolved model: ${model}`,
    `Latency:        ${latencyStr}`,
    `Failure class:  ${failure}`,
    ...(trace.error ? [`Error:          ${trace.error}`] : []),
    '',
    'Tokens',
    `  System:       ${fmtBucket(tok?.system)}`,
    `  History:      ${fmtBucket(tok?.history)}`,
    `  Tools:        ${fmtBucket(tok?.tools)}`,
    `  Output:       ${fmtBucket(tok?.output)}`,
    `  Total:        ${totalStr}`,
    `  Source:       ${tok?.source?.trim() || 'unknown'}`,
    `  Explanation:  ${explainTokenSource(tok?.source)}`,
    '',
    `Tool calls (${count})`,
    ...toolLines,
  ];
  return lines.join('\n');
}

export function openTraces(m: Model, ctx: Ctx, opts: { agentId?: string | null } = {}) {
  const initialAgentId = opts.agentId !== undefined ? opts.agentId : (focusedBotId(m) ?? null);
  openAdmin(m, ctx, {
    screen: 'traces',
    title: 'Run traces',
    empty: 'No runs recorded yet.',
    filterAgentId: initialAgentId,
    keys: [
      {
        keys: ['enter', 'i'],
        label: 'enter inspect',
        needsRow: true,
        run(m, _ctx, row) {
          const trace = row?.data as RunTrace | undefined;
          if (!trace) return;
          m.overlays.push({
            kind: 'detail',
            title: `Run trace · ${trace.id}`,
            text: formatRunTraceDetail(m, trace),
            scroll: 0,
          });
        },
      },
      {
        keys: ['f'],
        label: 'f bot/all',
        run(m, ctx, _row, admin) {
          const state = admin as TracesAdminState;
          const target = focusedBotId(m);
          if (!target && !state.filterAgentId) {
            toast(m, 'Open or select a bot to filter by bot.', 'info');
            return;
          }
          state.filterAgentId = state.filterAgentId ? null : target;
          state.reload?.(m, ctx, state);
        },
      },
      {
        keys: ['y'],
        label: 'y copy',
        needsRow: true,
        run(m, ctx, row) {
          const trace = row?.data as RunTrace | undefined;
          if (!trace) return;
          ctx.copy(formatRunTraceDetail(m, trace));
          toast(m, 'Copied run trace.', 'ok');
        },
      },
    ],
    reload(m, ctx, admin) {
      const state = admin as TracesAdminState;
      const current = claim(state, 'rows');
      const owned = whileCurrent(ctx, () => current() && m.overlays.some((o) => o.kind === 'admin' && o.a === state));
      state.loading = true;
      state.error = undefined;
      const agentId = state.filterAgentId ?? undefined;
      const scopeLabel = agentId ? (agentById(m, agentId)?.name ?? agentId) : 'all bots';
      const keepId = state.rows[state.idx]?.id;
      run(
        owned,
        ctx.api.runs({ ...(agentId ? { agentId } : {}), limit: TRACES_LIMIT }),
        (m, list) => {
          if (!current()) return;
          state.loading = false;
          if (list === null) {
            state.traces = [];
            state.rows = [];
            state.idx = 0;
            state.error = undefined;
            state.head = ['Run traces are not available on this Maestro server yet. Update Maestro to inspect per-run traces.'];
            state.empty = 'Endpoint unavailable (GET /api/runs or /api/traces).';
            return;
          }
          if (!Array.isArray(list)) {
            state.traces = [];
            state.rows = [];
            state.idx = 0;
            state.head = undefined;
            state.error = 'Unexpected response from run traces endpoint.';
            return;
          }
          const sorted = [...list].sort((x, y) => (normalizeStartedAt(y.startedAt) ?? 0) - (normalizeStartedAt(x.startedAt) ?? 0));
          state.traces = sorted;
          state.rows = sorted.map((tr) => formatRunTraceRow(tr, m.now));
          const at = keepId ? state.rows.findIndex((r) => r.id === keepId) : -1;
          state.idx = at >= 0 ? at : Math.min(state.idx, Math.max(0, state.rows.length - 1));
          const failures = sorted.filter((tr) => hasFailure(tr.failureClass)).length;
          state.head = [
            `Showing ${sorted.length} run${sorted.length === 1 ? '' : 's'} · scope: ${scopeLabel}${failures ? ` · ${failures} failed` : ''}`,
            'enter inspects tokens explanation, latency, tool calls, failure class · f switches scope',
          ];
          state.empty = agentId ? `No runs recorded for ${scopeLabel}. Press f for all bots.` : 'No runs recorded yet.';
          state.error = undefined;
        },
        (_m, e) => {
          if (!current()) return;
          state.loading = false;
          state.traces = [];
          state.rows = [];
          state.idx = 0;
          if (e instanceof ApiError && (e.status === 404 || e.status === 405)) {
            state.error = undefined;
            state.head = ['Run traces are not available on this Maestro server yet. Update Maestro to inspect per-run traces.'];
            state.empty = 'Endpoint unavailable (GET /api/runs or /api/traces).';
            return;
          }
          state.head = undefined;
          state.error = errText(e);
        },
      );
    },
  } as Parameters<typeof openAdmin>[2] & { filterAgentId?: string | null });
}
