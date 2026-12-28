/** State Summaries overlay & `/state` slash command flows. */
import { ApiError } from '../api/client.js';
import { normalizeStateSummary, redactStateSummary, redactStateSummaryText } from '../api/state-summaries.js';
import {
  STATE_SUMMARY_STATUSES,
  type StateSummary,
  type StateSummaryCompaction,
  type StateSummaryStatusPreset,
} from '../api/types.js';
import { sanitize, sanitizeInline } from '../term/width.js';
import { ago } from '../ui/format.js';
import { adminOverlay, openAdmin } from './admin.js';
import type { AdminRow, AdminState, Model, Overlay } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { errText, run, toast, type Ctx } from './update.js';

export { STATE_SUMMARY_STATUSES, normalizeStateSummary, redactStateSummary, redactStateSummaryText };

export const STATE_SUMMARY_LIST_LIMIT = 50;
export const STATE_SUMMARY_TRUNCATE_CHARS = 1200;
export const STATE_NEXT_TRUNCATE_CHARS = 400;
export const STATE_BLOCKER_TRUNCATE_CHARS = 300;
export const STATE_ROW_SUMMARY_MAX = 80;

export interface StateSummaryAdminState extends AdminState {
  filterStatus?: string | null;
  filterTicket?: string | null;
  filterPreset?: string | null;
  items?: StateSummary[];
  unavailable?: boolean;
}

export type ParsedStateSummaryArgs =
  | { mode: 'list'; ticket?: string; status?: string; preset?: string }
  | { mode: 'show'; id: string }
  | { mode: 'compact'; id: string }
  | { mode: 'invalid'; error: string };

const STATUS_CYCLE: (StateSummaryStatusPreset | null)[] = [null, ...STATE_SUMMARY_STATUSES];
const TICKET_RE = /^(?:[A-Z][A-Z0-9]{0,9}-\d+|[a-z]{2,5}-\d+)$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const STATUS_SET = new Set<string>(STATE_SUMMARY_STATUSES);

const LIST_USAGE = 'Usage: /state [ticket|status] | /state show <id> | /state compact <id>';
const UNAVAILABLE_MSG = 'State unavailable on this Maestro server. Update Maestro to use state summaries.';
const UNAVAILABLE_EMPTY = 'State unavailable (GET /api/state-summaries).';

function fmtIso(ts: number | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return 'unknown';
  return new Date(ts).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, 'Z');
}

function truncateInline(raw: string, max: number): string {
  const clean = sanitizeInline(raw);
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1))}…`;
}

function truncateBlock(raw: string, max: number): string[] {
  const cap = Math.max(0, Math.floor(max));
  if (raw.length <= cap) return [raw];
  return [raw.slice(0, cap), `… (truncated, showing ${cap} of ${raw.length} chars)`];
}

export function isStateSummaryUnavailableError(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 405) return true;
  if (e.status === 503 && (e.code === 'unavailable' || e.code === 'http_503')) return true;
  if (e.status === 404 && e.code !== 'not_found') return true;
  return false;
}

/** Parse arguments passed after `/state`. */
export function parseStateSummaryArgs(arg: string): ParsedStateSummaryArgs {
  const tokens = arg.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return { mode: 'list' };

  const head = tokens[0].toLowerCase();
  if (head === 'show') {
    const id = tokens[1]?.trim();
    if (!id) return { mode: 'invalid', error: 'Usage: /state show <id>' };
    return { mode: 'show', id };
  }
  if (head === 'compact') {
    const id = tokens[1]?.trim();
    if (!id) return { mode: 'invalid', error: 'Usage: /state compact <id>' };
    return { mode: 'compact', id };
  }

  let ticket: string | undefined;
  let status: string | undefined;
  let preset: string | undefined;
  for (const tok of tokens) {
    const lower = tok.toLowerCase();
    if (lower.startsWith('ticket:')) {
      const val = tok.slice(7).trim();
      if (!val || !TICKET_RE.test(val)) return { mode: 'invalid', error: LIST_USAGE };
      ticket = val.toUpperCase();
      continue;
    }
    if (lower.startsWith('status:')) {
      const val = tok.slice(7).trim();
      if (!val || !SLUG_RE.test(val)) return { mode: 'invalid', error: LIST_USAGE };
      status = val.toLowerCase();
      continue;
    }
    if (lower.startsWith('preset:')) {
      const val = tok.slice(7).trim();
      if (!val || !SLUG_RE.test(val)) return { mode: 'invalid', error: LIST_USAGE };
      preset = val.toLowerCase();
      continue;
    }
    if (STATUS_SET.has(lower)) {
      status = lower;
    } else if (TICKET_RE.test(tok)) {
      ticket = tok.toUpperCase();
    } else if (SLUG_RE.test(tok)) {
      status = lower;
    } else {
      return { mode: 'invalid', error: LIST_USAGE };
    }
  }
  return {
    mode: 'list',
    ...(ticket ? { ticket } : {}),
    ...(status ? { status } : {}),
    ...(preset ? { preset } : {}),
  };
}

/** Non-mutating sort of state summaries newest-first by `updatedAt` (falling back to `createdAt`). */
export function sortStateSummariesNewestFirst(items: readonly StateSummary[]): StateSummary[] {
  return [...items].sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0));
}

export function formatCompactionLine(c: StateSummaryCompaction | undefined, now: number): string {
  const trigger = c?.trigger ?? 'none';
  const parts: string[] = [trigger];
  const hasBefore = typeof c?.beforeTokens === 'number' && Number.isFinite(c.beforeTokens);
  const hasAfter = typeof c?.afterTokens === 'number' && Number.isFinite(c.afterTokens);
  if (hasBefore && hasAfter) {
    parts.push(`${c!.beforeTokens} -> ${c!.afterTokens} tokens`);
  } else if (hasBefore) {
    parts.push(`before ${c!.beforeTokens} tokens`);
  } else if (hasAfter) {
    parts.push(`after ${c!.afterTokens} tokens`);
  }
  if (typeof c?.compactedAt === 'number' && Number.isFinite(c.compactedAt)) {
    parts.push(`${fmtIso(c.compactedAt)} (${ago(c.compactedAt, now)})`);
  }
  return parts.join(' · ');
}

function stateHead(state: StateSummaryAdminState): string[] {
  const count = state.items?.length ?? 0;
  const statusLabel = state.filterStatus ?? 'all';
  const ticketLabel = state.filterTicket ?? 'all';
  const presetPart = state.filterPreset ? ` · preset: ${state.filterPreset}` : '';
  return [
    `${count} state${count === 1 ? '' : 's'} · status: ${statusLabel} · ticket: ${ticketLabel}${presetPart}`,
    'enter show · x compact · f status · c clear · y copy · r refresh',
  ];
}

function statusTone(status: string): AdminRow['tone'] {
  if (status === 'done') return 'ok';
  if (status === 'blocked' || status === 'paused') return 'warn';
  if (status === 'failed') return 'err';
  if (status === 'archived') return 'dim';
  return undefined;
}

export function formatStateSummaryRow(st: StateSummary, now: number): AdminRow {
  const clean = normalizeStateSummary(st);
  const label = truncateInline(clean.summary, STATE_ROW_SUMMARY_MAX) || '(empty summary)';
  const comp = clean.compaction;
  const hasTokens = typeof comp.beforeTokens === 'number' && typeof comp.afterTokens === 'number';
  const compBadge = hasTokens
    ? `${comp.beforeTokens}->${comp.afterTokens} tok`
    : comp.trigger !== 'none'
      ? `compact:${comp.trigger}`
      : '';
  const blockerBadge = clean.blockers.length
    ? `${clean.blockers.length} blocker${clean.blockers.length === 1 ? '' : 's'}`
    : '';
  const detail = [
    sanitizeInline(String(clean.status ?? '')),
    clean.ticket ? sanitizeInline(clean.ticket) : '',
    sanitizeInline(String(clean.preset ?? '')),
    compBadge,
    blockerBadge,
    sanitizeInline(clean.id),
    ago(clean.updatedAt ?? clean.createdAt, now),
  ].filter(Boolean).join(' · ');
  const tone = statusTone(String(clean.status ?? ''));
  return {
    id: clean.id,
    label,
    detail,
    ...(tone ? { tone } : {}),
    data: clean,
  };
}

export function formatStateSummaryDetail(
  st: StateSummary,
  opts: {
    now: number;
    maxSummaryChars?: number;
    maxNextChars?: number;
    maxBlockerChars?: number;
    loading?: boolean;
    detailError?: string;
    notice?: string;
  },
): string {
  const clean = normalizeStateSummary(st);
  const summaryCap = opts.maxSummaryChars ?? STATE_SUMMARY_TRUNCATE_CHARS;
  const nextCap = opts.maxNextChars ?? STATE_NEXT_TRUNCATE_CHARS;
  const blockerCap = opts.maxBlockerChars ?? STATE_BLOCKER_TRUNCATE_CHARS;

  const lines: string[] = [
    `ID:         ${sanitizeInline(clean.id)}`,
    `Status:     ${sanitizeInline(String(clean.status ?? 'unknown'))}`,
    `Ticket:     ${clean.ticket ? sanitizeInline(clean.ticket) : 'none'}`,
    `Preset:     ${sanitizeInline(String(clean.preset ?? 'unknown'))}`,
    ...(clean.agentId ? [`Agent:      ${sanitizeInline(clean.agentId)}`] : []),
    ...(clean.chatId ? [`Chat:       ${sanitizeInline(clean.chatId)}`] : []),
    `Compaction: ${formatCompactionLine(clean.compaction, opts.now)}`,
    `Evidence:   ${clean.evidenceIds.length ? clean.evidenceIds.map((id) => sanitizeInline(id)).join(', ') : 'none'}`,
    `Created:    ${fmtIso(clean.createdAt)} (${ago(clean.createdAt, opts.now)})`,
    `Updated:    ${fmtIso(clean.updatedAt)} (${ago(clean.updatedAt, opts.now)})`,
  ];

  if (opts.notice) lines.push('', sanitizeInline(opts.notice));
  if (opts.loading) lines.push('', 'Loading state summary…');
  if (opts.detailError) lines.push('', `Error: ${sanitizeInline(opts.detailError)}`);

  lines.push('', 'Summary');
  const rawSummary = typeof clean.summary === 'string' ? sanitize(clean.summary) : '';
  if (!rawSummary) {
    lines.push('  (none)');
  } else {
    lines.push(...truncateBlock(rawSummary, summaryCap));
  }

  lines.push('', 'Next');
  const rawNext = typeof clean.next === 'string' ? sanitize(clean.next) : '';
  if (!rawNext) {
    lines.push('  (none)');
  } else {
    lines.push(...truncateBlock(rawNext, nextCap));
  }

  lines.push('', 'Blockers');
  if (!clean.blockers.length) {
    lines.push('  (none)');
  } else {
    for (const blocker of clean.blockers) {
      const safe = sanitize(String(blocker));
      const [first, ...rest] = truncateBlock(safe, blockerCap);
      lines.push(`- ${first}`);
      for (const extra of rest) lines.push(`  ${extra}`);
    }
  }

  return lines.join('\n');
}

function setUnavailable(state: StateSummaryAdminState) {
  state.loading = false;
  state.unavailable = true;
  state.items = [];
  state.rows = [];
  state.idx = 0;
  state.error = undefined;
  state.head = [UNAVAILABLE_MSG];
  state.empty = UNAVAILABLE_EMPTY;
}

/** Open the `/state show <id>` detail overlay with redaction, truncation, and graceful 404 handling. */
export function openStateSummaryShow(m: Model, ctx: Ctx, id: string, initial?: StateSummary) {
  const safeId = sanitizeInline(id);
  const initialClean = initial ? normalizeStateSummary(initial) : undefined;
  const detailOverlay: Extract<Overlay, { kind: 'detail' }> = {
    kind: 'detail',
    title: `State · ${safeId}`,
    text: initialClean
      ? formatStateSummaryDetail(initialClean, { now: m.now, loading: true })
      : `ID:         ${safeId}\n\nLoading state summary…`,
    scroll: 0,
  };
  m.overlays.push(detailOverlay);
  const owned = whileCurrent(ctx, () => m.overlays.includes(detailOverlay));
  run(
    owned,
    ctx.api.getStateSummary(id),
    (m, st) => {
      if (!m.overlays.includes(detailOverlay)) return;
      if (st === null) {
        detailOverlay.text = UNAVAILABLE_MSG;
        return;
      }
      const clean = normalizeStateSummary(st);
      detailOverlay.title = `State · ${sanitizeInline(clean.id) || safeId}`;
      detailOverlay.text = formatStateSummaryDetail(clean, { now: m.now });
    },
    (m, e) => {
      if (!m.overlays.includes(detailOverlay)) return;
      if (e instanceof ApiError && e.status === 404 && e.code === 'not_found') {
        detailOverlay.text = `State summary not found: ${safeId}.`;
        return;
      }
      if (isStateSummaryUnavailableError(e)) {
        detailOverlay.text = UNAVAILABLE_MSG;
        return;
      }
      detailOverlay.text = initialClean
        ? formatStateSummaryDetail(initialClean, { now: m.now, detailError: errText(e) })
        : `Failed to load state ${safeId}: ${sanitizeInline(errText(e))}`;
    },
  );
}

/** Open the `/state compact <id>` flow, handling 409 busy and old-server 404 gracefully. */
export function openStateSummaryCompact(m: Model, ctx: Ctx, id: string, initial?: StateSummary) {
  const safeId = sanitizeInline(id);
  const initialClean = initial ? normalizeStateSummary(initial) : undefined;
  const detailOverlay: Extract<Overlay, { kind: 'detail' }> = {
    kind: 'detail',
    title: `State · ${safeId}`,
    text: initialClean
      ? formatStateSummaryDetail(initialClean, { now: m.now, notice: 'Compacting state summary…' })
      : `ID:         ${safeId}\n\nCompacting state summary…`,
    scroll: 0,
  };
  m.overlays.push(detailOverlay);
  const owned = whileCurrent(ctx, () => m.overlays.includes(detailOverlay));
  run(
    owned,
    ctx.api.compactStateSummary(id),
    (m, st) => {
      if (!m.overlays.includes(detailOverlay)) return;
      if (st === null) {
        detailOverlay.text = UNAVAILABLE_MSG;
        toast(m, UNAVAILABLE_MSG, 'info');
        return;
      }
      const clean = normalizeStateSummary(st);
      detailOverlay.title = `State · ${sanitizeInline(clean.id) || safeId}`;
      detailOverlay.text = formatStateSummaryDetail(clean, { now: m.now, notice: 'Compaction completed.' });
      toast(m, 'State summary compacted.', 'ok');
      const list = adminOverlay(m, 'state-summaries');
      if (list) list.reload?.(m, ctx, list);
    },
    (m, e) => {
      if (!m.overlays.includes(detailOverlay)) return;
      if (e instanceof ApiError && e.status === 409) {
        const msg = `State ${safeId} is busy (compaction already in progress). Try again shortly.`;
        detailOverlay.text = initialClean
          ? formatStateSummaryDetail(initialClean, { now: m.now, detailError: msg })
          : msg;
        toast(m, msg, 'info');
        return;
      }
      if (e instanceof ApiError && e.status === 404 && e.code === 'not_found') {
        detailOverlay.text = `State summary not found: ${safeId}.`;
        return;
      }
      if (isStateSummaryUnavailableError(e)) {
        detailOverlay.text = UNAVAILABLE_MSG;
        toast(m, UNAVAILABLE_MSG, 'info');
        return;
      }
      detailOverlay.text = initialClean
        ? formatStateSummaryDetail(initialClean, { now: m.now, detailError: errText(e) })
        : `Failed to compact state ${safeId}: ${sanitizeInline(errText(e))}`;
    },
  );
}

/** Open the `/state` list overlay. */
export function openStateSummaries(
  m: Model,
  ctx: Ctx,
  opts: { status?: string | null; ticket?: string | null; preset?: string | null } = {},
) {
  openAdmin(m, ctx, {
    screen: 'state-summaries',
    title: 'State Summaries',
    empty: 'No state summaries recorded yet.',
    on: ['state_summary_created', 'state_summary_updated', 'state_summary_compacted', 'state_summaries_changed', 'resync'],
    filterStatus: opts.status ?? null,
    filterTicket: opts.ticket ?? null,
    filterPreset: opts.preset ?? null,
    keys: [
      {
        keys: ['enter', 'i'],
        label: 'enter show',
        needsRow: true,
        run(m, ctx, row) {
          const st = row?.data as StateSummary | undefined;
          if (!st) return;
          openStateSummaryShow(m, ctx, st.id, st);
        },
      },
      {
        keys: ['x'],
        label: 'x compact',
        needsRow: true,
        run(m, ctx, row) {
          const st = row?.data as StateSummary | undefined;
          if (!st) return;
          openStateSummaryCompact(m, ctx, st.id, st);
        },
      },
      {
        keys: ['f'],
        label: 'f status',
        run(m, ctx, _row, admin) {
          const state = admin as StateSummaryAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_MSG, 'info');
            return;
          }
          const curIdx = STATUS_CYCLE.indexOf((state.filterStatus ?? null) as StateSummaryStatusPreset | null);
          state.filterStatus = STATUS_CYCLE[(curIdx + 1) % STATUS_CYCLE.length];
          state.reload?.(m, ctx, state);
        },
      },
      {
        keys: ['c'],
        label: 'c clear',
        run(m, ctx, _row, admin) {
          const state = admin as StateSummaryAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_MSG, 'info');
            return;
          }
          if (!state.filterStatus && !state.filterTicket && !state.filterPreset) return;
          state.filterStatus = null;
          state.filterTicket = null;
          state.filterPreset = null;
          state.reload?.(m, ctx, state);
        },
      },
      {
        keys: ['y'],
        label: 'y copy',
        needsRow: true,
        run(m, ctx, row) {
          const st = row?.data as StateSummary | undefined;
          if (!st) return;
          ctx.copy(formatStateSummaryDetail(st, { now: m.now }));
          toast(m, 'Copied state summary.', 'ok');
        },
      },
    ],
    reload(m, ctx, admin) {
      const state = admin as StateSummaryAdminState;
      const current = claim(state, 'rows');
      const owned = whileCurrent(ctx, () => current() && m.overlays.some((o) => o.kind === 'admin' && o.a === state));
      state.loading = true;
      state.error = undefined;
      const status = state.filterStatus ?? undefined;
      const ticket = state.filterTicket ?? undefined;
      const preset = state.filterPreset ?? undefined;
      const keepId = state.rows[state.idx]?.id;
      run(
        owned,
        ctx.api.listStateSummaries({
          ...(status ? { status } : {}),
          ...(ticket ? { ticket } : {}),
          ...(preset ? { preset } : {}),
          limit: STATE_SUMMARY_LIST_LIMIT,
        }),
        (m, items) => {
          if (!current()) return;
          if (items === null) {
            setUnavailable(state);
            return;
          }
          if (!Array.isArray(items)) {
            state.loading = false;
            state.unavailable = false;
            state.items = [];
            state.rows = [];
            state.idx = 0;
            state.head = undefined;
            state.error = 'Unexpected response from state summaries endpoint.';
            return;
          }
          const sorted = sortStateSummariesNewestFirst(items.map((st) => normalizeStateSummary(st)));
          state.loading = false;
          state.unavailable = false;
          state.items = sorted;
          state.rows = sorted.map((st) => formatStateSummaryRow(st, m.now));
          const at = keepId ? state.rows.findIndex((r) => r.id === keepId) : -1;
          state.idx = at >= 0 ? at : Math.min(state.idx, Math.max(0, state.rows.length - 1));
          state.head = stateHead(state);
          const filtered = Boolean(status || ticket || preset);
          state.empty = filtered
            ? 'No matching state summaries. Press f to change status or c to clear filters.'
            : 'No state summaries recorded yet.';
          state.error = undefined;
        },
        (_m, e) => {
          if (!current()) return;
          if ((e instanceof ApiError && e.status === 404) || isStateSummaryUnavailableError(e)) {
            setUnavailable(state);
            return;
          }
          state.loading = false;
          state.unavailable = false;
          state.items = [];
          state.rows = [];
          state.idx = 0;
          state.head = undefined;
          state.error = errText(e);
        },
      );
    },
  } as Parameters<typeof openAdmin>[2] & {
    filterStatus?: string | null;
    filterTicket?: string | null;
    filterPreset?: string | null;
  });
}
