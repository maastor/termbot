/** Durable goals, activity log, and goal check-in settings overlay (/api/goals, /api/goals/checkins). */
import { ApiError } from '../api/client.js';
import type {
  Goal,
  GoalCheckinRunResult,
  GoalCheckinSlot,
  GoalCheckinsView,
  GoalDetailResponse,
  GoalStatus,
  UpdateGoalCheckinsInput,
} from '../api/types.js';
import { ago } from '../ui/format.js';
import { adminOverlay, openAdmin } from './admin.js';
import type { AdminRow, AdminState, Model, Overlay } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { agentById, errText, field, form, mutate, run, submitForm, toast, type Ctx } from './update.js';

export const GOALS_LIST_LIMIT = 50;
export const GOAL_CHECKIN_TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const GOAL_CHECKIN_SLOTS = ['morning', 'afternoon', 'evening'] as const;

export interface GoalsAdminState extends AdminState {
  filterStatus?: GoalStatus | null;
  goals?: Goal[];
  total?: number;
  proactive?: boolean;
  checkins?: GoalCheckinsView | null;
  unavailable?: boolean;
}

export interface GoalCheckinsAdminState extends AdminState {
  checkins?: GoalCheckinsView;
  unavailable?: boolean;
  serverUrl?: string;
}

const STATUS_CYCLE: (GoalStatus | null)[] = [null, 'active', 'paused', 'done'];
const UNAVAILABLE_HEAD = ['Durable goals are not available on this Maestro server yet. Update Maestro to use goals.'];
const UNAVAILABLE_EMPTY = 'Endpoint unavailable (GET /api/goals).';
const UNAVAILABLE_TOAST = 'Durable goals are not available on this Maestro server yet. Update Maestro.';
const CHECKINS_UNAVAILABLE_HEAD = ['Goal check-ins are not available on this Maestro server yet. Update Maestro to use goal check-ins.'];
const CHECKINS_UNAVAILABLE_EMPTY = 'Endpoint unavailable (GET /api/goals/checkins).';
const CHECKINS_UNAVAILABLE_TOAST = 'Goal check-ins are not available on this Maestro server yet. Update Maestro.';

function fmtIso(ts: number | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return 'unknown';
  return new Date(ts).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, 'Z');
}

export function isGoalsUnavailableError(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 405) return true;
  if (e.status === 503 && (e.code === 'unavailable' || e.code === 'http_503')) return true;
  if (e.status === 404 && e.code !== 'not_found') return true;
  return false;
}

export function isGoalCheckinsUnavailableError(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  // Slice-1 Maestro servers match GET /api/goals/checkins against /api/goals/:id and return 404 not_found.
  if (e.status === 404 || e.status === 405) return true;
  if (e.status === 503 && (e.code === 'unavailable' || e.code === 'http_503')) return true;
  return false;
}

export function isGoalCheckinsView(v: unknown): v is GoalCheckinsView {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  if (typeof o.proactive !== 'boolean') return false;
  if (!o.slots || typeof o.slots !== 'object' || Array.isArray(o.slots)) return false;
  const slots = o.slots as Record<string, unknown>;
  for (const slot of GOAL_CHECKIN_SLOTS) {
    const s = slots[slot];
    if (!s || typeof s !== 'object' || Array.isArray(s)) return false;
    const sv = s as Record<string, unknown>;
    if (typeof sv.enabled !== 'boolean' || typeof sv.time !== 'string') return false;
  }
  if (!o.quietHours || typeof o.quietHours !== 'object' || Array.isArray(o.quietHours)) return false;
  const q = o.quietHours as Record<string, unknown>;
  return typeof q.enabled === 'boolean' && typeof q.start === 'string' && typeof q.end === 'string';
}

function slotLabel(slot: GoalCheckinSlot): string {
  return slot[0].toUpperCase() + slot.slice(1);
}

function goalsHead(state: GoalsAdminState, status: GoalStatus | undefined): string[] {
  const count = state.goals?.length ?? 0;
  const total = state.total ?? count;
  const scopeLabel = status ?? 'all';
  const enabledSlots = state.checkins
    ? GOAL_CHECKIN_SLOTS.filter((s) => state.checkins!.slots[s].enabled).length
    : null;
  const checkinsTag = enabledSlots !== null ? ` · check-ins: ${enabledSlots}/3` : '';
  return [
    `${count}/${total} goal${total === 1 ? '' : 's'} · status: ${scopeLabel} · proactive: ${state.proactive ? 'on' : 'off'}${checkinsTag}`,
    'enter inspect · n new · a note · s status · f filter · c check-ins · y copy',
  ];
}

export function formatGoalCheckinsView(view: GoalCheckinsView, now: number): { head: string[]; rows: AdminRow[] } {
  const enabledCount = GOAL_CHECKIN_SLOTS.filter((s) => view.slots[s].enabled).length;
  const quietTag = view.inQuietHours ? ' · quiet now' : '';
  const head = [
    `Proactive: ${view.proactive ? 'on' : 'off'} · slots: ${enabledCount}/3 · active goals: ${view.activeGoalsCount} · ${view.timezone}${quietTag}`,
    'space toggle · e edit time · p preview (dry-run) · R run now',
  ];
  const rows: AdminRow[] = [
    {
      id: 'proactive',
      label: 'Proactive goal check-ins',
      checked: view.proactive,
      tone: view.proactive ? 'ok' : 'dim',
      detail: view.proactive ? 'enabled (off by default on fresh install)' : 'off (default)',
      data: view,
    },
    ...GOAL_CHECKIN_SLOTS.map((slot): AdminRow => {
      const sv = view.slots[slot];
      const parts: string[] = [];
      if (sv.enabled && view.proactive && sv.nextRunAt) {
        parts.push(`next ${ago(sv.nextRunAt, now)}`);
      } else if (!sv.enabled) {
        parts.push('off');
      } else {
        parts.push('waiting for proactive on');
      }
      if (sv.lastStatus) {
        parts.push(`last: ${sv.lastStatus}${sv.lastEntriesCount ? ` (${sv.lastEntriesCount})` : ''}`);
      }
      if (sv.lastReason) parts.push(sv.lastReason);
      return {
        id: `slot:${slot}`,
        label: `${slotLabel(slot)} (${sv.time})`,
        checked: sv.enabled,
        tone: sv.lastStatus === 'error' ? 'err' : sv.enabled && view.proactive ? 'ok' : 'dim',
        detail: parts.join(' · '),
        data: { slot, slotView: sv },
      };
    }),
    {
      id: 'quietHours',
      label: `Quiet hours (${view.quietHours.start}–${view.quietHours.end})`,
      checked: view.quietHours.enabled,
      tone: view.inQuietHours ? 'warn' : view.quietHours.enabled ? 'ok' : 'dim',
      detail: view.quietHours.enabled
        ? (view.inQuietHours ? 'active now (scheduled runs paused)' : 'on (e to edit start/end)')
        : 'off (e to edit start/end)',
      data: view.quietHours,
    },
  ];
  return { head, rows };
}

export function formatGoalCheckinRunResult(res: GoalCheckinRunResult, now: number): string {
  const mode = res.preview ? 'Preview (dry-run — no changes written)' : 'Manual run';
  const lines = [
    `Mode:        ${mode}`,
    `Slot:        ${res.slot}`,
    `At:          ${fmtIso(res.at)} (${ago(res.at, now)})`,
    `Proactive:   ${res.proactive ? 'on' : 'off'}`,
    `Quiet hours: ${res.inQuietHours ? 'active' : 'inactive'}`,
    `Evaluated:   ${res.evaluatedGoals} goal${res.evaluatedGoals === 1 ? '' : 's'} (suppressed: ${res.suppressedCount})`,
  ];
  if (res.skippedReason) lines.push(`Skipped:     ${res.skippedReason}`);
  lines.push('');
  if (res.items.length === 0) {
    lines.push(res.skippedReason ? `No check-ins ran (${res.skippedReason}).` : 'Quiet — no meaningful updates reported.');
    return lines.join('\n');
  }
  lines.push(`Updates (${res.items.length})`);
  for (const item of res.items) {
    lines.push('', `• ${item.goalTitle} [${item.goalId}]`, `  ${item.briefing}`);
    if (res.preview && item.suggestedNextActions.length > 0) {
      lines.push('  Suggested next actions:');
      for (const act of item.suggestedNextActions) lines.push(`    - ${act}`);
    } else if (!res.preview && item.addedNextActions.length > 0) {
      lines.push('  Added next actions:');
      for (const act of item.addedNextActions) lines.push(`    - ${act}`);
    }
  }
  return lines.join('\n');
}

export function nextGoalStatus(status: GoalStatus): GoalStatus {
  if (status === 'active') return 'paused';
  if (status === 'paused') return 'done';
  return 'active';
}

export function formatGoalRow(goal: Goal, now: number, agentName?: string): AdminRow {
  const tone: AdminRow['tone'] = goal.status === 'active' ? 'ok' : goal.status === 'paused' ? 'warn' : 'dim';
  const notes = `${goal.activityCount} ${goal.activityCount === 1 ? 'note' : 'notes'}`;
  const detail = [
    goal.status,
    agentName || goal.agentId || '',
    notes,
    ago(goal.updatedAt, now),
  ].filter(Boolean).join(' · ');
  return {
    id: goal.id,
    label: goal.title,
    detail,
    tone,
    data: goal,
  };
}

export function formatGoalDetail(
  goal: Goal | GoalDetailResponse,
  opts: {
    now: number;
    agentName?: string;
    loading?: boolean;
    detailError?: string;
  },
): string {
  const lines: string[] = [
    `ID:              ${goal.id}`,
    `Title:           ${goal.title}`,
    `Status:          ${goal.status}`,
    `Bot:             ${opts.agentName || goal.agentId || 'none'}`,
    ...('proactive' in goal ? [`Proactive:       ${goal.proactive ? 'on' : 'off'}`] : []),
    `Created:         ${fmtIso(goal.createdAt)} (${ago(goal.createdAt, opts.now)})`,
    `Updated:         ${fmtIso(goal.updatedAt)} (${ago(goal.updatedAt, opts.now)})`,
    `Activity count:  ${goal.activityCount}`,
  ];

  if (goal.objective.trim()) {
    lines.push('', 'Objective', `  ${goal.objective.trim()}`);
  }
  if (goal.progressNotes.trim()) {
    lines.push('', 'Progress notes', `  ${goal.progressNotes.trim()}`);
  }
  if (goal.nextActions.length) {
    lines.push('', 'Next actions');
    for (const action of goal.nextActions) {
      lines.push(`  - ${action}`);
    }
  }

  lines.push('');
  if (opts.loading) {
    lines.push('Activity', '  Loading activity…');
  } else if (opts.detailError) {
    lines.push('Activity', `  ${opts.detailError}`);
  } else if ('activity' in goal && Array.isArray(goal.activity)) {
    lines.push(`Activity (${goal.activity.length})`);
    if (!goal.activity.length) {
      lines.push('  No activity recorded yet.');
    } else {
      for (const entry of goal.activity) {
        lines.push(`  - ${ago(entry.createdAt, opts.now)} · [${entry.kind}] ${entry.actor}: ${entry.summary}`);
      }
    }
  }

  return lines.join('\n');
}

function setUnavailable(state: GoalsAdminState) {
  state.loading = false;
  state.unavailable = true;
  state.goals = [];
  state.rows = [];
  state.idx = 0;
  state.error = undefined;
  state.head = UNAVAILABLE_HEAD;
  state.empty = UNAVAILABLE_EMPTY;
}

export function openGoals(m: Model, ctx: Ctx, opts: { status?: GoalStatus | null } = {}) {
  openAdmin(m, ctx, {
    screen: 'goals',
    title: 'Goals',
    empty: 'No goals yet. Press n to create one.',
    on: ['goals_changed', 'resync'],
    filterStatus: opts.status ?? null,
    keys: [
      {
        keys: ['enter', 'i'],
        label: 'enter inspect',
        needsRow: true,
        run(m, ctx, row, admin) {
          const goal = row?.data as Goal | undefined;
          if (!goal) return;
          const state = admin as GoalsAdminState;
          const agentName = goal.agentId ? agentById(m, goal.agentId)?.name : undefined;
          const detailOverlay: Extract<Overlay, { kind: 'detail' }> = {
            kind: 'detail',
            title: `Goal · ${goal.title}`,
            text: formatGoalDetail(goal, { now: m.now, agentName, loading: true }),
            scroll: 0,
          };
          m.overlays.push(detailOverlay);
          const current = claim(state, 'detail');
          const owned = whileCurrent(ctx, () => current() && m.overlays.includes(detailOverlay));
          run(
            owned,
            ctx.api.goal(goal.id),
            (m, detail) => {
              if (!current() || !m.overlays.includes(detailOverlay)) return;
              if (detail === null) {
                detailOverlay.text = formatGoalDetail(goal, {
                  now: m.now,
                  agentName,
                  detailError: 'Goal detail endpoint unavailable on this Maestro server.',
                });
                return;
              }
              const detailAgentName = detail.agentId ? agentById(m, detail.agentId)?.name : undefined;
              detailOverlay.text = formatGoalDetail(detail, { now: m.now, agentName: detailAgentName });
            },
            (m, e) => {
              if (!current() || !m.overlays.includes(detailOverlay)) return;
              detailOverlay.text = formatGoalDetail(goal, {
                now: m.now,
                agentName,
                detailError: isGoalsUnavailableError(e)
                  ? 'Goal detail endpoint unavailable on this Maestro server.'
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
          const state = admin as GoalsAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_TOAST, 'info');
            return;
          }
          form(
            m,
            'New goal',
            [
              field('title', 'Title', '', { placeholder: 'e.g. Ship durable goals', hint: 'required, 1-160 chars' }),
              field('objective', 'Objective', '', { placeholder: 'Optional outcome or criteria', hint: 'optional' }),
            ],
            (values) => {
              const title = (values.title ?? '').trim();
              const objective = (values.objective ?? '').trim();
              const top = m.overlays.at(-1);
              if (!title) { if (top?.kind === 'form') top.error = 'A title is needed.'; return; }
              if (title.length > 160) { if (top?.kind === 'form') top.error = 'Title must be 160 characters or fewer.'; return; }
              if (objective.length > 4000) { if (top?.kind === 'form') top.error = 'Objective must be 4000 characters or fewer.'; return; }
              submitForm(
                m,
                ctx,
                () => ctx.api.createGoal({ title, ...(objective ? { objective } : {}) }),
                (m, created) => {
                  toast(m, `Created goal: ${created.title}`, 'ok');
                  state.reload?.(m, ctx, state);
                },
                (m, e) => {
                  const dialog = m.overlays.at(-1);
                  if (dialog?.kind === 'form') {
                    dialog.error = isGoalsUnavailableError(e) ? UNAVAILABLE_TOAST : errText(e);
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
          const state = admin as GoalsAdminState;
          const goal = row?.data as Goal | undefined;
          if (state.unavailable || !goal) return;
          form(
            m,
            `Add note · ${goal.title}`,
            [
              field('summary', 'Note', '', { placeholder: 'Progress update or note', hint: 'required, 1-4000 chars' }),
            ],
            (values) => {
              const summary = (values.summary ?? '').trim();
              const top = m.overlays.at(-1);
              if (!summary) { if (top?.kind === 'form') top.error = 'A note is needed.'; return; }
              if (summary.length > 4000) { if (top?.kind === 'form') top.error = 'Note must be 4000 characters or fewer.'; return; }
              submitForm(
                m,
                ctx,
                () => ctx.api.addGoalActivity(goal.id, { summary, kind: 'note' }),
                (m) => {
                  toast(m, 'Added goal note.', 'ok');
                  state.reload?.(m, ctx, state);
                },
                (m, e) => {
                  const dialog = m.overlays.at(-1);
                  if (dialog?.kind === 'form') {
                    dialog.error = isGoalsUnavailableError(e) ? UNAVAILABLE_TOAST : errText(e);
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
          const state = admin as GoalsAdminState;
          const goal = row?.data as Goal | undefined;
          if (state.unavailable || !goal) return;
          const next = nextGoalStatus(goal.status);
          const owned = whileCurrent(ctx, () => m.overlays.some((o) => o.kind === 'admin' && o.a === state));
          run(
            owned,
            ctx.api.updateGoal(goal.id, { status: next }),
            (m, updated) => {
              toast(m, `Goal "${updated.title}" → ${updated.status}`, 'ok');
              state.reload?.(m, ctx, state);
            },
            (m, e) => {
              toast(m, isGoalsUnavailableError(e) ? UNAVAILABLE_TOAST : errText(e), 'error');
            },
          );
        },
      },
      {
        keys: ['f'],
        label: 'f filter',
        run(m, ctx, _row, admin) {
          const state = admin as GoalsAdminState;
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
        keys: ['c'],
        label: 'c check-ins',
        run(m, ctx, _row, admin) {
          const state = admin as GoalsAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_TOAST, 'info');
            return;
          }
          openGoalCheckins(m, ctx);
        },
      },
      {
        keys: ['y'],
        label: 'y copy',
        needsRow: true,
        run(m, ctx, row) {
          const goal = row?.data as Goal | undefined;
          if (!goal) return;
          const agentName = goal.agentId ? agentById(m, goal.agentId)?.name : undefined;
          ctx.copy(formatGoalDetail(goal, { now: m.now, agentName }));
          toast(m, 'Copied goal.', 'ok');
        },
      },
    ],
    reload(m, ctx, admin) {
      const state = admin as GoalsAdminState;
      const current = claim(state, 'rows');
      const owned = whileCurrent(ctx, () => current() && m.overlays.some((o) => o.kind === 'admin' && o.a === state));
      state.loading = true;
      state.error = undefined;
      const status = state.filterStatus ?? undefined;
      const keepId = state.rows[state.idx]?.id;
      run(
        owned,
        ctx.api.goals({ ...(status ? { status } : {}), limit: GOALS_LIST_LIMIT }),
        (m, res) => {
          if (!current()) return;
          if (res === null) {
            setUnavailable(state);
            return;
          }
          if (!res || !Array.isArray(res.goals)) {
            state.loading = false;
            state.unavailable = false;
            state.goals = [];
            state.rows = [];
            state.idx = 0;
            state.head = undefined;
            state.error = 'Unexpected response from goals endpoint.';
            return;
          }
          state.loading = false;
          state.unavailable = false;
          state.goals = res.goals;
          state.total = typeof res.total === 'number' ? res.total : res.goals.length;
          state.proactive = Boolean(res.proactive);
          state.rows = res.goals.map((g) => formatGoalRow(g, m.now, g.agentId ? agentById(m, g.agentId)?.name : undefined));
          const at = keepId ? state.rows.findIndex((r) => r.id === keepId) : -1;
          state.idx = at >= 0 ? at : Math.min(state.idx, Math.max(0, state.rows.length - 1));
          state.head = goalsHead(state, status);
          state.empty = status
            ? `No ${status} goals. Press f to change filter or n to create.`
            : 'No goals yet. Press n to create one.';
          state.error = undefined;
          if (typeof ctx.api.goalCheckins === 'function') {
            const checkinsCurrent = claim(state, 'checkins');
            const checkinsOwned = whileCurrent(ctx, () => checkinsCurrent() && m.overlays.some((o) => o.kind === 'admin' && o.a === state));
            run(
              checkinsOwned,
              ctx.api.goalCheckins(),
              (_m, c) => {
                if (!checkinsCurrent() || !isGoalCheckinsView(c)) return;
                state.checkins = c;
                state.proactive = c.proactive;
                state.head = goalsHead(state, state.filterStatus ?? undefined);
              },
              () => {
                // Opportunistic summary only; older servers omit /api/goals/checkins.
              },
            );
          }
        },
        (_m, e) => {
          if (!current()) return;
          if ((e instanceof ApiError && e.status === 404) || isGoalsUnavailableError(e)) {
            setUnavailable(state);
            return;
          }
          state.loading = false;
          state.unavailable = false;
          state.goals = [];
          state.rows = [];
          state.idx = 0;
          state.head = undefined;
          state.error = errText(e);
        },
      );
    },
  } as Parameters<typeof openAdmin>[2] & { filterStatus?: GoalStatus | null });
}

function setCheckinsUnavailable(state: GoalCheckinsAdminState) {
  state.loading = false;
  state.unavailable = true;
  state.checkins = undefined;
  state.rows = [];
  state.idx = 0;
  state.error = undefined;
  state.head = CHECKINS_UNAVAILABLE_HEAD;
  state.empty = CHECKINS_UNAVAILABLE_EMPTY;
}

function applyCheckinsView(state: GoalCheckinsAdminState, view: GoalCheckinsView, now: number) {
  const keepId = state.rows[state.idx]?.id;
  const formatted = formatGoalCheckinsView(view, now);
  state.checkins = view;
  state.unavailable = false;
  state.loading = false;
  state.error = undefined;
  state.head = formatted.head;
  state.rows = formatted.rows;
  const at = keepId ? formatted.rows.findIndex((r) => r.id === keepId) : -1;
  state.idx = at >= 0 ? at : Math.min(state.idx, Math.max(0, formatted.rows.length - 1));
}

function syncParentGoalsCheckins(m: Model, view: GoalCheckinsView) {
  const goals = adminOverlay(m, 'goals') as GoalsAdminState | null;
  if (!goals || goals.unavailable) return;
  goals.checkins = view;
  goals.proactive = view.proactive;
  goals.head = goalsHead(goals, goals.filterStatus ?? undefined);
}

function selectedSlot(row: AdminRow | undefined): GoalCheckinSlot | undefined {
  if (!row || !row.id.startsWith('slot:')) return undefined;
  const raw = row.id.slice(5);
  return (GOAL_CHECKIN_SLOTS as readonly string[]).includes(raw) ? (raw as GoalCheckinSlot) : undefined;
}

export function openGoalCheckins(m: Model, ctx: Ctx) {
  const server = m.conn.url;
  const active = (state: GoalCheckinsAdminState) => adminOverlay(m, 'goal-checkins') === state && m.conn.url === server;
  const canMutate = (m: Model, state: GoalCheckinsAdminState): boolean => {
    if (state.unavailable) { toast(m, CHECKINS_UNAVAILABLE_TOAST, 'info'); return false; }
    if (m.mutations.has('goal-checkins')) { toast(m, 'Updating. Wait for confirmation.'); return false; }
    if (m.conn.url !== server) { toast(m, 'Server changed. Reopen goal check-ins.'); return false; }
    if (m.conn.state !== 'online') { toast(m, 'Not connected to Maestro.'); return false; }
    return true;
  };
  const savePatch = (
    m: Model,
    ctx: Ctx,
    state: GoalCheckinsAdminState,
    patch: UpdateGoalCheckinsInput,
    okMsg: (next: GoalCheckinsView) => string,
  ) => {
    if (!canMutate(m, state) || !state.checkins) return;
    const owned = whileCurrent(ctx, () => active(state));
    mutate(
      m,
      owned,
      'goal-checkins',
      () => ctx.api.putGoalCheckins(patch),
      (m, next) => {
        if (!isGoalCheckinsView(next)) {
          toast(m, 'Unexpected response from goal check-ins endpoint.', 'error');
          return;
        }
        applyCheckinsView(state, next, m.now);
        syncParentGoalsCheckins(m, next);
        toast(m, okMsg(next), 'ok');
      },
      (m, e) => {
        if (isGoalCheckinsUnavailableError(e)) {
          setCheckinsUnavailable(state);
          toast(m, CHECKINS_UNAVAILABLE_TOAST, 'info');
          return;
        }
        toast(m, errText(e), 'error');
      },
    );
  };

  const state = openAdmin(m, ctx, {
    screen: 'goal-checkins',
    title: 'Goal check-ins',
    empty: 'Loading goal check-ins…',
    on: ['goals_changed', 'resync'],
    keys: [
      {
        keys: ['space', 'enter'],
        label: 'space toggle',
        needsRow: true,
        run(m, ctx, row, admin) {
          const st = admin as GoalCheckinsAdminState;
          const view = st.checkins;
          if (!view || !row) return;
          if (row.id === 'proactive') {
            savePatch(
              m,
              ctx,
              st,
              { proactive: !view.proactive },
              (next) => `Proactive goal check-ins: ${next.proactive ? 'on' : 'off'}`,
            );
            return;
          }
          const slot = selectedSlot(row);
          if (slot) {
            const nextEnabled = !view.slots[slot].enabled;
            savePatch(
              m,
              ctx,
              st,
              { slots: { [slot]: { enabled: nextEnabled } } },
              () => `${slotLabel(slot)} check-in: ${nextEnabled ? 'on' : 'off'}`,
            );
            return;
          }
          if (row.id === 'quietHours') {
            const nextEnabled = !view.quietHours.enabled;
            savePatch(
              m,
              ctx,
              st,
              { quietHours: { enabled: nextEnabled } },
              () => `Quiet hours: ${nextEnabled ? 'on' : 'off'}`,
            );
          }
        },
      },
      {
        keys: ['e'],
        label: 'e edit',
        needsRow: true,
        run(m, ctx, row, admin) {
          const st = admin as GoalCheckinsAdminState;
          if (!canMutate(m, st) || !st.checkins || !row) return;
          if (row.id === 'proactive') {
            toast(m, 'Use space to toggle proactive goal check-ins.', 'info');
            return;
          }
          const slot = selectedSlot(row);
          if (slot) {
            const cur = st.checkins.slots[slot].time;
            form(
              m,
              `${slotLabel(slot)} check-in time`,
              [field('time', 'Time (HH:MM)', cur, { placeholder: '09:00', hint: `24-hour time (${st.checkins.timezone})` })],
              (values) => {
                const time = (values.time ?? '').trim();
                const top = m.overlays.at(-1);
                if (!GOAL_CHECKIN_TIME_RE.test(time)) {
                  if (top?.kind === 'form') top.error = 'Use 24-hour HH:MM format (e.g. 09:00).';
                  return;
                }
                m.overlays.pop();
                savePatch(m, ctx, st, { slots: { [slot]: { time } } }, () => `${slotLabel(slot)} time set to ${time}.`);
              },
              'save',
            );
            return;
          }
          if (row.id === 'quietHours') {
            const q = st.checkins.quietHours;
            form(
              m,
              'Quiet hours',
              [
                field('start', 'Start (HH:MM)', q.start, { placeholder: '22:00', hint: `24-hour time (${st.checkins.timezone})` }),
                field('end', 'End (HH:MM)', q.end, { placeholder: '07:00', hint: '24-hour time (overnight supported)' }),
              ],
              (values) => {
                const start = (values.start ?? '').trim();
                const end = (values.end ?? '').trim();
                const top = m.overlays.at(-1);
                if (!GOAL_CHECKIN_TIME_RE.test(start) || !GOAL_CHECKIN_TIME_RE.test(end)) {
                  if (top?.kind === 'form') top.error = 'Start and end must use 24-hour HH:MM format.';
                  return;
                }
                m.overlays.pop();
                savePatch(m, ctx, st, { quietHours: { start, end } }, () => `Quiet hours set to ${start}–${end}.`);
              },
              'save',
            );
          }
        },
      },
      {
        keys: ['p'],
        label: 'p preview',
        run(m, ctx, row, admin) {
          const st = admin as GoalCheckinsAdminState;
          if (!canMutate(m, st)) return;
          const slot = selectedSlot(row);
          const owned = whileCurrent(ctx, () => active(st));
          mutate(
            m,
            owned,
            'goal-checkins',
            () => ctx.api.previewGoalCheckins(slot ? { slot } : {}),
            (m, res) => {
              m.overlays.push({
                kind: 'detail',
                title: `Goal check-in preview · ${res.slot}`,
                text: formatGoalCheckinRunResult(res, m.now),
                scroll: 0,
              });
              toast(
                m,
                res.items.length > 0
                  ? `Preview: ${res.items.length} goal update${res.items.length === 1 ? '' : 's'} (dry-run).`
                  : (res.skippedReason ? `Preview skipped: ${res.skippedReason}.` : 'Preview: quiet (no updates).'),
                'ok',
              );
            },
            (m, e) => {
              if (isGoalCheckinsUnavailableError(e)) {
                setCheckinsUnavailable(st);
                toast(m, CHECKINS_UNAVAILABLE_TOAST, 'info');
                return;
              }
              toast(m, errText(e), 'error');
            },
          );
        },
      },
      {
        keys: ['R'],
        label: 'R run',
        run(m, ctx, row, admin) {
          const st = admin as GoalCheckinsAdminState;
          if (!canMutate(m, st)) return;
          const slot = selectedSlot(row);
          const owned = whileCurrent(ctx, () => active(st));
          mutate(
            m,
            owned,
            'goal-checkins',
            () => ctx.api.runGoalCheckins({ ...(slot ? { slot } : {}), force: true }),
            (m, res) => {
              st.reload?.(m, ctx, st);
              const parent = adminOverlay(m, 'goals') as GoalsAdminState | null;
              parent?.reload?.(m, ctx, parent);
              if (res.skippedReason === 'proactivity_disabled') {
                toast(m, 'Enable proactive goal check-ins first (space on row 1).', 'info');
                return;
              }
              if (res.items.length > 0) {
                m.overlays.push({
                  kind: 'detail',
                  title: `Goal check-in run · ${res.slot}`,
                  text: formatGoalCheckinRunResult(res, m.now),
                  scroll: 0,
                });
                toast(m, `Check-in logged ${res.entriesCreated.length} update${res.entriesCreated.length === 1 ? '' : 's'}.`, 'ok');
                return;
              }
              toast(
                m,
                res.skippedReason ? `Check-in skipped: ${res.skippedReason}.` : 'Check-in ran and stayed quiet.',
                'info',
              );
            },
            (m, e) => {
              if (isGoalCheckinsUnavailableError(e)) {
                setCheckinsUnavailable(st);
                toast(m, CHECKINS_UNAVAILABLE_TOAST, 'info');
                return;
              }
              toast(m, errText(e), 'error');
            },
          );
        },
      },
    ],
    reload(m, ctx, admin) {
      const st = admin as GoalCheckinsAdminState;
      st.serverUrl = server;
      const current = claim(st, 'rows');
      const owned = whileCurrent(ctx, () => current() && active(st));
      st.loading = true;
      st.error = undefined;
      run(
        owned,
        ctx.api.goalCheckins(),
        (m, view) => {
          if (!current()) return;
          if (!view || !isGoalCheckinsView(view)) {
            setCheckinsUnavailable(st);
            return;
          }
          applyCheckinsView(st, view, m.now);
          syncParentGoalsCheckins(m, view);
        },
        (_m, e) => {
          if (!current()) return;
          if (isGoalCheckinsUnavailableError(e)) {
            setCheckinsUnavailable(st);
            return;
          }
          st.loading = false;
          st.unavailable = false;
          st.rows = [];
          st.idx = 0;
          st.head = undefined;
          st.error = errText(e);
        },
      );
    },
  }) as GoalCheckinsAdminState;
  state.serverUrl = server;
}
