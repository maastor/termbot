/** Remote Maestro server update status, manual checks, channel, and auto-check controls. */
import { ApiError } from '../api/client.js';
import type { AppEvent, ServerUpdateStatus } from '../api/types.js';
import { ago } from '../ui/format.js';
import { adminOverlay, loadRows, openAdmin } from './admin.js';
import type { AdminRow, AdminState, Model } from './model.js';
import { whileCurrent } from './ownership.js';
import { errText, mutate, run, toast, type Ctx } from './update.js';

type ServerUpdateAdmin = AdminState & { serverUpdate?: ServerUpdateStatus; serverUrl?: string };

export function isServerUpdateStatus(v: unknown): v is ServerUpdateStatus {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const s = v as Record<string, unknown>;
  return typeof s.running === 'string'
    && (s.channel === 'stable' || s.channel === 'latest')
    && typeof s.autoCheck === 'boolean';
}

export function serverUpdateStatusSummary(s: ServerUpdateStatus, now: number): string {
  if (s.restartRequired) return `v${s.installed} installed — restart Maestro to finish`;
  if (s.checking) return 'checking…';
  if (s.available && s.method === 'git' && s.branch && typeof s.behind === 'number') {
    return `${s.behind} new ${s.behind === 1 ? 'commit' : 'commits'} on ${s.branch}`;
  }
  if (s.available && s.latest) return `v${s.latest} available`;
  if (s.checkedAt) return `up to date (${ago(s.checkedAt, now)})`;
  return 'not checked yet';
}

export function serverUpdateCopyText(s: ServerUpdateStatus, rowId?: string): string {
  if (rowId === 'notes' && s.notesUrl) return s.notesUrl;
  if (s.method === 'release' || s.method === 'git') return 'maestro update';
  return s.howTo || 'maestro update';
}

export function serverUpdateDetailText(s: ServerUpdateStatus, serverUrl: string, now: number): string {
  const lines = [
    `Server: ${serverUrl}`,
    `Running version: ${s.running}`,
    `Installed version: ${s.installed ?? s.running}${s.restartRequired ? ' (restart required)' : ''}`,
    `Install method: ${s.method}${s.method === 'git' && s.branch ? ` (${s.branch})` : ''}`,
    `Channel: ${s.channel}${s.locked?.channel ? ' (locked by MAESTRO_UPDATE_CHANNEL)' : ''}`,
    `Automatic checks: ${s.autoCheck ? 'on' : 'off'}${s.locked?.autoCheck ? ' (locked by MAESTRO_DISABLE_UPDATE_CHECK)' : ''}`,
    `Status: ${serverUpdateStatusSummary(s, now)}`,
    `Last checked: ${s.checkedAt ? ago(s.checkedAt, now) : 'never'}`,
  ];
  if (s.error) lines.push('', `Last check error: ${s.error}`);
  lines.push('', `How to update:\n${s.howTo || 'Run maestro update, then restart Maestro.'}`);
  if (s.notesUrl) lines.push('', `Release notes: ${s.notesUrl}`);
  return lines.join('\n');
}

export function serverUpdateView(s: ServerUpdateStatus, serverUrl: string, now: number): { head: string[]; rows: AdminRow[] } {
  const methodLabel = s.method === 'git' && s.branch ? `${s.method} · ${s.branch}` : s.method;
  const head = [
    `Maestro ${s.running} (${methodLabel}) · ${serverUpdateStatusSummary(s, now)}`,
    s.error ? `Last check error: ${s.error}` : `Server: ${serverUrl}`,
  ];
  const rows: AdminRow[] = [
    {
      id: 'check',
      label: 'Check for updates now',
      detail: s.checking ? 'checking…' : s.checkedAt ? `last checked ${ago(s.checkedAt, now)}` : 'never checked',
      tone: s.available ? 'ok' : s.error ? 'warn' : undefined,
    },
    {
      id: 'channel',
      label: 'Update channel',
      detail: s.locked?.channel
        ? `${s.channel} (locked by MAESTRO_UPDATE_CHANNEL)`
        : `${s.channel} (enter: ${s.channel === 'stable' ? 'latest' : 'stable'})`,
      tone: s.locked?.channel ? 'dim' : undefined,
    },
    {
      id: 'autoCheck',
      label: 'Check for updates automatically',
      checked: s.autoCheck,
      detail: s.locked?.autoCheck
        ? `${s.autoCheck ? 'on' : 'off'} (locked by MAESTRO_DISABLE_UPDATE_CHECK)`
        : s.autoCheck ? 'on' : 'off',
      tone: s.locked?.autoCheck ? 'dim' : undefined,
    },
    {
      id: 'howTo',
      label: 'How to update',
      detail: s.howTo || 'Run maestro update, then restart Maestro.',
      tone: s.available || s.restartRequired ? 'ok' : 'dim',
    },
  ];
  if (s.notesUrl) {
    rows.push({
      id: 'notes',
      label: 'Release notes',
      detail: s.notesUrl,
      tone: 'dim',
    });
  }
  return { head, rows };
}

function applyStatus(list: ServerUpdateAdmin, next: ServerUpdateStatus, now: number) {
  const keepId = list.rows[list.idx]?.id;
  const view = serverUpdateView(next, list.serverUrl ?? '', now);
  list.serverUpdate = next;
  list.head = view.head;
  list.rows = view.rows;
  const at = keepId ? view.rows.findIndex((r) => r.id === keepId) : -1;
  list.idx = at >= 0 ? at : Math.min(list.idx, Math.max(0, view.rows.length - 1));
  list.loading = false;
  list.error = undefined;
}

export function onServerUpdateEvent(m: Model, e: AppEvent) {
  if (e.type !== 'update_status' || !isServerUpdateStatus(e.status)) return;
  const list = adminOverlay(m, 'server-updates') as ServerUpdateAdmin | null;
  if (!list || list.serverUrl !== m.conn.url) return;
  applyStatus(list, e.status, m.now);
}

export function openServerUpdates(m: Model, ctx: Ctx) {
  const server = m.conn.url;
  const active = (list: ServerUpdateAdmin) => adminOverlay(m, 'server-updates') === list && m.conn.url === server && ctx.current?.() !== false;
  const canMutate = (m: Model, list: ServerUpdateAdmin) => {
    if (m.mutations.has(list.screen)) { toast(m, 'Updating. Wait for confirmation.'); return false; }
    if (m.conn.url !== server) { toast(m, 'Server changed. Reopen server updates.'); return false; }
    if (m.conn.state !== 'online') { toast(m, 'Not connected to Maestro.'); return false; }
    return true;
  };
  const checkNow = (m: Model, ctx: Ctx, list: ServerUpdateAdmin) => {
    if (!canMutate(m, list)) return;
    if (!list.serverUpdate || list.loading) return;
    const owned = whileCurrent(ctx, () => active(list));
    mutate(m, owned, list.screen, async () => {
      const next = await ctx.api.checkServerUpdate();
      if (!isServerUpdateStatus(next)) throw new Error('Incomplete server update status. Update Maestro.');
      return next;
    }, (m, next) => {
      applyStatus(list, next, m.now);
      if (next.error) toast(m, `Update check failed: ${next.error}`, 'error');
      else if (next.restartRequired) toast(m, `Maestro ${next.installed} installed. Restart Maestro to finish.`, 'ok');
      else if (next.available && next.method === 'git' && next.branch && typeof next.behind === 'number') {
        toast(m, `${next.behind} new ${next.behind === 1 ? 'commit' : 'commits'} on ${next.branch}.`, 'ok');
      } else if (next.available && next.latest) toast(m, `Maestro ${next.latest} is available.`, 'ok');
      else toast(m, `Maestro ${next.running} is up to date.`, 'ok');
    }, (m, e) => {
      toast(m, e instanceof ApiError && (e.status === 404 || e.status === 405) ? 'This server does not support update checks. Update Maestro.' : errText(e), 'error');
    });
  };
  const savePref = (m: Model, ctx: Ctx, list: ServerUpdateAdmin, patch: { channel?: 'stable' | 'latest'; autoCheck?: boolean }) => {
    if (!canMutate(m, list)) return;
    const cur = list.serverUpdate;
    if (!cur) return;
    if (patch.channel !== undefined && cur.locked?.channel) {
      return toast(m, 'Update channel is locked by MAESTRO_UPDATE_CHANNEL.');
    }
    if (patch.autoCheck !== undefined && cur.locked?.autoCheck) {
      return toast(m, 'Automatic update checks are locked by MAESTRO_DISABLE_UPDATE_CHECK.');
    }
    const owned = whileCurrent(ctx, () => active(list));
    mutate(m, owned, list.screen, async () => {
      const next = await ctx.api.putServerUpdateSettings(patch);
      if (!isServerUpdateStatus(next)) throw new Error('Incomplete server update status. Update Maestro.');
      return next;
    }, (m, next) => {
      applyStatus(list, next, m.now);
      if (patch.channel !== undefined) {
        toast(m, next.channel === patch.channel
          ? `Server update channel: ${next.channel}`
          : 'Update channel is locked by server configuration.', next.channel === patch.channel ? 'ok' : 'info');
      } else if (patch.autoCheck !== undefined) {
        toast(m, next.autoCheck === patch.autoCheck
          ? `Automatic server update checks: ${next.autoCheck ? 'on' : 'off'}`
          : 'Automatic update checks are locked by server configuration.', next.autoCheck === patch.autoCheck ? 'ok' : 'info');
      }
    }, (m, e) => {
      toast(m, e instanceof ApiError && (e.status === 404 || e.status === 405) ? 'Cannot change update settings here. Update Maestro.' : errText(e), 'error');
    });
  };
  const read = async () => {
    const status = await ctx.api.serverUpdate();
    if (!isServerUpdateStatus(status)) throw new Error('Incomplete server update status. Update Maestro.');
    return status;
  };
  const admin = openAdmin(m, ctx, {
    screen: 'server-updates',
    title: 'Maestro server updates',
    on: ['resync'],
    reload: (m, ctx, list) => {
      const su = list as ServerUpdateAdmin;
      su.serverUrl = server;
      loadRows(m, ctx, list, read(), (status) => {
        su.serverUpdate = status;
        su.serverUrl = server;
        return serverUpdateView(status, server, m.now);
      });
    },
    keys: [
      { keys: ['enter'], label: 'enter act', needsRow: true, run: (m, ctx, row, list) => {
        const su = list as ServerUpdateAdmin;
        const s = su.serverUpdate;
        if (!s) return;
        switch (row!.id) {
          case 'check': return checkNow(m, ctx, su);
          case 'channel': return savePref(m, ctx, su, { channel: s.channel === 'stable' ? 'latest' : 'stable' });
          case 'autoCheck': return savePref(m, ctx, su, { autoCheck: !s.autoCheck });
          case 'howTo':
            m.overlays.push({ kind: 'detail', title: 'Maestro server updates', text: serverUpdateDetailText(s, server, m.now), scroll: 0 });
            return;
          case 'notes':
            if (s.notesUrl) {
              const url = s.notesUrl;
              run(whileCurrent(ctx, () => active(su)), ctx.openUrl(url), () => {}, (m) => {
                ctx.copy(url);
                toast(m, 'Could not open browser. Link copied.', 'info');
              });
            }
            return;
        }
      } },
      { keys: ['space'], label: '', needsRow: true, run: (m, ctx, row, list) => {
        const su = list as ServerUpdateAdmin;
        const s = su.serverUpdate;
        if (!s) return;
        if (row!.id === 'channel') savePref(m, ctx, su, { channel: s.channel === 'stable' ? 'latest' : 'stable' });
        else if (row!.id === 'autoCheck') savePref(m, ctx, su, { autoCheck: !s.autoCheck });
      } },
      { keys: ['c'], label: 'c check', run: (m, ctx, _row, list) => checkNow(m, ctx, list as ServerUpdateAdmin) },
      { keys: ['y'], label: 'y copy', run: (m, ctx, row, list) => {
        const s = (list as ServerUpdateAdmin).serverUpdate;
        if (!s) return;
        ctx.copy(serverUpdateCopyText(s, row?.id));
        toast(m, 'Copied.', 'ok');
      } },
    ],
  }) as ServerUpdateAdmin;
  admin.serverUrl = server;
}
