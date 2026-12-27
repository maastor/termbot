/** The generic management screen: rows, a few keys, reload on events. Features supply rows and actions. */
import type { Key } from '../term/input.js';
import type { AdminRow, AdminState, Model } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { errText, run, type Ctx } from './update.js';

export const adminOverlay = (m: Model, screen?: string): AdminState | null => {
  for (let i = m.overlays.length - 1; i >= 0; i--) { const o = m.overlays[i]; if (o.kind === 'admin' && (!screen || o.a.screen === screen)) return o.a; }
  return null;
};

export function openAdmin(m: Model, ctx: Ctx, spec: Pick<AdminState, 'screen' | 'title' | 'keys'> & Partial<AdminState>): AdminState {
  const existing = adminOverlay(m, spec.screen);
  if (existing) { Object.assign(existing, spec); existing.reload?.(m, ctx, existing); return existing; }
  const a: AdminState = { rows: [], idx: 0, loading: true, ...spec };
  m.overlays.push({ kind: 'admin', a });
  a.reload?.(m, ctx, a);
  return a;
}

/** Load rows from a promise; keeps the cursor on the same row id. */
export function loadRows<T>(m: Model, ctx: Ctx, a: AdminState, p: Promise<T>, map: (v: T) => { rows: AdminRow[]; head?: string[] } | null) {
  const current = claim(a, 'rows');
  const owned = whileCurrent(ctx, () => current() && adminOverlay(m, a.screen) === a);
  a.loading = true;
  a.error = undefined;
  run(owned, p, (m, v) => {
    const keepId = a.rows[a.idx]?.id;
    const r = map(v);
    if (!r || !current()) return;
    a.rows = r.rows; if (r.head) a.head = r.head;
    const at = keepId ? a.rows.findIndex((x) => x.id === keepId) : -1;
    a.idx = at >= 0 ? at : Math.min(a.idx, Math.max(0, a.rows.length - 1));
    a.loading = false; a.error = undefined;
  }, (m, e) => {
    a.loading = false;
    a.rows = [];
    a.head = undefined;
    a.idx = 0;
    const status = (e as { status?: number })?.status;
    a.error = status === 404 || status === 405 || status === 410 ? 'This server does not have that yet. Update Maestro.' : errText(e);
  });
}

/** Events a screen asked to follow. */
export function onAdminEvent(m: Model, e: { type: string }, ctx: Ctx) {
  for (const o of m.overlays) if (o.kind === 'admin' && o.a.on?.includes(e.type)) o.a.reload?.(m, ctx, o.a);
}

export function adminKey(m: Model, a: AdminState, k: Key, ctx: Ctx, close: () => void) {
  if (k.id === 'escape' || k.id === 'q') return close();
  if (k.id === 'up' || k.id === 'k') { a.idx = Math.max(0, a.idx - 1); return; }
  if (k.id === 'down' || k.id === 'j') { a.idx = Math.min(Math.max(0, a.rows.length - 1), a.idx + 1); return; }
  if (k.id === 'home') { a.idx = 0; return; }
  if (k.id === 'end') { a.idx = Math.max(0, a.rows.length - 1); return; }
  const row = a.rows[a.idx];
  for (const key of a.keys) if (key.keys.includes(k.id)) {
    if (key.needsRow && (!row || a.loading)) return;
    key.run(m, ctx, row, a);
    return;
  }
  if (k.id === 'r' && a.reload) a.reload(m, ctx, a);
}
export function adminFooter(a: AdminState, maxW?: number) {
  const keys = a.keys.filter((k) => k.label).map((k) => k.label);
  const full = [...keys, ...(a.reload ? ['r refresh'] : []), 'esc close'].join(' · ');
  if (maxW === undefined || full.length <= maxW) return full;
  return [...keys, ...(a.reload ? ['r'] : []), 'esc'].join(' · ');
}
