/**
 * Memory recall toggle, per-bot nightly upkeep (schedule, run, proposal review/apply/dismiss),
 * and MEMORY.md export/import with mandatory dry-run preview.
 */
import path from 'node:path';
import type { MemoryProposal, MemoryProposalOp, MemoryUpkeepView } from '../api/types.js';
import { ApiError } from '../api/client.js';
import { sanitize, sanitizeInline } from '../term/width.js';
import { ago, shortWhen } from '../ui/format.js';
import { adminOverlay, loadRows, openAdmin } from './admin.js';
import { oldServer, yes } from './manage.js';
import type { AdminRow, AdminState, Model, Overlay } from './model.js';
import { agentById, confirm, errText, field, form, loadPanel, run, toast, type Ctx } from './update.js';

const MAX_MEMORY_MD_BYTES = 2 * 1024 * 1024;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const formError = (m: Model, f: Overlay, text: string) => { if (f.kind === 'form' && m.overlays.includes(f)) f.error = text; };
const popForm = (m: Model, f: Overlay) => { const i = m.overlays.indexOf(f); if (i >= 0) m.overlays.splice(i, 1); };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'bot';
const is404 = (e: unknown) => e instanceof ApiError && e.status === 404;

export function toggleMemoryRecall(m: Model, ctx: Ctx) {
  run(ctx, ctx.api.memorySettings(), (m, cur) => {
    const next = !cur.recall;
    run(ctx, ctx.api.putMemorySettings(next), (m, saved) => {
      toast(m, `Automatic memory recall is now ${saved.recall ? 'on' : 'off'}.`, 'ok');
      const a = adminOverlay(m);
      if (a?.screen.startsWith('memory-upkeep:')) a.reload?.(m, ctx, a);
    }, (m, e) => (is404(e) ? oldServer(m, 'memory recall settings') : toast(m, errText(e), 'error')));
  }, (m, e) => (is404(e) ? oldServer(m, 'memory recall settings') : toast(m, errText(e), 'error')));
}

function opSummary(op: MemoryProposalOp): string {
  const target = op.content ? sanitizeInline(op.content) : op.before?.[0]?.content ? sanitizeInline(op.before[0].content) : '';
  const typeTag = op.type ? ` [${op.type}]` : '';
  return `${op.op}${typeTag}${target ? `: ${target}` : ''}`;
}

function opDetailText(op: MemoryProposalOp): string {
  const lines: string[] = [`Operation: ${op.op}${op.type ? ` (${op.type})` : ''}`];
  if (op.reason) lines.push(`Reason: ${sanitize(op.reason)}`);
  if (op.before?.length) {
    lines.push('', '--- Before ---');
    for (const b of op.before) lines.push(`[${sanitizeInline(b.type)}] ${sanitize(b.content)}`);
  }
  if (op.content) {
    lines.push('', '--- After ---', sanitize(op.content));
  }
  return lines.join('\n');
}

export function openMemoryUpkeep(m: Model, ctx: Ctx) {
  const bot = agentById(m, m.openId);
  if (!bot) { toast(m, 'Open a bot first.', 'info'); return; }
  const screen = `memory-upkeep:${bot.id}`;
  let pendingProp: MemoryProposal | null = null;
  let selectedId: string | null = null;
  let selected = new Set<number>();

  const reload = (m: Model, ctx: Ctx, a: AdminState) => loadRows(
    m, ctx, a,
    Promise.all([ctx.api.memorySettings(), ctx.api.memoryUpkeep(bot.id)]),
    ([settings, view]: [{ recall: boolean }, MemoryUpkeepView]) => {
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
      return { rows, head };
    },
  );

  openAdmin(m, ctx, {
    screen,
    title: `Memory upkeep · ${sanitizeInline(bot.name)}`,
    on: ['memory_changed'],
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
              run(ctx, ctx.api.putMemoryUpkeep(bot.id, { enabled, time }), (m) => {
                popForm(m, f);
                toast(m, enabled ? `Upkeep scheduled at ${time}.` : 'Upkeep switched off.', 'ok');
                reload(m, ctx, a);
              }, (m, e) => formError(m, f, errText(e)));
            }, 'save');
            f = m.overlays[m.overlays.length - 1];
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
          if (row!.id.startsWith('op:')) {
            const idx: number = row!.data.idx;
            if (selected.has(idx)) selected.delete(idx); else selected.add(idx);
            row!.checked = selected.has(idx);
          }
        },
      },
      {
        keys: ['R'], label: 'R run',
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
        keys: ['a'], label: 'a apply',
        run: (m, ctx, _row, a) => {
          if (!pendingProp) { toast(m, 'No pending proposal to apply.', 'info'); return; }
          const ops = Array.from(selected).sort((x, y) => x - y);
          if (!ops.length) { toast(m, 'Select at least one op with space.', 'info'); return; }
          const propId = pendingProp.id;
          confirm(m, `Apply ${ops.length} memory op(s)?`, `${ops.length} of ${pendingProp.ops.length} proposed changes will be applied to ${sanitizeInline(bot.name)}'s memory.`, () => {
            run(ctx, ctx.api.applyMemoryProposal(propId, ops), (m) => {
              toast(m, `Applied ${ops.length} op(s).`, 'ok');
              if (m.view === 'memory') loadPanel(m, ctx);
              reload(m, ctx, a);
            }, (m, e) => toast(m, `Apply failed: ${errText(e)}`, 'error'));
          });
        },
      },
      {
        keys: ['x'], label: 'x drop',
        run: (m, ctx, _row, a) => {
          if (!pendingProp) { toast(m, 'No pending proposal to dismiss.', 'info'); return; }
          const propId = pendingProp.id;
          confirm(m, 'Dismiss this proposal?', 'The pending memory upkeep proposal will be discarded without changing any memories.', () => {
            run(ctx, ctx.api.dismissMemoryProposal(propId), (m) => {
              toast(m, 'Proposal dismissed.', 'ok');
              reload(m, ctx, a);
            }, (m, e) => toast(m, `Dismiss failed: ${errText(e)}`, 'error'));
          }, true);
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
