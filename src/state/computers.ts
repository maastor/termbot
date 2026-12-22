/**
 * Computers management (text-only in Phase 2; screenshot rendering deferred to Phase 6).
 * Secret fields (sshKey, cuaApiKey) use mask: true and are never echoed (sshKey preserves PEM newlines).
 */
import type { ComputerBackendKind, ComputerView, ComputersResponse } from '../api/types.js';
import { ApiError } from '../api/client.js';
import { sanitize, sanitizeInline } from '../term/width.js';
import { adminOverlay, openAdmin } from './admin.js';
import { oldServer, picker, yes } from './manage.js';
import type { AdminRow, AdminState, Model } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { agentById, confirm, errText, field, form, mutate, run, toast, type Ctx } from './update.js';

const formError = (m: Model, text: string) => { const top = m.overlays[m.overlays.length - 1]; if (top?.kind === 'form') top.error = text; };
const is404 = (e: unknown) => e instanceof ApiError && e.status === 404;
const stripCrLf = (s: string) => s.replace(/[\r\n]/g, '');
const HOST = 'This machine (Maestro host)';
const SCOPE = 'Maestro shell, files, run_code and supported browsers only. Coding CLIs stay on the host and need the MCP bridge.';
const container = (c: ComputerView) => c.backend === 'docker' || c.backend === 'apple-container';
const managed = (c: ComputerView) => c.managesLifecycle ?? (container(c) || (c.backend === 'cua' && !!c.config.lumeVm));
function backendName(c: ComputerView) {
  switch (c.backend) {
    case 'cua': return c.config.lumeVm ? `Cua · Lume VM ${sanitizeInline(String(c.config.lumeVm))}` : 'Cua server';
    case 'docker': return c.config.cli === 'podman' ? 'Podman container' : 'Docker container';
    case 'apple-container': return 'Apple container';
    case 'ssh': return 'SSH';
    default: { const unknown: never = c.backend; return sanitizeInline(String(unknown)); }
  }
}

async function readTargets(ctx: Ctx) {
  const res = await ctx.api.computers();
  if (!Array.isArray(res?.computers) || typeof res.enabled !== 'boolean') throw new Error('Computer list unavailable. Refresh and retry.');
  const assigns = res.assignments ?? await ctx.api.agentsComputers();
  if (!assigns || typeof assigns !== 'object' || Array.isArray(assigns) || Object.values(assigns).some((id) => typeof id !== 'string' || !id)) {
    throw new Error('Computer assignments unavailable. Refresh and retry.');
  }
  if (res.computers.some((c) => c.agents?.some((agent) => assigns[agent] !== c.id))) throw new Error('Assignments changed. Refresh and retry.');
  return { ...res, assigns };
}

function targetName(res: ComputersResponse, id: string | null) {
  if (!id) return HOST;
  const c = res.computers.find((c) => c.id === id);
  if (!c) return `Missing computer ${sanitizeInline(id)} · blocked`;
  if (!res.enabled && !res.assignments) return `${HOST} · old server, saved: ${sanitizeInline(c.name)}`;
  const status = !res.enabled ? 'disabled · blocked' : c.busy ? 'busy' : sanitizeInline(c.status.state);
  return `${sanitizeInline(c.name)} · ${backendName(c)} · ${status}`;
}

function blocked(c: ComputerView, botId: string, res: Awaited<ReturnType<typeof readTargets>>) {
  if (!res.enabled) return 'Computers disabled';
  if (!c.shared && Object.entries(res.assigns).some(([bot, id]) => bot !== botId && id === c.id)) return 'Used by another bot';
  if (c.status.state === 'running' || (c.status.state === 'missing' && container(c)) || (c.status.state === 'stopped' && managed(c))) return;
  return sanitizeInline(c.status.detail ?? c.status.state);
}

const stateTone = (s: string | undefined): AdminRow['tone'] =>
  s === 'running' ? 'ok' : s === 'error' ? 'err' : s === 'stopped' ? 'dim' : 'warn';

function computerDetailText(m: Model, c: ComputerView, assigned: string[]): string {
  const botNames = assigned.map((id) => sanitizeInline(agentById(m, id)?.name ?? id));
  const lines = [
    `Name: ${sanitizeInline(c.name)}`,
    `Backend: ${backendName(c)}${c.backend === 'cua' ? ' · browser unsupported' : ''}`,
    `Status: ${sanitizeInline(c.status?.state ?? 'unknown')}${c.status?.detail ? ` — ${sanitize(c.status.detail)}` : ''}`,
    managed(c) ? `Auto-start: ${c.autoStart ? 'yes' : 'no'} · Idle stop: ${c.idleStopMinutes ? `${c.idleStopMinutes}m` : 'never'}` : 'Start and stop outside Maestro.',
    `Shared: ${c.shared ? 'yes' : 'no'} · Relaxed approvals: ${c.relaxEffective ? 'yes' : 'no'}`,
    `Assigned bots: ${botNames.length ? botNames.join(', ') : '(none)'}`,
    SCOPE,
  ];
  const cfgEntries = Object.entries(c.config ?? {}).filter(([k]) => !/key|secret|token|pass/i.test(k));
  if (cfgEntries.length) {
    lines.push('', 'Config:');
    for (const [k, v] of cfgEntries) lines.push(`  ${sanitizeInline(k)}: ${sanitizeInline(String(v ?? ''))}`);
  }
  return lines.join('\n');
}

export function openComputers(m: Model, ctx: Ctx) {
  const botId = m.openId;
  let selected: string | undefined;
  const reload = (m: Model, ctx: Ctx, a: AdminState) => {
    if (adminOverlay(m, 'computers') !== a) return;
    const latest = claim(a, 'computers');
    if (!a.loading) selected = a.rows[a.idx]?.id;
    Object.assign(a, { rows: [], head: undefined, loading: true, error: undefined });
    run(whileCurrent(ctx, () => latest() && adminOverlay(m, 'computers') === a), readTargets(ctx), (m, res) => {
      const byComp = new Map<string, string[]>();
      for (const [agentId, compId] of Object.entries(res.assigns)) {
        const list = byComp.get(compId) ?? [];
        list.push(agentId);
        byComp.set(compId, list);
      }
      const bk = Object.entries(res.backends ?? {})
        .map(([k, v]) => `${sanitizeInline(k)} ${v.available ? 'ok' : 'off'}`)
        .join(' · ');
      const head = [`Computers: ${res.enabled ? 'ON' : 'OFF'}${bk ? ` · ${bk}` : ''}`];
      const bot = agentById(m, botId);
      if (bot) head.push(`${sanitizeInline(bot.name)}: ${targetName(res, res.assigns[bot.id] ?? null)}`);
      if (!res.assignments) head.push('Old server: disabling Computers can move bots to the host. Update Maestro.');
      else if (!res.enabled) head.push('Off blocks assigned bots. Choose This machine to move one to the host.');
      else if (!res.computers.length) head.push('No computers configured. Press n to add one.');
      head.push('Shell, files, run_code + supported browsers. Coding CLIs stay on host.');
      const rows: AdminRow[] = [
        {
          id: ':enabled',
          label: `Computers feature: ${res.enabled ? 'enabled' : 'disabled'}`,
          checked: res.enabled,
          detail: 'enter toggles globally',
          data: { enabled: res.enabled, guarded: !!res.assignments, assigned: Object.keys(res.assigns).length },
        },
        ...res.computers.map((c): AdminRow => {
          const bots = byComp.get(c.id) ?? [];
          const st = c.status?.state ?? 'unknown';
          return {
            id: `comp:${c.id}`,
            label: sanitizeInline(c.name),
            tone: stateTone(st),
            detail: `${backendName(c)} · ${c.busy ? 'busy' : sanitizeInline(st)} · ${bots.length} bot${bots.length === 1 ? '' : 's'}${c.shared ? ' · shared' : ''}${c.status?.detail ? ` (${sanitizeInline(c.status.detail)})` : ''}`,
            data: { comp: c, bots },
          };
        }),
      ];
      const index = rows.findIndex((row) => row.id === selected);
      Object.assign(a, { rows, head, idx: index < 0 ? 0 : index, loading: false, error: undefined });
    }, (m, e) => {
      Object.assign(a, { rows: [], head: ['Computer target unknown'], loading: false, error: is404(e) ? 'Update Maestro to use computers.' : sanitizeInline(errText(e)) });
    });
  };

  openAdmin(m, ctx, {
    screen: 'computers',
    title: 'Computers (text-only)',
    on: ['computers_changed', 'computer', 'resync'],
    empty: 'No computers configured. n adds one.',
    keys: [
      {
        keys: ['enter'], label: 'enter', needsRow: true,
        run: (m, ctx, row, a) => {
          if (row!.id === ':enabled') {
            const next = !row!.data.enabled;
            if (!next && !row!.data.guarded && row!.data.assigned) return toast(m, 'Move assigned bots before disabling Computers on this older server.', 'error');
            mutate(m, ctx, 'computers:enabled', () => ctx.api.putComputersSettings(next), (m, saved) => {
              if (saved.enabled === next) toast(m, `Computers ${next ? 'enabled' : 'disabled'}.`, 'ok');
              else toast(m, 'Computer setting not confirmed. Refresh and retry.', 'error');
              reload(m, ctx, a);
            }, (m, e) => toast(m, errText(e), 'error'));
            return;
          }
          const { comp, bots } = row!.data as { comp: ComputerView; bots: string[] };
          m.overlays.push({ kind: 'detail', title: `Computer · ${sanitizeInline(comp.name)}`, text: computerDetailText(m, comp, bots), scroll: 0 });
        },
      },
      {
        keys: ['n'], label: 'n/e edit', needsRow: true,
        run: (m, ctx, _row, a) => {
          if (!a.rows[0]?.data.enabled) return toast(m, 'Enable computers first.', 'info');
          pickBackendAndForm(m, ctx, a);
        },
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
          const name = sanitizeInline(c.name);
          picker(m, `Action · ${name}`, [
            ...(managed(c) ? [
              { label: 'Start', value: 'start', hint: container(c) ? 'create or start container' : 'start existing Lume VM' },
              { label: 'Stop', value: 'stop', hint: 'stop machine' },
            ] : []),
            ...(container(c) ? [{ label: 'Reset', value: 'reset', hint: 'wipe container and volume' }] : []),
            { label: 'Refresh status', value: 'refresh', hint: 'probe current state' },
          ], (actName) => {
            const perform = () => {
              if (!a.rows.includes(row!) || a.loading || a.error) return toast(m, 'Computer changed. Reopen the action.');
              toast(m, `Running ${actName} on ${name}…`, 'info');
              mutate(m, ctx, `computer:${c.id}`, () => ctx.api.computerAction(c.id, actName as 'start' | 'stop' | 'reset' | 'refresh'), (m, r) => {
                toast(m, `${name}: ${sanitizeInline(r.status.state)}${r.status.detail ? ` (${sanitizeInline(r.status.detail)})` : ''}`, ['error', 'unavailable'].includes(r.status.state) ? 'error' : 'ok');
                reload(m, ctx, a);
              }, (m, e) => toast(m, `${actName} failed: ${errText(e)}`, 'error'));
            };
            if (actName !== 'reset') return perform();
            if (c.busy) return toast(m, 'Wait for commands to finish before resetting.', 'error');
            confirm(m, `Reset ${name}?`, 'Deletes the container and its volume, including files for every bot using it. Next start creates a fresh container.', perform, true);
          });
        },
      },
      {
        keys: ['t'], label: 't test', needsRow: true,
        run: (m, ctx, row, a) => {
          if (!row!.id.startsWith('comp:')) return;
          const c = row!.data.comp as ComputerView;
          toast(m, `Testing ${sanitizeInline(c.name)}…`, 'info');
          mutate(m, ctx, `computer:${c.id}`, () => ctx.api.testComputer(c.id), (m, r) => {
            const ok = r.ok === true && !r.error;
            const detail = sanitize(String(r.steps?.find((step) => !step.ok)?.detail ?? r.detail ?? r.error ?? (ok ? 'Connection OK' : 'Test failed')));
            toast(m, `${sanitizeInline(c.name)}: ${sanitizeInline(detail)}`, ok ? 'ok' : 'error');
            const top = m.overlays.at(-1);
            if (r.steps?.length && top?.kind === 'admin' && top.a === a) m.overlays.push({
              kind: 'detail', title: `Test · ${sanitizeInline(c.name)}`, scroll: 0,
              text: r.steps.map((step) => `${step.ok ? 'OK' : 'Failed'} · ${sanitizeInline(step.name)}: ${sanitize(step.detail)}`).join('\n'),
            });
            reload(m, ctx, a);
          }, (m, e) => toast(m, `Test failed: ${errText(e)}`, 'error'));
        },
      },
      {
        keys: ['a'], label: 'a bot',
        run: (m, ctx, _row, a) => {
          if (a.loading || a.error) return toast(m, a.error ?? 'Wait for current computer settings.', 'error');
          if (m.openId !== botId) return toast(m, 'Open bot changed. Reopen Computers.', 'error');
          assignComputerToOpenBot(m, ctx, () => reload(m, ctx, a));
        },
      },
      {
        keys: ['d', 'delete'], label: 'd del', needsRow: true,
        run: (m, ctx, row, a) => {
          if (!row!.id.startsWith('comp:')) return;
          const c = row!.data.comp as ComputerView;
          const safeName = sanitizeInline(c.name);
          if (row!.data.bots.length) return toast(m, 'Move assigned bots before deleting this computer.', 'error');
          confirm(m, `Delete computer ${safeName}?`, container(c) ? 'Deletes the container and volume, including all files.' : 'Forgets the connection. The machine and files stay intact.', () => {
            if (!a.rows.includes(row!) || a.loading || a.error) return toast(m, 'Computer changed. Review it before deleting.');
            mutate(m, ctx, `computer:${c.id}`, () => ctx.api.deleteComputer(c.id), (m) => {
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
  const snapshot = a.rows;
  picker(m, 'New computer backend', [
    { label: 'Docker / Podman', value: 'docker', hint: 'managed Linux container' },
    { label: 'SSH', value: 'ssh', hint: 'remote Linux/macOS host over SSH' },
    { label: 'Cua', value: 'cua', hint: 'existing server or Lume VM' },
    { label: 'Apple Container', value: 'apple-container', hint: 'macOS 26+, Apple silicon' },
  ], (b) => {
    if (snapshot !== a.rows || a.loading || a.error) return toast(m, 'Computer settings changed. Choose again.');
    computerForm(m, ctx, b as ComputerBackendKind, a);
  });
}

function computerForm(m: Model, ctx: Ctx, backend: ComputerBackendKind, a: AdminState, cur?: ComputerView) {
  const snapshot = a.rows;
  const cfg = cur?.config ?? {};
  const oci = backend === 'docker' || backend === 'apple-container';
  const fields = [
    field('name', 'Name', cur?.name ?? '', { placeholder: 'dev-box' }),
  ];
  if (oci) {
    fields.push(field('image', 'Image', String(cfg.image ?? ''), { placeholder: 'node:22-bookworm', hint: 'blank uses server default' }));
    if (backend === 'docker') fields.push(
      field('cli', 'Container CLI', String(cfg.cli ?? 'docker'), { hint: 'docker or podman' }),
      field('host', 'Runtime host / socket', String(cfg.host ?? ''), { hint: 'blank uses default' }),
      field('pidsLimit', 'Max processes', String(cfg.pidsLimit ?? 512)),
    );
    fields.push(
      field('cpus', 'CPUs', String(cfg.cpus ?? 2)),
      field('memoryMb', 'Memory (MB)', String(cfg.memoryMb ?? 2048)),
      field('user', 'Run as (uid:gid)', String(cfg.user ?? '1000:1000')),
      field('network', 'Network? (y/n)', cfg.network && cfg.network !== 'none' ? 'y' : 'n', { hint: 'yes allows internet and LAN access' }),
    );
  } else if (backend === 'ssh') {
    fields.push(
      field('host', 'Host', String(cfg.host ?? ''), { placeholder: '192.168.1.10' }),
      field('user', 'User', String(cfg.user ?? ''), { placeholder: 'ubuntu' }),
      field('port', 'Port', String(cfg.port ?? 22)),
      field('sshKey', 'SSH private key', '', { mask: true, multiline: true, hint: cur ? 'blank keeps saved key' : 'needed to connect · masked' }),
    );
  } else if (backend === 'cua') {
    fields.push(
      field('url', 'Computer-server URL', String(cfg.url ?? ''), { placeholder: 'http://127.0.0.1:8000', hint: 'ignored with Lume' }),
      field('lumeVm', 'Existing Lume VM', String(cfg.lumeVm ?? ''), { hint: 'optional · starts/stops, never creates' }),
      field('serverPort', 'Lume server port', String(cfg.serverPort ?? 8000)),
      field('containerName', 'Container name (cloud)', String(cfg.containerName ?? '')),
      field('cuaApiKey', 'API key (cloud)', '', { mask: true, hint: cur ? 'blank keeps saved key' : 'masked' }),
    );
  }
  fields.push(field('workdir', 'Working folder', String(cfg.workdir ?? ''), { hint: 'blank uses server default' }));
  if (backend !== 'ssh') fields.push(
    field('autoStart', 'Auto-start? (y/n)', cur ? (cur.autoStart ? 'y' : 'n') : 'y', { hint: 'containers / Lume only' }),
    field('idleStopMinutes', 'Idle stop (minutes, 0=off)', String(cur?.idleStopMinutes ?? 30)),
  );
  fields.push(field('shared', 'Allow multiple bots? (y/n)', cur?.shared ? 'y' : 'n', { hint: 'shared files are visible to other bots' }));

  form(m, cur ? `Edit ${sanitizeInline(cur.name)}` : `New ${backend} computer`, fields, (v) => {
    const editor = m.overlays.at(-1);
    if (editor?.kind !== 'form' || editor.fields !== fields || editor.saving) return;
    if (m.conn.state !== 'online') return formError(m, 'Reconnect before saving.');
    if (a.loading || a.error || a.rows !== snapshot || adminOverlay(m, 'computers') !== a) return formError(m, 'Computer changed. Reopen this editor.');
    const name = v.name.trim();
    if (!name) return formError(m, 'A name is needed.');
    const idleStopMinutes = Number(v.idleStopMinutes?.trim() ?? cur?.idleStopMinutes ?? 30);
    if (!Number.isInteger(idleStopMinutes) || idleStopMinutes < 0 || idleStopMinutes > 10080) {
      return formError(m, 'Idle stop must be an integer 0..10080.');
    }
    const config: Record<string, unknown> = { workdir: v.workdir.trim() };
    const secrets: Record<string, string> = {};
    if (oci) {
      config.image = v.image.trim();
      config.cpus = v.cpus.trim();
      config.memoryMb = v.memoryMb.trim();
      config.user = v.user.trim();
      config.network = yes(v.network) ? backend === 'docker' ? 'bridge' : 'default' : 'none';
      if (backend === 'docker') {
        config.cli = v.cli.trim();
        config.host = v.host.trim();
        config.pidsLimit = v.pidsLimit.trim();
      }
    } else if (backend === 'ssh') {
      if (!v.host?.trim()) return formError(m, 'SSH host is needed.');
      if (!v.user?.trim()) return formError(m, 'SSH user is needed.');
      const port = Number(v.port?.trim() || '22');
      if (!Number.isInteger(port) || port < 1 || port > 65535) return formError(m, 'Port must be 1..65535.');
      config.host = v.host.trim();
      config.user = v.user.trim();
      config.port = port;
      const keyVal = (v.sshKey ?? '').replace(/\r\n?/g, '\n').trim();
      if (keyVal) secrets.sshKey = keyVal;
    } else if (backend === 'cua') {
      config.url = v.url.trim();
      config.lumeVm = v.lumeVm.trim();
      if (!config.url && !config.lumeVm) return formError(m, 'Set a computer-server URL or existing Lume VM.');
      const port = Number(v.serverPort.trim() || '8000');
      if (!Number.isInteger(port) || port < 1 || port > 65535) return formError(m, 'Lume port must be 1..65535.');
      config.serverPort = port;
      config.containerName = v.containerName.trim();
      const apiVal = stripCrLf(v.cuaApiKey ?? '').trim();
      if (apiVal) secrets.cuaApiKey = apiVal;
    }

    const body: Record<string, unknown> = {
      name,
      ...(cur ? (a.rows[0]?.data.guarded ? { expectedUpdatedAt: cur.updatedAt } : {}) : { backend }),
      config,
      ...(oci || config.lumeVm ? { autoStart: yes(v.autoStart, true), idleStopMinutes } : {}),
      shared: yes(v.shared, false),
      ...(Object.keys(secrets).length ? { secrets } : {}),
    };

    const key = cur ? `computer:${cur.id}` : 'computers:create';
    if (m.mutations.has(key)) return formError(m, 'Wait for the pending computer change.');
    editor.saving = true;
    mutate(m, ctx, key, () => cur ? ctx.api.patchComputer(cur.id, body) : ctx.api.createComputer(body), (m) => {
      if (m.overlays.at(-1) !== editor) return;
      m.overlays.pop();
      toast(m, cur ? `Saved ${sanitizeInline(name)}.` : `Added computer ${sanitizeInline(name)}.`, 'ok');
      a.reload?.(m, ctx, a);
    }, (m, e) => { editor.saving = false; editor.error = sanitizeInline(errText(e)); });
  }, cur ? 'save' : 'add');
}

async function saveTarget(ctx: Ctx, valid: () => boolean, botId: string, current: string | null, target: ComputerView | null) {
  const computerId = target?.id ?? null;
  const before = await readTargets(ctx);
  const next = before.computers.find((c) => c.id === computerId);
  if (!valid() || (before.assigns[botId] ?? null) !== current ||
      (target && (!next || next.updatedAt !== target.updatedAt || blocked(next, botId, before)))) {
    throw new Error('Bot or target changed. Refresh and choose again.');
  }
  const saved = before.assignments
    ? await ctx.api.assignComputer(botId, computerId, current, target?.updatedAt)
    : await ctx.api.assignComputer(botId, computerId);
  const after = await readTargets(ctx);
  const actual = after.computers.find((c) => c.id === computerId);
  if (saved?.agentId !== botId || saved.computerId !== computerId || (after.assigns[botId] ?? null) !== computerId ||
      (target && (!after.enabled || !actual || actual.updatedAt !== target.updatedAt || (actual.agents && !actual.agents.includes(botId))))) {
    throw new Error('Could not verify the saved target. Refresh before running this bot.');
  }
  return targetName(after, computerId);
}

export function assignComputerToOpenBot(m: Model, ctx: Ctx, onDone?: () => void) {
  const bot = agentById(m, m.openId);
  if (!bot) { toast(m, 'Open a bot first.', 'info'); return; }
  if (m.conn.state !== 'online') return toast(m, 'Reconnect to verify this bot’s computer.', 'error');
  const botId = bot.id;
  const key = `computer-choice:${botId}`;
  if (m.agentsStale || m.mutations.has(key)) return toast(m, 'Wait for the current bot and computer settings.');
  const name = sanitizeInline(bot.name);
  const server = m.conn.url;
  const parent = m.overlays.at(-1);
  const latest = claim(m, 'computer-choice');
  const valid = () => latest() && !m.agentsStale && ctx.current?.() !== false && m.conn.state === 'online' && m.conn.url === server &&
    m.openId === botId && !!agentById(m, botId) && m.overlays.at(-1) === parent;

  run(ctx, readTargets(ctx), (m, res) => {
    if (!valid()) return;
    const current = res.assigns[botId] ?? null;
    const info = !res.enabled ? `Computers disabled. ${res.assignments ? 'Assigned bots are blocked.' : 'Old server uses the host.'}` :
      !res.computers.length ? 'No computers yet. Open Computers and press n.' :
        !res.assignments ? 'Old server: update Maestro to prevent fallback to host.' : SCOPE;
    const items = [{ label: HOST, value: '', hint: current ? 'unassign' : 'current' }, ...res.computers.map((c) => ({
      label: sanitizeInline(c.name),
      value: c.id,
      hint: `${backendName(c)} · ${c.busy ? 'busy' : sanitizeInline(c.status.state)}${c.shared ? ' · shared' : ''}`,
      disabled: blocked(c, botId, res),
    }))];
    m.overlays.push({
      kind: 'picker', title: `Assign computer to ${name}`, items,
      idx: Math.max(0, items.findIndex((x) => x.value === current)),
      note: `Current: ${targetName(res, current)}. ${info}`,
      pick: (value) => {
        const computerId = value || null;
        if (computerId === current) return;
        if (!valid()) return toast(m, 'Bot or connection changed. Reopen Computers.', 'error');
        const target = res.computers.find((c) => c.id === computerId) ?? null;
        if (computerId && !target) return toast(m, 'Unknown target. Reopen Computers.', 'error');
        const details = [target?.shared && 'Other bots can see files.', target?.backend === 'cua' && 'Browser unsupported.',
          target && managed(target) && !target.autoStart && 'Start manually.', target?.network && 'Network on.'].filter(Boolean).join(' ');
        confirm(m, `Change target for ${name}?`, `${name} (${sanitizeInline(botId)}) → ${targetName(res, computerId)}\n${SCOPE} Files are not copied. ${details}`, () => {
          if (!valid()) return toast(m, 'Bot or connection changed. Reopen Computers.', 'error');
          toast(m, `Verifying target for ${name}…`, 'info');
          mutate(m, ctx, key, () => saveTarget(ctx, valid, botId, current, target), (m, where) => {
            if (latest()) toast(m, `${name} → ${where}`, 'ok');
            onDone?.();
          }, (m, e) => {
            if (latest()) toast(m, `${name}: ${sanitizeInline(errText(e))}`, 'error');
            onDone?.();
          });
        }, true);
      },
    });
  }, (m, e) => {
    if (valid()) is404(e) ? oldServer(m, 'computers') : toast(m, `Target unknown: ${sanitizeInline(errText(e))}`, 'error');
  });
}
