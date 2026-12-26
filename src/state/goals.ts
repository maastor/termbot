/** Durable goals and activity log overlay (GET/POST/PATCH /api/goals, /api/goals/:id, /api/goals/:id/activity). */
import { ApiError } from '../api/client.js';
import type { Goal, GoalDetailResponse, GoalStatus } from '../api/types.js';
import { ago } from '../ui/format.js';
import { openAdmin } from './admin.js';
import type { AdminRow, AdminState, Model, Overlay } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { agentById, errText, field, form, run, submitForm, toast, type Ctx } from './update.js';

export const GOALS_LIST_LIMIT = 50;

export interface GoalsAdminState extends AdminState {
  filterStatus?: GoalStatus | null;
  goals?: Goal[];
  total?: number;
  proactive?: boolean;
  unavailable?: boolean;
}

const STATUS_CYCLE: (GoalStatus | null)[] = [null, 'active', 'paused', 'done'];
const UNAVAILABLE_HEAD = ['Durable goals are not available on this Maestro server yet. Update Maestro to use goals.'];
const UNAVAILABLE_EMPTY = 'Endpoint unavailable (GET /api/goals).';
const UNAVAILABLE_TOAST = 'Durable goals are not available on this Maestro server yet. Update Maestro.';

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
          const scopeLabel = status ?? 'all';
          state.head = [
            `Showing ${res.goals.length} of ${state.total} goal${state.total === 1 ? '' : 's'} · status: ${scopeLabel} · proactive: ${state.proactive ? 'on' : 'off'}`,
            'enter inspect · n new · a note · s status · f filter · y copy',
          ];
          state.empty = status
            ? `No ${status} goals. Press f to change filter or n to create.`
            : 'No goals yet. Press n to create one.';
          state.error = undefined;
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
