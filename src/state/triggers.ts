/** Routine triggers (webhook, file, git, internal event) and the event log (Maestro docs/ROUTINES.md). */
import { INTERNAL_EVENT_TYPES, type RoutineTrigger, type RoutineTriggerKind } from '../api/types.js';
import { adminOverlay, loadRows, openAdmin } from './admin.js';
import type { AdminRow, Model } from './model.js';
import { confirm, errText, field, form, run, toast, type Ctx } from './update.js';
import { ago } from '../ui/format.js';
import { oldServer, picker, yes } from './manage.js';

const formError = (m: Model, text: string) => { const top = m.overlays[m.overlays.length - 1]; if (top?.kind === 'form') top.error = text; };
const popForm = (m: Model) => { const i = m.overlays.findIndex((o) => o.kind === 'form'); if (i >= 0) m.overlays.splice(i, 1); };

export const webhookUrl = (m: Model, path: string) => `${m.conn.url.replace(/\/+$/, '')}${path}`;

/** `path op value` per line; `!` before the path negates; `exists` takes no value. */
export function parseConditions(text: string): { path: string; op: string; value?: string; negate?: boolean }[] | string {
  const out: { path: string; op: string; value?: string; negate?: boolean }[] = [];
  for (const raw of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const negate = raw.startsWith('!'); const line = negate ? raw.slice(1).trim() : raw;
    const m = /^(\S+)\s+(equals|contains|matches|exists)(?:\s+(.*))?$/.exec(line);
    if (!m) return `Bad condition "${raw}". Use: path equals|contains|matches|exists [value]`;
    if (m[2] !== 'exists' && !m[3]) return `"${raw}" needs a value.`;
    out.push({ path: m[1], op: m[2], ...(m[3] ? { value: m[3] } : {}), ...(negate ? { negate: true } : {}) });
  }
  return out;
}
const condText = (l: any[] | undefined) => (l ?? []).map((c) => `${c.negate ? '!' : ''}${c.path} ${c.op}${c.value ? ` ${c.value}` : ''}`).join('\n');
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const csv = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

const outcomeTone = (o: string | null | undefined): AdminRow['tone'] => (o === 'ran' || o === 'queued' ? 'ok' : o === 'error' || o === 'failed' ? 'err' : o ? 'dim' : undefined);

export function triggerEventTypes(t: Pick<RoutineTrigger, 'filters'>): string[] {
  return (t.filters?.events ?? []).map((x) => String(x).trim()).filter(Boolean);
}

export function triggerProvenance(t: Pick<RoutineTrigger, 'kind' | 'provenance' | 'source'>): string {
  const raw = String(t.provenance || t.source || '').trim();
  if (t.kind === 'event') return !raw || raw === 'internal' ? 'internal' : `internal (${raw})`;
  return raw;
}

export function routineEventTriggerSummary(triggers: RoutineTrigger[] | undefined): string {
  const evTriggers = (triggers ?? []).filter((t) => t.kind === 'event');
  if (!evTriggers.length) return '';
  const active = evTriggers.filter((t) => t.enabled !== false);
  const src = active.length ? active : evTriggers;
  const types = [...new Set(src.flatMap((t) => triggerEventTypes(t)))];
  const provs = [...new Set(src.map((t) => triggerProvenance(t)).filter(Boolean))];
  const off = active.length ? '' : '(off) ';
  const evText = types.length ? types.join(', ') : 'all internal events';
  const provText = provs.length ? ` (${provs.join(', ')})` : ' (internal)';
  return `${off}event: ${evText}${provText}`;
}

export function routineTriggersDetail(triggers: RoutineTrigger[] | undefined): string {
  if (!triggers?.length) return '';
  const rows = triggers.map((t) => {
    const c = (t.config ?? {}) as Record<string, any>;
    const prov = triggerProvenance(t);
    const trust = t.trusted ? 'trusted' : 'untrusted';
    const state = t.enabled === false ? 'off' : 'on';
    const name = t.name ? ` · ${t.name}` : '';
    if (t.kind === 'event') {
      const evs = triggerEventTypes(t);
      const evText = evs.length ? `\`${evs.join(', ')}\`` : 'all internal events';
      return `- \`event\` (${state})${name} · events: ${evText} · provenance: ${prov} · ${trust}`;
    }
    const what = t.kind === 'webhook' ? (t.webhookPath ?? 'webhook') : t.kind === 'file' ? ((c.paths ?? []) as string[]).join(', ') : `${c.repo ?? ''}${c.branch ? `@${c.branch}` : ''}`;
    return `- \`${t.kind}\` (${state})${name}${what ? ` · ${what}` : ''}${prov ? ` · provenance: ${prov}` : ''} · ${trust}`;
  });
  return `\n\n**Triggers**\n${rows.join('\n')}`;
}

function triggerRow(m: Model, t: any): AdminRow {
  const c = t.config ?? {}; const st = t.status ?? {};
  const isEvent = t.kind === 'event';
  const evs = triggerEventTypes(t);
  const what = isEvent
    ? (evs.length ? evs.join(', ') : 'all internal events')
    : t.kind === 'webhook'
      ? t.webhookPath ?? 'webhook'
      : t.kind === 'file'
        ? (c.paths ?? []).join(', ')
        : `${c.repo ?? ''}${c.branch ? `@${c.branch}` : ''}`;
  const prov = triggerProvenance(t);
  const provPart = prov ? ` · ${prov}` : '';
  return { id: t.id, data: t, tone: !t.enabled ? 'dim' : st.active === false ? 'warn' : 'ok',
    label: `${t.enabled ? '' : '(off) '}${t.kind}${t.name ? ` · ${t.name}` : ''}`,
    detail: `${what}${provPart} · ${t.trusted ? 'trusted' : 'untrusted'}${st.lastEventAt ? ` · last ${st.lastOutcome ?? 'event'} ${ago(st.lastEventAt, m.now)}` : ' · no events yet'}${st.detail ? ` · ${st.detail}` : ''}` };
}

export function openTriggers(m: Model, ctx: Ctx, routineId?: string) {
  if (!routineId) return pickRoutine(m, ctx);
  const id = routineId;
  const r = m.panels.routines?.find((x) => x.id === id);
  openAdmin(m, ctx, {
    screen: `triggers:${id}`, title: `Triggers: ${r?.name ?? 'routine'}`, on: ['routine', 'routine_event'],
    empty: 'No triggers. n adds a webhook, file watch, git watch, or internal event trigger; the routine can still run on its schedule.',
    keys: [
      { keys: ['n'], label: 'n new', run: (m, ctx) => picker(m, 'Trigger type', [
        { label: 'Webhook', hint: 'an outside service calls a URL', value: 'webhook' },
        { label: 'File watch', hint: 'a file or folder changes', value: 'file' },
        { label: 'Git watch', hint: 'new commits on a branch', value: 'git' },
        { label: 'Internal event', hint: INTERNAL_EVENT_TYPES.join(', '), value: 'event' },
      ], (k) => triggerForm(m, ctx, id, k as RoutineTriggerKind)) },
      { keys: ['e'], label: 'e edit', needsRow: true, run: (m, ctx, row) => triggerForm(m, ctx, id, row!.data.kind, row!.data) },
      { keys: ['t'], label: 't test', needsRow: true, run: (m, ctx, row) => run(ctx, ctx.api.testTrigger(row!.data.id), (m) => toast(m, 'Sent a test event. See the event log (v).', 'ok'), (m, e) => toast(m, `Test failed: ${errText(e)}`, 'error')) },
      { keys: ['space'], label: 'space on/off', needsRow: true, run: (m, ctx, row) => run(ctx, ctx.api.patchTrigger(row!.data.id, { enabled: !row!.data.enabled }), undefined, (m, e) => toast(m, errText(e), 'error')) },
      { keys: ['s'], label: 's secret', needsRow: true, run: (m, ctx, row) => showSecret(m, ctx, row!.data) },
      { keys: ['R'], label: '', needsRow: true, run: (m, ctx, row) => rotate(m, ctx, row!.data) },
      { keys: ['p'], label: 'p poll', needsRow: true, run: (m, ctx, row) => { if (row!.data.kind !== 'git') return toast(m, 'Only git triggers poll.', 'info'); run(ctx, ctx.api.pollTrigger(row!.data.id), (m) => toast(m, 'Checked the repository.', 'ok'), (m, e) => toast(m, `Poll failed: ${errText(e)}`, 'error')); } },
      { keys: ['v'], label: 'v events', run: (m, ctx) => openEvents(m, ctx, id) },
      { keys: ['w'], label: 'w watch roots', run: (m, ctx) => watchRoots(m, ctx) },
      { keys: ['d', 'delete'], label: 'd delete', needsRow: true, run: (m, ctx, row) => confirm(m, 'Delete this trigger?', 'Its events and webhook secret are deleted.', () => run(ctx, ctx.api.deleteTrigger(row!.data.id), (m) => toast(m, 'Deleted.', 'ok'), (m, e) => toast(m, errText(e), 'error')), true) },
    ],
    reload: (m, ctx, a) => loadRows(m, ctx, a, ctx.api.triggers(id), (l) => ({ rows: l.map((t) => triggerRow(m, t)) })),
  });
}
/** From the palette: choose one of this bot's routines. */
function pickRoutine(m: Model, ctx: Ctx) {
  run(ctx, ctx.api.routines(), (m, l: any) => {
    const list = (Array.isArray(l) ? l : l?.routines ?? []).filter((r: any) => !m.openId || r.agentId === m.openId);
    if (!list.length) return toast(m, 'No routines yet. Make one in the routines view (n).', 'info');
    picker(m, 'Triggers for which routine?', list.map((r: any) => ({ label: r.name, hint: r.cron || 'no schedule', value: r.id })), (id) => openTriggers(m, ctx, id));
  }, (m, e) => toast(m, errText(e), 'error'));
}

function showSecret(m: Model, ctx: Ctx, t: any) {
  if (t.kind !== 'webhook') return toast(m, 'Only webhook triggers have a secret.', 'info');
  run(ctx, ctx.api.triggerSecret(t.id), (m, r) => secretCard(m, t, r.secret), (m, e) => toast(m, errText(e), 'error'));
}
function secretCard(m: Model, t: any, secret: string) {
  m.overlays.push({ kind: 'detail', title: 'Webhook', scroll: 0, text: `URL\n${webhookUrl(m, t.webhookPath ?? `/api/hooks/${t.id}`)}\n\nSecret (sign the raw body with HMAC-SHA256; send it in the header the Maestro docs name)\n${secret}\n\nThis is shown on this screen only; it is not copied anywhere.` });
}
function rotate(m: Model, ctx: Ctx, t: any) {
  if (t.kind !== 'webhook') return toast(m, 'Only webhook triggers have a secret.', 'info');
  confirm(m, 'Rotate the webhook secret?', 'The old secret stops working at once. Update the service that calls it.', () => run(ctx, ctx.api.rotateTrigger(t.id), (m, r) => secretCard(m, t, r.secret), (m, e) => toast(m, errText(e), 'error')), true);
}

function triggerForm(m: Model, ctx: Ctx, routineId: string, kind: RoutineTriggerKind, t?: any) {
  const c = t?.config ?? {}; const f = t?.filters ?? {};
  const fields = kind === 'event'
    ? [
        field('name', 'Name', t?.name ?? '', { hint: 'optional' }),
        field('events', 'Event types', (f.events ?? []).join(', '), { hint: `comma separated: ${INTERNAL_EVENT_TYPES.join(', ')}`, placeholder: 'task_completed, routine_failed' }),
        field('trusted', 'Trusted? (y/n)', t ? (t.trusted ? 'y' : 'n') : 'y', { hint: 'internal events default trusted; untrusted asks approvals' }),
        field('conditions', 'Conditions', condText(f.conditions), { multiline: true, hint: 'one per line: path equals|contains|matches|exists value · !path negates' }),
        field('exclude', 'Ignore if text matches', (f.exclude ?? []).join('\n'), { multiline: true, hint: 'one per line' }),
        field('maxPayloadChars', 'Max payload chars', String(t?.maxPayloadChars ?? 20000), { hint: '500 – 200000' }),
      ]
    : [
        field('name', 'Name', t?.name ?? '', { hint: 'optional' }),
        field('trusted', 'Trusted? (y/n)', t?.trusted ? 'y' : 'n', { hint: 'untrusted: the bot treats the payload as data and approvals ask you' }),
        ...(kind === 'webhook' ? [field('includePayload', 'Pass the payload to the bot? (y/n)', c.includePayload === false ? 'n' : 'y')]
          : kind === 'file' ? [field('paths', 'Paths', (c.paths ?? []).join(', '), { hint: 'comma separated; absolute, inside a watch root', placeholder: '/home/me/inbox' }), field('debounceMs', 'Wait (ms)', String(c.debounceMs ?? 2000), { hint: '100 – 600000' })]
          : [field('repo', 'Repository', c.repo ?? '', { hint: 'a local path', placeholder: '/home/me/project' }), field('branch', 'Branch', c.branch ?? '', { placeholder: 'main' }), field('remote', 'Remote', c.remote ?? '', { hint: 'optional, e.g. origin' }), field('intervalSec', 'Check every (s)', String(c.intervalSec ?? 60))]),
        field('events', 'Only these events', (f.events ?? []).join(', '), { hint: 'optional, comma separated (e.g. push, pull_request)' }),
        field('conditions', 'Conditions', condText(f.conditions), { multiline: true, hint: 'one per line: path equals|contains|matches|exists value · !path negates' }),
        field('exclude', 'Ignore if text matches', (f.exclude ?? []).join('\n'), { multiline: true, hint: 'one per line' }),
        field('maxPayloadChars', 'Max payload chars', String(t?.maxPayloadChars ?? 20000), { hint: '500 – 200000' }),
      ];
  form(m, `${t ? 'Edit' : 'New'} ${kind === 'event' ? 'internal event' : kind} trigger`, fields, (v) => {
    const conditions = parseConditions(v.conditions); if (typeof conditions === 'string') return formError(m, conditions);
    const num = (k: string, lo: number, hi: number) => { const n = Number(v[k]); return Number.isInteger(n) && n >= lo && n <= hi ? n : `${k}: a whole number from ${lo} to ${hi}.`; };
    const max = num('maxPayloadChars', 500, 200000); if (typeof max === 'string') return formError(m, max);
    let events = csv(v.events);
    if (kind === 'event') {
      if (!events.length) return formError(m, `Give at least one event type: ${INTERNAL_EVENT_TYPES.join(', ')}.`);
      const bad = events.filter((e) => !(INTERNAL_EVENT_TYPES as readonly string[]).includes(e));
      if (bad.length) return formError(m, `Unknown event type: ${bad.join(', ')}. Use: ${INTERNAL_EVENT_TYPES.join(', ')}.`);
      events = [...new Set(events)];
    }
    const body: Record<string, unknown> = { name: v.name.trim(), trusted: yes(v.trusted, kind === 'event'), maxPayloadChars: max, filters: { events, conditions, exclude: lines(v.exclude) } };
    if (kind === 'webhook') body.includePayload = yes(v.includePayload, true);
    if (kind === 'file') { const d = num('debounceMs', 100, 600000); if (typeof d === 'string') return formError(m, d); const paths = csv(v.paths); if (!paths.length) return formError(m, 'Give at least one path.'); Object.assign(body, { paths, debounceMs: d }); }
    if (kind === 'git') { const i = num('intervalSec', 1, 86400); if (typeof i === 'string') return formError(m, i); if (!v.repo.trim()) return formError(m, 'Give the repository path.'); Object.assign(body, { repo: v.repo.trim(), branch: v.branch.trim(), remote: v.remote.trim(), intervalSec: i }); }
    if (!t) body.kind = kind;
    run(ctx, t ? ctx.api.patchTrigger(t.id, body) : ctx.api.createTrigger(routineId, body), (m, r: any) => {
      popForm(m); toast(m, t ? 'Saved.' : 'Trigger added.', 'ok');
      if (!t && kind === 'webhook' && r?.secret) secretCard(m, r.trigger, r.secret);
    }, (m, e) => formError(m, errText(e)));
  }, t ? 'save' : 'add');
}

export function openEvents(m: Model, ctx: Ctx, routineId: string) {
  openAdmin(m, ctx, {
    screen: `events:${routineId}`, title: 'Trigger events', on: ['routine_event'], empty: 'No events yet. t on a trigger sends a test.',
    keys: [{ keys: ['enter'], label: 'enter details', needsRow: true, run: (m, _c, row) => {
      const e = row!.data;
      const evType = e.eventType || e.event || '';
      const prov = triggerProvenance(e);
      m.overlays.push({
        kind: 'detail',
        title: `${e.kind}${evType ? `:${evType}` : ''} event · ${e.outcome}`,
        scroll: 0,
        text: `${e.summary}\n\nOutcome: ${e.outcome}${e.reason ? ` (${e.reason})` : ''}${evType ? `\nEvent type: ${evType}` : ''}${prov ? `\nProvenance: ${prov}` : ''}\nWhen: ${new Date(e.createdAt).toLocaleString()}\n${e.runId ? `Run: ${e.runId}\n` : ''}\n${e.preview ?? ''}`,
      });
    } }],
    reload: (m, ctx, a) => loadRows(m, ctx, a, ctx.api.routineEvents(routineId, 100), (l) => ({ rows: l.map((e) => {
      const evType = e.eventType || e.event || '';
      const prov = triggerProvenance(e);
      return {
        id: e.id, data: e, tone: outcomeTone(e.outcome),
        label: `${e.outcome} · ${e.kind}${evType ? `:${evType}` : ''}`,
        detail: `${ago(e.createdAt, m.now)}${prov ? ` · ${prov}` : ''} · ${e.summary}${e.reason ? ` · ${e.reason}` : ''}`,
      };
    }) })),
  });
}

function watchRoots(m: Model, ctx: Ctx) {
  run(ctx, ctx.api.triggerSettings(), (m, s) => form(m, 'Folders triggers may watch', [field('roots', 'Extra watch roots', (s.watchRoots ?? []).join('\n'), { multiline: true, hint: 'absolute paths, one per line (the bot workspaces are always allowed)' })], (v) => {
    run(ctx, ctx.api.putTriggerSettings(lines(v.roots)), (m) => { popForm(m); toast(m, 'Saved.', 'ok'); }, (m, e) => formError(m, errText(e)));
  }, 'save'), (m, e) => { if ((e as any)?.status === 404) oldServer(m, 'routine triggers'); else toast(m, errText(e), 'error'); });
}
export { adminOverlay };
