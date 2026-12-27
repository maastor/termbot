/** Tracked commitments and activity log overlay (/api/tracking, /api/tracking/:id, /api/tracking/:id/activity). */
import { ApiError } from '../api/client.js';
import type {
  TrackedItem,
  TrackedItemDetailResponse,
  TrackingDueFilter,
  TrackingKind,
  TrackingStatus,
} from '../api/types.js';
import { ago } from '../ui/format.js';
import { openAdmin } from './admin.js';
import type { AdminRow, AdminState, Model, Overlay } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { errText, field, form, run, submitForm, toast, type Ctx } from './update.js';

export const TRACKING_LIST_LIMIT = 50;
export const TRACKING_KINDS = ['reservation', 'delivery', 'reminder', 'project'] as const;
export const TRACKING_STATUSES = ['open', 'done', 'cancelled'] as const;
export const TRACKING_DUE_FILTERS = ['due', 'upcoming', 'none'] as const;

export interface TrackingAdminState extends AdminState {
  filterStatus?: TrackingStatus | null;
  filterKind?: TrackingKind | null;
  filterDue?: TrackingDueFilter | null;
  items?: TrackedItem[];
  total?: number;
  unavailable?: boolean;
}

const STATUS_CYCLE: (TrackingStatus | null)[] = [null, ...TRACKING_STATUSES];
const KIND_CYCLE: (TrackingKind | null)[] = [null, ...TRACKING_KINDS];
const DUE_CYCLE: (TrackingDueFilter | null)[] = [null, ...TRACKING_DUE_FILTERS];
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const RELATIVE_DUE_RE = /^\+(\d+)([mhdw])$/i;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?$/i;

const UNIT_MS: Record<string, number> = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

const UNAVAILABLE_HEAD = ['Tracking is not available on this Maestro server yet. Update Maestro to use tracking.'];
const UNAVAILABLE_EMPTY = 'Endpoint unavailable (GET /api/tracking).';
const UNAVAILABLE_TOAST = 'Tracking is not available on this Maestro server yet. Update Maestro.';

function fmtIso(ts: number | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return 'unknown';
  return new Date(ts).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, 'Z');
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

export function isTrackingUnavailableError(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 405) return true;
  if (e.status === 503 && (e.code === 'unavailable' || e.code === 'http_503')) return true;
  if (e.status === 404 && e.code !== 'not_found') return true;
  return false;
}

export function nextTrackingStatus(status: TrackingStatus): TrackingStatus {
  if (status === 'open') return 'done';
  if (status === 'done') return 'cancelled';
  return 'open';
}

export function parseDueInput(
  raw: string,
  now: number,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const s = raw.trim();
  if (!s) return { ok: true, value: undefined };

  const rel = RELATIVE_DUE_RE.exec(s);
  if (rel) {
    const n = Number(rel[1]);
    const unit = UNIT_MS[rel[2].toLowerCase()];
    if (!Number.isSafeInteger(n) || n <= 0) {
      return { ok: false, error: 'Relative due time must be a positive integer (e.g. +2h, +3d).' };
    }
    const ms = Math.floor(now) + n * unit;
    if (!Number.isSafeInteger(ms) || ms < 0) {
      return { ok: false, error: 'Due timestamp is out of range.' };
    }
    return { ok: true, value: ms };
  }

  const dateOnly = DATE_ONLY_RE.exec(s);
  if (dateOnly) {
    const y = Number(dateOnly[1]);
    const mo = Number(dateOnly[2]);
    const d = Number(dateOnly[3]);
    if (!isValidCalendarDate(y, mo, d)) {
      return { ok: false, error: 'Invalid calendar date.' };
    }
    const ms = Date.UTC(y, mo - 1, d);
    if (!Number.isSafeInteger(ms) || ms < 0) {
      return { ok: false, error: 'Due timestamp must be a valid date on or after 1970-01-01.' };
    }
    return { ok: true, value: ms };
  }

  const dt = DATE_TIME_RE.exec(s);
  if (dt) {
    const y = Number(dt[1]);
    const mo = Number(dt[2]);
    const d = Number(dt[3]);
    const hh = Number(dt[4]);
    const mm = Number(dt[5]);
    const ss = dt[6] ? Number(dt[6]) : 0;
    const tz = dt[7] ? dt[7].toUpperCase() : 'Z';
    if (!isValidCalendarDate(y, mo, d) || hh > 23 || mm > 59 || ss > 59) {
      return { ok: false, error: 'Invalid date or time.' };
    }
    if (tz !== 'Z') {
      const tzH = Number(tz.slice(1, 3));
      const tzM = Number(tz.slice(4, 6));
      if (tzH > 23 || tzM > 59) return { ok: false, error: 'Invalid timezone offset.' };
    }
    const iso = `${dt[1]}-${dt[2]}-${dt[3]}T${dt[4]}:${dt[5]}:${dt[6] ?? '00'}${tz}`;
    const ms = Date.parse(iso);
    if (!Number.isSafeInteger(ms) || ms < 0) {
      return { ok: false, error: 'Due timestamp is out of range.' };
    }
    return { ok: true, value: ms };
  }

  return { ok: false, error: 'Use +2h/+3d, YYYY-MM-DD, or YYYY-MM-DD HH:MM[Z|±HH:MM].' };
}

function trackingHead(state: TrackingAdminState): string[] {
  const count = state.items?.length ?? 0;
  const total = state.total ?? count;
  const statusLabel = state.filterStatus ?? 'all';
  const kindLabel = state.filterKind ?? 'all';
  const dueLabel = state.filterDue ?? 'all';
  return [
    `${count}/${total} item${total === 1 ? '' : 's'} · status: ${statusLabel} · kind: ${kindLabel} · due: ${dueLabel}`,
    'enter inspect · n new · a note · s status · f status · t kind · d due · c check · y copy',
  ];
}

export function formatTrackingRow(item: TrackedItem, now: number): AdminRow {
  const tone: AdminRow['tone'] = item.status === 'open' && item.isDue
    ? 'warn'
    : item.status === 'open'
      ? 'ok'
      : 'dim';
  const duePart = item.isDue
    ? (item.dueAt !== null ? `DUE ${ago(item.dueAt, now)}` : 'DUE')
    : (item.dueAt !== null ? `due ${ago(item.dueAt, now)}` : '');
  const entriesPart = `${item.activityCount} ${item.activityCount === 1 ? 'entry' : 'entries'}`;
  const detail = [
    item.kind,
    item.status,
    duePart,
    entriesPart,
    ago(item.updatedAt, now),
  ].filter(Boolean).join(' · ');
  return {
    id: item.id,
    label: item.title,
    detail,
    tone,
    data: item,
  };
}

export function formatTrackingDetail(
  item: TrackedItem | TrackedItemDetailResponse,
  opts: {
    now: number;
    loading?: boolean;
    detailError?: string;
  },
): string {
  const dueLine = item.dueAt !== null
    ? `${fmtIso(item.dueAt)} (${ago(item.dueAt, opts.now)})${item.isDue ? ' · DUE' : ''}`
    : 'none';
  const lines: string[] = [
    `ID:              ${item.id}`,
    `Title:           ${item.title}`,
    `Kind:            ${item.kind}`,
    `Status:          ${item.status}`,
    `Due:             ${dueLine}`,
    `Goal ID:         ${item.goalId || 'none'}`,
    ...(item.remindedAt !== null ? [`Reminded:        ${fmtIso(item.remindedAt)} (${ago(item.remindedAt, opts.now)})`] : []),
    `Created:         ${fmtIso(item.createdAt)} (${ago(item.createdAt, opts.now)})`,
    `Updated:         ${fmtIso(item.updatedAt)} (${ago(item.updatedAt, opts.now)})`,
    `Activity count:  ${item.activityCount}`,
  ];

  if (item.notes.trim()) {
    lines.push('', 'Notes', `  ${item.notes.trim()}`);
  }

  lines.push('');
  if (opts.loading) {
    lines.push('Activity', '  Loading activity…');
  } else if (opts.detailError) {
    lines.push('Activity', `  ${opts.detailError}`);
  } else if ('activity' in item && Array.isArray(item.activity)) {
    lines.push(`Activity (${item.activity.length})`);
    if (!item.activity.length) {
      lines.push('  No activity recorded yet.');
    } else {
      for (const entry of item.activity) {
        lines.push(`  - ${ago(entry.createdAt, opts.now)} · [${entry.kind}] ${entry.actor}: ${entry.summary}`);
      }
    }
  }

  return lines.join('\n');
}

function setUnavailable(state: TrackingAdminState) {
  state.loading = false;
  state.unavailable = true;
  state.items = [];
  state.rows = [];
  state.idx = 0;
  state.error = undefined;
  state.head = UNAVAILABLE_HEAD;
  state.empty = UNAVAILABLE_EMPTY;
}

export function openTracking(
  m: Model,
  ctx: Ctx,
  opts: { status?: TrackingStatus | null; kind?: TrackingKind | null; due?: TrackingDueFilter | null } = {},
) {
  openAdmin(m, ctx, {
    screen: 'tracking',
    title: 'Tracking',
    empty: 'No tracked items yet. Press n to create one.',
    on: ['tracking_changed', 'resync'],
    filterStatus: opts.status ?? null,
    filterKind: opts.kind ?? null,
    filterDue: opts.due ?? null,
    keys: [
      {
        keys: ['enter', 'i'],
        label: 'enter inspect',
        needsRow: true,
        run(m, ctx, row, admin) {
          const item = row?.data as TrackedItem | undefined;
          if (!item) return;
          const state = admin as TrackingAdminState;
          const detailOverlay: Extract<Overlay, { kind: 'detail' }> = {
            kind: 'detail',
            title: `Tracking · ${item.title}`,
            text: formatTrackingDetail(item, { now: m.now, loading: true }),
            scroll: 0,
          };
          m.overlays.push(detailOverlay);
          const current = claim(state, 'detail');
          const owned = whileCurrent(ctx, () => current() && m.overlays.includes(detailOverlay));
          run(
            owned,
            ctx.api.trackingItem(item.id),
            (m, detail) => {
              if (!current() || !m.overlays.includes(detailOverlay)) return;
              if (detail === null) {
                detailOverlay.text = formatTrackingDetail(item, {
                  now: m.now,
                  detailError: 'Tracking detail endpoint unavailable on this Maestro server.',
                });
                return;
              }
              detailOverlay.text = formatTrackingDetail(detail, { now: m.now });
            },
            (m, e) => {
              if (!current() || !m.overlays.includes(detailOverlay)) return;
              detailOverlay.text = formatTrackingDetail(item, {
                now: m.now,
                detailError: isTrackingUnavailableError(e)
                  ? 'Tracking detail endpoint unavailable on this Maestro server.'
                  : errText(e),
              });
            },
          );
        },
      },
      {
        keys: ['n'],
        label: 'n new',
        run(m, ctx, _row, admin) {
          const state = admin as TrackingAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_TOAST, 'info');
            return;
          }
          form(
            m,
            'New tracked item',
            [
              field('kind', 'Kind', 'reminder', { placeholder: 'reservation | delivery | reminder | project', hint: 'reservation, delivery, reminder, or project' }),
              field('title', 'Title', '', { placeholder: 'e.g. Dinner at 7pm', hint: 'required, 1-160 chars' }),
              field('dueAt', 'Due', '', { placeholder: '+2h, +3d, YYYY-MM-DD, or YYYY-MM-DD HH:MM', hint: 'optional (default UTC)' }),
              field('notes', 'Notes', '', { placeholder: 'Optional details or confirmation code', hint: 'optional' }),
              field('goalId', 'Goal ID', '', { placeholder: 'Optional linked goal id', hint: 'optional' }),
            ],
            (values) => {
              const kind = (values.kind ?? '').trim().toLowerCase();
              const title = (values.title ?? '').trim();
              const dueRaw = (values.dueAt ?? '').trim();
              const notes = (values.notes ?? '').trim();
              const goalId = (values.goalId ?? '').trim();
              const top = m.overlays.at(-1);
              if (!(TRACKING_KINDS as readonly string[]).includes(kind)) {
                if (top?.kind === 'form') top.error = 'Kind must be reservation, delivery, reminder, or project.';
                return;
              }
              if (!title) {
                if (top?.kind === 'form') top.error = 'A title is needed.';
                return;
              }
              if (title.length > 160) {
                if (top?.kind === 'form') top.error = 'Title must be 160 characters or fewer.';
                return;
              }
              const due = parseDueInput(dueRaw, m.now);
              if (!due.ok) {
                if (top?.kind === 'form') top.error = due.error;
                return;
              }
              if (notes.length > 20000) {
                if (top?.kind === 'form') top.error = 'Notes must be 20000 characters or fewer.';
                return;
              }
              if (goalId && !ID_RE.test(goalId)) {
                if (top?.kind === 'form') top.error = 'Goal ID must be 1-64 alphanumeric, _, or - characters.';
                return;
              }
              submitForm(
                m,
                ctx,
                () => ctx.api.createTrackingItem({
                  kind: kind as TrackingKind,
                  title,
                  ...(due.value !== undefined ? { dueAt: due.value } : {}),
                  ...(notes ? { notes } : {}),
                  ...(goalId ? { goalId } : {}),
                }),
                (m, created) => {
                  toast(m, `Created tracked item: ${created.title}`, 'ok');
                  state.reload?.(m, ctx, state);
                },
                (m, e) => {
                  const dialog = m.overlays.at(-1);
                  if (dialog?.kind === 'form') {
                    dialog.error = isTrackingUnavailableError(e) ? UNAVAILABLE_TOAST : errText(e);
                  }
                },
              );
            },
            'create',
          );
        },
      },
      {
        keys: ['a'],
        label: 'a note',
        needsRow: true,
        run(m, ctx, row, admin) {
          const state = admin as TrackingAdminState;
          const item = row?.data as TrackedItem | undefined;
          if (state.unavailable || !item) return;
          form(
            m,
            `Add note · ${item.title}`,
            [
              field('summary', 'Note', '', { placeholder: 'Update or status note', hint: 'required, 1-4000 chars' }),
            ],
            (values) => {
              const summary = (values.summary ?? '').trim();
              const top = m.overlays.at(-1);
              if (!summary) {
                if (top?.kind === 'form') top.error = 'A note is needed.';
                return;
              }
              if (summary.length > 4000) {
                if (top?.kind === 'form') top.error = 'Note must be 4000 characters or fewer.';
                return;
              }
              submitForm(
                m,
                ctx,
                () => ctx.api.addTrackingActivity(item.id, { summary, kind: 'note' }),
                (m) => {
                  toast(m, 'Added tracking note.', 'ok');
                  state.reload?.(m, ctx, state);
                },
                (m, e) => {
                  const dialog = m.overlays.at(-1);
                  if (dialog?.kind === 'form') {
                    dialog.error = isTrackingUnavailableError(e) ? UNAVAILABLE_TOAST : errText(e);
                  }
                },
              );
            },
            'add',
          );
        },
      },
      {
        keys: ['s'],
        label: 's status',
        needsRow: true,
        run(m, ctx, row, admin) {
          const state = admin as TrackingAdminState;
          const item = row?.data as TrackedItem | undefined;
          if (state.unavailable || !item) return;
          const next = nextTrackingStatus(item.status);
          const owned = whileCurrent(ctx, () => m.overlays.some((o) => o.kind === 'admin' && o.a === state));
          run(
            owned,
            ctx.api.updateTrackingItem(item.id, { status: next }),
            (m, updated) => {
              toast(m, `Item "${updated.title}" → ${updated.status}`, 'ok');
              state.reload?.(m, ctx, state);
            },
            (m, e) => {
              toast(m, isTrackingUnavailableError(e) ? UNAVAILABLE_TOAST : errText(e), 'error');
            },
          );
        },
      },
      {
        keys: ['f'],
        label: 'f filter',
        run(m, ctx, _row, admin) {
          const state = admin as TrackingAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_TOAST, 'info');
            return;
          }
          const curIdx = STATUS_CYCLE.indexOf(state.filterStatus ?? null);
          state.filterStatus = STATUS_CYCLE[(curIdx + 1) % STATUS_CYCLE.length];
          state.reload?.(m, ctx, state);
        },
      },
      {
        keys: ['t'],
        label: 't kind',
        run(m, ctx, _row, admin) {
          const state = admin as TrackingAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_TOAST, 'info');
            return;
          }
          const curIdx = KIND_CYCLE.indexOf(state.filterKind ?? null);
          state.filterKind = KIND_CYCLE[(curIdx + 1) % KIND_CYCLE.length];
          state.reload?.(m, ctx, state);
        },
      },
      {
        keys: ['d'],
        label: 'd due',
        run(m, ctx, _row, admin) {
          const state = admin as TrackingAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_TOAST, 'info');
            return;
          }
          const curIdx = DUE_CYCLE.indexOf(state.filterDue ?? null);
          state.filterDue = DUE_CYCLE[(curIdx + 1) % DUE_CYCLE.length];
          state.reload?.(m, ctx, state);
        },
      },
      {
        keys: ['c'],
        label: 'c check',
        run(m, ctx, _row, admin) {
          const state = admin as TrackingAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_TOAST, 'info');
            return;
          }
          const owned = whileCurrent(ctx, () => m.overlays.some((o) => o.kind === 'admin' && o.a === state));
          run(
            owned,
            ctx.api.checkTrackingReminders(),
            (m, res) => {
              const count = res?.createdCount ?? 0;
              toast(
                m,
                count > 0
                  ? `Logged ${count} due reminder${count === 1 ? '' : 's'}.`
                  : 'No due reminders.',
                'ok',
              );
              state.reload?.(m, ctx, state);
            },
            (m, e) => {
              toast(m, isTrackingUnavailableError(e) ? UNAVAILABLE_TOAST : errText(e), 'error');
            },
          );
        },
      },
      {
        keys: ['y'],
        label: 'y copy',
        needsRow: true,
        run(m, ctx, row) {
          const item = row?.data as TrackedItem | undefined;
          if (!item) return;
          ctx.copy(formatTrackingDetail(item, { now: m.now }));
          toast(m, 'Copied tracked item.', 'ok');
        },
      },
    ],
    reload(m, ctx, admin) {
      const state = admin as TrackingAdminState;
      const current = claim(state, 'rows');
      const owned = whileCurrent(ctx, () => current() && m.overlays.some((o) => o.kind === 'admin' && o.a === state));
      state.loading = true;
      state.error = undefined;
      const status = state.filterStatus ?? undefined;
      const kind = state.filterKind ?? undefined;
      const due = state.filterDue ?? undefined;
      const keepId = state.rows[state.idx]?.id;
      run(
        owned,
        ctx.api.trackingItems({
          ...(status ? { status } : {}),
          ...(kind ? { kind } : {}),
          ...(due ? { due } : {}),
          limit: TRACKING_LIST_LIMIT,
        }),
        (m, res) => {
          if (!current()) return;
          if (res === null) {
            setUnavailable(state);
            return;
          }
          if (!res || !Array.isArray(res.items)) {
            state.loading = false;
            state.unavailable = false;
            state.items = [];
            state.rows = [];
            state.idx = 0;
            state.head = undefined;
            state.error = 'Unexpected response from tracking endpoint.';
            return;
          }
          state.loading = false;
          state.unavailable = false;
          state.items = res.items;
          state.total = typeof res.total === 'number' ? res.total : res.items.length;
          state.rows = res.items.map((item) => formatTrackingRow(item, m.now));
          const at = keepId ? state.rows.findIndex((r) => r.id === keepId) : -1;
          state.idx = at >= 0 ? at : Math.min(state.idx, Math.max(0, state.rows.length - 1));
          state.head = trackingHead(state);
          const filtered = Boolean(status || kind || due);
          state.empty = filtered
            ? 'No matching tracked items. Press f, t, or d to change filters, or n to create.'
            : 'No tracked items yet. Press n to create one.';
          state.error = undefined;
        },
        (_m, e) => {
          if (!current()) return;
          if ((e instanceof ApiError && e.status === 404) || isTrackingUnavailableError(e)) {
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
    filterStatus?: TrackingStatus | null;
    filterKind?: TrackingKind | null;
    filterDue?: TrackingDueFilter | null;
  });
}
