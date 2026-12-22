/**
 * Memory recall toggle, hybrid embedding settings (with explicit cloud privacy warning),
 * multi-thread helper-model Memory Upkeep (schedule, includeShared, helper model, proposal review,
 * undo journal with `z`), and MEMORY.md export/import with mandatory dry-run preview.
 */
import path from 'node:path';
import type {
  EmbeddingMode,
  MemoryBudget,
  MemoryProposal,
  MemoryProposalOp,
  MemorySettings,
  MemoryUpkeepView,
  UpkeepJournalEntry,
} from '../api/types.js';
import { MEMORY_TYPES } from '../api/types.js';
import { ApiError } from '../api/client.js';
import { sanitize, sanitizeInline } from '../term/width.js';
import { ago, shortWhen } from '../ui/format.js';
import { adminOverlay, loadRows, openAdmin } from './admin.js';
import { oldServer, picker, yes } from './manage.js';
import type { AdminRow, AdminState, Model, Overlay } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { agentById, confirm, errText, field, form, loadPanel, run, submitForm, toast, type Ctx } from './update.js';

const MAX_MEMORY_MD_BYTES = 2 * 1024 * 1024;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const formError = (m: Model, f: Overlay, text: string) => { if (f.kind === 'form' && m.overlays.includes(f)) f.error = text; };
const popForm = (m: Model, f: Overlay) => { const i = m.overlays.indexOf(f); if (i >= 0) m.overlays.splice(i, 1); };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'bot';
const is404 = (e: unknown) => e instanceof ApiError && e.status === 404;

export function addMemory(m: Model, ctx: Ctx) {
  const bot = agentById(m, m.openId), typed = m.features.identity;
  const current = claim(m, 'memory-add');
  form(m, 'Remember', [
    field('content', 'Fact', '', { multiline: true, placeholder: 'e.g. I prefer window seats' }),
    field('scope', 'Only for this bot? (y/n)', 'n', { hint: bot ? `y = ${bot.name} only, n = all bots` : 'n = all bots' }),
    ...(typed ? [field('type', 'Type', 'fact', { hint: MEMORY_TYPES.join(' · ') })] : []),
  ], (v) => {
    const top = m.overlays.at(-1);
    if (top?.kind !== 'form' || !v.content.trim()) return;
    const scope = v.scope.trim().toLowerCase();
    if (!/^(y(es)?|no?)$/.test(scope)) return formError(m, top, 'Use y for this bot or n for all bots.');
    const privateNote = scope.startsWith('y');
    if (!current() || m.identityPending || m.identityError || typed !== m.features.identity
      || (privateNote && (!bot || m.agentsStale || m.openId !== bot.id || !agentById(m, bot.id)))) {
      return formError(m, top, 'Bot or settings unavailable. Reopen Remember in the intended bot.');
    }
    const type = typed ? MEMORY_TYPES.find(t => t === (v.type ?? '').trim().toLowerCase()) : undefined;
    if (typed && !type) return formError(m, top, `Type is one of: ${MEMORY_TYPES.join(', ')}.`);
    const agentId = privateNote ? bot!.id : null;
    submitForm(m, ctx, () => ctx.api.addMemory(v.content.trim(), agentId, type), m => {
      toast(m, 'Remembered.', 'ok');
      if (m.view === 'memory') loadPanel(m, ctx);
    });
  }, 'save');
}

export function isMemoryBudget(x: unknown): x is MemoryBudget {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const b = x as Partial<MemoryBudget>;
  return typeof b.promptChars === 'number'
    && typeof b.promptCap === 'number'
    && typeof b.mdLines === 'number'
    && typeof b.mdLineCap === 'number'
    && typeof b.mdBytes === 'number'
    && typeof b.mdByteCap === 'number'
    && (b.status === 'ok' || b.status === 'warn' || b.status === 'overflow');
}

export function cloudEmbeddingWarning(provider: 'openai' | 'gemini'): string {
  const label = provider === 'openai' ? 'OpenAI' : 'Gemini';
  return `Cloud embeddings send scrubbed memory text to ${label} to compute vectors. Secret patterns are stripped first, but private notes leave this machine.`;
}

export function pickMemoryEmbeddings(m: Model, ctx: Ctx, onSaved?: (s: MemorySettings) => void) {
  if (!m.features.hybridMemory || typeof ctx.api.memorySettings !== 'function') return oldServer(m, 'memory embeddings');
  const current = claim(m, 'embedding-settings');
  const parent = m.overlays.at(-1), snapshot = m.panels.snapshot, view = m.view;
  const valid = () => current() && m.panels.snapshot === snapshot && m.view === view && m.features.hybridMemory;
  run(whileCurrent(ctx, () => valid() && m.overlays.at(-1) === parent), ctx.api.memorySettings(), (m, cur) => {
    if (!cur?.embeddings?.mode) return oldServer(m, 'memory embeddings');
    const mode = cur.embeddings.mode;
    const items = [
      { label: 'Local (offline)', value: 'local', hint: mode === 'local' ? 'current · zero upload' : 'default · zero upload' },
      { label: 'Local HTTP (Ollama)', value: 'local-http', hint: mode === 'local-http' ? 'current · localhost' : 'localhost endpoint' },
      { label: 'OpenAI (cloud)', value: 'openai', hint: mode === 'openai' ? 'current · consent required' : 'uploads scrubbed text' },
      { label: 'Gemini (cloud)', value: 'gemini', hint: mode === 'gemini' ? 'current · consent required' : 'uploads scrubbed text' },
    ];
    picker(m, 'Memory embeddings', items, (picked) => {
      const next = picked as EmbeddingMode;
      const save = (patch: Parameters<typeof ctx.api.putMemorySettings>[0]) => {
        if (!valid() || m.conn.state !== 'online') return toast(m, 'Refresh memory settings before saving.');
        run(whileCurrent(ctx, valid), ctx.api.putMemorySettings(patch), (m, saved) => {
          if (saved?.embeddings?.mode !== next) return toast(m, 'The server did not confirm the embedding mode.', 'error');
          m.panels.memSettings = saved;
          toast(m, `Memory embeddings set to ${saved.embeddings?.mode ?? next}.`, 'ok');
          onSaved?.(saved);
        }, (m, e) => (is404(e) ? oldServer(m, 'memory embeddings') : toast(m, errText(e), 'error')));
      };
      if (next === 'local') {
        save({ embeddings: { mode: 'local' } });
        return;
      }
      if (next === 'local-http') {
        let f!: Overlay;
        form(m, 'Local HTTP embeddings', [
          field('localUrl', 'Loopback URL', cur.embeddings?.localUrl || 'http://localhost:11434/v1', { hint: 'localhost, 127.0.0.1, or ::1' }),
          field('model', 'Model', cur.embeddings?.model || 'nomic-embed-text'),
        ], (v) => {
          const url = v.localUrl.trim();
          if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|::1)(:\d+)?(\/|$)/i.test(url)) {
            return formError(m, f, 'URL must point to localhost, 127.0.0.1, or ::1.');
          }
          popForm(m, f);
          save({ embeddings: { mode: 'local-http', localUrl: url, model: v.model.trim() } });
        }, 'save');
        f = m.overlays[m.overlays.length - 1];
        return;
      }
      // Cloud opt-in requires explicit privacy confirmation.
      confirm(
        m,
        `Enable ${next === 'openai' ? 'OpenAI' : 'Gemini'} embeddings?`,
        cloudEmbeddingWarning(next),
        () => save({ embeddings: { mode: next, cloudConsent: true } }),
        true,
      );
    }, `Current: ${mode}`);
  }, (m, e) => (is404(e) ? oldServer(m, 'memory embeddings') : toast(m, errText(e), 'error')));
}

export function editUpkeepHelperModel(
  m: Model,
  ctx: Ctx,
  opts: { agentId?: string; currentProvider?: string; currentModel?: string; onSaved?: () => void } = {},
) {
  if (!opts.agentId && (!m.features.hybridMemory || !m.panels.memSettings?.helperModel)) return oldServer(m, 'upkeep helper model');
  const settings = m.panels.memSettings;
  const title = opts.agentId ? 'Upkeep helper model (bot)' : 'Upkeep helper model (global)';
  let f!: Overlay;
  form(m, title, [
    field('provider', 'Provider', opts.currentProvider ?? '', { hint: 'blank = primary model' }),
    field('model', 'Model', opts.currentModel ?? '', { hint: 'blank = primary / provider default' }),
  ], (v) => {
    const provider = v.provider.trim();
    const model = v.model.trim();
    if (!opts.agentId && settings !== m.panels.memSettings) return formError(m, f, 'Settings changed. Reopen this form.');
    submitForm<unknown>(m, ctx, () => opts.agentId
      ? ctx.api.putMemoryUpkeep(opts.agentId, { helperProvider: provider || null, helperModel: model || null })
      : ctx.api.putMemorySettings({ helperModel: { provider, model } }), (m) => {
      toast(m, provider || model ? `Helper model saved (${[provider, model].filter(Boolean).join(' / ')}).` : 'Helper model reset to primary.', 'ok');
      opts.onSaved?.();
    }, (m, e) => (is404(e) ? oldServer(m, 'upkeep helper model') : formError(m, f, errText(e))));
  }, 'save');
  f = m.overlays[m.overlays.length - 1];
}

export function toggleMemoryRecall(m: Model, ctx: Ctx) {
  if (m.conn.state !== 'online') return toast(m, 'Reconnect to change memory recall.');
  if (typeof ctx.api.memorySettings !== 'function') return oldServer(m, 'memory recall settings');
  const current = claim(m, 'memory-recall');
  run(whileCurrent(ctx, current), ctx.api.memorySettings(), (m, cur) => {
    if (typeof cur?.recall !== 'boolean' || typeof ctx.api.putMemorySettings !== 'function') return oldServer(m, 'memory recall settings');
    if (m.conn.state !== 'online') return toast(m, 'Reconnect to change memory recall.');
    const next = !cur.recall;
    run(whileCurrent(ctx, current), ctx.api.putMemorySettings(next), (m, saved) => {
      if (saved?.recall !== next) return toast(m, 'Recall change was not confirmed.', 'error');
      toast(m, `Automatic memory recall is now ${saved.recall ? 'on' : 'off'}.`, 'ok');
      const a = adminOverlay(m);
      if (a?.screen.startsWith('memory-upkeep:')) a.reload?.(m, ctx, a);
    }, (m, e) => (is404(e) ? oldServer(m, 'memory recall settings') : toast(m, errText(e), 'error')));
  }, (m, e) => (is404(e) ? oldServer(m, 'memory recall settings') : toast(m, errText(e), 'error')));
}

function opSummary(op: MemoryProposalOp): string {
  const target = op.content ? sanitizeInline(op.content) : op.before?.[0]?.content ? sanitizeInline(op.before[0].content) : '';
  const typeTag = op.type ? ` [${op.type}]` : '';
  const sharedTag = op.before?.some((b) => b.shared) ? ' [shared]' : '';
  return `${op.op}${typeTag}${sharedTag}${target ? `: ${target}` : ''}`;
}

function opDetailText(op: MemoryProposalOp): string {
  const lines: string[] = [`Operation: ${op.op}${op.type ? ` (${op.type})` : ''}`];
  if (op.reason) lines.push(`Reason: ${sanitize(op.reason)}`);
  if (op.before?.length) {
    lines.push('', '--- Before ---');
    for (const b of op.before) lines.push(`[${sanitizeInline(b.type)}${b.shared ? ', shared' : ''}] ${sanitize(b.content)}`);
  }
  if (op.content) {
    lines.push('', '--- After ---', sanitize(op.content));
  }
  return lines.join('\n');
}

function journalCounts(entry: UpkeepJournalEntry): { restore: number; remove: number } {
  const restore = (entry.snapshotBefore ?? []).reduce((s, b) => s + (b.memories?.length ?? 0), 0);
  const remove = (entry.snapshotAfter ?? []).reduce((s, a) => s + (a.createdIds?.length ?? 0), 0);
  return { restore, remove };
}

export function openMemoryUpkeep(m: Model, ctx: Ctx) {
  const bot = agentById(m, m.openId);
  if (!bot) { toast(m, 'Open a bot first.', 'info'); return; }
  const screen = `memory-upkeep:${bot.id}`;
  let pendingProp: MemoryProposal | null = null;
  let selectedId: string | null = null;
  let selected = new Set<number>();

  const safeJournal = () => {
    if (typeof ctx.api.upkeepJournal !== 'function') return Promise.resolve({ entries: [] as UpkeepJournalEntry[] });
    return ctx.api.upkeepJournal(bot.id, 10).catch(() => ({ entries: [] as UpkeepJournalEntry[] }));
  };

  const reload = (m: Model, ctx: Ctx, a: AdminState) => loadRows(
    m, ctx, a,
    Promise.all([ctx.api.memorySettings(), ctx.api.memoryUpkeep(bot.id), safeJournal()]),
    ([settings, view, journal]: [MemorySettings, MemoryUpkeepView, { entries?: UpkeepJournalEntry[] }]) => {
      if (typeof settings?.recall !== 'boolean' || !view?.config || view.config.agentId !== bot.id) {
        pendingProp = null;
        return { rows: [], head: ['Memory settings unavailable. Refresh to try again.'] };
      }
      const cfg = view.config;
      pendingProp = view.pending;
      if (pendingProp) {
        if (selectedId !== pendingProp.id) {
          selectedId = pendingProp.id;
          selected = new Set(pendingProp.ops.map((_, i) => i));
        }
      } else {
        selectedId = null;
        selected = new Set();
      }
      const nextStr = view.nextRunAt ? shortWhen(view.nextRunAt, m.now) : 'off';
      const lastStr = cfg.lastRunAt ? `${cfg.lastStatus ?? 'ok'} (${ago(cfg.lastRunAt, m.now)})` : 'never';
      const head = [
        `Recall: ${settings.recall ? 'on' : 'off'} · Upkeep: ${cfg.enabled ? `on ${cfg.time}` : 'off'} · Next: ${nextStr} · Last: ${sanitizeInline(lastStr)}`,
      ];
      if (cfg.lastError) head.push(`Last error: ${sanitizeInline(cfg.lastError)}`);
      if (pendingProp) head.push(`Pending proposal: ${pendingProp.ops.length} op(s) · ${sanitizeInline(pendingProp.note || 'ready to review')}`);

      // Keep rows 0, 1, and 2.. stable for keyboard workflows and existing tests.
      const rows: AdminRow[] = [
        { id: ':recall', label: `Automatic memory recall: ${settings.recall ? 'on' : 'off'}`, checked: settings.recall, detail: 'enter toggles global recall', data: { recall: settings.recall } },
        { id: ':schedule', label: `Nightly upkeep: ${cfg.enabled ? `on at ${cfg.time}` : `off (${cfg.time})`}`, checked: cfg.enabled, detail: 'enter edits schedule', data: cfg },
      ];
      if (pendingProp?.ops.length) {
        pendingProp.ops.forEach((op, idx) => {
          rows.push({
            id: `op:${idx}`,
            label: opSummary(op),
            detail: sanitizeInline(op.reason ?? ''),
            checked: selected.has(idx),
            tone: op.op === 'archive' ? 'warn' : op.op === 'add' ? 'ok' : undefined,
            data: { idx, op },
          });
        });
      } else {
        rows.push({
          id: ':empty',
          label: 'No pending upkeep proposals · press R to run upkeep',
          tone: 'dim',
        });
      }

      if (m.features.hybridMemory && ('helperProvider' in cfg || 'helperModel' in cfg)) {
        const helperLabel = [cfg.helperProvider, cfg.helperModel].filter(Boolean).join(' / ') || 'primary model';
        rows.push({
          id: ':helper',
          label: `Helper model: ${sanitizeInline(helperLabel)}`,
          detail: 'enter edits helper provider/model',
          data: { provider: cfg.helperProvider ?? '', model: cfg.helperModel ?? '' },
        });
      }
      if (m.features.hybridMemory && typeof cfg.includeShared === 'boolean') {
        rows.push({
          id: ':shared',
          label: `Include shared memories: ${cfg.includeShared ? 'on' : 'off'}`,
          checked: cfg.includeShared,
          detail: 'enter toggles shared scope',
          data: { includeShared: cfg.includeShared },
        });
      }

      const entries = Array.isArray(journal?.entries) ? journal.entries : [];
      for (const entry of entries) {
        const { restore, remove } = journalCounts(entry);
        const stateLabel = entry.undoneAt ? 'undone' : 'z undo';
        rows.push({
          id: `journal:${entry.id}`,
          label: `Journal: ${sanitizeInline(entry.summary || 'Upkeep batch')}`,
          detail: `${ago(entry.appliedAt, m.now)} · ${restore} before / ${remove} added · ${stateLabel}`,
          tone: entry.undoneAt ? 'dim' : undefined,
          data: entry,
        });
      }

      return { rows, head };
    },
  );

  openAdmin(m, ctx, {
    screen,
    title: `Memory upkeep · ${sanitizeInline(bot.name)}`,
    on: ['memory_changed', 'resync'],
    empty: 'No upkeep settings found.',
    keys: [
      {
        keys: ['enter'], label: 'enter', needsRow: true,
        run: (m, ctx, row, a) => {
          if (row!.id === ':recall') {
            run(ctx, ctx.api.putMemorySettings(!row!.data.recall), (m, saved) => {
              toast(m, `Automatic memory recall is now ${saved.recall ? 'on' : 'off'}.`, 'ok');
              reload(m, ctx, a);
            }, (m, e) => toast(m, errText(e), 'error'));
            return;
          }
          if (row!.id === ':schedule') {
            const cfg = row!.data;
            let f!: Overlay;
            form(m, `Upkeep schedule · ${sanitizeInline(bot.name)}`, [
              field('enabled', 'Enabled? (y/n)', cfg.enabled ? 'y' : 'n'),
              field('time', 'Time (HH:MM, 24h)', cfg.time || '03:00', { hint: 'server app timezone' }),
            ], (v) => {
              const time = v.time.trim();
              if (!TIME_RE.test(time)) return formError(m, f, 'Time must be HH:MM (00:00–23:59).');
              const enabled = yes(v.enabled, cfg.enabled);
              if (a.loading || !a.rows.includes(row!)) return formError(m, f, 'Schedule changed. Reopen this form.');
              submitForm(m, ctx, () => ctx.api.putMemoryUpkeep(bot.id, { enabled, time }), (m) => {
                toast(m, enabled ? `Upkeep scheduled at ${time}.` : 'Upkeep switched off.', 'ok');
                reload(m, ctx, a);
              }, (m, e) => formError(m, f, errText(e)));
            }, 'save');
            f = m.overlays[m.overlays.length - 1];
            return;
          }
          if (row!.id === ':helper') {
            editUpkeepHelperModel(m, ctx, {
              agentId: bot.id,
              currentProvider: row!.data.provider,
              currentModel: row!.data.model,
              onSaved: () => reload(m, ctx, a),
            });
            return;
          }
          if (row!.id === ':shared') {
            const next = !row!.data.includeShared;
            run(ctx, ctx.api.putMemoryUpkeep(bot.id, { includeShared: next }), (m) => {
              toast(m, `Include shared memories is now ${next ? 'on' : 'off'}.`, 'ok');
              reload(m, ctx, a);
            }, (m, e) => toast(m, errText(e), 'error'));
            return;
          }
          if (row!.id.startsWith('journal:')) {
            const entry = row!.data as UpkeepJournalEntry;
            const { restore, remove } = journalCounts(entry);
            m.overlays.push({
              kind: 'detail',
              title: 'Upkeep journal entry',
              text: [
                `Summary: ${sanitize(entry.summary || 'Upkeep batch')}`,
                `Applied: ${shortWhen(entry.appliedAt, m.now)}`,
                `Status: ${entry.undoneAt ? `undone (${shortWhen(entry.undoneAt, m.now)})` : 'applied (press z to undo)'}`,
                `Will restore ${restore} memory row(s) and remove ${remove} added row(s).`,
              ].join('\n'),
              scroll: 0,
            });
            return;
          }
          if (row!.id.startsWith('op:')) {
            m.overlays.push({ kind: 'detail', title: `Proposal op #${row!.data.idx + 1}`, text: opDetailText(row!.data.op), scroll: 0 });
          }
        },
      },
      {
        keys: ['space'], label: 'space sel', needsRow: true,
        run: (m, ctx, row, a) => {
          if (row!.id === ':recall') {
            run(ctx, ctx.api.putMemorySettings(!row!.data.recall), (m) => reload(m, ctx, a), (m, e) => toast(m, errText(e), 'error'));
            return;
          }
          if (row!.id === ':shared') {
            const next = !row!.data.includeShared;
            run(ctx, ctx.api.putMemoryUpkeep(bot.id, { includeShared: next }), (m) => reload(m, ctx, a), (m, e) => toast(m, errText(e), 'error'));
            return;
          }
          if (row!.id.startsWith('op:')) {
            const idx: number = row!.data.idx;
            if (selected.has(idx)) selected.delete(idx); else selected.add(idx);
            row!.checked = selected.has(idx);
          }
        },
      },
      {
        keys: ['R'], label: 'R run', needsRow: true,
        run: (m, ctx, _row, a) => {
          toast(m, `Running memory upkeep for ${sanitizeInline(bot.name)}…`, 'info');
          run(ctx, ctx.api.runMemoryUpkeep(bot.id), (m, res) => {
            const note = sanitizeInline(res.note || (res.proposal ? `${res.proposal.ops.length} op(s) proposed.` : 'No changes proposed.'));
            toast(m, note, 'ok');
            reload(m, ctx, a);
          }, (m, e) => toast(m, `Upkeep failed: ${errText(e)}`, 'error'));
        },
      },
      {
        keys: ['a'], label: 'a apply', needsRow: true,
        run: (m, ctx, _row, a) => {
          if (!pendingProp) { toast(m, 'No pending proposal to apply.', 'info'); return; }
          const ops = Array.from(selected).sort((x, y) => x - y);
          if (!ops.length) { toast(m, 'Select at least one op with space.', 'info'); return; }
          const propId = pendingProp.id;
          confirm(m, `Apply ${ops.length} memory op(s)?`, `${ops.length} of ${pendingProp.ops.length} proposed changes will be applied to ${sanitizeInline(bot.name)}'s memory.`, () => {
            if (a.loading || a.error || pendingProp?.id !== propId || !a.rows.length) return toast(m, 'Review the current proposal first.');
            run(ctx, ctx.api.applyMemoryProposal(propId, ops), (m) => {
              toast(m, `Applied ${ops.length} op(s).`, 'ok');
              if (m.view === 'memory') loadPanel(m, ctx);
              reload(m, ctx, a);
            }, (m, e) => toast(m, `Apply failed: ${errText(e)}`, 'error'));
          });
        },
      },
      {
        keys: ['x'], label: 'x drop', needsRow: true,
        run: (m, ctx, _row, a) => {
          if (!pendingProp) { toast(m, 'No pending proposal to dismiss.', 'info'); return; }
          const propId = pendingProp.id;
          confirm(m, 'Dismiss this proposal?', 'The pending memory upkeep proposal will be discarded without changing any memories.', () => {
            if (a.loading || a.error || pendingProp?.id !== propId || !a.rows.length) return toast(m, 'Review the current proposal first.');
            run(ctx, ctx.api.dismissMemoryProposal(propId), (m) => {
              toast(m, 'Proposal dismissed.', 'ok');
              reload(m, ctx, a);
            }, (m, e) => toast(m, `Dismiss failed: ${errText(e)}`, 'error'));
          }, true);
        },
      },
      {
        keys: ['z'], label: 'z undo', needsRow: true,
        run: (m, ctx, row, a) => {
          if (!row!.id.startsWith('journal:')) {
            toast(m, 'Select a journal entry to undo.', 'info');
            return;
          }
          const entry = row!.data as UpkeepJournalEntry;
          if (entry.undoneAt) {
            toast(m, 'This journal entry is already undone.', 'info');
            return;
          }
          const { restore, remove } = journalCounts(entry);
          confirm(
            m,
            'Undo upkeep batch?',
            `Restore ${restore} previous memory row(s) and remove ${remove} added note(s) from "${sanitizeInline(entry.summary || 'Upkeep batch')}"? Manual edits after apply will be reverted.`,
            () => {
              if (a.loading || !a.rows.includes(row!)) return toast(m, 'Review the current journal entry first.');
              run(ctx, ctx.api.undoUpkeepJournal(entry.id), (m, res) => {
                toast(m, `Undone: restored ${res.restored}, removed ${res.removed}.`, 'ok');
                if (m.view === 'memory') loadPanel(m, ctx);
                reload(m, ctx, a);
              }, (m, e) => toast(m, `Undo failed: ${errText(e)}`, 'error'));
            },
            true,
          );
        },
      },
    ],
    reload,
  });
}

export function exportMemoryMd(m: Model, ctx: Ctx) {
  const bot = agentById(m, m.openId);
  const defScope = bot ? 'bot' : 'shared';
  const defPath = bot ? `./MEMORY-${slug(bot.name)}.md` : './MEMORY.shared.md';
  let f!: Overlay;
  form(m, 'Export MEMORY.md', [
    field('path', 'Save to', defPath, { hint: 'a new file; an existing one is never overwritten' }),
    field('scope', 'Scope (bot / shared)', defScope, { hint: bot ? `bot = ${sanitizeInline(bot.name)} only` : 'shared = every bot' }),
  ], (v) => {
    const file = v.path.trim();
    if (!file) return formError(m, f, 'Give a file path.');
    const scope = v.scope.trim().toLowerCase() || defScope;
    if (scope !== 'bot' && scope !== 'shared') return formError(m, f, 'Scope must be bot or shared.');
    if (scope === 'bot' && !bot) return formError(m, f, 'Open a bot first to export bot-only memory.');
    const opts = scope === 'bot' ? { agentId: bot!.id, scope: 'agent' as const } : { scope: 'shared' as const };
    toast(m, 'Exporting MEMORY.md…', 'info');
    run(ctx, ctx.api.exportMemoryMd(opts).then((buf) => ctx.writeBytes(file, buf).then((p) => ({ p, size: buf.length }))), (m, r) => {
      popForm(m, f);
      toast(m, `Saved ${Math.ceil(r.size / 1024)} KB to ${sanitizeInline(r.p)}.`, 'ok');
    }, (m, e) => formError(m, f, /EEXIST/.test(errText(e)) ? 'That file exists. Pick a new name.' : is404(e) ? 'This server has no MEMORY.md export. Update Maestro.' : errText(e)));
  }, 'export');
  f = m.overlays[m.overlays.length - 1];
}

export function importMemoryMd(m: Model, ctx: Ctx) {
  const bot = agentById(m, m.openId);
  const defScope = bot ? 'bot' : 'shared';
  let f!: Overlay;
  form(m, 'Import MEMORY.md', [
    field('path', 'File path', '', { hint: 'a MEMORY.md file (<= 2 MB)' }),
    field('scope', 'Scope (bot / shared)', defScope, { hint: bot ? `bot = ${sanitizeInline(bot.name)}` : 'shared = every bot' }),
    field('mode', 'Mode (merge / replace)', 'merge', { hint: 'replace deletes existing memories in scope' }),
  ], (v) => {
    const file = v.path.trim().replace(/^['"]|['"]$/g, '');
    if (!file) return formError(m, f, 'Give the MEMORY.md file to import.');
    const scope = v.scope.trim().toLowerCase() || defScope;
    if (scope !== 'bot' && scope !== 'shared') return formError(m, f, 'Scope must be bot or shared.');
    if (scope === 'bot' && !bot) return formError(m, f, 'Open a bot first to import bot-only memory.');
    const mode = v.mode.trim().toLowerCase() || 'merge';
    if (mode !== 'merge' && mode !== 'replace') return formError(m, f, 'Mode must be merge or replace.');
    const agentId = scope === 'bot' ? bot!.id : null;

    run(ctx, ctx.readBytes(file, MAX_MEMORY_MD_BYTES), (m, buf) => {
      if (!m.overlays.includes(f)) return;
      if (!buf.length) return formError(m, f, 'That file is empty.');
      const markdown = buf.toString('utf8');
      run(ctx, ctx.api.importMemoryMd({ markdown, agentId, mode, dryRun: true }), (m, pre) => {
        if (!m.overlays.includes(f)) return;
        const summary = [
          `File: ${sanitizeInline(path.basename(file))}`,
          `Scope: ${scope === 'bot' ? sanitizeInline(bot!.name) : 'shared (all bots)'} · Mode: ${mode}`,
          `Parsed: ${pre.parsed} · Add: ${pre.added ?? 0} · Skip: ${pre.skipped ?? 0}${pre.removed ? ` · Remove: ${pre.removed}` : ''}`,
        ].join('\n');
        confirm(m, `Import ${sanitizeInline(path.basename(file))}?`, summary, () => {
          run(ctx, ctx.api.importMemoryMd({ markdown, agentId, mode, dryRun: false }), (m, res) => {
            popForm(m, f);
            toast(m, `Imported ${res.added ?? 0} memories (${res.skipped ?? 0} skipped).`, 'ok');
            if (m.view === 'memory') loadPanel(m, ctx);
          }, (m, e) => toast(m, `Import failed: ${errText(e)}`, 'error'));
        }, mode === 'replace');
      }, (m, e) => formError(m, f, is404(e) ? 'This server has no MEMORY.md import. Update Maestro.' : errText(e)));
    }, (m, e) => formError(m, f, `Can't read that file: ${errText(e)}`));
  }, 'preview');
  f = m.overlays[m.overlays.length - 1];
}
