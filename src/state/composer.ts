import type { McpServerView, Skill } from '../api/types.js';
import type { Rect } from '../term/frame.js';
import type { Line, Style } from '../term/style.js';
import { graphemes, gwidth, sanitizeInline, TAB_SPACES } from '../term/width.js';
import type { Theme } from '../ui/theme.js';

export interface MentionTarget {
  id: string;
  name: string;
  title?: string;
  color?: string;
}

export interface MentionToken {
  kind: 'text' | 'mention' | 'mcp';
  text: string;
  start: number;
  end: number;
  agentId?: string;
  isAll?: boolean;
  color?: string;
}

export type TriggerKind = 'mention' | 'slash' | 'skill' | 'mcp';

export interface ComposerTrigger {
  kind: TriggerKind;
  start: number;
  end: number;
  query: string;
}

export interface ComposerPopupItem {
  id: string;
  kind: 'cmd' | 'mention' | 'skill' | 'mcp';
  group: 'Commands' | 'Agents' | 'Skills' | 'MCP';
  label: string;
  description: string;
  badge?: string;
  usage: string;
  insertText: string;
  color?: string;
  isAll?: boolean;
}

export interface SlashCommandDef {
  name: string;
  description: string;
  usage: string;
  insertText: string;
}

export const sideCommand = /^\s*\/btw(?:\s+|$)/i;

export function termbotSlashCommands(opts: { multipleChats?: boolean; parallelTasks?: boolean; operator?: boolean } = {}): SlashCommandDef[] {
  return [
    ...(opts.operator ? [
      { name: 'operator', description: 'Open the operator workspace', usage: 'Use: /operator', insertText: '/operator' },
      { name: 'search', description: 'Search chat transcripts', usage: 'Use: /search [text]', insertText: '/search ' },
      { name: 'btw', description: 'Standalone question in Operator (no history or tools)', usage: 'Use: /btw [#N] <question>', insertText: '/btw ' },
    ] : []),
    { name: 'repo', description: 'Repository tasks for this chat', usage: 'Use: /repo', insertText: '/repo' },
    { name: 'workspaces', description: 'Register git repos or folders for all bots', usage: 'Use: /workspaces', insertText: '/workspaces' },
    ...(opts.parallelTasks ? [
      { name: 'task', description: 'Start a parallel background task', usage: 'Use: /task <prompt>', insertText: '/task ' },
      { name: 'steer', description: 'Steer an active task', usage: 'Use: /steer #N <instruction>', insertText: '/steer ' },
    ] : []),
    { name: 'stop', description: 'Stop active run or task', usage: opts.parallelTasks ? 'Use: /stop [#N | all]' : 'Use: /stop', insertText: '/stop ' },
    ...(opts.parallelTasks ? [
      { name: 'cancel', description: 'Cancel active task', usage: 'Use: /cancel [#N | all]', insertText: '/cancel ' },
      { name: 'tasks', description: 'Open parallel tasks panel', usage: 'Use: /tasks', insertText: '/tasks' },
    ] : []),
    ...(opts.multipleChats ? [
      { name: 'chats', description: 'Open Chats switcher', usage: 'Use: /chats', insertText: '/chats' },
      { name: 'side', description: 'New side chat for this bot (main keeps running)', usage: 'Use: /side [title]', insertText: '/side ' },
      { name: 'main', description: 'Return to Main chat', usage: 'Use: /main', insertText: '/main' },
    ] : []),
    { name: 'compact', description: 'Compact context', usage: 'Use: /compact', insertText: '/compact' },
    { name: 'audit', description: 'Inspect recent approval audit log', usage: 'Use: /audit', insertText: '/audit' },
    { name: 'traces', description: 'Inspect per-run traces (model, tokens, latency, tools, failures)', usage: 'Use: /traces', insertText: '/traces' },
    { name: 'vaults', description: 'Inspect vault keys, grants, and audit log', usage: 'Use: /vaults', insertText: '/vaults' },
    { name: 'evals', description: 'Inspect eval cases and suite runs', usage: 'Use: /evals', insertText: '/evals' },
    { name: 'goals', description: 'Inspect and manage durable goals and activity', usage: 'Use: /goals', insertText: '/goals' },
    { name: 'tracking', description: 'Track commitments, due dates, and activity', usage: 'Use: /tracking [open|done|cancelled|due|upcoming|reservation|delivery|reminder|project]', insertText: '/tracking' },
    { name: 'evidence', description: 'List and show evidence by kind or ticket', usage: 'Use: /evidence [kind|ticket] | /evidence show <id>', insertText: '/evidence' },
    { name: 'state', description: 'List, show, and compact state summaries', usage: 'Use: /state [ticket|status] | /state show <id> | /state compact <id>', insertText: '/state' },
    { name: 'telemetry', description: 'Toggle, inspect, and clear opt-in anonymous telemetry', usage: 'Use: /telemetry', insertText: '/telemetry' },
    { name: 'connectors', description: 'Browse and install from MCP connector catalog', usage: 'Use: /connectors [stdio|http|read|read-write]', insertText: '/connectors' },
    { name: 'channels', description: 'Manage Telegram bot fleet, pairing, chats, and routes', usage: 'Use: /channels', insertText: '/channels' },
    { name: 'clear', description: 'Clear chat history', usage: 'Use: /clear', insertText: '/clear' },
    { name: 'retry', description: 'Retry last message', usage: 'Use: /retry', insertText: '/retry' },
    { name: 'copy', description: 'Copy last reply (OSC 52)', usage: 'Use: /copy', insertText: '/copy' },
    { name: 'attach', description: 'Attach an image file', usage: 'Use: /attach [path]', insertText: '/attach ' },
    { name: 'theme', description: 'Switch theme (navy / light / contrast)', usage: 'Use: /theme [navy|light|contrast]', insertText: '/theme ' },
    { name: 'help', description: 'Open keyboard help', usage: 'Use: /help', insertText: '/help' },
  ];
}

const HEX6_RE = /^#[0-9a-fA-F]{6}$/;
const MCP_TOKEN_RE = /^@mcp:([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._:-]+)?)(?![\w/-])/;
const ALL_TOKEN_RE = /^@(all|everyone)(?![\w-])/i;

export function validateHexColor(color: string | undefined | null): string | undefined {
  if (typeof color !== 'string') return undefined;
  const trimmed = color.trim();
  return HEX6_RE.test(trimmed) ? trimmed.toLowerCase() : undefined;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

function relLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function wcagContrast(hexA: string, hexB: string): number {
  const a = validateHexColor(hexA);
  const b = validateHexColor(hexB);
  if (!a || !b) return 1;
  const la = relLuminance(a);
  const lb = relLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function mixHex(from: string, to: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(from);
  const [r2, g2, b2] = hexToRgb(to);
  return rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

function ensureContrast(hex: string, bg: string, targetHex: string, minRatio = 4.5): string {
  if (wcagContrast(hex, bg) >= minRatio) return hex;
  for (let i = 1; i <= 20; i++) {
    const mixed = mixHex(hex, targetHex, i / 20);
    if (wcagContrast(mixed, bg) >= minRatio) return mixed;
  }
  return targetHex;
}

export function themeSafeMentionColor(hex: string | undefined | null, theme: Theme): string | undefined {
  if (theme.name === 'mono') return undefined;
  const valid = validateHexColor(hex) ?? validateHexColor(theme.accent);
  const bg = validateHexColor(theme.bg);
  if (!valid) return theme.accent || undefined;
  if (!bg) return valid;
  const target = theme.name === 'light' ? '#0f1530' : '#f2f4ff';
  return ensureContrast(valid, bg, target, 4.5);
}

export function codeFenceRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let openStart: number | null = null;
  let openMarker = '';
  let pos = 0;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    const lineEnd = nl === -1 ? text.length : nl;
    const line = text.slice(pos, lineEnd);
    const trimmed = line.replace(/^[ \t]{0,3}/, '');
    const fence = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fence) {
      const marker = fence[1];
      if (openStart === null) {
        openStart = pos;
        openMarker = marker;
      } else if (marker[0] === openMarker[0] && marker.length >= openMarker.length && trimmed.slice(marker.length).trim() === '') {
        ranges.push([openStart, nl === -1 ? text.length : nl + 1]);
        openStart = null;
        openMarker = '';
      }
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  if (openStart !== null) ranges.push([openStart, text.length]);
  return ranges;
}

function inRanges(pos: number, ranges: readonly [number, number][]): number {
  for (const [s, e] of ranges) if (pos >= s && pos < e) return e;
  return -1;
}

const isBoundaryBefore = (text: string, idx: number) => idx === 0 || !/[\w@]/u.test(text[idx - 1]);
const isBoundaryAfter = (text: string, idx: number) => idx >= text.length || !/[\w-]/u.test(text[idx]);

function matchPrefixCI(text: string, start: number, needle: string): boolean {
  if (!needle || start + needle.length > text.length) return false;
  return text.slice(start, start + needle.length).toLowerCase() === needle.toLowerCase();
}

export function tokenizeMentions(
  text: string,
  bots: readonly MentionTarget[],
  opts: { allowAll?: boolean; highlightMcp?: boolean } = {},
): MentionToken[] {
  if (!text) return [];
  const allowAll = opts.allowAll ?? false;
  const highlightMcp = opts.highlightMcp ?? true;
  const fences = codeFenceRanges(text);
  const sortedBots = [...bots].filter((b) => b.name.trim().length > 0).sort((a, b) => b.name.length - a.name.length);
  const tokens: MentionToken[] = [];
  let textStart = 0;

  const flushText = (end: number) => {
    if (end > textStart) tokens.push({ kind: 'text', text: text.slice(textStart, end), start: textStart, end });
  };

  let i = 0;
  while (i < text.length) {
    const fenceEnd = inRanges(i, fences);
    if (fenceEnd !== -1) { i = fenceEnd; continue; }
    if (text[i] === '@' && isBoundaryBefore(text, i)) {
      const rest = text.slice(i);
      if (highlightMcp) {
        const mcp = MCP_TOKEN_RE.exec(rest);
        if (mcp) {
          const end = i + mcp[0].length;
          flushText(i);
          tokens.push({ kind: 'mcp', text: mcp[0], start: i, end });
          textStart = end;
          i = end;
          continue;
        }
      }
      if (allowAll) {
        const allM = ALL_TOKEN_RE.exec(rest);
        if (allM) {
          const end = i + allM[0].length;
          flushText(i);
          tokens.push({ kind: 'mention', text: allM[0], start: i, end, isAll: true });
          textStart = end;
          i = end;
          continue;
        }
      }
      let matched: MentionTarget | null = null;
      for (const bot of sortedBots) {
        const end = i + 1 + bot.name.length;
        if (matchPrefixCI(text, i + 1, bot.name) && isBoundaryAfter(text, end)) { matched = bot; break; }
      }
      if (matched) {
        const end = i + 1 + matched.name.length;
        flushText(i);
        tokens.push({ kind: 'mention', text: text.slice(i, end), start: i, end, agentId: matched.id, color: validateHexColor(matched.color) });
        textStart = end;
        i = end;
        continue;
      }
    }
    i++;
  }
  flushText(text.length);
  return tokens;
}

export function detectComposerTrigger(
  text: string,
  cursor: number,
  bots: readonly MentionTarget[] = [],
): ComposerTrigger | null {
  const cur = Math.max(0, Math.min(text.length, Number.isFinite(cursor) ? Math.floor(cursor) : text.length));
  if (cur <= 0) return null;
  for (const [s, e] of codeFenceRanges(text)) {
    if (cur > s && cur <= e) return null;
  }

  const lineStart = text.lastIndexOf('\n', cur - 1) + 1;
  const before = text.slice(0, cur);
  const lineBefore = text.slice(lineStart, cur);

  for (let i = lineBefore.length - 1; i >= 0; i--) {
    if (lineBefore[i] !== '@') continue;
    const absAt = lineStart + i;
    if (!isBoundaryBefore(text, absAt)) continue;
    const q = lineBefore.slice(i + 1);
    if (q.includes('\n') || q.includes('\t')) continue;
    if (q.toLowerCase().startsWith('mcp:')) {
      if (/\s/.test(q)) continue;
      return { kind: 'mcp', start: absAt, end: cur, query: q.slice(4) };
    }
    if (/\s/.test(q)) {
      const ql = q.toLowerCase();
      if (!bots.some((b) => b.name.includes(' ') && b.name.toLowerCase().startsWith(ql))) continue;
    }
    return { kind: 'mention', start: absAt, end: cur, query: q };
  }

  if (text.startsWith('/') && !before.includes(' ') && !before.includes('\t') && !before.includes('\n')) {
    return { kind: 'slash', start: 0, end: cur, query: before.slice(1) };
  }

  const dollar = /(?:^|[\s(\[{])\$([^\s$]{0,64})$/.exec(lineBefore);
  if (dollar) {
    const q = dollar[1];
    if (q.length > 0 && /^\d/.test(q)) return null;
    return { kind: 'skill', start: cur - q.length - 1, end: cur, query: q };
  }

  return null;
}

export function applyComposerCompletion(
  text: string,
  trigger: Pick<ComposerTrigger, 'start' | 'end'>,
  insertText: string,
): { text: string; cursor: number } {
  const start = Math.max(0, Math.min(text.length, trigger.start));
  const end = Math.max(start, Math.min(text.length, trigger.end));
  return { text: text.slice(0, start) + insertText + text.slice(end), cursor: start + insertText.length };
}

const WORD_BOUNDARY_RE = /[\s/_.:-]/;

function isWordBoundary(text: string, idx: number): boolean {
  return idx === 0 || WORD_BOUNDARY_RE.test(text[idx - 1]);
}

function findWordBoundaryIndex(text: string, needle: string): number {
  let from = 0;
  while (from <= text.length - needle.length) {
    const idx = text.indexOf(needle, from);
    if (idx === -1) return -1;
    if (isWordBoundary(text, idx)) return idx;
    from = idx + 1;
  }
  return -1;
}

function subsequenceScore(query: string, target: string): number {
  let qi = 0;
  let endIdx = -1;
  for (let i = 0; i < target.length && qi < query.length; i++) {
    if (target[i] === query[qi]) {
      qi++;
      if (qi === query.length) endIdx = i;
    }
  }
  if (endIdx === -1) return 0;

  const positions = new Array<number>(query.length);
  let qj = query.length - 1;
  for (let i = endIdx; i >= 0 && qj >= 0; i--) {
    if (target[i] === query[qj]) {
      positions[qj] = i;
      qj--;
    }
  }

  const startIdx = positions[0];
  const span = endIdx - startIdx + 1;
  const gaps = span - query.length;
  let consecutive = 0;
  let boundaryHits = 0;
  for (let k = 0; k < positions.length; k++) {
    if (k > 0 && positions[k] === positions[k - 1] + 1) consecutive++;
    if (isWordBoundary(target, positions[k])) boundaryHits++;
  }

  const raw =
    60 +
    boundaryHits * 10 +
    consecutive * 8 -
    gaps * 6 -
    Math.min(20, startIdx) -
    Math.min(15, target.length - query.length);
  return Math.max(1, Math.min(120, raw));
}

export function matchScore(query: string, primary: string, secondary = ''): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const p = primary.toLowerCase();
  if (p === q) return 1000;
  if (p.startsWith(q)) return 800 - Math.min(150, p.length - q.length);

  const boundaryIdx = findWordBoundaryIndex(p, q);
  if (boundaryIdx > 0) {
    return 600 - Math.min(80, boundaryIdx) - Math.min(60, p.length - q.length);
  }

  const subIdx = p.indexOf(q);
  if (subIdx !== -1) {
    return 400 - Math.min(80, subIdx) - Math.min(60, p.length - q.length);
  }

  const s = secondary.toLowerCase();
  if (s) {
    const secBoundaryIdx = findWordBoundaryIndex(s, q);
    if (secBoundaryIdx !== -1) return 220 - Math.min(40, secBoundaryIdx);
    const secIdx = s.indexOf(q);
    if (secIdx !== -1) return 170 - Math.min(30, secIdx);
  }

  return subsequenceScore(q, p);
}

export function buildComposerPopupItems(
  trigger: ComposerTrigger,
  ctx: {
    agents: readonly MentionTarget[];
    roomMemberIds?: readonly string[];
    skills?: readonly Skill[];
    mcpServers?: readonly McpServerView[];
    commands?: readonly SlashCommandDef[];
    maxItems?: number;
  },
): ComposerPopupItem[] {
  const maxItems = ctx.maxItems ?? 50;
  const q = trigger.query;
  const hasQuery = q.trim().length > 0;
  const out: Array<{ item: ComposerPopupItem; rank: number; groupOrder: number }> = [];

  if (trigger.kind === 'mention') {
    const memberSet = ctx.roomMemberIds ? new Set(ctx.roomMemberIds) : null;
    const bots = memberSet
      ? [...ctx.agents.filter((a) => memberSet.has(a.id)), ...ctx.agents.filter((a) => !memberSet.has(a.id))]
      : ctx.agents;

    if (memberSet) {
      const s = matchScore(q, 'all', 'everyone room members');
      if (s > 0) {
        out.push({
          rank: hasQuery ? s : 2,
          groupOrder: -1,
          item: {
            id: 'mention:all',
            kind: 'mention',
            group: 'Agents',
            label: '@all',
            description: 'Mention every bot in this group chat',
            badge: 'room',
            usage: 'Use: @all <message>',
            insertText: '@all ',
            isAll: true,
          },
        });
      }
    }

    for (const a of bots) {
      const safeName = sanitizeInline(a.name);
      const s = matchScore(q, a.name, a.title ?? '');
      if (s <= 0) continue;
      const inRoom = memberSet ? memberSet.has(a.id) : true;
      out.push({
        rank: s,
        groupOrder: inRoom ? 0 : 1,
        item: {
          id: `mention:${a.id}`,
          kind: 'mention',
          group: 'Agents',
          label: `@${safeName}`,
          description: sanitizeInline(a.title ?? ''),
          badge: memberSet && inRoom ? 'member' : undefined,
          usage: `Use: @${safeName} <message>`,
          insertText: `@${safeName} `,
          color: validateHexColor(a.color),
        },
      });
    }
  } else if (trigger.kind === 'slash') {
    const cmds = ctx.commands ?? termbotSlashCommands();
    const lowerQ = q.toLowerCase();
    const mcpFilter = lowerQ.startsWith('mcp:') ? lowerQ.slice(4) : lowerQ === 'mcp' ? '' : null;

    if (mcpFilter === null) {
      for (const c of cmds) {
        const s = matchScore(q, c.name, c.description);
        if (s <= 0) continue;
        out.push({
          rank: s,
          groupOrder: 0,
          item: {
            id: `cmd:${c.name}`,
            kind: 'cmd',
            group: 'Commands',
            label: `/${c.name}`,
            description: c.description,
            badge: 'CMD',
            usage: c.usage,
            insertText: c.insertText,
          },
        });
      }

      const skills = (ctx.skills ?? []).filter((sk) => sk.enabled !== false && !sk.overridden);
      for (const sk of skills) {
        const safeName = sanitizeInline(sk.name);
        const s = matchScore(q, sk.name, sk.description);
        if (s <= 0) continue;
        out.push({
          rank: s,
          groupOrder: sk.scope === 'bot' ? 1 : 2,
          item: {
            id: `skill:${sk.name}`,
            kind: 'skill',
            group: 'Skills',
            label: `/${safeName}`,
            description: sanitizeInline(sk.description ?? ''),
            badge: sk.scope === 'bot' ? 'bot' : 'shared',
            usage: `Use: /${safeName} <goal>`,
            insertText: `/${safeName} `,
          },
        });
      }
    }

    pushMcpItems(out, mcpFilter ?? q, ctx.mcpServers ?? [], 3);
  } else if (trigger.kind === 'skill') {
    const skills = (ctx.skills ?? []).filter((sk) => sk.enabled !== false && !sk.overridden);
    for (const sk of skills) {
      const safeName = sanitizeInline(sk.name);
      const s = matchScore(q, sk.name, sk.description);
      if (s <= 0) continue;
      out.push({
        rank: s,
        groupOrder: sk.scope === 'bot' ? 0 : 1,
        item: {
          id: `skill:${sk.name}`,
          kind: 'skill',
          group: 'Skills',
          label: `$${safeName}`,
          description: sanitizeInline(sk.description ?? ''),
          badge: sk.scope === 'bot' ? 'bot' : 'shared',
          usage: `Use: $${safeName} <goal>`,
          insertText: `$${safeName} `,
        },
      });
    }
  } else if (trigger.kind === 'mcp') {
    pushMcpItems(out, q, ctx.mcpServers ?? [], 0);
  }

  out.sort((a, b) => {
    if (hasQuery) {
      if (b.rank !== a.rank) return b.rank - a.rank;
      if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
      return a.item.label.localeCompare(b.item.label);
    }
    if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
    if (b.rank !== a.rank) return b.rank - a.rank;
    return a.item.label.localeCompare(b.item.label);
  });

  return out.slice(0, maxItems).map((x) => x.item);
}

function pushMcpItems(
  out: Array<{ item: ComposerPopupItem; rank: number; groupOrder: number }>,
  query: string,
  servers: readonly McpServerView[],
  baseGroupOrder: number,
): void {
  const hasQuery = query.trim().length > 0;
  for (const srv of servers) {
    if (srv.enabled === false) continue;
    const state = sanitizeInline(srv.status?.state ?? 'stopped');
    const safeSrvName = sanitizeInline(srv.name);
    const srvToken = `@mcp:${safeSrvName}`;
    const sScore = matchScore(query, srv.name, srv.status?.state ?? '');
    if (sScore > 0) {
      out.push({
        rank: hasQuery ? sScore : 2,
        groupOrder: baseGroupOrder,
        item: {
          id: `mcp-srv:${srv.id}`,
          kind: 'mcp',
          group: 'MCP',
          label: srvToken,
          description: `${(srv.tools ?? []).filter((t) => t.enabled !== false && t.present !== false).length} tools`,
          badge: `${state}${srv.defaultPolicy ? ` · ${sanitizeInline(srv.defaultPolicy)}` : ''}`,
          usage: `MCP · ${safeSrvName} (${state}${srv.defaultPolicy ? `, policy: ${sanitizeInline(srv.defaultPolicy)}` : ''})`,
          insertText: `@mcp:${safeSrvName} `,
        },
      });
    }
    for (const tool of srv.tools ?? []) {
      if (tool.enabled === false || tool.present === false) continue;
      const toolKey = `${srv.name}/${tool.name}`;
      const safeToolKey = sanitizeInline(toolKey);
      const tScore = matchScore(query, toolKey, `${tool.description ?? ''} ${tool.exposedName ?? ''}`);
      if (tScore <= 0) continue;
      const policy = sanitizeInline(tool.effectivePolicy ?? 'ask');
      out.push({
        rank: hasQuery ? tScore : 1,
        groupOrder: baseGroupOrder,
        item: {
          id: `mcp-tool:${srv.id}:${tool.name}`,
          kind: 'mcp',
          group: 'MCP',
          label: `@mcp:${safeToolKey}`,
          description: sanitizeInline(tool.description ?? ''),
          badge: `${state} · ${policy}`,
          usage: `MCP · ${safeSrvName} · ${sanitizeInline(tool.exposedName ?? tool.name)} (policy: ${policy})`,
          insertText: `@mcp:${safeToolKey} `,
        },
      });
    }
  }
}

export function wrapStyledInput(
  text: string,
  cursor: number,
  innerW: number,
  bots: readonly MentionTarget[],
  theme: Theme,
  opts: { allowAll?: boolean; highlightMcp?: boolean } = {},
): { lines: Line[]; cursor: { x: number; y: number } } {
  const inner = Math.max(4, innerW);
  const tokens = tokenizeMentions(text, bots, opts);
  const defaultStyle: Style = { fg: theme.strong || undefined };

  const styleForToken = (tok: MentionToken | undefined): Style => {
    if (!tok || tok.kind === 'text') return defaultStyle;
    if (tok.kind === 'mcp') {
      return theme.name === 'mono'
        ? { bold: true, underline: true }
        : { fg: theme.accent2 || undefined, bold: true };
    }
    if (theme.name === 'mono') return { bold: true, underline: true };
    return { fg: themeSafeMentionColor(tok.isAll ? theme.accent : tok.color, theme), bold: true };
  };

  const lines: Line[] = [];
  let cur = { x: 0, y: 0 };
  let idx = 0;
  let tokIdx = 0;

  const pushSeg = (seg: Line, ch: string, st: Style) => {
    const last = seg[seg.length - 1];
    if (
      last
      && last.style?.fg === st.fg
      && last.style?.bold === st.bold
      && last.style?.underline === st.underline
    ) {
      last.text += ch;
    } else {
      seg.push({ text: ch, style: st });
    }
  };

  for (const raw of text.split('\n')) {
    let row: Line = [];
    let col = 0;
    const chars = graphemes(raw);
    if (!chars.length && cursor === idx) cur = { x: 0, y: lines.length };
    for (const ch of chars) {
      const cw = ch === '\t' ? TAB_SPACES.length : gwidth(ch);
      if (col + cw > inner) {
        lines.push(row);
        row = [];
        col = 0;
      }
      if (idx === cursor) cur = { x: col, y: lines.length };
      while (tokIdx < tokens.length && tokens[tokIdx].end <= idx) tokIdx++;
      const tok = tokIdx < tokens.length && tokens[tokIdx].start <= idx ? tokens[tokIdx] : undefined;
      pushSeg(row, ch === '\t' ? TAB_SPACES : ch, styleForToken(tok));
      col += cw;
      idx += ch.length;
    }
    if (idx === cursor) cur = { x: col, y: lines.length };
    lines.push(row);
    idx += 1;
  }

  return { lines, cursor: cur };
}

export function computePopupRect(body: Rect, anchorY: number, itemCount: number): Rect | null {
  const avail = anchorY - body.y;
  if (avail < 4 || itemCount <= 0 || body.w < 10) return null;
  const visibleRows = Math.min(6, itemCount, Math.max(1, avail - 3));
  const h = visibleRows + 3;
  const w = Math.min(body.w, Math.max(36, Math.min(body.w, 84)));
  return { x: body.x, y: anchorY - h, w, h };
}
