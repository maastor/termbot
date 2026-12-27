import type { Frame, Rect } from '../term/frame.js';
import type { Line, Style } from '../term/style.js';
import { sanitizeInline, truncate, width } from '../term/width.js';
import type { MemoryBudget } from '../api/types.js';
import type { Model } from '../state/model.js';
import type { Theme } from './theme.js';
import { isChatRunning, routineChatLabel, sideChatsForAgent } from '../state/chats.js';
import { routineEventTriggerSummary, routineTriggersDetail } from '../state/triggers.js';
import { cliStatusText, formatFailoverTarget, formatProviderDefault, isCliSignedOut, SETTINGS_SCREENS } from '../state/apikeys.js';
import { displayModel, modelSourceLabel, sourceLabel, tokens } from '../state/runsettings.js';
import { updateSettings } from '../update/policy.js';
import { ago, bytes, shortWhen } from './format.js';
import { HIT_Z } from './hits.js';
import { renderMarkdown } from './markdown.js';
import { ascii, drawHeader, drawTabs } from './view.js';
import { clipLine, lineWidth, wrap } from './wrap.js';

const C = (c: string) => c || undefined;

export interface PanelItem { key: string; cols: Line; detail: string; markdown?: boolean; header?: boolean; immediateClick?: boolean }

export function screenAvailable(m: Model, cmd: string): boolean {
  switch (cmd) {
    case 'policy': return m.features.approvalPolicy;
    case 'stored-secrets': return m.features.secrets;
    case 'usage': return m.features.usage;
    case 'rooms': return m.features.rooms;
    case 'tables': return m.features.sharedTables;
    case 'checkins': return m.features.proactiveCheckins;
    case 'worker-defaults': return m.features.workerModel;
    case 'repo-workspaces': return m.features.repositoryWorkspaces;
    default: return true;
  }
}

export function clampPanelIdx(items: PanelItem[], idx: number, dir: 1 | -1 = 1): number {
  if (!items.length) return 0;
  const clamped = Math.max(0, Math.min(idx, items.length - 1));
  if (!items[clamped]?.header) return clamped;
  for (let i = clamped + dir; i >= 0 && i < items.length; i += dir) if (!items[i].header) return i;
  for (let i = clamped - dir; i >= 0 && i < items.length; i -= dir) if (!items[i].header) return i;
  return clamped;
}

export function stepPanelIdx(items: PanelItem[], idx: number, dir: 1 | -1): number {
  if (!items.length) return 0;
  for (let i = idx + dir; i >= 0 && i < items.length; i += dir) if (!items[i].header) return i;
  return clampPanelIdx(items, idx, dir);
}

function padCell(s: string, w: number): string {
  const t = truncate(s, w);
  return t + ' '.repeat(Math.max(0, w - width(t)));
}

function sideChatColWidths(w: number) {
  const stateW = 13;
  const actW = w >= 48 ? 13 : 10;
  const titleW = Math.max(10, w - actW - stateW - 4);
  return { titleW, actW, stateW };
}

/** The rows of the current panel; update.ts uses the same list for actions on the selection. */
export function panelItems(m: Model, w = 60): PanelItem[] {
  const t = m.theme;
  const dim: Style = { fg: C(t.dim) };
  const a = ascii(m);
  const agentName = (id: string | null) => (id ? m.agents.find((x) => x.id === id)?.name ?? 'deleted bot' : 'all bots');
  switch (m.view) {
    case 'side-chats': {
      const { titleW, actW, stateW } = sideChatColWidths(w);
      return sideChatsForAgent(m, m.openId).map((c) => {
        const ts = c.lastMessageAt ?? c.updatedAt;
        const activity = ts ? ago(ts, m.now) : (a ? '-' : '—');
        const running = isChatRunning(m, c);
        const stateText = running ? (a ? '* running' : '● running') : 'idle';
        return {
          key: c.id,
          immediateClick: true,
          cols: [
            { text: padCell(sanitizeInline(c.title || 'Untitled'), titleW), style: { fg: C(t.strong) } },
            { text: '  ', style: dim },
            { text: padCell(activity, actW), style: dim },
            { text: '  ', style: dim },
            { text: truncate(stateText, stateW), style: running ? { fg: C(t.running), bold: true } : dim },
          ],
          detail: '',
        };
      });
    }
    case 'tasks': return (m.panels.tasks ?? []).filter((x) => !m.openId || x.agentId === m.openId).map((x) => ({
      key: x.id,
      cols: [{ text: `${statusIcon(x.status, a)} `, style: { fg: C(x.status === 'error' ? t.err : x.status === 'done' ? t.ok : x.status === 'running' ? t.running : t.dim) } }, { text: x.title || x.prompt.slice(0, 60), style: { fg: C(t.strong) } }, { text: `  ${x.status} · ${shortWhen(x.createdAt, m.now)}`, style: dim }],
      detail: `**${x.title}**  \nStatus: ${x.status}${x.finishedAt ? ` · finished ${ago(x.finishedAt, m.now)}` : ''}\n\n**Prompt**\n\n${x.prompt}\n\n**Result**\n\n${x.result || '_(none yet)_'}`, markdown: true,
    }));
    case 'routines': return (m.panels.routines ?? []).filter((x) => !m.openId || x.agentId === m.openId).map((x) => {
      const chatLabel = m.features.multipleChats && x.chatId && x.chatId !== 'main' ? routineChatLabel(m, x.agentId, x.chatId) : '';
      const triggers = x.triggers ?? m.panels.routineTriggers?.[x.id];
      const eventTrigger = routineEventTriggerSummary(triggers);
      return {
        key: x.id,
        cols: [
          { text: x.enabled ? (a ? '[on]  ' : '● ') : (a ? '[off] ' : '○ '), style: { fg: C(x.enabled ? t.ok : t.faint) } },
          { text: x.name, style: { fg: C(t.strong) } },
          { text: `  ${x.cron || 'no schedule'}`, style: { fg: C(t.accent2) } },
          ...(eventTrigger ? [{ text: `  ${eventTrigger}`, style: { fg: C(t.accent) } }] : []),
          ...(chatLabel ? [{ text: `  ${a ? '->' : '→'} ${chatLabel}`, style: { fg: C(t.accent) } }] : []),
          { text: `  ${x.running ? 'running' : x.nextRunAt ? `next ${ago(x.nextRunAt, m.now)}` : !x.cron ? 'on triggers' : 'paused'}${x.lastRunAt ? ` · last ${ago(x.lastRunAt, m.now)}` : ''}`, style: dim },
        ],
        detail: `**${x.name}** \`${x.cron || 'no schedule'}\` — ${x.enabled ? 'enabled' : 'disabled'}${chatLabel ? `  \nDeliver to: ${chatLabel}` : ''}${routineTriggersDetail(triggers)}\n\n${x.prompt}`, markdown: true,
      };
    });
    case 'memory': return memoryShown(m).map((x) => ({
      key: x.id,
      // identity servers: a type badge, and "shared" for what every bot sees
      cols: [{ text: a ? '* ' : '✦ ', style: { fg: C(t.accent2) } }, ...(x.type ? [{ text: `${x.type} `.padEnd(MEMORY_BADGE_W), style: { fg: C(TYPE_COLOR(m, x.type)) } }] : []), { text: x.content.replace(/\s+/g, ' '), style: { fg: C(t.fg) } }, { text: `  ${x.agentId ? agentName(x.agentId) : x.type ? 'shared' : 'all bots'} · ${shortWhen(x.createdAt, m.now)}`, style: dim }],
      detail: x.content,
    }));
    case 'skills': return (m.panels.skills ?? []).map((x) => ({
      key: x.name,
      cols: [{ text: a ? '# ' : '◆ ', style: { fg: C(x.enabled === false ? t.faint : t.accent) } }, { text: x.name, style: { fg: C(x.enabled === false ? t.faint : t.strong), bold: x.enabled !== false } },
        ...(x.scope ? [{ text: `  ${x.scope === 'bot' ? 'this bot' : x.enabled === false ? 'shared · off' : 'shared'}${x.overridden ? ' · overrides shared' : ''}`, style: { fg: C(x.scope === 'bot' ? t.accent2 : x.enabled === false ? t.warn : t.dim) } }] : []),
        { text: `  ${x.description}`, style: dim }],
      detail: x.body, markdown: true,
    }));
    case 'identity': {
      const v = m.panels.identity;
      if (!v) return [];
      const rows: PanelItem[] = v.files.map((f) => ({
        key: f.file,
        cols: [{ text: f.exists ? (a ? '* ' : '● ') : (a ? '- ' : '○ '), style: { fg: C(f.exists ? t.ok : t.faint) } }, { text: f.file.padEnd(10), style: { fg: C(t.strong), bold: true } },
          { text: f.title.padEnd(16), style: { fg: C(t.fg) } },
          { text: f.source === 'shared' ? 'shared with every bot' : f.source === 'bot' ? `${f.chars.toLocaleString('en-US')} / ${f.cap.toLocaleString('en-US')} chars` : f.required ? 'missing' : 'not set', style: { fg: C(f.chars > f.cap ? t.warn : t.dim) } },
          ...(f.overridesShared ? [{ text: '  overrides the shared one', style: { fg: C(t.accent2) } }] : [])],
        detail: f.content ? f.content : `${f.purpose}\n\nNot written yet. e opens $EDITOR.`, markdown: true,
      }));
      rows.push({ key: ':prompt', cols: [{ text: a ? '> ' : '▸ ', style: { fg: C(t.accent) } }, { text: 'System prompt'.padEnd(26), style: { fg: C(t.strong) } }, { text: `${v.prompt?.chars.toLocaleString('en-US') ?? '?'} chars${v.prompt?.truncated ? ' · cut' : ''}  (enter shows it)`, style: dim }], detail: '' });
      rows.push({ key: ':workspace', cols: [{ text: a ? '> ' : '▸ ', style: { fg: C(t.accent) } }, { text: 'Workspace'.padEnd(26), style: { fg: C(t.strong) } }, { text: `${v.config?.workspace === 'shared' ? 'shared with other bots' : 'its own folder'}  (enter or w switches)`, style: dim }], detail: v.workspaceDir ?? '' });
      const su = v.sharedUser;
      rows.push({ key: ':shared-user', cols: [{ text: a ? '> ' : '▸ ', style: { fg: C(t.accent) } }, { text: 'Shared USER.md'.padEnd(26), style: { fg: C(t.strong) } }, { text: `${su?.exists ? `${(su.chars ?? su.content.length).toLocaleString('en-US')} chars` : 'not set'}  (e edit · h history)`, style: dim }], detail: su?.content || 'Shared user profile seen by every bot. Press e or enter to edit in $EDITOR.', markdown: true });
      rows.push({ key: ':approval', cols: [{ text: a ? '> ' : '▸ ', style: { fg: C(t.accent) } }, { text: 'Self-edit approval'.padEnd(26), style: { fg: C(t.strong) } }, { text: `${v.approval ?? 'soul'}  (enter changes policy)`, style: dim }], detail: '' });
      return rows;
    }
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
      const rows: PanelItem[] = [];
      const bot = m.openId ? m.agents.find((x) => x.id === m.openId) : undefined;
      if (bot) {
        const r = m.runSettings[bot.id];
        rows.push({
          key: ':hdr-bot',
          header: true,
          cols: [{ text: `This bot — ${bot.name}`, style: { fg: C(t.accent), bold: true } }],
          detail: '',
        });
        if (!r?.loaded) {
          rows.push({ key: ':bot-model', immediateClick: true, cols: [{ text: '  Model      ', style: dim }, { text: 'Loading…', style: { fg: C(t.faint) } }], detail: '' });
          rows.push({ key: ':bot-context', immediateClick: true, cols: [{ text: '  Context    ', style: dim }, { text: 'Loading…', style: { fg: C(t.faint) } }], detail: '' });
          rows.push({ key: ':bot-effort', immediateClick: true, cols: [{ text: '  Effort     ', style: dim }, { text: 'Loading…', style: { fg: C(t.faint) } }], detail: '' });
        } else {
          const modSrc = modelSourceLabel(r);
          const shownModel = displayModel(r);
          const modVal = formatProviderDefault(r.provider, shownModel);
          rows.push({
            key: ':bot-model',
            immediateClick: true,
            cols: [
              { text: '  Model      ', style: dim },
              { text: modVal, style: { fg: C(t.strong), bold: true } },
              ...(modSrc ? [{ text: `  (${modSrc})`, style: dim }] : []),
            ],
            detail: '',
          });
          const ctxSrc = sourceLabel(r.windowSource);
          const ctxVal = r.window ? tokens(r.window) : (r.windowSource === 'unknown' || r.windowSource === 'unreported' ? 'unknown' : '—');
          rows.push({
            key: ':bot-context',
            immediateClick: true,
            cols: [
              { text: '  Context    ', style: dim },
              { text: ctxVal, style: { fg: C(t.strong) } },
              ...(ctxSrc ? [{ text: `  (${ctxSrc})`, style: dim }] : []),
            ],
            detail: '',
          });
          const effSrc = r.layered ? sourceLabel(r.sources.effort, r.cliConfigSource) : '';
          const effVal = r.effortSupported ? (r.effort ?? 'default') : (r.layered ? (r.effortNote ?? 'not supported by this model') : 'needs a newer Maestro');
          rows.push({
            key: ':bot-effort',
            immediateClick: true,
            cols: [
              { text: '  Effort     ', style: dim },
              { text: effVal, style: { fg: C(r.effortSupported ? t.strong : t.faint) } },
              ...(r.effortSupported && effSrc ? [{ text: `  (${effSrc})`, style: dim }] : []),
            ],
            detail: '',
          });
          if (r.layered) {
            rows.push({
              key: ':bot-scope',
              immediateClick: true,
              cols: [
                { text: '  Applies to ', style: dim },
                { text: r.scope === 'chat' ? 'This chat only' : 'This bot (all chats)', style: { fg: C(t.accent2), bold: true } },
                { text: '  (click or enter to toggle)', style: { fg: C(t.faint) } },
              ],
              detail: '',
            });
          }
        }
      }
      const p = m.panels.providers;
      if (p) {
        if (bot) {
          rows.push({
            key: ':hdr-global',
            header: true,
            cols: [{ text: 'Global providers & keys', style: { fg: C(t.accent), bold: true } }],
            detail: '',
          });
        }
        const cliById = new Map((m.panels.clis ?? []).map((c) => [c.id, c]));
        for (const x of p.providers) {
          const isDefault = p.default.provider === x.id;
          const isMock = x.kind === 'mock' || x.id === 'mock';
          const cli = cliById.get(x.id);
          const ready = cli ? !!cli.installed && !isCliSignedOut(cli) : !isMock && (!x.needsKey || x.keySet);
          const status = cli
            ? cliStatusText(cli)
            : isMock
              ? 'offline demo'
              : ready
                ? (x.needsKey ? `key ${x.keyHint ?? 'set'}${x.keySource === 'env' ? ' (env)' : ''}` : 'no key needed')
                : 'no key';
          const hint = cli
            ? (!cli.installed && cli.install ? `  (${cli.install})` : isCliSignedOut(cli) && cli.login ? `  (${cli.login})` : '')
            : x.needsKey
              ? (x.keySet && x.keySource !== 'env' ? '  (K update · x clear)' : x.keySet ? '  (K override)' : '  (K set key)')
              : '';
          const defaultText = isMock || p.default.model === x.id
            ? '  default'
            : `  default · ${p.default.model || 'default model'}`;
          rows.push({
            key: x.id,
            cols: [
              { text: isDefault ? (a ? '* ' : '★ ') : '  ', style: { fg: C(t.star) } },
              { text: x.label, style: { fg: C(t.strong), bold: isDefault } },
              { text: `  ${status}`, style: { fg: C(ready ? t.ok : t.warn) } },
              ...(isDefault ? [{ text: defaultText, style: dim }] : []),
              ...(hint ? [{ text: hint, style: { fg: C(t.faint) } }] : []),
            ],
            detail: '',
          });
        }
      }
      if (m.panels.settings) {
        const fo = formatFailoverTarget(m.panels.settings.failoverProvider, m.panels.settings.failoverModel, a);
        const foOn = fo !== 'off';
        rows.push({
          key: ':failover',
          immediateClick: true,
          cols: [
            { text: '  Failover   ', style: dim },
            { text: fo, style: { fg: C(foOn ? t.strong : t.faint), bold: foOn } },
            { text: '  (enter to edit)', style: { fg: C(t.faint) } },
          ],
          detail: '',
        });
      }
      rows.push({
        key: ':hdr-admin',
        header: true,
        cols: [{ text: 'Screens & administration', style: { fg: C(t.accent), bold: true } }],
        detail: '',
      });
      for (const sc of SETTINGS_SCREENS) {
        const enabled = screenAvailable(m, sc.cmd);
        const telemetrySuffix = sc.key === ':open-telemetry' && typeof m.panels.settings?.telemetryEnabled === 'boolean'
          ? ` · ${m.panels.settings.telemetryEnabled ? 'on' : 'off'}`
          : '';
        rows.push({
          key: sc.key,
          header: !enabled,
          immediateClick: enabled,
          cols: [
            { text: !enabled ? '  ' : a ? '- ' : '· ', style: { fg: C(t.accent) } },
            { text: sc.label.padEnd(11), style: { fg: C(t.strong), bold: true } },
            { text: enabled ? `${sc.desc}${telemetrySuffix}` : 'Unavailable on this server', style: dim },
            ...(enabled && sc.shortcut ? [{ text: `  (${sc.shortcut})`, style: { fg: C(t.faint) } }] : []),
          ],
          detail: '',
        });
      }
      const embMode = m.panels.memSettings?.embeddings?.mode;
      const helperCfg = m.panels.memSettings?.helperModel;
      if (embMode || helperCfg || m.features.hybridMemory) rows.push({
        key: ':hdr-memory',
        header: true,
        cols: [{ text: embMode || helperCfg ? 'Memory & embeddings' : 'Memory settings unavailable', style: { fg: C(t.accent), bold: true } }],
        detail: '',
      });
      const helperLabel = [helperCfg?.provider, helperCfg?.model].filter(Boolean).join(' / ') || 'primary model';
      if (embMode) rows.push({
        key: ':mem-embeddings',
        immediateClick: true,
        cols: [
          { text: '  Memory embeddings ', style: dim },
          { text: embMode, style: { fg: C(embMode === 'openai' || embMode === 'gemini' ? t.warn : t.strong), bold: true } },
          { text: embMode === 'local' ? '  (offline)' : embMode === 'local-http' ? '  (HTTP endpoint)' : '  (cloud)', style: { fg: C(t.faint) } },
        ],
        detail: '',
      });
      if (helperCfg) rows.push({
        key: ':mem-helper',
        immediateClick: true,
        cols: [
          { text: '  Upkeep helper     ', style: dim },
          { text: helperLabel, style: { fg: C(t.strong) } },
          { text: '  (enter to edit)', style: { fg: C(t.faint) } },
        ],
        detail: '',
      });
      rows.push({
        key: ':hdr-updates',
        header: true,
        cols: [{ text: 'Updates', style: { fg: C(t.accent), bold: true } }],
        detail: '',
      });
      const updates = updateSettings(m.cfg);
      const latest = updates.shouldCheck && (!m.update?.channel || m.update.channel === updates.channel) ? m.update?.latest : undefined;
      const ready = updates.shouldApply && m.update?.status === 'staged';
      rows.push({
        key: ':upd-auto',
        immediateClick: !updates.modeLock,
        cols: [
          { text: '  Auto-update ', style: dim },
          { text: updates.mode, style: { fg: C(t.strong), bold: true } },
          { text: `  (${updates.modeLock ?? `enter: ${updates.nextMode}`})`, style: { fg: C(t.faint) } },
          ...(m.update?.status === 'rolled-back'
            ? [{ text: '  (! rollback)', style: { fg: C(t.warn) } }]
            : latest ? [{ text: `  (${a ? '^' : '↑'} v${latest}${ready ? ' ready' : ''})`, style: { fg: C(ready ? t.ok : t.accent2) } }] : []),
        ],
        detail: '',
      });
      rows.push({
        key: ':upd-channel',
        immediateClick: !updates.channelLock,
        cols: [
          { text: '  Channel     ', style: dim },
          { text: updates.channel, style: { fg: C(t.strong), bold: true } },
          { text: `  (${updates.channelLock ?? `enter: ${updates.nextChannel}`})`, style: { fg: C(t.faint) } },
        ],
        detail: '',
      });
      if (m.localDrafts) {
        rows.push({ key: ':hdr-local', header: true, cols: [{ text: 'This terminal · current server', style: { fg: C(t.accent), bold: true } }], detail: '' });
        rows.push({
          key: ':local-drafts',
          immediateClick: true,
          cols: [
            { text: '  Recover text drafts  ', style: dim },
            { text: m.localDrafts.enabled ? 'on' : 'off', style: { fg: C(t.strong), bold: true } },
            { text: m.localDrafts.enabled ? '  (enter: turn off and erase)' : '  (enter: save locally)', style: dim },
          ],
          detail: '',
        });
      }
      return rows;
    }
    default: return [];
  }
}

const MEMORY_BADGE_W = 11;
const TYPE_COLOR = (m: Model, type: string) => (type === 'preference' ? m.theme.accent2 : type === 'workstream' ? m.theme.warn : type === 'journal' ? m.theme.dim : m.theme.accent);

/** Memories after the type and scope filters (servers without typed memory show everything). */
export function memoryShown(m: Model) {
  const { memType, memScope } = m.panels;
  return (m.panels.memory ?? []).filter((x) => (!m.features.identity || memType === 'all' || x.type === memType) && (memScope === 'all' || (memScope === 'shared' ? !x.agentId : !!m.openId && x.agentId === m.openId)));
}

const statusIcon = (s: string, a: boolean) => (s === 'done' ? (a ? 'v' : '✓') : s === 'error' ? (a ? 'x' : '✕') : s === 'running' ? (a ? '*' : '●') : s === 'queued' ? (a ? '.' : '◌') : (a ? '-' : '○'));

const TITLES = { 'side-chats': 'Side chats', tasks: 'Background tasks', routines: 'Routines', memory: 'Memory', skills: 'Skills', files: 'Workspace files', settings: 'Providers', identity: 'Identity', chat: '' } as const;
const EMPTY = { 'side-chats': 'No side chats yet', tasks: 'No background tasks. n starts one (the bot works on it in the background).', routines: 'No routines. n schedules a prompt with cron, e.g. 0 9 * * 1-5.', memory: 'Nothing remembered yet. n adds a fact every bot can recall.', skills: 'No skills. n creates one (a Markdown playbook bots can load).', files: 'This folder is empty.', settings: 'Loading providers…', identity: 'Loading the identity files…', chat: '' } as const;

const fmtCapK = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)}k` : String(Math.max(0, Math.round(n))));
const toPrintableAscii = (s: string) => s.replace(/[^\x20-\x7e]/g, '?');
const clipSafe = (line: Line, maxW: number, isAscii: boolean): Line => {
  const safe = isAscii ? line.map((sp) => ({ ...sp, text: toPrintableAscii(sp.text) })) : line;
  const targetW = Math.max(0, Math.floor(maxW));
  if (lineWidth(safe) <= targetW) return safe;
  if (!isAscii) return clipLine(safe, targetW);
  if (targetW === 0) return [];
  const clipped = clipLine(safe, targetW);
  return clipped.map((sp) => ({ ...sp, text: sp.text.replace(/\u2026/g, '.') }));
};

/** Compact 1-line MEMORY.md & prompt budget gauge, strictly bounded to `w` columns and printable ASCII when `isAscii`. */
export function formatBudgetBar(budget: MemoryBudget, w: number, t: Theme, isAscii: boolean): Line {
  const maxW = Math.max(0, Math.floor(w));
  const promptPct = Number.isFinite(budget.promptPercent) ? Math.max(0, Math.round(budget.promptPercent)) : 0;
  const mdPct = Number.isFinite(budget.mdPercent) ? Math.max(0, Math.round(budget.mdPercent)) : 0;
  const barW = maxW >= 70 ? 10 : maxW >= 56 ? 6 : 0;
  const fill = Math.round(Math.min(100, promptPct) / 100 * barW);
  const fullCh = isAscii ? '#' : '█';
  const emptyCh = isAscii ? '.' : '░';
  const sep = isAscii ? ' | ' : ' · ';
  const color = budget.status === 'overflow' ? t.err : budget.status === 'warn' ? t.warn : t.accent;
  const tag = budget.status === 'overflow' ? ' OVER' : budget.status === 'warn' ? ' WARN' : '';
  const omit = budget.omittedCount > 0 ? ` (-${budget.omittedCount})` : '';
  const raw: Line = [
    { text: 'Prompt ', style: { fg: C(t.dim) } },
    { text: `${promptPct}%`, style: { fg: C(color), bold: true } },
    ...(barW ? [
      { text: ' [', style: { fg: C(t.dim) } },
      { text: fullCh.repeat(fill), style: { fg: C(color) } },
      { text: emptyCh.repeat(barW - fill), style: { fg: C(t.faint) } },
      { text: ']', style: { fg: C(t.dim) } },
    ] : []),
    { text: `${sep}MEMORY.md ${mdPct}%${omit}${tag}`, style: { fg: C(color) } },
    ...(maxW >= 70 ? [{ text: `${sep}${fmtCapK(budget.promptChars)}/${fmtCapK(budget.promptCap)} chars${sep}${budget.mdLines}/${budget.mdLineCap}L`, style: { fg: C(t.dim) } }] : []),
  ];
  return clipSafe(raw, maxW, isAscii);
}

export function drawPanel(f: Frame, m: Model, r: Rect, headerH: number) {
  const t = m.theme;
  f.hits.add(r, { kind: 'chat-body' }, HIT_Z.container);
  const agent = m.agents.find((a) => a.id === m.openId);
  if (agent) drawHeader(f, m, { x: r.x, y: r.y, w: r.w, h: headerH }, agent, headerH === 7);
  drawTabs(f, m, r, r.y + headerH);
  const x = r.x + 2, w = r.w - 4;
  let y = r.y + headerH + 2;
  const memFilter = m.view === 'memory' ? [m.features.identity && m.panels.memType !== 'all' ? m.panels.memType : '', m.panels.memScope === 'bot' ? `only ${agent?.name ?? 'this bot'}` : m.panels.memScope === 'shared' ? 'shared' : ''].filter(Boolean) : [];
  const scope = (m.view === 'side-chats' || m.view === 'tasks' || m.view === 'routines' || m.view === 'identity' || (m.view === 'skills' && m.features.identity)) && agent ? ` · ${agent.name}` : memFilter.length ? ` · ${memFilter.join(' · ')}` : '';
  const title = m.view === 'files' && m.panels.files ? `${TITLES.files}  ${m.panels.files.path}` : TITLES[m.view] + scope;
  f.text(x, y, truncate(title, w), { fg: C(t.strong), bold: true });
  if (m.panels.loading) f.text(x + w - 9, y, 'loading…', { fg: C(t.dim) });
  y += 1;
  if (m.view === 'side-chats') {
    const label = '+ New side chat';
    const shownLabel = truncate(label, w);
    f.text(x, y, shownLabel, { fg: C(t.accent), bold: true });
    f.hits.add({ x, y, w: width(shownLabel), h: 1 }, { kind: 'footer-hint', action: 'new-side-chat' }, HIT_Z.control);
    const hint = '  (n)';
    if (width(shownLabel) + width(hint) <= w) f.text(x + width(shownLabel), y, hint, { fg: C(t.faint) });
  }
  if (m.view === 'memory' && m.panels.memBudget) {
    f.line(x, y, formatBudgetBar(m.panels.memBudget, w, t, ascii(m)), w);
  }
  if (m.view === 'files' && m.panels.files && !m.panels.loading && !m.panels.error) {
    const v = m.panels.files;
    const entry = v.type === 'dir' ? v.entries[m.panels.idx] : null;
    let cursor = x;
    const button = (label: string, action: 'panel-upload' | 'panel-download' | 'panel-up-dir' | 'open' | 'focus-next') => {
      if (cursor + label.length > x + w) return;
      f.text(cursor, y, label, { fg: C(t.accent) });
      f.hits.add({ x: cursor, y, w: label.length, h: 1 }, { kind: 'footer-hint', action }, HIT_Z.control);
      cursor += label.length + 2;
    };
    if (m.focus === 'bots') button('tab focus files', 'focus-next');
    else {
      if (m.conn.state === 'online') {
        button('u upload', 'panel-upload');
        if (v.type === 'file' || (entry && !entry.dir)) button('d download', 'panel-download');
      } else cursor += f.text(x, y, 'offline', { fg: C(t.dim) }) + 2;
      if (entry?.dir) button('enter open folder', 'open');
      if (v.path !== '.') button('h parent', 'panel-up-dir');
    }
  }
  y += 1;
  if (m.panels.error) { for (const l of wrap([{ text: m.panels.error, style: { fg: C(t.err) } }], w)) f.line(x, y++, l, w); return; }
  const items = panelItems(m, w);
  const bottom = r.y + r.h;
  if (m.view === 'settings' && m.panels.settings && bottom - y >= 6) {
    const s = m.panels.settings;
    if (bottom - y <= 15) {
      // Compact 2-line summary for 80x24 so the settings list keeps ample room with zero clipping.
      f.line(x, y++, clipLine([{ text: 'Default ', style: { fg: C(t.dim) } }, { text: formatProviderDefault(s.provider, s.model), style: { fg: C(t.fg) } }, { text: '   Server ', style: { fg: C(t.dim) } }, { text: `${m.conn.url} v${m.conn.health?.version ?? '?'}`, style: { fg: C(t.fg) } }], w), w);
      f.line(x, y++, clipLine([{ text: 'Shell ', style: { fg: C(t.dim) } }, { text: s.shellApproval, style: { fg: C(t.fg) } }, { text: '  TZ ', style: { fg: C(t.dim) } }, { text: s.timezone, style: { fg: C(t.fg) } }, { text: '  Steps ', style: { fg: C(t.dim) } }, { text: String(s.maxSteps), style: { fg: C(t.fg) } }], w), w);
    } else {
      const facts: [string, string][] = [['Default', formatProviderDefault(s.provider, s.model)], ['Shell approval', s.shellApproval], ['Timezone', s.timezone], ['Max steps', String(s.maxSteps)], ['Workspace', s.workspaceDir], ['Server', `${m.conn.url}  v${m.conn.health?.version ?? '?'}`]];
      for (const [k, v] of facts) { f.line(x, y++, [{ text: k.padEnd(16), style: { fg: C(t.dim) } }, { text: v, style: { fg: C(t.fg) } }], w); }
    }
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
  const emptyText = m.view === 'memory' && (m.panels.memory?.length ?? 0) > 0
    ? `Nothing matches this filter. ${m.features.identity ? 'f filters by type, ' : ''}v filters by scope.` : EMPTY[m.view];
  if (!items.length && !m.panels.loading) { for (const l of wrap([{ text: emptyText, style: { fg: C(t.dim) } }], w)) f.line(x, y++, l, w); return; }
  if (m.view === 'side-chats' && items.length > 0 && y < bottom) {
    const { titleW, actW, stateW } = sideChatColWidths(w);
    const hdr: Line = [
      { text: padCell('Title', titleW), style: { fg: C(t.dim), bold: true } },
      { text: '  ', style: { fg: C(t.dim) } },
      { text: padCell('Last activity', actW), style: { fg: C(t.dim), bold: true } },
      { text: '  ', style: { fg: C(t.dim) } },
      { text: truncate('Running state', stateW), style: { fg: C(t.dim), bold: true } },
    ];
    f.line(x, y++, clipLine(hdr, w), w);
  }
  const idx = clampPanelIdx(items, m.panels.idx, 1);
  const detail = items[idx]?.detail;
  const avail = bottom - y;
  const baseListH = detail ? Math.floor(avail * 0.55) : avail;
  const listH = Math.max(3, m.view === 'identity' && detail && items.length <= avail - 5 ? items.length : baseListH);
  const start = Math.max(0, Math.min(idx - Math.floor(listH / 2), items.length - listH));
  for (let i = 0; i < listH && start + i < items.length; i++) {
    const itemIdx = start + i;
    const it = items[itemIdx];
    if (it.header) {
      const clipped = clipLine(it.cols, w);
      f.line(x, y, clipped, w);
      const rw = w - lineWidth(clipped) - 1;
      if (rw > 0) f.text(x + lineWidth(clipped) + 1, y, (ascii(m) ? '-' : '─').repeat(rw), { fg: C(t.rule) });
      y++;
      continue;
    }
    const sel = itemIdx === idx;
    const st: Style | undefined = sel ? (t.name === 'mono' ? { inverse: true, bold: true } : { bg: C(t.selBg), fg: C(t.selFg) }) : undefined;
    if (st) f.fill({ x: x - 1, y, w: w + 2, h: 1 }, st);
    if (sel) f.text(x - 1, y, '>', { ...(st ?? {}), bold: true });
    const line = clipLine(it.cols, w);
    f.line(x, y, st ? line.map(s => ({ ...s, style: { ...s.style, ...st } })) : line, w);
    f.hits.add({ x: x - 1, y, w: w + 2, h: 1 }, { kind: 'panel-row', idx: itemIdx, key: it.key, immediate: it.immediateClick }, HIT_Z.control);
    y++;
  }
  const hiddenBelow = Math.max(0, items.length - (start + listH));
  if (detail && bottom - y > 3) {
    if (hiddenBelow > 0) {
      const cue = ` ${ascii(m) ? 'v' : '↓'} ${hiddenBelow} more `;
      f.text(x + Math.max(0, w - cue.length), y, cue, { fg: C(t.dim) });
    }
    y++;
    f.text(x, y++, (ascii(m) ? '-' : '─').repeat(w), { fg: C(t.rule) });
    const lines = items[idx].markdown ? renderMarkdown(detail, w, { theme: t, ascii: ascii(m) }).lines : detail.split('\n').flatMap((s) => wrap([{ text: s || ' ', style: { fg: C(t.fg) } }], w));
    for (const l of lines) { if (y >= bottom) break; f.line(x, y++, l, w); }
  } else if (hiddenBelow > 0 && y < bottom) {
    const cue = `${ascii(m) ? 'v' : '↓'} ${hiddenBelow} more`;
    f.text(x, y, cue, { fg: C(t.dim) });
  }
  void width;
}
