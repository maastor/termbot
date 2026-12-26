/** Opt-in anonymous telemetry & privacy settings overlay (/api/telemetry*, docs/PRIVACY.md). */
import { ApiError } from '../api/client.js';
import type { AppEvent, TelemetryQueueSnapshot, TelemetryStatus } from '../api/types.js';
import { ago } from '../ui/format.js';
import { adminOverlay, openAdmin } from './admin.js';
import type { AdminRow, AdminState, Model } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { confirm, errText, mutate, run, toast, type Ctx } from './update.js';

export interface TelemetryAdminState extends AdminState {
  telemetry?: TelemetryStatus;
  unavailable?: boolean;
  serverUrl?: string;
}

const UNAVAILABLE_HEAD = ['Telemetry settings are not available on this Maestro server yet. Update Maestro to manage telemetry.'];
const UNAVAILABLE_EMPTY = 'Endpoint unavailable (GET /api/telemetry).';
const UNAVAILABLE_TOAST = 'Telemetry settings are not available on this Maestro server yet. Update Maestro.';

function fmtIso(ts: number | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return 'never';
  return new Date(ts).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, 'Z');
}

export function isTelemetryUnavailableError(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 404 || e.status === 405) return true;
  if (e.status === 503 && (e.code === 'telemetry_unavailable' || e.code === 'unavailable' || e.code === 'http_503')) return true;
  return false;
}

export function isTelemetryStatus(v: unknown): v is TelemetryStatus {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  if (typeof o.enabled !== 'boolean' || typeof o.doNotTrack !== 'boolean' || typeof o.effectiveEnabled !== 'boolean') return false;
  if (typeof o.endpointConfigured !== 'boolean' || typeof o.queuedCount !== 'number' || typeof o.maxQueueSize !== 'number') return false;
  if (typeof o.version !== 'string') return false;
  if (!o.os || typeof o.os !== 'object' || Array.isArray(o.os)) return false;
  const os = o.os as Record<string, unknown>;
  return typeof os.platform === 'string' && typeof os.arch === 'string';
}

export function telemetryView(s: TelemetryStatus, now: number): { head: string[]; rows: AdminRow[] } {
  const stateLabel = s.doNotTrack
    ? 'blocked by DO_NOT_TRACK'
    : s.enabled
      ? 'on (opt-in)'
      : 'off (default)';
  const endpointText = s.endpointConfigured && s.endpoint
    ? s.endpoint
    : 'not configured (local only)';
  const head = [
    `Status: ${stateLabel} · queue: ${s.queuedCount}/${s.maxQueueSize} · v${s.version} (${s.os.platform}/${s.os.arch})`,
    s.lastError ? `Endpoint: ${endpointText} · last error: ${s.lastError}` : `Endpoint: ${endpointText}`,
  ];
  const lastSent = s.lastSentAt ? ago(s.lastSentAt, now) : 'never';
  const rows: AdminRow[] = [
    {
      id: 'toggle',
      label: 'Share anonymous usage telemetry',
      checked: s.enabled,
      tone: s.doNotTrack ? 'warn' : s.enabled ? 'ok' : 'dim',
      detail: s.doNotTrack
        ? 'blocked by DO_NOT_TRACK in server env'
        : s.enabled
          ? 'on · space/t turns off and stops queueing/sending'
          : 'off by default · space/t opts in',
      data: s,
    },
    {
      id: 'inspect',
      label: `Inspect local queue (${s.queuedCount} / ${s.maxQueueSize})`,
      detail: 'enter/i shows exact queued JSON events',
      tone: s.queuedCount > 0 ? 'ok' : 'dim',
      data: s,
    },
    {
      id: 'clear',
      label: 'Clear local queue',
      detail: s.queuedCount > 0 ? `enter/x deletes ${s.queuedCount} queued event${s.queuedCount === 1 ? '' : 's'}` : 'queue is empty',
      tone: s.queuedCount > 0 ? 'warn' : 'dim',
      data: s,
    },
    {
      id: 'snapshot',
      label: 'Queue anonymous snapshot',
      detail: s.doNotTrack
        ? 'blocked by DO_NOT_TRACK'
        : !s.effectiveEnabled
          ? 'turn telemetry on first'
          : 'enter/s queues one feature_usage event',
      tone: s.effectiveEnabled ? undefined : 'dim',
      data: s,
    },
    {
      id: 'flush',
      label: 'Send queued events now',
      detail: s.doNotTrack
        ? 'blocked by DO_NOT_TRACK'
        : !s.enabled
          ? 'turn telemetry on first'
          : !s.endpointConfigured
            ? 'no MAESTRO_TELEMETRY_ENDPOINT configured'
            : s.queuedCount === 0
              ? `nothing queued · last sent: ${lastSent}`
              : `enter/f sends ${s.queuedCount} · last sent: ${lastSent}`,
      tone: s.effectiveEnabled && s.endpointConfigured && s.queuedCount > 0 ? 'ok' : 'dim',
      data: s,
    },
    {
      id: 'privacy',
      label: 'What is collected & never collected',
      detail: 'enter shows closed allowlist & PRIVACY.md summary',
      tone: 'dim',
      data: s,
    },
  ];
  return { head, rows };
}

export function formatTelemetryQueueDetail(status: TelemetryStatus, queue: TelemetryQueueSnapshot, now: number): string {
  const lines = [
    `Status:       ${status.doNotTrack ? 'blocked by DO_NOT_TRACK' : status.enabled ? 'on (opt-in)' : 'off (default)'}`,
    `Endpoint:     ${status.endpointConfigured && status.endpoint ? status.endpoint : 'not configured (local only)'}`,
    `Queued:       ${queue.count} / ${queue.maxQueueSize}`,
    `Last sent:    ${fmtIso(status.lastSentAt)}${status.lastSentAt ? ` (${ago(status.lastSentAt, now)})` : ''}`,
    `Metadata:     v${status.version} · ${status.os.platform}/${status.os.arch} · schemaVersion ${status.schemaVersion}`,
  ];
  if (status.lastError) lines.push(`Last error:   ${status.lastError}`);
  lines.push('');
  if (!Array.isArray(queue.events) || queue.events.length === 0) {
    lines.push('Local telemetry queue is empty.');
    return lines.join('\n');
  }
  lines.push('Queued events (exact JSON):', '', JSON.stringify(queue.events, null, 2));
  return lines.join('\n');
}

export function formatTelemetryPrivacyDetail(status: TelemetryStatus, now: number): string {
  return [
    'Maestro collects NO telemetry by default. Opt-in only.',
    '',
    `Current state: ${status.doNotTrack ? 'blocked by DO_NOT_TRACK' : status.enabled ? 'on (opt-in)' : 'off (default)'}`,
    `Endpoint:      ${status.endpointConfigured && status.endpoint ? status.endpoint : 'not configured (events stay local only)'}`,
    `Last sent:     ${fmtIso(status.lastSentAt)}${status.lastSentAt ? ` (${ago(status.lastSentAt, now)})` : ''}`,
    `Preview:       v${status.version} · ${status.os.platform}/${status.os.arch} · schemaVersion ${status.schemaVersion}`,
    '',
    'Allowed fields (closed allowlist):',
    '  - schemaVersion (1), bucketHour (UTC hour), version (semver), os ({ platform, arch })',
    '  - feature_usage: aggregate non-negative counts (agents, chats, routines, skills,',
    '    mcp_servers, channels, computers, rooms, goals, tables, turns, tool_calls)',
    '  - crash: classified crashClass name only (never err.message or err.stack)',
    '',
    'Never collected:',
    '  - Prompts, chat messages, tool inputs/outputs',
    '  - Source code, file contents, or repository names',
    '  - API keys, tokens, passwords, cookies, or vault secrets',
    '  - User, device, install, machine, agent, chat, thread, or session IDs',
    '  - Error messages, stack traces, file paths, hostnames, usernames, or IP addresses',
    '',
    'DO_NOT_TRACK always overrides the Settings toggle.',
    'See docs/PRIVACY.md in Maestro for full details.',
  ].join('\n');
}

function setUnavailable(state: TelemetryAdminState) {
  state.loading = false;
  state.unavailable = true;
  state.telemetry = undefined;
  state.rows = [];
  state.idx = 0;
  state.error = undefined;
  state.head = UNAVAILABLE_HEAD;
  state.empty = UNAVAILABLE_EMPTY;
}

function syncSettingsFlag(m: Model, enabled: boolean) {
  if (m.panels.settings) m.panels.settings.telemetryEnabled = enabled;
}

function applyStatus(m: Model, state: TelemetryAdminState, next: TelemetryStatus) {
  const keepId = state.rows[state.idx]?.id;
  const formatted = telemetryView(next, m.now);
  state.telemetry = next;
  state.unavailable = false;
  state.loading = false;
  state.error = undefined;
  state.head = formatted.head;
  state.rows = formatted.rows;
  const at = keepId ? formatted.rows.findIndex((r) => r.id === keepId) : -1;
  state.idx = at >= 0 ? at : Math.min(state.idx, Math.max(0, formatted.rows.length - 1));
  syncSettingsFlag(m, next.enabled);
}

export function onTelemetryEvent(m: Model, e: AppEvent, ctx: Ctx) {
  if (e.type !== 'telemetry_changed') return;
  const state = adminOverlay(m, 'telemetry') as TelemetryAdminState | null;
  if (isTelemetryStatus(e.status)) {
    syncSettingsFlag(m, e.status.enabled);
    if (state && state.serverUrl === m.conn.url) applyStatus(m, state, e.status);
    return;
  }
  if (state && state.serverUrl === m.conn.url) state.reload?.(m, ctx, state);
}

export function openTelemetry(m: Model, ctx: Ctx) {
  const server = m.conn.url;
  const active = (state: TelemetryAdminState) => adminOverlay(m, 'telemetry') === state && m.conn.url === server;
  const canMutate = (m: Model, state: TelemetryAdminState): TelemetryStatus | null => {
    if (state.unavailable) { toast(m, UNAVAILABLE_TOAST, 'info'); return null; }
    if (m.mutations.has('telemetry')) { toast(m, 'Updating. Wait for confirmation.'); return null; }
    if (m.conn.url !== server) { toast(m, 'Server changed. Reopen telemetry settings.'); return null; }
    if (m.conn.state !== 'online') { toast(m, 'Not connected to Maestro.'); return null; }
    if (!state.telemetry) { toast(m, 'Wait for telemetry status to load.', 'info'); return null; }
    return state.telemetry;
  };

  const doToggle = (m: Model, ctx: Ctx, state: TelemetryAdminState) => {
    const s = canMutate(m, state);
    if (!s) return;
    if (s.doNotTrack) {
      toast(m, 'Blocked by DO_NOT_TRACK on the Maestro server.', 'info');
      return;
    }
    const target = !s.enabled;
    const owned = whileCurrent(ctx, () => active(state));
    mutate(
      m,
      owned,
      'telemetry',
      () => ctx.api.putTelemetrySettings(target),
      (m, next) => {
        if (!isTelemetryStatus(next)) {
          toast(m, 'Unexpected response from telemetry settings endpoint.', 'error');
          return;
        }
        applyStatus(m, state, next);
        toast(m, next.enabled ? 'Anonymous telemetry enabled.' : 'Telemetry turned off.', 'ok');
      },
      (m, e) => {
        if (isTelemetryUnavailableError(e)) {
          setUnavailable(state);
          toast(m, UNAVAILABLE_TOAST, 'info');
          return;
        }
        toast(m, errText(e), 'error');
      },
    );
  };

  const doInspect = (m: Model, ctx: Ctx, state: TelemetryAdminState) => {
    const s = canMutate(m, state);
    if (!s) return;
    const owned = whileCurrent(ctx, () => active(state));
    run(
      owned,
      ctx.api.telemetryQueue(),
      (m, queue) => {
        if (!active(state)) return;
        if (queue === null || !Array.isArray(queue.events)) {
          setUnavailable(state);
          toast(m, UNAVAILABLE_TOAST, 'info');
          return;
        }
        m.overlays.push({
          kind: 'detail',
          title: 'Telemetry local queue',
          text: formatTelemetryQueueDetail(state.telemetry ?? s, queue, m.now),
          scroll: 0,
        });
      },
      (m, e) => {
        if (isTelemetryUnavailableError(e)) {
          setUnavailable(state);
          toast(m, UNAVAILABLE_TOAST, 'info');
          return;
        }
        toast(m, errText(e), 'error');
      },
    );
  };

  const doClear = (m: Model, ctx: Ctx, state: TelemetryAdminState) => {
    const s = canMutate(m, state);
    if (!s) return;
    if (s.queuedCount === 0) {
      toast(m, 'Telemetry queue is already empty.', 'info');
      return;
    }
    confirm(
      m,
      'Clear local telemetry queue?',
      `Delete ${s.queuedCount} queued event${s.queuedCount === 1 ? '' : 's'} from this Maestro server.`,
      () => {
        const cur = canMutate(m, state);
        if (!cur) return;
        const owned = whileCurrent(ctx, () => active(state));
        mutate(
          m,
          owned,
          'telemetry',
          () => ctx.api.clearTelemetryQueue(),
          (m, res) => {
            if (isTelemetryStatus(res?.status)) applyStatus(m, state, res.status);
            toast(m, `Cleared ${res.cleared} queued event${res.cleared === 1 ? '' : 's'}.`, 'ok');
          },
          (m, e) => {
            if (isTelemetryUnavailableError(e)) {
              setUnavailable(state);
              toast(m, UNAVAILABLE_TOAST, 'info');
              return;
            }
            toast(m, errText(e), 'error');
          },
        );
      },
      true,
    );
  };

  const doSnapshot = (m: Model, ctx: Ctx, state: TelemetryAdminState) => {
    const s = canMutate(m, state);
    if (!s) return;
    if (s.doNotTrack) {
      toast(m, 'Blocked by DO_NOT_TRACK on the Maestro server.', 'info');
      return;
    }
    if (!s.effectiveEnabled) {
      toast(m, 'Telemetry is off. Turn it on first.', 'info');
      return;
    }
    const owned = whileCurrent(ctx, () => active(state));
    mutate(
      m,
      owned,
      'telemetry',
      () => ctx.api.recordTelemetrySnapshot(),
      (m, res) => {
        if (isTelemetryStatus(res?.status)) applyStatus(m, state, res.status);
        if (res.queued) toast(m, 'Queued anonymous usage snapshot.', 'ok');
        else toast(m, res.reason === 'do_not_track' ? 'Blocked by DO_NOT_TRACK.' : 'Telemetry is off.', 'info');
      },
      (m, e) => {
        if (isTelemetryUnavailableError(e)) {
          setUnavailable(state);
          toast(m, UNAVAILABLE_TOAST, 'info');
          return;
        }
        toast(m, errText(e), 'error');
      },
    );
  };

  const doFlush = (m: Model, ctx: Ctx, state: TelemetryAdminState) => {
    const s = canMutate(m, state);
    if (!s) return;
    if (s.doNotTrack) {
      toast(m, 'Blocked by DO_NOT_TRACK on the Maestro server.', 'info');
      return;
    }
    if (!s.effectiveEnabled) {
      toast(m, 'Telemetry is off. Turn it on first.', 'info');
      return;
    }
    if (!s.endpointConfigured) {
      toast(m, 'No MAESTRO_TELEMETRY_ENDPOINT configured; events stay local.', 'info');
      return;
    }
    if (s.queuedCount === 0) {
      toast(m, 'Telemetry queue is empty.', 'info');
      return;
    }
    const owned = whileCurrent(ctx, () => active(state));
    mutate(
      m,
      owned,
      'telemetry',
      () => ctx.api.flushTelemetry(),
      (m, res) => {
        if (isTelemetryStatus(res?.status)) applyStatus(m, state, res.status);
        if (res.ok && res.sent > 0) toast(m, `Sent ${res.sent} anonymous event${res.sent === 1 ? '' : 's'}.`, 'ok');
        else if (res.ok && res.skippedReason) toast(m, `Not sent (${res.skippedReason}).`, 'info');
        else if (!res.ok) toast(m, `Send failed: ${res.error ?? 'unknown error'}`, 'error');
      },
      (m, e) => {
        if (isTelemetryUnavailableError(e)) {
          setUnavailable(state);
          toast(m, UNAVAILABLE_TOAST, 'info');
          return;
        }
        toast(m, errText(e), 'error');
      },
    );
  };

  const doPrivacy = (m: Model, state: TelemetryAdminState) => {
    if (state.unavailable || !state.telemetry) return;
    m.overlays.push({
      kind: 'detail',
      title: 'Telemetry & privacy',
      text: formatTelemetryPrivacyDetail(state.telemetry, m.now),
      scroll: 0,
    });
  };

  const state = openAdmin(m, ctx, {
    screen: 'telemetry',
    title: 'Telemetry & privacy',
    empty: 'Loading telemetry settings…',
    on: ['resync'],
    keys: [
      {
        keys: ['enter', 'space'],
        label: 'enter act',
        needsRow: true,
        run(m, ctx, row, admin) {
          const st = admin as TelemetryAdminState;
          if (!row) return;
          switch (row.id) {
            case 'toggle': doToggle(m, ctx, st); return;
            case 'inspect': doInspect(m, ctx, st); return;
            case 'clear': doClear(m, ctx, st); return;
            case 'snapshot': doSnapshot(m, ctx, st); return;
            case 'flush': doFlush(m, ctx, st); return;
            case 'privacy': doPrivacy(m, st); return;
          }
        },
      },
      { keys: ['t'], label: 't toggle', run: (m, ctx, _r, admin) => doToggle(m, ctx, admin as TelemetryAdminState) },
      { keys: ['i'], label: 'i inspect', run: (m, ctx, _r, admin) => doInspect(m, ctx, admin as TelemetryAdminState) },
      { keys: ['c', 'x', 'delete'], label: 'c clear', run: (m, ctx, _r, admin) => doClear(m, ctx, admin as TelemetryAdminState) },
      { keys: ['s'], label: 's snapshot', run: (m, ctx, _r, admin) => doSnapshot(m, ctx, admin as TelemetryAdminState) },
      { keys: ['f'], label: 'f send', run: (m, ctx, _r, admin) => doFlush(m, ctx, admin as TelemetryAdminState) },
    ],
    reload(m, ctx, admin) {
      const st = admin as TelemetryAdminState;
      st.serverUrl = server;
      const current = claim(st, 'rows');
      const owned = whileCurrent(ctx, () => current() && active(st));
      st.loading = true;
      st.error = undefined;
      run(
        owned,
        ctx.api.telemetry(),
        (m, status) => {
          if (!current()) return;
          if (!status || !isTelemetryStatus(status)) {
            setUnavailable(st);
            return;
          }
          applyStatus(m, st, status);
        },
        (_m, e) => {
          if (!current()) return;
          if (isTelemetryUnavailableError(e)) {
            setUnavailable(st);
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
  }) as TelemetryAdminState;
  state.serverUrl = server;
}
