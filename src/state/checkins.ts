/** Proactive check-ins: global and per-bot switches, interval, manual run, and non-blocking toasts. */
import { advertisesFeature } from './chats.js';
import { openAdmin } from './admin.js';
import type { AdminState, Model } from './model.js';
import { agentById, errText, field, form, run, submitForm, toast, type Ctx } from './update.js';

export const CHECKINS_FLAG = 'proactive-checkins';

export interface CheckinView {
  enabled: boolean;
  intervalMin: number;
  bots: { agentId: string; name: string; enabled: boolean; intervalMin: number; lastAt: number | null; lastText: string | null }[];
}

export function checkinsAvailable(m: Model): boolean {
  return advertisesFeature(m.conn.health, CHECKINS_FLAG) || m.features.proactiveCheckins;
}

export function onCheckinEvent(m: Model, e: { type: string; agentId?: string; text?: string }) {
  if (e.type !== 'checkin' || !e.text) return;
  const name = agentById(m, e.agentId ?? '')?.name ?? 'A bot';
  toast(m, `${name} check-in: ${e.text}`.slice(0, 180), 'info');
}

export function openCheckins(m: Model, ctx: Ctx) {
  if (!checkinsAvailable(m)) {
    toast(m, 'Proactive check-ins need a newer Maestro.', 'info');
    return;
  }
  openAdmin(m, ctx, {
    screen: 'checkins',
    title: 'Proactive check-ins',
    empty: 'No bots yet.',
    on: ['checkins_changed'],
    keys: [
      { keys: ['space', 'enter'], label: 'space toggle', needsRow: true, run(m, ctx, row, a) {
        const view = (a as AdminState & { checkins?: CheckinView }).checkins;
        if (!view || !row) return;
        const patch = row.id === 'global'
          ? { enabled: !view.enabled }
          : { bots: { [row.id]: { enabled: !view.bots.find((b) => b.agentId === row.id)?.enabled } } };
        run(ctx, ctx.api.putCheckins(patch), (m) => a.reload?.(m, ctx, a), (m, e) => toast(m, errText(e), 'error'));
      } },
      { keys: ['i'], label: 'i interval', run(m, ctx, _r, a) {
        const view = (a as AdminState & { checkins?: CheckinView }).checkins;
        form(m, 'Check-in interval', [field('min', 'Minutes', String(view?.intervalMin ?? 60), { hint: '5 to 1440' })], ({ min }) => {
          const n = Number(min);
          const top = m.overlays.at(-1);
          if (top?.kind !== 'form') return;
          if (!Number.isInteger(n) || n < 5 || n > 1440) { top.error = 'Use a whole number from 5 to 1440.'; return; }
          submitForm(m, ctx, () => ctx.api.putCheckins({ intervalMin: n }), (m) => a.reload?.(m, ctx, a));
        }, 'save');
      } },
      { keys: ['t'], label: 't run now', run(m, ctx, row, a) {
        const agentId = row && row.id !== 'global' ? row.id : (m.openId ?? (a as AdminState & { checkins?: CheckinView }).checkins?.bots[0]?.agentId);
        if (!agentId) return toast(m, 'Open a bot first.', 'info');
        run(ctx, ctx.api.runCheckin(agentId, true), (m, r) => {
          toast(m, r?.quiet ? 'Check-in ran and stayed quiet.' : (r?.text ? `Check-in: ${String(r.text).slice(0, 120)}` : 'Check-in finished.'), 'ok');
          a.reload?.(m, ctx, a);
        }, (m, e) => toast(m, errText(e), 'error'));
      } },
    ],
    reload: (m, ctx, a) => {
      a.loading = true;
      run(ctx, ctx.api.checkins(), (m, view: CheckinView) => {
        (a as AdminState & { checkins?: CheckinView }).checkins = view;
        a.head = [
          view.enabled ? 'Check-ins are on. Off by default on a new server.' : 'Check-ins are off. Space on the first row turns them on.',
          `Interval: ${view.intervalMin} min · i changes it · t runs a test check-in`,
        ];
        a.rows = [
          { id: 'global', label: `All bots · ${view.enabled ? 'on' : 'off'}`, checked: view.enabled, data: view },
          ...view.bots.map((b) => ({
            id: b.agentId,
            label: `${b.name} · ${b.enabled ? 'on' : 'off'} · ${b.intervalMin} min`,
            detail: b.lastText || 'No suggestion yet',
            checked: b.enabled,
            data: b,
          })),
        ];
        a.loading = false;
        a.error = undefined;
      }, (m, e) => { a.loading = false; a.rows = []; a.error = errText(e); });
    },
  });
}
