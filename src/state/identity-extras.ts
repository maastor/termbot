/**
 * Identity extras: shared USER.md editor with 409 3-way conflict handling,
 * revision history viewer/restorer, and global bot self-edit approval policy.
 */
import type { IdentityEditApproval, IdentityHistoryEntry } from '../api/types.js';
import { ApiError } from '../api/client.js';
import { sanitize, sanitizeInline } from '../term/width.js';
import { bytes } from '../ui/format.js';
import { loadRows, openAdmin } from './admin.js';
import { oldServer } from './manage.js';
import type { AdminRow, AdminState, Model } from './model.js';
import { confirm, errText, loadPanel, run, toast, type Ctx } from './update.js';

const is404 = (e: unknown) => e instanceof ApiError && e.status === 404;
const histTimeFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const entryAt = (e: IdentityHistoryEntry): number => {
  const t = e.at ?? e.mtime ?? Number(e.version);
  return Number.isFinite(t) ? t : 0;
};
const entryBytes = (e: IdentityHistoryEntry): number => {
  const b = e.bytes ?? e.size ?? 0;
  return Number.isFinite(b) ? b : 0;
};
const formatHistoryWhen = (at: number): string => (at > 0 ? histTimeFmt.format(at) : 'unknown time');

export interface ConflictSaveOpts {
  label: string;
  text: string;
  baseHash: string | undefined;
  save: (content: string, baseHash?: string) => Promise<unknown>;
  onSaved?: (m: Model) => void;
}

/**
 * Save an identity file or shared USER.md with optimistic locking (`baseHash`).
 * On HTTP 409 conflict, copies the user's draft to the clipboard and opens the 3-way conflict picker.
 */
export function saveWithConflict(m: Model, ctx: Ctx, opts: ConflictSaveOpts) {
  const { label, text, baseHash, save, onSaved } = opts;
  run(ctx, save(text, baseHash), (m) => {
    toast(m, `${sanitizeInline(label)} saved.`, 'ok');
    if (m.view === 'identity') loadPanel(m, ctx);
    onSaved?.(m);
  }, (m, e) => {
    const cur = e instanceof ApiError && e.status === 409
      ? (e.body as { current?: { hash?: string; content?: string } } | undefined)?.current
      : undefined;
    if (!cur || typeof cur.hash !== 'string') {
      if (e instanceof ApiError && e.status === 413) return void toast(m, `${sanitizeInline(label)} is over the 64 KB limit.`, 'error');
      toast(m, errText(e), 'error');
      return;
    }
    ctx.copy(text);
    const theirs = cur.content ?? '';
    const items = [
      { label: 'Merge in $EDITOR', value: 'merge', hint: 'both versions, with markers' },
      { label: 'Keep mine', value: 'mine', hint: 'overwrite theirs (it stays in history)' },
      { label: 'Load theirs', value: 'theirs', hint: 'drop my edit' },
    ];
    m.overlays.push({
      kind: 'picker',
      title: `${sanitizeInline(label)} changed on the server`,
      note: 'It was edited while you had it open (probably by the bot). Your text is on the clipboard.',
      idx: 0,
      items,
      pick: (v) => {
        if (v === 'mine') return saveWithConflict(m, ctx, { ...opts, baseHash: cur.hash });
        if (v === 'theirs') {
          toast(m, 'Loaded theirs; your edit was dropped.', 'info');
          if (m.view === 'identity') loadPanel(m, ctx);
          return;
        }
        const mergedSeed = `<<<<<<< mine\n${text.replace(/\n$/, '')}\n=======\n${theirs.replace(/\n$/, '')}\n>>>>>>> theirs\n`;
        run(ctx, ctx.edit(mergedSeed, 'md'), (m, merged) => {
          if (merged !== null) saveWithConflict(m, ctx, { ...opts, text: merged, baseHash: cur.hash });
        });
      },
    });
  });
}

/** Edit shared USER.md in $EDITOR with optimistic locking (409 conflict flow). */
export function editSharedUser(m: Model, ctx: Ctx) {
  run(ctx, ctx.api.sharedUser(), (m, cur) => {
    run(ctx, ctx.edit(cur.content ?? '', 'md'), (m, text) => {
      if (text === null) return;
      if (text === (cur.content ?? '')) return void toast(m, 'No changes.', 'info');
      saveWithConflict(m, ctx, {
        label: 'Shared USER.md',
        text,
        baseHash: cur.hash,
        save: (content, baseHash) => ctx.api.putSharedUser(content, baseHash),
      });
    });
  }, (m, e) => (is404(e) ? oldServer(m, 'shared USER.md') : toast(m, errText(e), 'error')));
}

export type HistoryTarget =
  | { scope: 'bot'; agentId: string; file: string }
  | { scope: 'shared' };

/** Browse revision history for a bot identity file or shared USER.md, view any version, or restore with live baseHash. */
export function openIdentityHistory(m: Model, ctx: Ctx, target: HistoryTarget) {
  const label = target.scope === 'shared' ? 'Shared USER.md' : target.file;
  const screen = target.scope === 'shared' ? 'id-history:shared:USER.md' : `id-history:${target.agentId}:${target.file}`;

  const fetchList = () => target.scope === 'shared'
    ? ctx.api.sharedUserHistory()
    : ctx.api.identityHistory(target.agentId, target.file);

  const fetchVersion = (version: string) => target.scope === 'shared'
    ? ctx.api.sharedUserHistoryVersion(version)
    : ctx.api.identityHistoryVersion(target.agentId, target.file, version);

  const fetchLiveHash = async (): Promise<string | undefined> => {
    if (target.scope === 'shared') return (await ctx.api.sharedUser()).hash;
    const iv = await ctx.api.identity(target.agentId);
    return iv.files.find((f) => f.file === target.file)?.hash;
  };

  const reload = (m: Model, ctx: Ctx, a: AdminState) => loadRows(
    m, ctx, a, fetchList(),
    (entries: IdentityHistoryEntry[]) => {
      const sorted = [...(Array.isArray(entries) ? entries : [])].sort((x, y) => entryAt(y) - entryAt(x));
      const rows: AdminRow[] = sorted.map((e) => {
        const at = entryAt(e);
        const sz = entryBytes(e);
        return {
          id: e.version,
          label: formatHistoryWhen(at),
          detail: `${bytes(sz)} · v${sanitizeInline(e.version)}`,
          data: e,
        };
      });
      return { rows, head: [`${sanitizeInline(label)} · ${rows.length} saved version${rows.length === 1 ? '' : 's'}`] };
    },
  );

  openAdmin(m, ctx, {
    screen,
    title: `History · ${sanitizeInline(label)}`,
    on: ['identity_changed'],
    empty: 'No previous versions yet. Edits are saved to history automatically.',
    keys: [
      {
        keys: ['enter'], label: 'enter view', needsRow: true,
        run: (m, ctx, row) => {
          const e = row!.data as IdentityHistoryEntry;
          run(ctx, fetchVersion(e.version), (m, v) => {
            m.overlays.push({
              kind: 'detail',
              title: `${sanitizeInline(label)} · ${formatHistoryWhen(entryAt(e))}`,
              text: sanitize(v.content),
              markdown: true,
              scroll: 0,
            });
          }, (m, err) => toast(m, errText(err), 'error'));
        },
      },
      {
        keys: ['R'], label: 'R restore', needsRow: true,
        run: (m, ctx, row, a) => {
          const e = row!.data as IdentityHistoryEntry;
          run(ctx, Promise.all([fetchVersion(e.version), fetchLiveHash()]), (m, [v, liveHash]) => {
            confirm(
              m,
              `Restore ${sanitizeInline(label)}?`,
              `Replace current ${sanitizeInline(label)} with the version from ${formatHistoryWhen(entryAt(e))} (${bytes(entryBytes(e))})?\n\nThe current version will be kept in history.`,
              () => {
                saveWithConflict(m, ctx, {
                  label,
                  text: v.content,
                  baseHash: liveHash,
                  save: (content, baseHash) => target.scope === 'shared'
                    ? ctx.api.putSharedUser(content, baseHash)
                    : ctx.api.putIdentity(target.agentId, target.file, content, baseHash),
                  onSaved: () => reload(m, ctx, a),
                });
              },
            );
          }, (m, err) => toast(m, errText(err), 'error'));
        },
      },
    ],
    reload,
  });
}

const APPROVAL_OPTIONS: { value: IdentityEditApproval; label: string; hint: string }[] = [
  { value: 'soul', label: 'Ask for SOUL.md only', hint: 'default · other files auto-allowed' },
  { value: 'all', label: 'Ask for every identity file', hint: 'strictest · approve all bot self-edits' },
  { value: 'none', label: 'Allow bots to edit without asking', hint: 'autonomous self-edits' },
];

/** View/change global bot self-edit approval policy (soul | all | none). */
export function pickIdentityApproval(m: Model, ctx: Ctx) {
  run(ctx, ctx.api.identitySettings(), (m, cur) => {
    const items = APPROVAL_OPTIONS.map((o) => ({
      label: o.label,
      value: o.value,
      hint: o.value === cur.identityEditApproval ? 'current' : o.hint,
    }));
    const idx = Math.max(0, items.findIndex((i) => i.value === cur.identityEditApproval));
    m.overlays.push({
      kind: 'picker',
      title: 'Identity self-edit approval policy',
      note: 'Controls when a bot must ask before editing its own identity files.',
      idx,
      items,
      pick: (v) => {
        run(ctx, ctx.api.putIdentitySettings(v as IdentityEditApproval), (m, saved) => {
          toast(m, `Identity edit approval set to "${saved.identityEditApproval}".`, 'ok');
          if (m.view === 'identity') loadPanel(m, ctx);
        }, (m, e) => toast(m, errText(e), 'error'));
      },
    });
  }, (m, e) => (is404(e) ? oldServer(m, 'identity approval settings') : toast(m, errText(e), 'error')));
}
