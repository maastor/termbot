/**
 * Computers management (text-only in Phase 2; screenshot rendering deferred to Phase 6).
 * Secret fields (sshKey, cuaApiKey) use mask: true and are never echoed (sshKey preserves PEM newlines).
 */
import type { ComputerBackendKind, ComputerView, ComputersResponse } from '../api/types.js';
import { ApiError } from '../api/client.js';
import { sanitize, sanitizeInline } from '../term/width.js';
import { loadRows, openAdmin } from './admin.js';
import { oldServer, picker, yes } from './manage.js';
import type { AdminRow, AdminState, Model } from './model.js';
import { agentById, confirm, errText, field, form, run, toast, type Ctx } from './update.js';

const formError = (m: Model, text: string) => { const top = m.overlays[m.overlays.length - 1]; if (top?.kind === 'form') top.error = text; };
const popForm = (m: Model) => { const i = m.overlays.findIndex((o) => o.kind === 'form'); if (i >= 0) m.overlays.splice(i, 1); };
const is404 = (e: unknown) => e instanceof ApiError && e.status === 404;
const stripCrLf = (s: string) => s.replace(/[\r\n]/g, '');

const stateTone = (s: string | undefined): AdminRow['tone'] =>
  s === 'running' ? 'ok' : s === 'error' ? 'err' : s === 'stopped' ? 'dim' : 'warn';

function computerDetailText(m: Model, c: ComputerView, assigned: string[]): string {
  const botNames = assigned.map((id) => sanitizeInline(agentById(m, id)?.name ?? id));
  const lines = [
    `Name: ${sanitizeInline(c.name)}`,
    `Backend: ${sanitizeInline(c.backend)}`,
    `Status: ${sanitizeInline(c.status?.state ?? 'unknown')}${c.status?.detail ? ` — ${sanitize(c.status.detail)}` : ''}`,
    `Auto-start: ${c.autoStart ? 'yes' : 'no'} · Idle stop: ${c.idleStopMinutes}m · Shared: ${c.shared ? 'yes' : 'no'} · Relax approvals: ${c.relaxApprovals ? 'yes' : 'no'}`,
    `Assigned bots: ${botNames.length ? botNames.join(', ') : '(none)'}`,
  ];
  const cfgEntries = Object.entries(c.config ?? {}).filter(([k]) => !/key|secret|token|pass/i.test(k));
  if (cfgEntries.length) {
    lines.push('', 'Config:');
    for (const [k, v] of cfgEntries) lines.push(`  ${sanitizeInline(k)}: ${sanitizeInline(String(v ?? ''))}`);
  }
  return lines.join('\n');
}

export function openComputers(m: Model, ctx: Ctx) {
  let latestComputers: ComputerView[] = [];
  let latestAssignments: Record<string, string> = {};

  const reload = (m: Model, ctx: Ctx, a: AdminState) => loadRows(
    m, ctx, a,
    Promise.all([ctx.api.computers(), ctx.api.agentsComputers().catch(() => ({} as Record<string, string>))]),
    ([res, assigns]: [ComputersResponse, Record<string, string>]) => {
      latestComputers = res.computers ?? [];
      latestAssignments = assigns ?? {};
      const byComp = new Map<string, string[]>();
      for (const [agentId, compId] of Object.entries(latestAssignments)) {
        const list = byComp.get(compId) ?? [];
        list.push(agentId);
        byComp.set(compId, list);
      }
      const bk = Object.entries(res.backends ?? {})
        .map(([k, v]) => `${sanitizeInline(k)} ${v.available ? 'ok' : 'off'}`)
        .join(' · ');
      const head = [`Computers: ${res.enabled ? 'ON' : 'OFF'}${bk ? ` · ${bk}` : ''}`];
      const rows: AdminRow[] = [
        {
          id: ':enabled',
          label: `Computers feature: ${res.enabled ? 'enabled' : 'disabled'}`,
          checked: res.enabled,
          detail: 'enter toggles globally',
          data: { enabled: res.enabled },
        },
        ...latestComputers.map((c): AdminRow => {
          const bots = byComp.get(c.id) ?? [];
          const st = c.status?.state ?? 'unknown';
          return {
            id: `comp:${c.id}`,
            label: sanitizeInline(c.name),
            tone: stateTone(st),
            detail: `${sanitizeInline(c.backend)} · ${sanitizeInline(st)}${c.status?.detail ? ` (${sanitizeInline(c.status.detail)})` : ''} · ${bots.length} bot${bots.length === 1 ? '' : 's'}`,
            data: { comp: c, bots },
          };
        }),
      ];
      return { rows, head };
    },
  );

  openAdmin(m, ctx, {
    screen: 'computers',
    title: 'Computers (text-only)',
    on: ['computers_changed'],
    empty: 'No computers configured. n adds one.',
    keys: [
      {
        keys: ['enter'], label: 'enter', needsRow: true,
        run: (m, ctx, row, a) => {
          if (row!.id === ':enabled') {
            const next = !row!.data.enabled;
            run(ctx, ctx.api.putComputersSettings(next), (m) => {
              toast(m, `Computers ${next ? 'enabled' : 'disabled'}.`, 'ok');
              reload(m, ctx, a);
            }, (m, e) => toast(m, errText(e), 'error'));
            return;
          }
          const { comp, bots } = row!.data as { comp: ComputerView; bots: string[] };
          m.overlays.push({ kind: 'detail', title: `Computer · ${sanitizeInline(comp.name)}`, text: computerDetailText(m, comp, bots), scroll: 0 });
        },
      },
      {
        keys: ['n'], label: 'n/e edit',
        run: (m, ctx, _row, a) => pickBackendAndForm(m, ctx, a),
      },
      {
        keys: ['e'], label: '', needsRow: true,
        run: (m, ctx, row, a) => {
          if (!row!.id.startsWith('comp:')) return;
          computerForm(m, ctx, (row!.data.comp as ComputerView).backend, a, row!.data.comp as ComputerView);
        },
      },
      {
        keys: ['s'], label: 's power', needsRow: true,
        run: (m, ctx, row, a) => {
          if (!row!.id.startsWith('comp:')) return;
          const c = row!.data.comp as ComputerView;
          picker(m, `Action · ${sanitizeInline(c.name)}`, [
            { label: 'Start', value: 'start', hint: 'boot or start container' },
            { label: 'Stop', value: 'stop', hint: 'stop machine' },
            { label: 'Reset', value: 'reset', hint: 'restart machine' },
            { label: 'Refresh status', value: 'refresh', hint: 'probe current state' },
          ], (actName) => {
            toast(m, `Running ${actName} on ${sanitizeInline(c.name)}…`, 'info');
            run(ctx, ctx.api.computerAction(c.id, actName as 'start' | 'stop' | 'reset' | 'refresh'), (m, r) => {
              toast(m, `${sanitizeInline(c.name)}: ${sanitizeInline(r.status?.state ?? 'ok')}${r.status?.detail ? ` (${sanitizeInline(r.status.detail)})` : ''}`, r.status?.state === 'error' ? 'error' : 'ok');
              reload(m, ctx, a);
            }, (m, e) => toast(m, `${actName} failed: ${errText(e)}`, 'error'));
          });
        },
      },
      {
        keys: ['t'], label: 't test', needsRow: true,
        run: (m, ctx, row, a) => {
          if (!row!.id.startsWith('comp:')) return;
          const c = row!.data.comp as ComputerView;
          toast(m, `Testing ${sanitizeInline(c.name)}…`, 'info');
          run(ctx, ctx.api.testComputer(c.id), (m, r) => {
            const ok = r.ok !== false && !r.error;
            const detail = sanitize(String(r.detail ?? r.error ?? (ok ? 'Connection OK' : 'Test failed')));
            toast(m, `${sanitizeInline(c.name)}: ${sanitizeInline(detail)}`, ok ? 'ok' : 'error');
            reload(m, ctx, a);
          }, (m, e) => toast(m, `Test failed: ${errText(e)}`, 'error'));
        },
      },
      {
        keys: ['a'], label: 'a bot',
        run: (m, ctx, _row, a) => assignComputerToOpenBot(m, ctx, () => reload(m, ctx, a), latestComputers, latestAssignments),
      },
      {
        keys: ['d', 'delete'], label: 'd del', needsRow: true,
        run: (m, ctx, row, a) => {
          if (!row!.id.startsWith('comp:')) return;
          const c = row!.data.comp as ComputerView;
          const safeName = sanitizeInline(c.name);
          confirm(m, `Delete computer ${safeName}?`, `Removes ${safeName} (${sanitizeInline(c.backend)}) and unassigns any bots using it.`, () => {
            run(ctx, ctx.api.deleteComputer(c.id), (m) => {
              toast(m, `Deleted ${safeName}.`, 'ok');
              reload(m, ctx, a);
            }, (m, e) => toast(m, `Delete failed: ${errText(e)}`, 'error'));
          }, true);
        },
      },
    ],
    reload,
  });
}

function pickBackendAndForm(m: Model, ctx: Ctx, a: AdminState) {
  picker(m, 'New computer backend', [
    { label: 'Docker', value: 'docker', hint: 'local Docker container' },
    { label: 'SSH', value: 'ssh', hint: 'remote Linux/macOS host over SSH' },
    { label: 'Cua', value: 'cua', hint: 'Cua cloud/local VM' },
    { label: 'Apple Container', value: 'apple-container', hint: 'macOS container runtime' },
  ], (b) => computerForm(m, ctx, b as ComputerBackendKind, a));
}

function computerForm(m: Model, ctx: Ctx, backend: ComputerBackendKind, a: AdminState, cur?: ComputerView) {
  const cfg = (cur?.config ?? {}) as Record<string, any>;
  const fields = [
    field('name', 'Name', cur?.name ?? '', { placeholder: 'dev-box' }),
  ];
  if (backend === 'docker' || backend === 'apple-container') {
    fields.push(field('image', 'Image', String(cfg.image ?? ''), { placeholder: 'ubuntu:24.04', hint: 'optional container image' }));
  } else if (backend === 'ssh') {
    fields.push(
      field('host', 'Host', String(cfg.host ?? ''), { placeholder: '192.168.1.10' }),
      field('user', 'User', String(cfg.user ?? ''), { placeholder: 'ubuntu' }),
      field('port', 'Port', String(cfg.port ?? 22)),
      field('sshKey', 'SSH private key', '', { mask: true, multiline: true, hint: cur ? 'leave blank to keep saved key' : 'optional · masked, never logged' }),
    );
  } else if (backend === 'cua') {
    fields.push(
      field('url', 'Cua URL', String(cfg.url ?? ''), { placeholder: 'http://127.0.0.1:8000' }),
      field('cuaApiKey', 'Cua API key', '', { mask: true, hint: cur ? 'leave blank to keep saved key' : 'masked, never logged' }),
    );
  }
  fields.push(
    field('autoStart', 'Auto-start? (y/n)', cur ? (cur.autoStart ? 'y' : 'n') : 'y'),
    field('idleStopMinutes', 'Idle stop (minutes, 0=off)', String(cur?.idleStopMinutes ?? 30)),
    field('shared', 'Allow multiple bots? (y/n)', cur?.shared ? 'y' : 'n'),
  );

  form(m, cur ? `Edit ${sanitizeInline(cur.name)}` : `New ${backend} computer`, fields, (v) => {
    const name = v.name.trim();
    if (!name) return formError(m, 'A name is needed.');
    const idleStopMinutes = Number(v.idleStopMinutes.trim());
    if (!Number.isInteger(idleStopMinutes) || idleStopMinutes < 0 || idleStopMinutes > 10080) {
      return formError(m, 'Idle stop must be an integer 0..10080.');
    }
    const config: Record<string, unknown> = { ...cfg };
    const secrets: Record<string, string> = {};
    if (backend === 'docker' || backend === 'apple-container') {
      if (v.image?.trim()) config.image = v.image.trim();
    } else if (backend === 'ssh') {
      if (!v.host?.trim()) return formError(m, 'SSH host is needed.');
      const port = Number(v.port?.trim() || '22');
      if (!Number.isInteger(port) || port < 1 || port > 65535) return formError(m, 'Port must be 1..65535.');
      config.host = v.host.trim();
      if (v.user?.trim()) config.user = v.user.trim();
      config.port = port;
      const keyVal = (v.sshKey ?? '').replace(/\r\n?/g, '\n').trim();
      if (keyVal) secrets.sshKey = keyVal;
    } else if (backend === 'cua') {
      if (v.url?.trim()) config.url = v.url.trim();
      const apiVal = stripCrLf(v.cuaApiKey ?? '').trim();
      if (apiVal) secrets.cuaApiKey = apiVal;
    }

    const body: Record<string, unknown> = {
      name,
      ...(cur ? {} : { backend }),
      config,
      autoStart: yes(v.autoStart, true),
      idleStopMinutes,
      shared: yes(v.shared, false),
      ...(Object.keys(secrets).length ? { secrets } : {}),
    };

    run(ctx, cur ? ctx.api.patchComputer(cur.id, body) : ctx.api.createComputer(body), (m) => {
      popForm(m);
      toast(m, cur ? `Saved ${sanitizeInline(name)}.` : `Added computer ${sanitizeInline(name)}.`, 'ok');
      a.reload?.(m, ctx, a);
    }, (m, e) => formError(m, errText(e)));
  }, cur ? 'save' : 'add');
}

export function assignComputerToOpenBot(
  m: Model,
  ctx: Ctx,
  onDone?: () => void,
  prefetched?: ComputerView[],
  prefetchedAssigns?: Record<string, string>,
) {
  const bot = agentById(m, m.openId);
  if (!bot) { toast(m, 'Open a bot first.', 'info'); return; }

  const showPicker = (m: Model, list: ComputerView[], assigns: Record<string, string>) => {
    const curId = assigns[bot.id] ?? null;
    const items = [
      { label: '(None — unassign)', value: '', hint: curId ? '' : 'current' },
      ...list.map((c) => ({
        label: sanitizeInline(c.name),
        value: c.id,
        hint: c.id === curId ? 'current' : `${sanitizeInline(c.backend)} · ${sanitizeInline(c.status?.state ?? '?')}`,
      })),
    ];
    picker(m, `Assign computer to ${sanitizeInline(bot.name)}`, items, (val) => {
      const computerId = val || null;
      run(ctx, ctx.api.assignComputer(bot.id, computerId), (m) => {
        toast(m, computerId ? `Assigned computer to ${sanitizeInline(bot.name)}.` : `Unassigned computer from ${sanitizeInline(bot.name)}.`, 'ok');
        onDone?.();
      }, (m, e) => toast(m, errText(e), 'error'));
    });
  };

  if (prefetched && prefetchedAssigns) {
    showPicker(m, prefetched, prefetchedAssigns);
    return;
  }
  run(ctx, Promise.all([ctx.api.computers(), ctx.api.agentsComputers()]), (m, [res, assigns]) => {
    showPicker(m, res.computers ?? [], assigns ?? {});
  }, (m, e) => (is404(e) ? oldServer(m, 'computers') : toast(m, errText(e), 'error')));
}
