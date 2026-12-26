/** Usage, caps and pause (Maestro docs/USAGE.md). Hidden when GET /api/pause 404s (older servers). */
import type { BotTotals, CapSet, Usage } from '../api/types.js';
import type { Key } from '../term/input.js';
import { focusedBotId, type Model } from './model.js';
import { claim, invalidate } from './ownership.js';
import { adminOverlay, loadRows, openAdmin } from './admin.js';
import { agentById, confirm, errText, field, form, mutate, run, submitForm, toast, type Ctx } from './update.js';

type UsageOverlay = Extract<Model['overlays'][number], { kind: 'usage' }>;
export const usageOverlay = (m: Model): UsageOverlay | null => (m.overlays.find((o) => o.kind === 'usage') as UsageOverlay | undefined) ?? null;

export function loadPause(m: Model, ctx: Ctx) {
  const current = claim(m, 'pause');
  m.features.usage = false;
  run(ctx, ctx.api.pause(), (m, p) => {
    if (!current()) return;
    if (typeof p?.all !== 'boolean' || !Array.isArray(p.bots)) return;
    m.features.usage = true;
    m.pause = { all: p.all, bots: p.bots };
  }, (m) => { if (current()) m.features.usage = false; });
}

export function onUsageEvent(m: Model, e: { type: string; [k: string]: any }, ctx: Ctx): void {
  if (e.type === 'pause_changed') { invalidate(m, 'pause'); m.features.usage = true; m.pause = { all: !!e.all, bots: Array.isArray(e.bots) ? e.bots : [] }; }
  else if (e.type === 'usage_changed' || e.type === 'resync') {
    const overlay = usageOverlay(m);
    if (overlay && e.type === 'resync') invalidate(overlay, 'edit');
    refreshUsage(m, ctx);
  }
}

export const isPaused = (m: Model, agentId: string | null | undefined) => m.features.usage && (m.pause.all || (!!agentId && m.pause.bots.includes(agentId)));

export function togglePauseBot(m: Model, ctx: Ctx, agentId = focusedBotId(m)) {
  if (!m.features.usage) { toast(m, 'This server has no pause switch. Update Maestro.', 'info'); return; }
  if (m.agentsStale || m.conn.state !== 'online') return toast(m, 'Wait for the current bot list before changing pause.');
  const a = agentId ? agentById(m, agentId) : null;
  if (!a) { toast(m, 'Pick a bot first.', 'info'); return; }
  if (m.pause.all) {
    const keys = usageOverlay(m) ? 'P' : 'U then P';
    return toast(m, `Use ${keys} to resume globally. Individually paused bots stay paused.`);
  }
  const next = !m.pause.bots.includes(a.id);
  if (m.mutations.has('pause')) return toast(m, 'Wait for the pending pause change.');
  const current = claim(m, 'pause');
  mutate(m, ctx, 'pause', () => ctx.api.setAgentPause(a.id, next), (m, p) => {
    if (current() && typeof p?.all === 'boolean' && Array.isArray(p.bots)) m.pause = { all: p.all, bots: p.bots };
    if (m.pause.all || m.pause.bots.includes(a.id) !== next) return;
    const stopped = p.stopped ? ` Stopped ${p.stopped} job${p.stopped === 1 ? '' : 's'}.` : '';
    toast(m, next ? `${a.name} is paused.${stopped}` : `${a.name} resumed.`, next ? 'info' : 'ok');
  }, (m, e) => toast(m, `Couldn't change the pause: ${errText(e)}`, 'error'));
}
export function togglePauseAll(m: Model, ctx: Ctx) {
  if (!m.features.usage) { toast(m, 'This server has no pause switch. Update Maestro.', 'info'); return; }
  if (m.conn.state !== 'online') return toast(m, 'Reconnect before changing pause.');
  const next = !m.pause.all;
  if (m.mutations.has('pause')) return toast(m, 'Wait for the pending pause change.');
  const current = claim(m, 'pause');
  mutate(m, ctx, 'pause', () => ctx.api.setPause(next), (m, p) => {
    if (current() && typeof p?.all === 'boolean' && Array.isArray(p.bots)) m.pause = { all: p.all, bots: p.bots };
    if (m.pause.all === next) toast(m, next ? 'Every bot is paused.' : 'Resumed (bots paused one by one stay paused).', next ? 'info' : 'ok');
  }, (m, e) => toast(m, `Couldn't change the pause: ${errText(e)}`, 'error'));
}

export function openUsage(m: Model, ctx: Ctx) {
  if (!m.features.usage) { toast(m, 'This server has no usage screen. Update Maestro.', 'info'); return; }
  if (!usageOverlay(m)) m.overlays.push({ kind: 'usage', data: null, idx: 0 });
  refreshUsage(m, ctx);
}
export function refreshUsage(m: Model, ctx: Ctx) {
  const o = usageOverlay(m);
  if (!o) return;
  const current = claim(o, 'usage');
  if (o.data) o.selectedId = botRows(m, o.data)[o.idx]?.id;
  o.data = null;
  o.error = undefined;
  run(ctx, ctx.api.usage(o.days ?? 30), (m, d) => {
    if (!current() || usageOverlay(m) !== o) return;
    if (!d?.caps || typeof d.caps !== 'object' || !d.byBot || typeof d.byBot !== 'object') {
      o.error = 'Usage unavailable. Press r to refresh.';
      return;
    }
    o.data = d;
    o.error = undefined;
    if (o.selectedId) o.idx = Math.max(0, botRows(m, d).findIndex(x => x.id === o.selectedId));
  }, (m, e) => { if (current() && usageOverlay(m) === o) o.error = errText(e); });
}

export function botRows(m: Model, d: Usage | null): { id: string; name: string; today?: BotTotals; month: BotTotals }[] {
  if (!d?.byBot) return [];
  const list = Array.isArray(d.byBot) ? d.byBot : Object.entries(d.byBot).map(([agentId, v]) => ({ ...v, agentId }));
  return list.filter(x => typeof x?.agentId === 'string' && x.agentId.trim() && (!('month' in x) || x.month)).map(x => ({
    id: x.agentId, name: x.name ?? agentById(m, x.agentId)?.name ?? 'a bot',
    ...('month' in x ? { today: x.today, month: x.month } : { month: x }),
  })).sort((a, b) => b.month.usd - a.month.usd || b.month.tokens - a.month.tokens);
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
  const o = usageOverlay(m);
  const available = () => m.conn.state === 'online' && m.features.usage && (!agentId || (!m.agentsStale && !!agentById(m, agentId)));
  if (!o?.data?.caps || o.error || !available()) return toast(m, 'Load current caps before editing. Press r to refresh.', 'info');
  const current = claim(o, 'edit');
  const caps = (d: Usage) => (agentId ? d.caps.bots?.[agentId] : d.caps.global) ?? {};
  const cur = caps(o.data);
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
    const save = () => {
      if (m.overlays.at(-1) !== top || top?.kind !== 'form') return;
      if (!current() || usageOverlay(m) !== o || !available() || !o.data || o.error
        || Object.keys(set).some(k => cur[k as keyof CapSet] !== caps(o.data!)[k as keyof CapSet])) {
        top.error = 'Caps changed. Close and reopen the form to review them.';
        return;
      }
      submitForm(m, ctx, () => ctx.api.setCaps(body), (m) => {
        toast(m, empty ? 'Cap removed.' : 'Caps saved.', 'ok');
        refreshUsage(m, ctx);
      });
    };
    if (empty) confirm(m, `Remove caps for ${who}?`, 'This removes every token and spending limit in this form.', save, true);
    else save();
  }, 'save');
}

export function usageKey(m: Model, o: UsageOverlay, k: Key, ctx: Ctx, close: () => void) {
  const rows = botRows(m, o.data);
  if (k.id === 'escape' || k.id === 'q') return close();
  if (k.id === 'up' || k.id === 'k') { o.idx = Math.max(0, o.idx - 1); return; }
  if (k.id === 'down' || k.id === 'j') { o.idx = Math.min(Math.max(0, rows.length - 1), o.idx + 1); return; }
  if (k.id === 'r') {
    if (!m.features.usage) loadPause(m, ctx);
    return refreshUsage(m, ctx);
  }
  if (k.id === 'P') return togglePauseAll(m, ctx);
  if (!o.data || o.error || !m.features.usage) return toast(m, 'Usage unavailable. Press r to refresh.');
  if (k.id === 'c') return editCaps(m, ctx, null);
  if (k.id === 'b' && rows[o.idx]) return editCaps(m, ctx, rows[o.idx].id);
  if (k.id === 'p' && rows[o.idx]) return togglePauseBot(m, ctx, rows[o.idx].id);
  if (k.id === 'm') { o.metric = o.metric === 'tokens' ? 'usd' : 'tokens'; return; }
  if (k.id === 'd') { o.days = o.days === 7 ? 30 : o.days === 30 || !o.days ? 90 : 7; return refreshUsage(m, ctx); }
  if (k.id === 'e') return openPrices(m, ctx);
}

export const CLI_TOKEN_OVERHEAD_NOTE = 'CLI totals include CLI system prompts, tools, and cached context.';
export function usageOverheadNote(d: Usage | null | undefined): string {
  const custom = d?.cliTokenNote?.trim() || d?.note?.trim();
  return custom || CLI_TOKEN_OVERHEAD_NOTE;
}

const BLOCKS = ' ▁▂▃▄▅▆▇█';
/** A bar chart of per-day usage: `height` rows of bars (one column per day, newest right), an axis line and a date line. */
export function chartLines(byDay: { date: string; tokens: number; usd: number }[] | undefined, metric: 'usd' | 'tokens', width: number, height: number, ascii = false): string[] {
  const days = (byDay ?? []).slice(-Math.max(1, width - 8));
  if (!days.length) return ['No usage in this period.'];
  const val = (d: { tokens: number; usd: number }) => (metric === 'usd' ? d.usd : d.tokens);
  const max = Math.max(...days.map(val), 0);
  const label = metric === 'usd' ? fmtUsd(max) : fmtTokens(max);
  const zeroLabel = metric === 'usd' ? '$0.00' : '0';
  const rows: string[] = [];
  const levels = height * 8;
  for (let r = height - 1; r >= 0; r--) {
    let line = '';
    for (const d of days) {
      const lv = max > 0 ? Math.round((val(d) / max) * levels) : 0; // 0..levels eighths
      const cell = Math.max(0, Math.min(8, lv - r * 8));
      line += ascii ? (cell >= 4 ? '#' : cell > 0 ? '.' : ' ') : BLOCKS[cell];
    }
    const axis = max === 0
      ? (r === 0 ? zeroLabel : '')
      : (r === height - 1 ? label : r === 0 ? '0' : '');
    rows.push(`${axis.padStart(7)} ${line}`);
  }
  const first = days[0].date.slice(5);
  const last = days[days.length - 1].date.slice(5);
  const dateRow = days.length === 1 || first === last
    ? `${' '.repeat(8)}${first}`
    : `${' '.repeat(8)}${first}${' '.repeat(Math.max(1, days.length - first.length - last.length))}${last}`;
  rows.push(dateRow);
  return rows;
}
export const sparkline = (byDay: { tokens: number; usd: number }[] | undefined, metric: 'usd' | 'tokens', width: number, ascii = false) => {
  const days = (byDay ?? []).slice(-width); const val = (d: { tokens: number; usd: number }) => (metric === 'usd' ? d.usd : d.tokens); const max = Math.max(0, ...days.map(val));
  return days.map((d) => { const c = max > 0 ? Math.round((val(d) / max) * 8) : 0; return ascii ? (c >= 4 ? '#' : c > 0 ? '.' : '_') : BLOCKS[c] || '▁'; }).join('');
};

// ---- price table (USD per million tokens, matched by model-name substring) ----
export function openPrices(m: Model, ctx: Ctx) {
  let table: Record<string, [number, number]> = {};
  const save = (next: Record<string, [number, number]>, done: string) => run(ctx, ctx.api.setPrices(next), (m) => { toast(m, done, 'ok'); const a = adminOverlay(m, 'prices'); a?.reload?.(m, ctx, a); refreshUsage(m, ctx); }, (m, e) => toast(m, `Couldn't save: ${errText(e)}`, 'error'));
  const edit = (name: string | null) => form(m, name ? `Price for "${name}"` : 'New price', [
    ...(name ? [] : [field('name', 'Model contains', '', { hint: 'a part of the model name, e.g. sonnet', placeholder: 'sonnet' })]),
    field('in', 'Input $ / 1M tokens', name ? String(table[name]?.[0] ?? '') : '', { placeholder: '3' }), field('out', 'Output $ / 1M tokens', name ? String(table[name]?.[1] ?? '') : '', { placeholder: '15' }),
  ], (v) => {
    const key = (name ?? v.name ?? '').trim(); const a = Number(v.in), b = Number(v.out); const top = m.overlays[m.overlays.length - 1];
    const bad = !key ? 'A model name is needed.' : !(a >= 0) || !(b >= 0) || v.in.trim() === '' || v.out.trim() === '' ? 'Prices are numbers, 0 or more.' : '';
    if (bad) { if (top?.kind === 'form') top.error = bad; return; }
    m.overlays.pop(); save({ ...table, [key]: [a, b] }, 'Price saved.');
  }, 'save');
  openAdmin(m, ctx, {
    screen: 'prices', title: 'Price table (US$ per 1M tokens: input / output)', empty: 'No prices. n adds one.',
    keys: [
      { keys: ['enter', 'e'], label: 'enter edit', needsRow: true, run: (_m, _c, row) => edit(row!.id) },
      { keys: ['n'], label: 'n new', run: () => edit(null) },
      { keys: ['d', 'delete'], label: 'd delete', needsRow: true, run: (m, _c, row) => confirm(m, `Delete the price for "${row!.id}"?`, 'Models matching it fall back to the default price.', () => { const { [row!.id]: _gone, ...rest } = table; save(rest, 'Price deleted.'); }, true) },
    ],
    reload: (m, ctx, a) => loadRows(m, ctx, a, ctx.api.usage(1), (d) => { table = { ...(d.prices ?? {}) }; return { rows: Object.entries(table).sort(([x], [y]) => x.localeCompare(y)).map(([k, [i, o]]) => ({ id: k, label: k, detail: `$${i} in · $${o} out` })) }; }),
  });
}
