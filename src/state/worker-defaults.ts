/** Global and per-bot worker model and effort. Empty inherits the chat. */
import { advertisesFeature } from './chats.js';
import { openAdmin } from './admin.js';
import type { AdminState, Model } from './model.js';
import { agentById, errText, field, form, run, submitForm, toast, type Ctx } from './update.js';

export const WORKER_MODEL_FLAG = 'worker-model';
const EFFORTS = new Set(['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

export interface WorkerDefaultsView {
  model: string;
  effort: string;
  bots: Record<string, { model: string; effort: string }>;
}

export function workerLabel(worker?: { model?: string; effort?: string; source?: string } | null): string {
  if (!worker) return '';
  const model = worker.model || 'default';
  return `${model}${worker.effort ? ` · ${worker.effort}` : ''} · ${worker.source ?? 'parent'}`;
}

export function openWorkerDefaults(m: Model, ctx: Ctx) {
  if (!advertisesFeature(m.conn.health, WORKER_MODEL_FLAG) && !m.features.workerModel) {
    toast(m, 'Worker model settings need a newer Maestro.', 'info');
    return;
  }
  openAdmin(m, ctx, {
    screen: 'worker-defaults',
    title: 'Worker model and effort',
    empty: 'No worker defaults.',
    keys: [
      { keys: ['enter', 'e'], label: 'enter edit', needsRow: true, run(m, ctx, row, a) {
        if (!row) return;
        const view = (a as AdminState & { worker?: WorkerDefaultsView }).worker;
        const current = row.data?.value ?? '';
        form(m, row.label, [field('value', row.data?.field === 'effort' ? 'Effort' : 'Model', current, {
          hint: row.data?.field === 'effort' ? 'empty inherits · none minimal low medium high xhigh max' : 'empty inherits the chat or the wider default',
        })], ({ value }) => {
          const top = m.overlays.at(-1);
          if (top?.kind !== 'form') return;
          const next = value.trim();
          if (row.data?.field === 'effort' && !EFFORTS.has(next)) { top.error = 'Effort must be empty or one of none, minimal, low, medium, high, xhigh, max.'; return; }
          const patch = row.data?.agentId
            ? { bots: { [row.data.agentId]: { ...(view?.bots[row.data.agentId] ?? { model: '', effort: '' }), [row.data.field]: next } } }
            : { [row.data.field]: next };
          submitForm(m, ctx, () => ctx.api.putWorkerDefaults(patch), (m) => a.reload?.(m, ctx, a));
        }, 'save');
      } },
    ],
    reload: (m, ctx, a) => {
      a.loading = true;
      run(ctx, ctx.api.workerDefaults(), (m, view: WorkerDefaultsView) => {
        (a as AdminState & { worker?: WorkerDefaultsView }).worker = view;
        a.head = ['Empty model or effort inherits the chat. A bot value overrides the global worker default.'];
        a.rows = [
          { id: 'global-model', label: `Global model · ${view.model || 'inherit'}`, data: { field: 'model', value: view.model } },
          { id: 'global-effort', label: `Global effort · ${view.effort || 'inherit'}`, data: { field: 'effort', value: view.effort } },
          ...Object.entries(view.bots ?? {}).flatMap(([agentId, bot]) => {
            const name = agentById(m, agentId)?.name ?? agentId;
            return [
              { id: `${agentId}-model`, label: `${name} model · ${bot.model || 'global'}`, data: { field: 'model', value: bot.model, agentId } },
              { id: `${agentId}-effort`, label: `${name} effort · ${bot.effort || 'global'}`, data: { field: 'effort', value: bot.effort, agentId } },
            ];
          }),
        ];
        a.loading = false;
        a.error = undefined;
      }, (m, e) => { a.loading = false; a.rows = []; a.error = errText(e); });
    },
  });
}
