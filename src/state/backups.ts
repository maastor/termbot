/**
 * Backups & restore: scheduled on-disk backup config, saved archive list/run/delete,
 * manual download (never secrets=1, never overwrites EEXIST), and restore with
 * mandatory dryRun=1 manifest preview + danger confirm.
 */
import path from 'node:path';
import type { BackupEntry, BackupSchedule, BackupScheduleView, BackupsList, RestoreResult } from '../api/types.js';
import { ApiError } from '../api/client.js';
import { sanitizeInline } from '../term/width.js';
import { ago, bytes, shortWhen } from '../ui/format.js';
import { loadRows, openAdmin } from './admin.js';
import { oldServer, yes } from './manage.js';
import type { AdminRow, AdminState, Model, Overlay } from './model.js';
import { confirm, errText, field, form, loadAll, run, toast, type Ctx } from './update.js';

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_BACKUP_RESTORE_BYTES = 512 * 1024 * 1024;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const formError = (m: Model, f: Overlay, text: string) => { if (f.kind === 'form' && m.overlays.includes(f)) f.error = text; };
const popForm = (m: Model, f: Overlay) => { const i = m.overlays.indexOf(f); if (i >= 0) m.overlays.splice(i, 1); };
const is404 = (e: unknown) => e instanceof ApiError && e.status === 404;

function scheduleLine(s: BackupSchedule): string {
  if (!s.enabled) return `Off (${s.cadence} ${s.time}, keep ${s.keep})`;
  const when = s.cadence === 'weekly' ? `Weekly ${WEEKDAYS[s.weekday] ?? s.weekday} ${s.time}` : `Daily ${s.time}`;
  return `${when} (keep ${s.keep}${s.includeWorkspace ? ', +ws' : ''})`;
}

export function openBackups(m: Model, ctx: Ctx) {
  let scheduledAvailable = m.features.scheduledBackups;

  const reload = (m: Model, ctx: Ctx, a: AdminState) => {
    if (!m.features.scheduledBackups) {
      scheduledAvailable = false;
      a.loading = false;
      a.error = undefined;
      a.head = ['Manual backups only (update Maestro for scheduled backups)'];
      a.rows = [
        { id: ':download', label: 'Download backup archive (.tar.gz)', detail: 'enter or w downloads without secrets' },
        { id: ':restore', label: 'Restore from backup archive (.tar.gz)', detail: 'enter or R previews manifest before restoring' },
      ];
      return;
    }
    loadRows(
      m, ctx, a,
      Promise.all([ctx.api.backupSchedule(), ctx.api.backups()]).catch((e) => {
        if (is404(e)) {
          scheduledAvailable = false;
          return null;
        }
        throw e;
      }),
      (res: [BackupScheduleView, BackupsList] | null) => {
        if (!res) {
          return {
            head: ['Manual backups only (update Maestro for scheduled backups)'],
            rows: [
              { id: ':download', label: 'Download backup archive (.tar.gz)', detail: 'enter or w downloads without secrets' },
              { id: ':restore', label: 'Restore from backup archive (.tar.gz)', detail: 'enter or R previews manifest before restoring' },
            ],
          };
        }
        scheduledAvailable = true;
        const [sv, bl] = res;
        const nextStr = sv.nextRunAt ? shortWhen(sv.nextRunAt, m.now) : 'off';
        const lastStr = sv.status.lastRunAt
          ? `${sv.status.lastStatus ?? 'ok'} (${ago(sv.status.lastRunAt, m.now)})`
          : 'never';
        const head = [
          `${scheduleLine(sv.schedule)} · Next ${nextStr} · Last ${sanitizeInline(lastStr)}`,
        ];
        if (sv.status.lastError) head.push(`Last error: ${sanitizeInline(sv.status.lastError)}`);
        const rows: AdminRow[] = [
          {
            id: ':schedule',
            label: `Scheduled backups: ${sv.schedule.enabled ? 'on' : 'off'}`,
            checked: sv.schedule.enabled,
            detail: `${sv.schedule.cadence} ${sv.schedule.time} · keep ${sv.schedule.keep} · enter edits`,
            data: sv.schedule,
          },
          ...bl.backups.map((b: BackupEntry): AdminRow => {
            const showKind = !(b.kind === 'scheduled' && b.name.startsWith('maestro-scheduled-'));
            return {
              id: `file:${b.name}`,
              label: sanitizeInline(b.name),
              detail: `${showKind ? `${b.kind} · ` : ''}${bytes(b.size)} · ${ago(b.mtime, m.now)}`,
              tone: b.kind === 'safety' ? 'warn' : b.kind === 'scheduled' ? 'ok' : undefined,
              data: b,
            };
          }),
        ];
        return { rows, head };
      },
    );
  };

  openAdmin(m, ctx, {
    screen: 'backups',
    title: 'Backups & restore',
    empty: 'No backups yet. b runs one now, w downloads to a file.',
    keys: [
      {
        keys: ['enter'], label: 'enter', needsRow: true,
        run: (m, ctx, row, a) => {
          if (row!.id === ':download') return downloadBackupForm(m, ctx);
          if (row!.id === ':restore') return restoreBackupForm(m, ctx, a);
          if (row!.id === ':schedule') return editScheduleForm(m, ctx, row!.data as BackupSchedule, a);
          if (row!.id.startsWith('file:')) {
            const b = row!.data as BackupEntry;
            toast(m, `${sanitizeInline(b.name)} (${b.kind}, ${bytes(b.size)}) · d deletes`, 'info');
          }
        },
      },
      {
        keys: ['b'], label: 'b now',
        run: (m, ctx, _row, a) => {
          if (!scheduledAvailable) return oldServer(m, 'on-disk scheduled backups');
          toast(m, 'Running backup…', 'info');
          run(ctx, ctx.api.runBackupNow(), (m, r) => {
            const pruned = r.pruned?.length ? ` · pruned ${r.pruned.length}` : '';
            toast(m, `Saved ${sanitizeInline(r.backup.name)} (${bytes(r.backup.size)})${pruned}.`, 'ok');
            reload(m, ctx, a);
          }, (m, e) => toast(m, `Backup failed: ${errText(e)}`, 'error'));
        },
      },
      {
        keys: ['w'], label: 'w dl',
        run: (m, ctx) => downloadBackupForm(m, ctx),
      },
      {
        keys: ['R'], label: 'R restore',
        run: (m, ctx, _row, a) => restoreBackupForm(m, ctx, a),
      },
      {
        keys: ['d', 'delete'], label: 'd del', needsRow: true,
        run: (m, ctx, row, a) => {
          if (!row!.id.startsWith('file:')) { toast(m, 'Select a saved backup file to delete it.', 'info'); return; }
          const b = row!.data as BackupEntry;
          const safeName = sanitizeInline(b.name);
          confirm(
            m,
            `Delete ${safeName}?`,
            `Permanently removes ${safeName} (${b.kind}, ${bytes(b.size)}) from the server backups folder.`,
            () => {
              run(ctx, ctx.api.deleteBackupFile(b.name), (m) => {
                toast(m, `Deleted ${safeName}.`, 'ok');
                reload(m, ctx, a);
              }, (m, e) => toast(m, `Delete failed: ${errText(e)}`, 'error'));
            },
            true,
          );
        },
      },
    ],
    reload,
  });
}

function editScheduleForm(m: Model, ctx: Ctx, cur: BackupSchedule, a: AdminState) {
  let f!: Overlay;
  form(m, 'Backup schedule', [
    field('enabled', 'Enabled? (y/n)', cur.enabled ? 'y' : 'n'),
    field('cadence', 'Cadence (daily / weekly)', cur.cadence),
    field('time', 'Time (HH:MM, 24h)', cur.time, { hint: 'server app timezone' }),
    field('weekday', 'Weekday (0=Sun..6=Sat)', String(cur.weekday), { hint: 'used when weekly' }),
    field('keep', 'Keep count (1–90)', String(cur.keep), { hint: 'rotates scheduled backups only' }),
    field('includeWorkspace', 'Include workspace? (y/n)', cur.includeWorkspace ? 'y' : 'n', { hint: 'secrets are never included' }),
  ], (v) => {
    const cadence = v.cadence.trim().toLowerCase();
    if (cadence !== 'daily' && cadence !== 'weekly') return formError(m, f, 'Cadence must be daily or weekly.');
    const time = v.time.trim();
    if (!TIME_RE.test(time)) return formError(m, f, 'Time must be HH:MM (00:00–23:59).');
    const weekday = Number(v.weekday.trim());
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) return formError(m, f, 'Weekday must be an integer 0..6.');
    const keep = Number(v.keep.trim());
    if (!Number.isInteger(keep) || keep < 1 || keep > 90) return formError(m, f, 'Keep must be an integer 1..90.');
    const patch: BackupSchedule = {
      enabled: yes(v.enabled, cur.enabled),
      cadence,
      time,
      weekday,
      keep,
      includeWorkspace: yes(v.includeWorkspace, cur.includeWorkspace),
    };
    run(ctx, ctx.api.putBackupSchedule(patch), (m) => {
      popForm(m, f);
      toast(m, patch.enabled ? `Backup schedule saved (${scheduleLine(patch)}).` : 'Scheduled backups switched off.', 'ok');
      a.reload?.(m, ctx, a);
    }, (m, e) => formError(m, f, errText(e)));
  }, 'save');
  f = m.overlays[m.overlays.length - 1];
}

function downloadBackupForm(m: Model, ctx: Ctx) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  let f!: Overlay;
  form(m, 'Download backup', [
    field('path', 'Save to', `./maestro-backup-${stamp}.tar.gz`, { hint: 'new file (0600); never overwrites existing' }),
    field('workspace', 'Include workspace? (y/n)', 'y', { hint: 'secrets are never exported here' }),
  ], (v) => {
    const file = v.path.trim();
    if (!file) return formError(m, f, 'Give a file path.');
    const workspace = yes(v.workspace, true);
    toast(m, 'Downloading backup…', 'info');
    run(
      ctx,
      ctx.api.downloadBackup({ workspace }).then((buf) => ctx.writeBytes(file, buf).then((p) => ({ p, size: buf.length }))),
      (m, r) => {
        popForm(m, f);
        toast(m, `Saved ${bytes(r.size)} to ${sanitizeInline(r.p)} (no secrets).`, 'ok');
      },
      (m, e) => formError(m, f, /EEXIST/.test(errText(e)) ? 'That file exists. Pick a new name.' : errText(e)),
    );
  }, 'download');
  f = m.overlays[m.overlays.length - 1];
}

function restoreSummary(file: string, r: RestoreResult): string {
  const m = r.manifest;
  const counts = Object.entries(m?.counts ?? {})
    .filter(([, v]) => typeof v === 'number' && v > 0)
    .map(([k, v]) => `${sanitizeInline(k)}: ${v}`)
    .join(', ');
  return [
    `Archive: ${sanitizeInline(path.basename(file))}`,
    `Created: ${sanitizeInline(m?.createdAt ?? '?')} · Schema v${m?.schemaVersion ?? '?'} · ${r.files} files (${bytes(r.bytes)})`,
    counts ? `Counts: ${counts}` : 'Counts: (empty)',
    `Secrets in archive: ${r.secrets ?? 0}`,
    '',
    'Replaces live Maestro data. A safety backup is saved first.',
  ].join('\n');
}

function restoreBackupForm(m: Model, ctx: Ctx, a: AdminState) {
  let f!: Overlay;
  form(m, 'Restore from backup', [
    field('path', 'Archive path (.tar.gz)', '', { hint: 'previews manifest (dryRun=1) before restoring' }),
  ], (v) => {
    const file = v.path.trim().replace(/^['"]|['"]$/g, '');
    if (!file) return formError(m, f, 'Give the .tar.gz archive path.');
    run(ctx, ctx.readBytes(file, MAX_BACKUP_RESTORE_BYTES), (m, buf) => {
      if (!m.overlays.includes(f)) return;
      if (!buf.length) return formError(m, f, 'That file is empty.');
      toast(m, 'Checking archive (dry run)…', 'info');
      run(ctx, ctx.api.restoreBackup(buf, true), (m, pre) => {
        if (!m.overlays.includes(f)) return;
        confirm(
          m,
          `Restore ${sanitizeInline(path.basename(file))}?`,
          restoreSummary(file, pre),
          () => {
            toast(m, 'Restoring backup…', 'info');
            run(ctx, ctx.api.restoreBackup(buf, false), (m, res) => {
              popForm(m, f);
              const safety = res.safetyBackup ? ` Safety backup: ${sanitizeInline(path.basename(res.safetyBackup))}.` : '';
              toast(m, `Restore complete.${safety} Reloading state…`, 'ok');
              loadAll(m, ctx);
              a.reload?.(m, ctx, a);
            }, (m, e) => toast(m, `Restore failed: ${errText(e)}`, 'error'));
          },
          true,
        );
      }, (m, e) => formError(m, f, errText(e)));
    }, (m, e) => formError(m, f, `Can't read that file: ${errText(e)}`));
  }, 'preview');
  f = m.overlays[m.overlays.length - 1];
}
