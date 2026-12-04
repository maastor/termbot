import type { Frame, Rect } from '../term/frame.js';
import type { Line, Style } from '../term/style.js';
import { truncate, width } from '../term/width.js';
import type { Model } from '../state/model.js';
import { ago, bytes, shortWhen } from './format.js';
import { renderMarkdown } from './markdown.js';
import { ascii, drawHeader, drawTabs } from './view.js';
import { clipLine, wrap } from './wrap.js';

const C = (c: string) => c || undefined;

export interface PanelItem { key: string; cols: Line; detail: string; markdown?: boolean }

/** The rows of the current panel; update.ts uses the same list for actions on the selection. */
export function panelItems(m: Model): PanelItem[] {
  const t = m.theme;
  const dim: Style = { fg: C(t.dim) };
  const a = ascii(m);
  const agentName = (id: string | null) => (id ? m.agents.find((x) => x.id === id)?.name ?? 'deleted bot' : 'all bots');
  switch (m.view) {
    case 'tasks': return (m.panels.tasks ?? []).filter((x) => !m.openId || x.agentId === m.openId).map((x) => ({
      key: x.id,
      cols: [{ text: `${statusIcon(x.status, a)} `, style: { fg: C(x.status === 'error' ? t.err : x.status === 'done' ? t.ok : x.status === 'running' ? t.running : t.dim) } }, { text: x.title || x.prompt.slice(0, 60), style: { fg: C(t.strong) } }, { text: `  ${x.status} · ${shortWhen(x.createdAt, m.now)}`, style: dim }],
      detail: `**${x.title}**  \nStatus: ${x.status}${x.finishedAt ? ` · finished ${ago(x.finishedAt, m.now)}` : ''}\n\n**Prompt**\n\n${x.prompt}\n\n**Result**\n\n${x.result || '_(none yet)_'}`, markdown: true,
    }));
    case 'routines': return (m.panels.routines ?? []).filter((x) => !m.openId || x.agentId === m.openId).map((x) => ({
      key: x.id,
      cols: [{ text: x.enabled ? (a ? '[on]  ' : '● ') : (a ? '[off] ' : '○ '), style: { fg: C(x.enabled ? t.ok : t.faint) } }, { text: x.name, style: { fg: C(t.strong) } }, { text: `  ${x.cron}`, style: { fg: C(t.accent2) } }, { text: `  ${x.running ? 'running' : x.nextRunAt ? `next ${ago(x.nextRunAt, m.now)}` : 'paused'}${x.lastRunAt ? ` · last ${ago(x.lastRunAt, m.now)}` : ''}`, style: dim }],
      detail: `**${x.name}** \`${x.cron}\` — ${x.enabled ? 'enabled' : 'disabled'}\n\n${x.prompt}`, markdown: true,
    }));
    case 'memory': return (m.panels.memory ?? []).map((x) => ({
      key: x.id,
      cols: [{ text: a ? '* ' : '✦ ', style: { fg: C(t.accent2) } }, { text: x.content.replace(/\s+/g, ' '), style: { fg: C(t.fg) } }, { text: `  ${agentName(x.agentId)} · ${shortWhen(x.createdAt, m.now)}`, style: dim }],
      detail: x.content,
    }));
    case 'skills': return (m.panels.skills ?? []).map((x) => ({
      key: x.name,
      cols: [{ text: a ? '# ' : '◆ ', style: { fg: C(t.accent) } }, { text: x.name, style: { fg: C(t.strong), bold: true } }, { text: `  ${x.description}`, style: dim }],
      detail: x.body, markdown: true,
    }));
    case 'files': {
      const v = m.panels.files;
      if (!v) return [];
      if (v.type === 'file') return [{ key: v.path, cols: [{ text: v.path, style: { fg: C(t.strong) } }], detail: v.notice ? `${v.notice}\n\n${v.content}` : v.content }];
      return v.entries.map((e) => ({
        key: e.name,
        cols: [{ text: e.dir ? (a ? 'd ' : '▸ ') : '  ', style: { fg: C(t.accent) } }, { text: e.name + (e.dir ? '/' : ''), style: { fg: C(e.dir ? t.accent : t.fg), bold: e.dir } }, { text: e.dir ? '' : `  ${bytes(e.size)}`, style: dim }, { text: `  ${shortWhen(e.mtime, m.now)}`, style: { fg: C(t.faint) } }],
        detail: '',
      }));
    }
    case 'settings': {
      const p = m.panels.providers;
      if (!p) return [];
      return p.providers.map((x) => {
        const isDefault = p.default.provider === x.id;
        const ready = !x.needsKey || x.keySet;
        return {
          key: x.id,
          cols: [{ text: isDefault ? (a ? '* ' : '★ ') : '  ', style: { fg: C(t.star) } }, { text: x.label, style: { fg: C(t.strong), bold: isDefault } }, { text: `  ${ready ? (x.needsKey ? `key ${x.keyHint ?? 'set'}${x.keySource === 'env' ? ' (env)' : ''}` : 'no key needed') : 'no key'}`, style: { fg: C(ready ? t.ok : t.warn) } }, ...(isDefault ? [{ text: `  default · ${p.default.model || 'default model'}`, style: dim }] : [])],
          detail: '',
        };
      });
    }
    default: return [];
  }
}

const statusIcon = (s: string, a: boolean) => (s === 'done' ? (a ? 'v' : '✓') : s === 'error' ? (a ? 'x' : '✕') : s === 'running' ? (a ? '*' : '●') : s === 'queued' ? (a ? '.' : '◌') : (a ? '-' : '○'));

const TITLES = { tasks: 'Background tasks', routines: 'Routines', memory: 'Memory', skills: 'Skills', files: 'Workspace files', settings: 'Providers', chat: '' } as const;
const EMPTY = { tasks: 'No background tasks. n starts one (the bot works on it in the background).', routines: 'No routines. n schedules a prompt with cron, e.g. 0 9 * * 1-5.', memory: 'Nothing remembered yet. n adds a fact every bot can recall.', skills: 'No skills. n creates one (a Markdown playbook bots can load).', files: 'This folder is empty.', settings: 'Loading providers…', chat: '' } as const;

export function drawPanel(f: Frame, m: Model, r: Rect, headerH: number) {
  const t = m.theme;
  const agent = m.agents.find((a) => a.id === m.openId);
  if (agent) drawHeader(f, m, { x: r.x, y: r.y, w: r.w, h: headerH }, agent, headerH === 7);
  drawTabs(f, m, r, r.y + headerH);
  const x = r.x + 2, w = r.w - 4;
  let y = r.y + headerH + 2;
  const scope = (m.view === 'tasks' || m.view === 'routines') && agent ? ` · ${agent.name}` : '';
  const title = m.view === 'files' && m.panels.files ? `${TITLES.files}  ${m.panels.files.path}` : TITLES[m.view] + scope;
  f.text(x, y, truncate(title, w), { fg: C(t.strong), bold: true });
  if (m.panels.loading) f.text(x + w - 9, y, 'loading…', { fg: C(t.dim) });
  y += 2;
  if (m.panels.error) { for (const l of wrap([{ text: m.panels.error, style: { fg: C(t.err) } }], w)) f.line(x, y++, l, w); return; }
  const items = panelItems(m);
  const bottom = r.y + r.h;
  if (m.view === 'settings' && m.panels.settings) {
    const s = m.panels.settings;
    const facts: [string, string][] = [['Default', `${s.provider}${s.model ? ` · ${s.model}` : ''}`], ['Shell approval', s.shellApproval], ['Timezone', s.timezone], ['Max steps', String(s.maxSteps)], ['Workspace', s.workspaceDir], ['Server', `${m.conn.url}  v${m.conn.health?.version ?? '?'}`]];
    for (const [k, v] of facts) { f.line(x, y++, [{ text: k.padEnd(16), style: { fg: C(t.dim) } }, { text: v, style: { fg: C(t.fg) } }], w); }
    y++;
  }
  if (m.view === 'files' && m.panels.files?.type === 'file') {
    const v = m.panels.files;
    const lines = (v.notice ? `${v.notice}\n` : '') + v.content;
    const all = lines.split('\n').flatMap((s) => wrap([{ text: s || ' ', style: { fg: C(t.codeFg), bg: C(t.codeBg) } }], w));
    const start = Math.min(m.panels.scroll, Math.max(0, all.length - (bottom - y)));
    for (let i = 0; y < bottom && start + i < all.length; i++) f.line(x, y++, all[start + i], w);
    return;
  }
  if (!items.length && !m.panels.loading) { for (const l of wrap([{ text: EMPTY[m.view], style: { fg: C(t.dim) } }], w)) f.line(x, y++, l, w); return; }
  const idx = Math.min(m.panels.idx, items.length - 1);
  const detail = items[idx]?.detail;
  const listH = Math.max(3, detail ? Math.floor((bottom - y) * 0.55) : bottom - y);
  const start = Math.max(0, Math.min(idx - Math.floor(listH / 2), items.length - listH));
  for (let i = 0; i < listH && start + i < items.length; i++) {
    const it = items[start + i];
    const sel = start + i === idx;
    const st: Style | undefined = sel ? (t.name === 'mono' ? { inverse: true } : { bg: C(t.selBg) }) : undefined;
    if (st) f.fill({ x: x - 1, y, w: w + 2, h: 1 }, st);
    f.line(x, y, clipLine(it.cols, w), w, sel ? { ...st } : undefined);
    y++;
  }
  if (detail && bottom - y > 3) {
    y++;
    f.text(x, y++, (ascii(m) ? '-' : '─').repeat(w), { fg: C(t.rule) });
    const lines = items[idx].markdown ? renderMarkdown(detail, w, { theme: t, ascii: ascii(m) }).lines : detail.split('\n').flatMap((s) => wrap([{ text: s || ' ', style: { fg: C(t.fg) } }], w));
    for (const l of lines) { if (y >= bottom) break; f.line(x, y++, l, w); }
  }
  void width;
}
