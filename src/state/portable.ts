/** Bot export / import as .bot.zip (Maestro docs/API.md → export and import). Files move through the Ctx; nothing is printed. */
import path from 'node:path';
import { agentById, confirm, errText, field, form, run, toast, type Ctx } from './update.js';
import type { Model } from './model.js';
import { yes } from './manage.js';

const formError = (m: Model, text: string) => { const top = m.overlays[m.overlays.length - 1]; if (top?.kind === 'form') top.error = text; };
const popForm = (m: Model) => { const i = m.overlays.findIndex((o) => o.kind === 'form'); if (i >= 0) m.overlays.splice(i, 1); };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'bot';

export function exportBot(m: Model, ctx: Ctx) {
  const a = agentById(m, m.openId);
  if (!a) { toast(m, 'Open a bot first.', 'info'); return; }
  form(m, `Export ${a.name}`, [
    field('path', 'Save to', `./${slug(a.name)}.bot.zip`, { hint: 'a new file; an existing one is never overwritten' }),
    field('memory', 'Include memory? (y/n)', 'y'), field('history', 'Include chat history? (y/n)', 'n'), field('workspace', 'Include workspace files? (y/n)', 'n', { hint: 'can be large' }),
  ], (v) => {
    if (!v.path.trim()) return formError(m, 'Give a file path.');
    toast(m, 'Exporting…', 'info');
    run(ctx, ctx.api.exportAgent(a.id, { memory: yes(v.memory, true), history: yes(v.history), workspace: yes(v.workspace) }).then((buf) => ctx.writeBytes(v.path.trim(), buf).then((p) => ({ p, size: buf.length }))), (m, r) => { popForm(m); toast(m, `Saved ${r.size > 1e6 ? `${(r.size / 1e6).toFixed(1)} MB` : `${Math.ceil(r.size / 1e3)} KB`} to ${r.p}. It holds no secrets or keys.`, 'ok'); },
      (m, e) => formError(m, /EEXIST/.test(errText(e)) ? 'That file exists. Pick a new name.' : errText(e)));
  }, 'export');
}

/** Human lines for an import plan, whatever fields the server sends. */
export function planLines(plan: Record<string, any> | undefined): string[] {
  if (!plan || typeof plan !== 'object') return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(plan)) {
    if (v === null || v === undefined || v === '' || v === false || v === 0 || (Array.isArray(v) && !v.length)) continue;
    const label = k.replace(/([A-Z])/g, ' $1').toLowerCase();
    if (Array.isArray(v)) out.push(`${label}: ${v.length}${v.length && v.length <= 6 ? ` (${v.map((x) => (typeof x === 'string' ? x : x?.name ?? '?')).join(', ')})` : ''}`);
    else if (typeof v === 'object') out.push(`${label}: ${Object.entries(v).map(([a, b]) => `${a} ${b}`).join(', ')}`);
    else out.push(`${label}: ${v}`);
  }
  return out;
}

export function importBot(m: Model, ctx: Ctx) {
  form(m, 'Import a bot', [
    field('path', 'File', '', { hint: 'a .bot.zip, an OpenClaw zip, a .tar.gz or a SOUL.md' }),
    field('name', 'New name', '', { hint: 'optional' }),
    field('memory', 'Import memory? (y/n)', 'y'), field('history', 'Import chat history? (y/n)', 'n'), field('workspace', 'Import workspace files? (y/n)', 'y'),
  ], (v) => {
    const file = v.path.trim().replace(/^['"]|['"]$/g, ''); if (!file) return formError(m, 'Give the file to import.');
    const opts = { name: v.name.trim() || undefined, memory: yes(v.memory, true), history: yes(v.history), workspace: yes(v.workspace, true) };
    run(ctx, ctx.readBytes(file), (m, buf) => {
      if (!buf.length) return formError(m, 'That file is empty.');
      run(ctx, ctx.api.importAgent(buf, { ...opts, dryRun: true }), (m, r) => {
        const plan = planLines(r.plan);
        confirm(m, `Import ${path.basename(file)}?`, `${plan.length ? plan.join('\n') : 'Nothing to preview.'}\n\nA new bot is created. Its routines and triggers come in switched off; MCP servers too. Nothing existing is changed.`, () =>
          run(ctx, ctx.api.importAgent(buf, opts), (m, d) => { popForm(m); toast(m, `Imported ${d.agent?.name ?? 'the bot'}.`, 'ok'); if (d.agent) { m.agents = m.agents.some((a) => a.id === d.agent!.id) ? m.agents : [...m.agents, d.agent]; } }, (m, e) => toast(m, `Import failed: ${errText(e)}`, 'error')));
      }, (m, e) => formError(m, errText(e)));
    }, (m, e) => formError(m, `Can't read that file: ${errText(e)}`));
  }, 'preview');
}
