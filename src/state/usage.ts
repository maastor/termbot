/** Usage, caps and pause (Maestro docs/USAGE.md). Hidden when GET /api/pause 404s (older servers). */
import { ApiError } from '../api/client.js';
import type { CapSet, Usage, UsageTotals } from '../api/types.js';
import type { Key } from '../term/input.js';
import type { Model } from './model.js';
import { agentById, errText, field, form, run, toast, type Ctx } from './update.js';

type UsageOverlay = Extract<Model['overlays'][number], { kind: 'usage' }>;
export const usageOverlay = (m: Model): UsageOverlay | null => (m.overlays.find((o) => o.kind === 'usage') as UsageOverlay | undefined) ?? null;

export function loadPause(m: Model, ctx: Ctx) {
  run(ctx, ctx.api.pause(), (m, p) => { m.features.usage = true; m.pause = { all: !!p?.all, bots: Array.isArray(p?.bots) ? p.bots : [] }; }, (m) => { m.features.usage = false; });
}

export function onUsageEvent(m: Model, e: { type: string; [k: string]: any }, ctx: Ctx): void {
  if (e.type === 'pause_changed') { m.features.usage = true; m.pause = { all: !!e.all, bots: Array.isArray(e.bots) ? e.bots : [] }; }
  else if (e.type === 'usage_changed' && usageOverlay(m)) refreshUsage(m, ctx);
}

export const isPaused = (m: Model, agentId: string | null | undefined) => m.features.usage && (m.pause.all || (!!agentId && m.pause.bots.includes(agentId)));

export function togglePauseBot(m: Model, ctx: Ctx, agentId = m.openId ?? m.botCursor) {
  if (!m.features.usage) { toast(m, 'This server has no pause switch. Update Maestro.', 'info'); return; }
  const a = agentId ? agentById(m, agentId) : null;
  if (!a) { toast(m, 'Pick a bot first.', 'info'); return; }
  const next = !m.pause.bots.includes(a.id);
  run(ctx, ctx.api.setAgentPause(a.id, next), (m, p) => { if (p) m.pause = { all: !!p.all, bots: p.bots ?? [] }; toast(m, next ? `${a.name} is paused. Its running work was stopped.` : `${a.name} resumed.`, next ? 'info' : 'ok'); }, (m, e) => toast(m, `Couldn't change the pause: ${errText(e)}`, 'error'));
}
export function togglePauseAll(m: Model, ctx: Ctx) {
  if (!m.features.usage) { toast(m, 'This server has no pause switch. Update Maestro.', 'info'); return; }
  const next = !m.pause.all;
  run(ctx, ctx.api.setPause(next), (m, p) => { if (p) m.pause = { all: !!p.all, bots: p.bots ?? [] }; toast(m, next ? 'Every bot is paused.' : 'Resumed (bots paused one by one stay paused).', next ? 'info' : 'ok'); }, (m, e) => toast(m, `Couldn't change the pause: ${errText(e)}`, 'error'));
}

export function openUsage(m: Model, ctx: Ctx) {
  if (!m.features.usage) { toast(m, 'This server has no usage screen. Update Maestro.', 'info'); return; }
  if (!usageOverlay(m)) m.overlays.push({ kind: 'usage', data: null, idx: 0 });
  refreshUsage(m, ctx);
}
export function refreshUsage(m: Model, ctx: Ctx) {
  run(ctx, ctx.api.usage(30), (m, d) => { const o = usageOverlay(m); if (o) { o.data = d; o.error = undefined; } }, (m, e) => { const o = usageOverlay(m); if (o) o.error = errText(e); });
}

/** Per-bot rows, whatever shape the server uses (object keyed by id, or a list). */
export function botRows(m: Model, d: Usage | null): { id: string; name: string; t: UsageTotals }[] {
  if (!d?.byBot) return [];
  const list = Array.isArray(d.byBot) ? d.byBot.map((x) => ({ id: x.agentId, name: x.name, t: { tokens: x.tokens, usd: x.usd, calls: x.calls } })) : Object.entries(d.byBot).map(([id, v]) => ({ id, name: v.name, t: v }));
  return list.map((x) => ({ id: x.id, name: x.name ?? agentById(m, x.id)?.name ?? 'a bot', t: x.t })).sort((a, b) => b.t.usd - a.t.usd || b.t.tokens - a.t.tokens);
}

export const fmtTokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n ?? 0));
export const fmtUsd = (n: number) => `$${(n ?? 0) < 0.01 && (n ?? 0) > 0 ? '<0.01' : (n ?? 0).toFixed(2)}`;
export function capsLine(c: CapSet | null | undefined): string {
  if (!c) return 'no caps';
  const out = [c.dailyTokens ? `${fmtTokens(c.dailyTokens)} tokens/day` : '', c.monthlyTokens ? `${fmtTokens(c.monthlyTokens)} tokens/month` : '', c.dailyUsd ? `${fmtUsd(c.dailyUsd)}/day` : '', c.monthlyUsd ? `${fmtUsd(c.monthlyUsd)}/month` : ''].filter(Boolean);
  return out.length ? out.join(' · ') : 'no caps';
}

/** Edit one cap set (global, or one bot). Empty clears a cap. Only positive numbers are accepted. */
export function editCaps(m: Model, ctx: Ctx, agentId: string | null) {
  const d = usageOverlay(m)?.data;
  const cur = (agentId ? d?.caps?.bots?.[agentId] : d?.caps?.global) ?? {};
  const f = (k: keyof CapSet, label: string, hint: string) => field(k, label, cur[k] ? String(cur[k]) : '', { hint, placeholder: 'none' });
  const who = agentId ? agentById(m, agentId)?.name ?? 'this bot' : 'every bot together';
  form(m, `Caps for ${who}`, [f('dailyTokens', 'Tokens per day', 'a number, empty = no cap'), f('monthlyTokens', 'Tokens per month', 'a number'), f('dailyUsd', 'US$ per day', 'e.g. 5'), f('monthlyUsd', 'US$ per month', 'e.g. 50')], (v) => {
    const top = m.overlays[m.overlays.length - 1];
    const set: CapSet = {};
    for (const k of ['dailyTokens', 'monthlyTokens', 'dailyUsd', 'monthlyUsd'] as const) {
      const t = (v[k] ?? '').trim();
      if (!t) { set[k] = null; continue; }
      const n = Number(t.replace(/[, _]/g, ''));
      if (!Number.isFinite(n) || n <= 0) { if (top?.kind === 'form') top.error = `${k}: a positive number, or empty for no cap.`; return; }
      set[k] = n;
    }
    const empty = Object.values(set).every((x) => x === null);
    const body = agentId ? { bots: { [agentId]: empty ? null : set } } : { global: empty ? null : set };
    m.overlays.pop();
    run(ctx, ctx.api.setCaps(body), (m) => { toast(m, empty ? 'Cap removed.' : 'Caps saved.', 'ok'); refreshUsage(m, ctx); }, (m, e) => toast(m, e instanceof ApiError && e.status === 400 ? errText(e) : `Couldn't save: ${errText(e)}`, 'error'));
  }, 'save');
}

export function usageKey(m: Model, o: UsageOverlay, k: Key, ctx: Ctx, close: () => void) {
  const rows = botRows(m, o.data);
  if (k.id === 'escape' || k.id === 'q') return close();
  if (k.id === 'up' || k.id === 'k') { o.idx = Math.max(0, o.idx - 1); return; }
  if (k.id === 'down' || k.id === 'j') { o.idx = Math.min(Math.max(0, rows.length - 1), o.idx + 1); return; }
  if (k.id === 'r') return refreshUsage(m, ctx);
  if (k.id === 'c') return editCaps(m, ctx, null);
  if (k.id === 'b' && rows[o.idx]) return editCaps(m, ctx, rows[o.idx].id);
  if (k.id === 'p' && rows[o.idx]) return togglePauseBot(m, ctx, rows[o.idx].id);
  if (k.id === 'P') return togglePauseAll(m, ctx);
}
