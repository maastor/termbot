/** Evidence store overlay & `/evidence` slash command flows. */
import { ApiError } from '../api/client.js';
import { redactEvidence, redactEvidenceText } from '../api/evidence.js';
import { EVIDENCE_KINDS, type Evidence, type EvidenceKindPreset } from '../api/types.js';
import { sanitize, sanitizeInline } from '../term/width.js';
import { ago } from '../ui/format.js';
import { openAdmin } from './admin.js';
import type { AdminRow, AdminState, Model, Overlay } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { errText, run, toast, type Ctx } from './update.js';

export { EVIDENCE_KINDS, redactEvidence, redactEvidenceText };

export const EVIDENCE_LIST_LIMIT = 50;
export const EVIDENCE_BODY_TRUNCATE_CHARS = 1200;

export interface EvidenceAdminState extends AdminState {
  filterKind?: string | null;
  filterTicket?: string | null;
  items?: Evidence[];
  unavailable?: boolean;
}

export type ParsedEvidenceArgs =
  | { mode: 'list'; kind?: string; ticket?: string }
  | { mode: 'show'; id: string }
  | { mode: 'invalid'; error: string };

const KIND_CYCLE: (EvidenceKindPreset | null)[] = [null, ...EVIDENCE_KINDS];
const TICKET_RE = /^(?:[A-Z][A-Z0-9]{0,9}-\d+|[a-z]{2,5}-\d+)$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const PRESET_SET = new Set<string>(EVIDENCE_KINDS);

const UNAVAILABLE_MSG = 'Evidence unavailable on this Maestro server. Update Maestro to use the evidence store.';
const UNAVAILABLE_EMPTY = 'Evidence unavailable (GET /api/evidence).';

function fmtIso(ts: number | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return 'unknown';
  return new Date(ts).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, 'Z');
}

export function isEvidenceUnavailableError(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 405) return true;
  if (e.status === 503 && (e.code === 'unavailable' || e.code === 'http_503')) return true;
  if (e.status === 404 && e.code !== 'not_found') return true;
  return false;
}

/** Parse arguments passed after `/evidence`. */
export function parseEvidenceArgs(arg: string): ParsedEvidenceArgs {
  const tokens = arg.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return { mode: 'list' };

  if (tokens[0].toLowerCase() === 'show') {
    const id = tokens[1]?.trim();
    if (!id) return { mode: 'invalid', error: 'Usage: /evidence show <id>' };
    return { mode: 'show', id };
  }

  let kind: string | undefined;
  let ticket: string | undefined;
  for (const tok of tokens) {
    if (tok.toLowerCase().startsWith('kind:')) {
      const val = tok.slice(5).trim();
      if (!val || !SLUG_RE.test(val)) {
        return { mode: 'invalid', error: 'Usage: /evidence [kind|ticket] | /evidence show <id>' };
      }
      kind = val.toLowerCase();
      continue;
    }
    if (tok.toLowerCase().startsWith('ticket:')) {
      const val = tok.slice(7).trim();
      if (!val || !TICKET_RE.test(val)) {
        return { mode: 'invalid', error: 'Usage: /evidence [kind|ticket] | /evidence show <id>' };
      }
      ticket = val.toUpperCase();
      continue;
    }
    const lower = tok.toLowerCase();
    if (PRESET_SET.has(lower)) {
      kind = lower;
    } else if (TICKET_RE.test(tok)) {
      ticket = tok.toUpperCase();
    } else if (SLUG_RE.test(tok)) {
      kind = lower;
    } else {
      return { mode: 'invalid', error: 'Usage: /evidence [kind|ticket] | /evidence show <id>' };
    }
  }
  return {
    mode: 'list',
    ...(kind ? { kind } : {}),
    ...(ticket ? { ticket } : {}),
  };
}

/** Non-mutating sort of evidence items newest-first by `createdAt`. */
export function sortEvidenceNewestFirst(items: readonly Evidence[]): Evidence[] {
  return [...items].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

function evidenceHead(state: EvidenceAdminState): string[] {
  const count = state.items?.length ?? 0;
  const kindLabel = state.filterKind ?? 'all';
  const ticketLabel = state.filterTicket ?? 'all';
  return [
    `${count} item${count === 1 ? '' : 's'} · kind: ${kindLabel} · ticket: ${ticketLabel}`,
    'enter show · f kind · c clear · y copy · r refresh',
  ];
}

export function formatEvidenceRow(ev: Evidence, now: number): AdminRow {
  const clean = redactEvidence(ev);
  const label = sanitizeInline(clean.title) || '(untitled)';
  const detail = [
    sanitizeInline(String(clean.kind ?? '')),
    clean.ticket ? sanitizeInline(clean.ticket) : '',
    sanitizeInline(clean.id),
    ago(clean.createdAt, now),
  ].filter(Boolean).join(' · ');
  const tone: AdminRow['tone'] = clean.kind === 'verdict' || clean.kind === 'test' ? 'ok' : undefined;
  return {
    id: clean.id,
    label,
    detail,
    ...(tone ? { tone } : {}),
    data: clean,
  };
}

export function formatEvidenceDetail(
  ev: Evidence,
  opts: {
    now: number;
    maxBodyChars?: number;
    loading?: boolean;
    detailError?: string;
  },
): string {
  const clean = redactEvidence(ev);
  const cap = Math.max(0, Math.floor(opts.maxBodyChars ?? EVIDENCE_BODY_TRUNCATE_CHARS));
  const lines: string[] = [
    `ID:      ${sanitizeInline(clean.id)}`,
    `Kind:    ${sanitizeInline(String(clean.kind ?? 'unknown'))}`,
    `Title:   ${sanitizeInline(clean.title) || '(untitled)'}`,
    `Ticket:  ${clean.ticket ? sanitizeInline(clean.ticket) : 'none'}`,
    `URL:     ${clean.url ? sanitizeInline(clean.url) : 'none'}`,
    ...(clean.agentId ? [`Agent:   ${sanitizeInline(clean.agentId)}`] : []),
    ...(clean.threadId ? [`Thread:  ${sanitizeInline(clean.threadId)}`] : []),
    `Created: ${fmtIso(clean.createdAt)} (${ago(clean.createdAt, opts.now)})`,
    '',
    'Body',
  ];

  if (opts.loading) {
    lines.push('  Loading evidence…');
  } else if (opts.detailError) {
    lines.push(`  ${sanitizeInline(opts.detailError)}`);
  } else {
    const rawBody = typeof clean.body === 'string' ? sanitize(clean.body) : '';
    if (!rawBody) {
      lines.push('  (none)');
    } else if (rawBody.length > cap) {
      lines.push(rawBody.slice(0, cap));
      lines.push(`… (truncated, showing ${cap} of ${rawBody.length} chars)`);
    } else {
      lines.push(rawBody);
    }
  }
  return lines.join('\n');
}

function setUnavailable(state: EvidenceAdminState) {
  state.loading = false;
  state.unavailable = true;
  state.items = [];
  state.rows = [];
  state.idx = 0;
  state.error = undefined;
  state.head = [UNAVAILABLE_MSG];
  state.empty = UNAVAILABLE_EMPTY;
}

/** Open the `/evidence show <id>` detail overlay with redaction, truncation, and graceful 404 handling. */
export function openEvidenceShow(m: Model, ctx: Ctx, id: string, initial?: Evidence) {
  const safeId = sanitizeInline(id);
  const initialClean = initial ? redactEvidence(initial) : undefined;
  const titleLabel = initialClean ? (sanitizeInline(initialClean.title) || safeId) : safeId;
  const detailOverlay: Extract<Overlay, { kind: 'detail' }> = {
    kind: 'detail',
    title: `Evidence · ${titleLabel}`,
    text: initialClean
      ? formatEvidenceDetail(initialClean, { now: m.now, loading: true })
      : `ID:      ${safeId}\n\nLoading evidence…`,
    scroll: 0,
  };
  m.overlays.push(detailOverlay);
  const owned = whileCurrent(ctx, () => m.overlays.includes(detailOverlay));
  run(
    owned,
    ctx.api.getEvidence(id),
    (m, ev) => {
      if (!m.overlays.includes(detailOverlay)) return;
      if (ev === null) {
        detailOverlay.text = UNAVAILABLE_MSG;
        return;
      }
      const clean = redactEvidence(ev);
      detailOverlay.title = `Evidence · ${sanitizeInline(clean.title) || safeId}`;
      detailOverlay.text = formatEvidenceDetail(clean, { now: m.now });
    },
    (m, e) => {
      if (!m.overlays.includes(detailOverlay)) return;
      if (e instanceof ApiError && e.status === 404 && e.code === 'not_found') {
        detailOverlay.text = `Evidence not found: ${safeId}.`;
        return;
      }
      if (isEvidenceUnavailableError(e)) {
        detailOverlay.text = UNAVAILABLE_MSG;
        return;
      }
      detailOverlay.text = initialClean
        ? formatEvidenceDetail(initialClean, { now: m.now, detailError: errText(e) })
        : `Failed to load evidence ${safeId}: ${sanitizeInline(errText(e))}`;
    },
  );
}

/** Open the `/evidence` list overlay. */
export function openEvidence(
  m: Model,
  ctx: Ctx,
  opts: { kind?: string | null; ticket?: string | null } = {},
) {
  openAdmin(m, ctx, {
    screen: 'evidence',
    title: 'Evidence',
    empty: 'No evidence recorded yet.',
    on: ['evidence_created', 'resync'],
    filterKind: opts.kind ?? null,
    filterTicket: opts.ticket ?? null,
    keys: [
      {
        keys: ['enter', 'i'],
        label: 'enter show',
        needsRow: true,
        run(m, ctx, row) {
          const ev = row?.data as Evidence | undefined;
          if (!ev) return;
          openEvidenceShow(m, ctx, ev.id, ev);
        },
      },
      {
        keys: ['f'],
        label: 'f kind',
        run(m, ctx, _row, admin) {
          const state = admin as EvidenceAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_MSG, 'info');
            return;
          }
          const curIdx = KIND_CYCLE.indexOf((state.filterKind ?? null) as EvidenceKindPreset | null);
          state.filterKind = KIND_CYCLE[(curIdx + 1) % KIND_CYCLE.length];
          state.reload?.(m, ctx, state);
        },
      },
      {
        keys: ['c'],
        label: 'c clear',
        run(m, ctx, _row, admin) {
          const state = admin as EvidenceAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_MSG, 'info');
            return;
          }
          if (!state.filterKind && !state.filterTicket) return;
          state.filterKind = null;
          state.filterTicket = null;
          state.reload?.(m, ctx, state);
        },
      },
      {
        keys: ['y'],
        label: 'y copy',
        needsRow: true,
        run(m, ctx, row) {
          const ev = row?.data as Evidence | undefined;
          if (!ev) return;
          ctx.copy(formatEvidenceDetail(ev, { now: m.now }));
          toast(m, 'Copied evidence.', 'ok');
        },
      },
    ],
    reload(m, ctx, admin) {
      const state = admin as EvidenceAdminState;
      const current = claim(state, 'rows');
      const owned = whileCurrent(ctx, () => current() && m.overlays.some((o) => o.kind === 'admin' && o.a === state));
      state.loading = true;
      state.error = undefined;
      const kind = state.filterKind ?? undefined;
      const ticket = state.filterTicket ?? undefined;
      const keepId = state.rows[state.idx]?.id;
      run(
        owned,
        ctx.api.listEvidence({
          ...(kind ? { kind } : {}),
          ...(ticket ? { ticket } : {}),
          limit: EVIDENCE_LIST_LIMIT,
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
            state.error = 'Unexpected response from evidence endpoint.';
            return;
          }
          const sorted = sortEvidenceNewestFirst(items.map((ev) => redactEvidence(ev)));
          state.loading = false;
          state.unavailable = false;
          state.items = sorted;
          state.rows = sorted.map((ev) => formatEvidenceRow(ev, m.now));
          const at = keepId ? state.rows.findIndex((r) => r.id === keepId) : -1;
          state.idx = at >= 0 ? at : Math.min(state.idx, Math.max(0, state.rows.length - 1));
          state.head = evidenceHead(state);
          const filtered = Boolean(kind || ticket);
          state.empty = filtered
            ? 'No matching evidence. Press f to change kind or c to clear filters.'
            : 'No evidence recorded yet.';
          state.error = undefined;
        },
        (_m, e) => {
          if (!current()) return;
          if ((e instanceof ApiError && e.status === 404) || isEvidenceUnavailableError(e)) {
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
    filterKind?: string | null;
    filterTicket?: string | null;
  });
}
