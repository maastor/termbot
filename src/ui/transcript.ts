import type { Agent, AgentMessage, Message, RecalledNoteMeta, ReplyToMeta, RouteSummary } from '../api/types.js';
import { drawAscii, drawHalfBlocks } from '../browser/render.js';
import { imagePreview, messageImages } from '../state/received-images.js';
import { Frame } from '../term/frame.js';
import { badges, routineRunLabel } from './badges.js';
import { isHiddenMessage, routeChipLabel } from '../state/chats.js';
import { formatCompactedHeadline } from '../state/compaction.js';
import { formatRunProgress, type RunProgressState } from '../state/progress.js';
import type { Line, Span, Style } from '../term/style.js';
import { sanitize, sanitizeInline, width } from '../term/width.js';
import { avatarLines } from './avatar.js';
import { clock, dayLabel, sameDay, SPINNER, SPINNER_ASCII, toolSummary } from './format.js';
import { renderMarkdown, type CodeBlock } from './markdown.js';
import type { Theme } from './theme.js';
import { clipLine, lineWidth, wrap } from './wrap.js';

export type BlockKind = 'message' | 'tool' | 'code' | 'agent';
export interface Block { kind: BlockKind; msgId: string; start: number; end: number; text: string; code?: CodeBlock; toolName?: string; hasRecalled?: boolean }
/** `live`: something animates (spinner, streaming), so the result depends on the frame counter. */
export interface Transcript { lines: Line[]; blocks: Block[]; live?: boolean }

export interface TranscriptOpts {
  theme: Theme;
  width: number;
  agent: Agent;
  agentsById: Map<string, Agent>;
  /** Agent-messaging records keyed by senderMessageId (outgoing cards). */
  sentBy?: Map<string, AgentMessage>;
  /** Route chips keyed by messageId for live `→ #N` badges. */
  routes?: Record<string, RouteSummary>;
  expanded: Record<string, boolean>;
  running: boolean;
  progress?: RunProgressState | null;
  frame: number;
  now: number;
  ascii: boolean;
  spriteMode: 'color' | 'ascii';
}

interface Piece { lines: Line[]; blocks: Block[] }
interface Revision {
  id: string; content: string; role: Message['role']; createdAt: number; name?: string; details: string;
  preview?: ReturnType<typeof imagePreview>;
}
const revisions = new WeakMap<Message, Revision>();
const cache = new WeakMap<Revision, { key: string; piece: Piece }>();

/** Both caches need the same snapshot: messages and nested metadata can change in place.
 * Compare the original strings directly, without scanning long replies or attachment data. */
export function messageRevision(m: Message, route?: RouteSummary): Revision {
  const { id, content, role, createdAt, name } = m;
  const preview = imagePreview(m);
  const details = m.meta || m.attachments || m.toolCalls || route
    ? JSON.stringify([m.meta, m.attachments?.map(a => a.name), m.toolCalls?.length, route]) : '';
  const prev = revisions.get(m);
  if (prev && prev.content === content && prev.id === id && prev.role === role
    && prev.createdAt === createdAt && prev.name === name && prev.details === details && prev.preview === preview) return prev;
  const rev = { id, content, role, createdAt, name, details, preview };
  revisions.set(m, rev);
  return rev;
}

const TOOL_ICON: Record<string, string> = {
  shell: '❯', run_command: '❯', read_file: '◧', write_file: '✎', list_files: '▤', web_search: '⌕', web_fetch: '⇣', remember: '✦', recall: '✦', forget: '✧',
  spawn_task: '⇉', load_skill: '◆', save_skill: '◆', create_routine: '⟳', send_to_agent: '✉', list_agents: '☰', read_agent_transcript: '☰',
};

const OLD_EMPTY_REPLY_RE = /^_?\(no text reply\)_?$/i;

/** Whether a message shows in the transcript (assistant tool-call stubs, hidden internal wakes and system rows don't, except failover notices). */
export function visible(m: Message): boolean {
  if (isHiddenMessage(m)) return false;
  if (isFailoverNotice(m)) return true;
  if (m.role === 'system') return false;
  if (m.role === 'assistant' && !m.content && !m.meta?.streaming && m.toolCalls?.length) return false;
  return true;
}

export function isFailoverNotice(m: Message): boolean {
  return m.meta?.kind === 'failover';
}

export function isAgentMessage(m: Message): boolean {
  const k = m.meta?.kind;
  return k === 'agent_message' || k === 'agent_reply';
}

export function toolStatus(m: Message): string { return m.meta?.status ?? 'ok'; }

function renderVisible(vis: Message[], o: TranscriptOpts): { lines: Line[]; blocks: Block[]; live: boolean; sawAssistant: boolean } {
  const t = o.theme;
  const lines: Line[] = [];
  const blocks: Block[] = [];
  let prev: Message | null = null;
  let sawAssistant = false;
  let anyLive = false;
  for (let i = 0; i < vis.length; i++) {
    const m = vis[i];
    const newDay = !prev || !sameDay(prev.createdAt, m.createdAt);
    if (newDay) {
      if (lines.length) lines.push([]);
      const label = ` ${dayLabel(m.createdAt, o.now)} `;
      const lw = width(label);
      const side = Math.max(2, Math.floor((o.width - lw) / 2));
      lines.push([{ text: (o.ascii ? '-' : '─').repeat(side), style: { fg: t.rule || undefined } }, { text: label, style: { fg: t.dim || undefined } }, { text: (o.ascii ? '-' : '─').repeat(Math.max(0, o.width - side - lw)), style: { fg: t.rule || undefined } }]);
      lines.push([]);
    }
    // An assistant header opens each reply: the first assistant message since the last user turn
    // (tool cards in between don't count), or after a long pause.
    const header = isAgentMessage(m) || isFailoverNotice(m) ? false : m.role === 'user' || m.role === 'tool' ? m.role === 'user' : !sawAssistant || !prev || m.createdAt - prev.createdAt > 10 * 60_000 || newDay;
    if (m.role === 'user' || isAgentMessage(m)) sawAssistant = false; else if (!isFailoverNotice(m) && m.role === 'assistant' && (m.content || m.meta?.streaming)) sawAssistant = true;
    const rec = m.role === 'tool' && m.name === 'send_to_agent' ? o.sentBy?.get(m.id) : undefined;
    const live = (m.role === 'assistant' && !!m.meta?.streaming && o.running) || (m.role === 'tool' && toolStatus(m) === 'running' && !rec) || (!!rec && (rec.status === 'queued' || rec.status === 'running'));
    if (live) anyLive = true;
    // Bot-to-bot cards also depend on the sender, recipient and a separate delivery record.
    const revision = live || rec || isAgentMessage(m) ? null : messageRevision(m, o.routes?.[m.id]);
    const key = `${o.width}|${!!o.expanded[m.id]}|${t.name}|${header}|${o.ascii}|${o.agent.name}`;
    const hit = revision && cache.get(revision);
    let piece = hit && hit.key === key ? hit.piece : undefined;
    if (!piece) {
      piece = rec ? outgoingCard(m, rec, o) : renderMessage(m, header, o);
      if (m.attachments?.length || m.meta?.images) appendImages(piece, m, o);
      if (revision) cache.set(revision, { key, piece });
    }
    if (prev && (m.role !== prev.role || header || isAgentMessage(m) || isFailoverNotice(m) || isFailoverNotice(prev))) lines.push([]);
    const off = lines.length;
    const pl = piece.lines;
    for (let j = 0; j < pl.length; j++) lines.push(pl[j]);
    const pb = piece.blocks;
    for (let j = 0; j < pb.length; j++) {
      const b = pb[j];
      blocks.push({ ...b, start: b.start + off, end: b.end + off });
    }
    prev = m;
  }
  return { lines, blocks, live: anyLive, sawAssistant };
}

/** Render a thread to lines and selectable blocks. */
export function buildTranscript(messages: Message[], o: TranscriptOpts): Transcript {
  const vis = messages.filter(visible);
  const { lines, blocks, live } = renderVisible(vis, o);
  const lastVis = vis[vis.length - 1];
  if ((o.running || o.progress) && (!lastVis || lastVis.role === 'user' || isFailoverNotice(lastVis) || (lastVis.role === 'tool' && toolStatus(lastVis) !== 'awaiting_approval'))) {
    lines.push([]);
    lines.push(thinking(o));
  }
  return { lines, blocks, live: live || !!o.running || !!o.progress };
}

/**
 * Incrementally prepend `older` messages onto an already-built `prevTr` (whose first visible message
 * is `firstPrev`), producing output identical to `buildTranscript([...older, ...prev], o)` without
 * re-walking the cached tail. Returns `null` when the join boundary changes `firstPrev`'s header or
 * grouping state, letting callers fall back to a full `buildTranscript`.
 */
export function prependTranscript(older: Message[], prevTr: Transcript, firstPrev: Message, o: TranscriptOpts, mutatePrev = false): Transcript | null {
  if (prevTr.lines.length < 2) return null;
  const olderVis = older.filter(visible);
  if (!olderVis.length) return prevTr;
  if (firstPrev.role === 'tool' && !isAgentMessage(firstPrev)) return null;
  const part = renderVisible(olderVis, o);
  const lastOlder = olderVis[olderVis.length - 1];
  const sameDayJoin = sameDay(lastOlder.createdAt, firstPrev.createdAt);
  const firstPrevHeader = !isAgentMessage(firstPrev) && !isFailoverNotice(firstPrev);
  if (firstPrev.role === 'assistant' && !isAgentMessage(firstPrev) && !isFailoverNotice(firstPrev)) {
    const newHeader = !part.sawAssistant || firstPrev.createdAt - lastOlder.createdAt > 10 * 60_000 || !sameDayJoin;
    if (!newHeader) return null;
    if (!(firstPrev.content || firstPrev.meta?.streaming) && part.sawAssistant) return null;
  }
  const prefixLines = part.lines;
  const needsSep = firstPrev.role !== lastOlder.role || firstPrevHeader || isAgentMessage(firstPrev) || isFailoverNotice(firstPrev) || isFailoverNotice(lastOlder);
  if (sameDayJoin) {
    if (needsSep) prefixLines.push([]);
  } else {
    prefixLines.push([], prevTr.lines[0], prevTr.lines[1]);
    if (needsSep) prefixLines.push([]);
  }
  const lineDelta = prefixLines.length - 2;
  const tailLines = prevTr.lines;
  const lines = new Array<Line>(prefixLines.length + tailLines.length - 2);
  for (let i = 0; i < prefixLines.length; i++) lines[i] = prefixLines[i];
  for (let i = 2; i < tailLines.length; i++) lines[i + lineDelta] = tailLines[i];

  const prefixBlocks = part.blocks;
  const tailBlocks = prevTr.blocks;
  const blocks = new Array<Block>(prefixBlocks.length + tailBlocks.length);
  for (let i = 0; i < prefixBlocks.length; i++) blocks[i] = prefixBlocks[i];
  if (mutatePrev) {
    for (let i = 0; i < tailBlocks.length; i++) {
      const b = tailBlocks[i];
      b.start += lineDelta;
      b.end += lineDelta;
      blocks[prefixBlocks.length + i] = b;
    }
  } else {
    for (let i = 0; i < tailBlocks.length; i++) {
      const b = tailBlocks[i];
      blocks[prefixBlocks.length + i] = { ...b, start: b.start + lineDelta, end: b.end + lineDelta };
    }
  }
  return { lines, blocks, live: part.live || prevTr.live || !!o.running || !!o.progress };
}

function thinking(o: TranscriptOpts): Line {
  const t = o.theme;
  const sp = (o.ascii ? SPINNER_ASCII : SPINNER)[o.frame % (o.ascii ? 4 : 10)];
  if (o.progress) {
    const text = formatRunProgress(o.progress, o.now, Math.max(12, o.width - 4), o.ascii);
    return [{ text: `${sp} `, style: { fg: t.running || undefined } }, { text, style: { fg: t.dim || undefined, italic: true } }];
  }
  const dots = '.'.repeat((Math.floor(o.frame / 3) % 3) + 1);
  return [{ text: `${sp} `, style: { fg: t.running || undefined } }, { text: `${o.agent.name} is thinking${dots}`, style: { fg: t.dim || undefined, italic: true } }];
}

function renderMessage(m: Message, header: boolean, o: TranscriptOpts): Piece {
  if (isFailoverNotice(m)) return failoverNotice(m, o);
  if (isAgentMessage(m)) return agentCard(m, o);
  if (m.role === 'user') return userBubble(m, o);
  if (m.role === 'tool') return toolCard(m, o);
  return assistant(m, header, o);
}

function formatFailoverEndpoint(provider: unknown, model: unknown): string {
  const p = typeof provider === 'string' ? sanitizeInline(provider).trim() : '';
  const m = typeof model === 'string' ? sanitizeInline(model).trim() : '';
  if (!p) return m;
  return m && m !== p ? `${p}/${m}` : p;
}

function failoverNotice(m: Message, o: TranscriptOpts): Piece {
  const t = o.theme;
  const meta = (m.meta ?? {}) as Record<string, unknown>;
  const sep = o.ascii ? ' | ' : ' · ';
  const icon = o.ascii ? '!' : '↻';
  const barText = o.ascii ? '| ' : '▏ ';
  const bar: Line = [{ text: barText, style: { fg: t.warn || undefined } }];
  const reasonRaw = typeof meta.reason === 'string' ? sanitizeInline(meta.reason).trim() : '';
  const reasonLabel = reasonRaw === 'rate_limit' ? 'rate limit' : reasonRaw;
  const headSpans: Line = [
    { text: `${icon} Model failover`, style: { fg: t.warn || undefined, bold: true } },
    ...(reasonLabel ? [{ text: `${sep}${reasonLabel}`, style: { fg: t.warn || undefined } }] : []),
    { text: `  ${clock(m.createdAt)}`, style: { fg: t.dim || undefined } },
  ];
  const lines: Line[] = [clipRecalled(headSpans, o.width, o.ascii)];
  const from = formatFailoverEndpoint(meta.fromProvider, meta.fromModel);
  const to = formatFailoverEndpoint(meta.toProvider, meta.toModel);
  const arrow = o.ascii ? ' -> ' : ' → ';
  const route = from && to ? `${from}${arrow}${to}` : to ? `to ${to}` : from ? `from ${from}` : '';
  const bodyW = Math.max(8, o.width - lineWidth(bar));
  if (route) {
    for (const wl of wrap([{ text: route, style: { fg: t.strong || undefined } }], bodyW)) {
      lines.push(clipRecalled([...bar, ...wl], o.width, o.ascii));
    }
  }
  const content = sanitize(m.content || '').replace(/\s+/g, ' ').trim();
  if (content) {
    for (const wl of wrap([{ text: content, style: { fg: t.dim || undefined, italic: true } }], bodyW)) {
      lines.push(clipRecalled([...bar, ...wl], o.width, o.ascii));
    }
  }
  return { lines, blocks: [{ kind: 'message', msgId: m.id, start: 0, end: lines.length, text: m.content || route || 'Model failover' }] };
}

function appendImages(piece: Piece, message: Message, o: TranscriptOpts) {
  const images = messageImages(message);
  if (!images.length) return;
  const preview = imagePreview(message);
  const style = { fg: o.theme.accent2 || undefined };
  images.forEach((image, i) => {
    const name = sanitizeInline(String(image.name || 'image'));
    const label = `Image${images.length > 1 ? ` ${i + 1}` : ''}: ${name}`;
    piece.lines.push(clipLine([{ text: label, style }], o.width));
    if (preview?.index !== i) return;
    const text = o.ascii ? preview.description.replaceAll('·', '|') : preview.description;
    piece.lines.push(...wrap([{ text, style: { fg: o.theme.dim || undefined } }], o.width));
    const source = preview.pixels;
    if (!source) return;
    const w = Math.max(1, Math.min(source.w, o.width));
    const h = Math.max(1, Math.round(w * source.h / source.w / 2));
    const frame = new Frame(w, h);
    const rect = { x: 0, y: 0, w, h };
    if (o.ascii || o.theme.name === 'mono') drawAscii(frame, rect, source, o.theme.name !== 'mono');
    else drawHalfBlocks(frame, rect, source);
    for (let y = 0; y < h; y++) {
      piece.lines.push(frame.cells.slice(y * w, (y + 1) * w).map(cell => ({ text: cell.ch, style: cell.style })));
    }
  });
  const hint = ['Chat [ ] select', 'v inspect', 's save'].join(o.ascii ? ' | ' : ' · ');
  piece.lines.push(clipLine([{ text: hint, style }], o.width));
  piece.blocks[0].end = piece.lines.length;
}

const toAsciiPrint = (s: string) => s.replace(/[^\x20-\x7e]/g, ' ');
function clipRecalled(line: Line, maxW: number, isAscii: boolean): Line {
  const safe = isAscii ? line.map((sp) => ({ ...sp, text: toAsciiPrint(sp.text) })) : line;
  const targetW = Math.max(0, Math.floor(maxW));
  if (lineWidth(safe) <= targetW) return safe;
  if (!isAscii) return clipLine(safe, targetW);
  if (targetW === 0) return [];
  return clipLine(safe, targetW).map((sp) => ({ ...sp, text: sp.text.replace(/\u2026/g, '.') }));
}

/** Compact recalled-notes pill (collapsed or inline-expanded), strictly bounded to `opts.width` and printable ASCII when `opts.ascii`. */
export function renderRecalledLines(
  recalled: RecalledNoteMeta[],
  opts: { width: number; theme: Theme; ascii: boolean; expanded: boolean },
): Line[] {
  if (!recalled.length) return [];
  const t = opts.theme;
  const maxW = Math.max(0, Math.floor(opts.width));
  const kinds = [...new Set(recalled.map((r) => (r.matchKind ? sanitize(String(r.matchKind)) : '')).filter(Boolean))];
  const icon = opts.ascii ? '*' : '✦';
  const caret = opts.expanded ? (opts.ascii ? 'v' : '▾') : (opts.ascii ? '>' : '▸');
  const noun = recalled.length === 1 ? 'note' : 'notes';
  const kindSuffix = kinds.length ? ` (${kinds.join(', ')})` : '';
  const summary: Line = [
    { text: `${icon} `, style: { fg: t.accent || undefined } },
    { text: `Recalled ${recalled.length} ${noun}${kindSuffix} ${caret}`, style: { fg: t.dim || undefined } },
  ];
  const out: Line[] = [clipRecalled(summary, maxW, opts.ascii)];
  if (!opts.expanded) return out;
  for (const r of recalled) {
    const kind = r.matchKind ? `[${sanitize(String(r.matchKind))}] ` : '';
    const typeTag = r.type ? `[${sanitize(String(r.type))}] ` : '';
    const sharedTag = r.shared ? '[shared] ' : '';
    const body = sanitize(String(r.content ?? '')).replace(/\s+/g, ' ').trim();
    const row: Line = [
      { text: '  ', style: {} },
      { text: kind, style: { fg: (r.matchKind === 'hybrid' ? t.accent : r.matchKind === 'semantic' ? t.ok : t.dim) || undefined } },
      { text: `${typeTag}${sharedTag}`, style: { fg: t.accent2 || undefined } },
      { text: body, style: { fg: t.fg || undefined } },
    ];
    out.push(clipRecalled(row, maxW, opts.ascii));
  }
  return out;
}

function userBubble(m: Message, o: TranscriptOpts): Piece {
  const t = o.theme;
  const mono = t.name === 'mono';
  const maxW = Math.max(16, Math.min(o.width - 6, Math.floor(o.width * 0.72)));
  const kind = m.meta?.kind;
  const runLabel = kind === 'routine_prompt' ? routineRunLabel(m.meta) : null;
  const tag = kind === 'task_brief' ? 'Task brief' : kind === 'routine_prompt' ? (runLabel ? `Routine prompt · ${runLabel}` : 'Routine prompt') : kind === 'agent_request' ? 'From another bot' : null;
  const route = (m.meta?.route as RouteSummary | undefined) ?? o.routes?.[m.id];
  const chip = routeChipLabel(route, o.ascii);
  const head: Line = [
    ...(chip ? [{ text: `${chip} · `, style: { fg: t.accent || undefined, bold: true } }] : []),
    ...(tag ? [{ text: `${tag} · `, style: { fg: t.accent2 || undefined } }] : []),
    { text: clock(m.createdAt), style: { fg: t.dim || undefined } },
    { text: '  You', style: { fg: t.strong || undefined, bold: true } },
  ];
  const lines: Line[] = [[{ text: ' '.repeat(Math.max(0, o.width - lineWidth(head))) }, ...head]];
  const style: Style = mono ? { inverse: true } : { bg: t.userBg, fg: t.userFg };
  const body = wrap([{ text: sanitize(m.content) || ' ', style }], maxW - 2);
  const bw = Math.min(maxW, Math.max(...body.map(lineWidth)) + 2);
  for (const l of body) {
    const pad = bw - 2 - lineWidth(l);
    lines.push([{ text: ' '.repeat(Math.max(0, o.width - bw)) }, { text: ' ', style }, ...l.map((s) => ({ ...s, style })), { text: ' '.repeat(Math.max(0, pad)) + ' ', style }]);
  }
  const recalled = Array.isArray(m.meta?.recalled) ? (m.meta!.recalled as RecalledNoteMeta[]) : [];
  if (recalled.length > 0) {
    const rLines = renderRecalledLines(recalled, { width: o.width, theme: t, ascii: o.ascii, expanded: Boolean(o.expanded[m.id]) });
    for (const rl of rLines) {
      const rw = lineWidth(rl);
      lines.push(rw < o.width ? [{ text: ' '.repeat(Math.max(0, o.width - rw)) }, ...rl] : rl);
    }
  }
  return { lines, blocks: [{ kind: 'message', msgId: m.id, start: 0, end: lines.length, text: m.content, ...(recalled.length > 0 ? { hasRecalled: true } : {}) }] };
}

function extractSummaryText(content: string | undefined): string {
  if (!content) return '';
  return content.replace(/^\s*\*\*Conversation summary\*\*\s*/i, '').trim();
}

function assistant(m: Message, header: boolean, o: TranscriptOpts): Piece {
  const t = o.theme;
  const lines: Line[] = [];
  const blocks: Block[] = [];
  const isError = m.meta?.kind === 'error';
  const notice = m.meta?.kind === 'task_result' || m.meta?.kind === 'routine_result';
  if (m.meta?.kind === 'summary') {
    const hasTokens = typeof m.meta.beforeTokens === 'number' && typeof m.meta.afterTokens === 'number';
    const covered = typeof m.meta.coveredMessages === 'number' ? ` · ${m.meta.coveredMessages} messages` : '';
    const label = hasTokens
      ? ` ${formatCompactedHeadline(m.meta.beforeTokens, m.meta.afterTokens)}${covered} `
      : ` Earlier conversation compacted · ${m.meta.coveredMessages ?? '?'} messages summarised `;
    lines.push(clipLine([
      { text: o.ascii ? '~ ' : '⋯ ', style: { fg: t.faint || undefined } },
      { text: label, style: { fg: t.dim || undefined, italic: true } },
    ], o.width));
    const rawSummary = typeof m.meta.summary === 'string' && m.meta.summary.trim()
      ? m.meta.summary.trim()
      : extractSummaryText(m.content);
    if (rawSummary) {
      const ind: Line = [{ text: '  ', style: {} }];
      const wrapped = wrap(
        [{ text: sanitizeInline(rawSummary).replace(/\s+/g, ' ').trim(), style: { fg: t.dim || undefined, italic: true } }],
        Math.max(10, o.width - 2),
        ind,
        ind,
      );
      for (const wl of wrapped.slice(0, 3)) {
        lines.push(clipLine(wl, o.width));
      }
    }
    return { lines, blocks: [{ kind: 'message', msgId: m.id, start: 0, end: lines.length, text: m.content || rawSummary }] };
  }
  if (header) {
    lines.push([{ text: o.agent.name, style: { fg: t.accent || undefined, bold: true } }, { text: `  ${clock(m.createdAt)}`, style: { fg: t.dim || undefined } }, ...(m.meta?.model ? [{ text: ` · ${m.meta.model}`, style: { fg: t.faint || undefined } }] : [])]);
  }
  const replyTo = m.meta?.replyTo as ReplyToMeta | undefined;
  if (replyTo && (replyTo.taskNumber != null || replyTo.preview || replyTo.taskTitle)) {
    const arrow = o.ascii ? '<-' : '↩';
    const num = replyTo.taskNumber != null ? ` #${replyTo.taskNumber}` : '';
    const refText = replyTo.preview
      ? `"${sanitize(replyTo.preview).replace(/\s+/g, ' ').slice(0, Math.max(12, o.width - 24))}"`
      : replyTo.taskTitle
        ? sanitize(replyTo.taskTitle).replace(/\s+/g, ' ').slice(0, Math.max(12, o.width - 24))
        : '';
    const st = replyTo.status && replyTo.status !== 'done' ? ` · ${replyTo.status}` : '';
    const stColor = replyTo.status === 'error' ? t.err : t.warn;
    lines.push(clipLine([
      { text: `${arrow}${num}`, style: { fg: t.accent2 || undefined, bold: true } },
      ...(refText ? [{ text: ` · ${refText}`, style: { fg: t.dim || undefined } }] : []),
      ...(st ? [{ text: st, style: { fg: stColor || undefined } }] : []),
    ], o.width));
  }
  const isLegacyEmpty = OLD_EMPTY_REPLY_RE.test((m.content || '').trim());
  const isBlankDone = !m.content && !m.meta?.streaming && !m.attachments?.length;
  const interruptedTools = Array.isArray(m.meta?.interruptedTools)
    ? (m.meta!.interruptedTools as unknown[]).map((x) => sanitizeInline(String(x))).filter(Boolean)
    : [];
  const isEmptyReply = !isError && (Boolean(m.meta?.emptyReply) || isLegacyEmpty || isBlankDone);
  if (notice) {
    const runLabel = m.meta?.kind === 'routine_result' ? routineRunLabel(m.meta) : null;
    lines.push([{ text: m.meta?.kind === 'task_result' ? `${o.ascii ? '>>' : '⇉'} Background task finished` : `${o.ascii ? '@' : '⟳'} Routine finished${runLabel ? ` · ${runLabel}` : ''}`, style: { fg: t.accent2 || undefined, bold: true } }]);
  }
  if (isEmptyReply) {
    const headText = interruptedTools.length
      ? `${o.ascii ? '!' : '⚠'} Run ended with interrupted tool`
      : `${o.ascii ? '!' : '⚠'} No text reply`;
    lines.push(clipLine([{ text: headText, style: { fg: t.warn || undefined, bold: true } }], o.width));
  }
  const hasBar = notice || isEmptyReply;
  const bodyW = Math.max(10, o.width - (hasBar ? 2 : 0));
  const base: Style = isError ? { fg: t.err || undefined } : isEmptyReply ? { fg: t.warn || undefined } : { fg: t.fg || undefined };
  const fallbackEmpty = interruptedTools.length
    ? `The run ended without a text reply. Interrupted tool(s): ${interruptedTools.join(', ')} — that step did not report a result, so nothing it was doing is confirmed done. Please retry or check the tool output above.`
    : 'The run ended without a text reply. Check any interrupted tool steps above before assuming work completed, and retry if needed.';
  const content = (isLegacyEmpty || isBlankDone) ? (m.meta?.streaming ? '' : fallbackEmpty) : m.content;
  const md = renderMarkdown(content, bodyW, { theme: t, ascii: o.ascii, base });
  const off = lines.length;
  const bar: Line = notice
    ? [{ text: o.ascii ? '| ' : '▏ ', style: { fg: t.accent2 || undefined } }]
    : isEmptyReply
      ? [{ text: o.ascii ? '| ' : '▏ ', style: { fg: t.warn || undefined } }]
      : [];
  for (const l of md.lines) lines.push([...bar, ...l]);
  if (m.meta?.streaming && o.running) {
    const last = lines[lines.length - 1] ?? [];
    if (!content) lines.push([...bar, { text: `${(o.ascii ? SPINNER_ASCII : SPINNER)[o.frame % (o.ascii ? 4 : 10)]} `, style: { fg: t.running || undefined } }, { text: 'writing…', style: { fg: t.dim || undefined, italic: true } }]);
    else last.push({ text: o.ascii ? '_' : '▍', style: { fg: t.accent || undefined } });
  }
  const hint = (text: string) => lines.push(...wrap([{ text, style: { fg: t.dim || undefined } }], o.width));
  if (isError && (m.meta?.code === 'auth' || m.meta?.code === 'not_found')) hint('Check the provider key and model in Settings (7).');
  if (isError && m.meta?.code === 'paused') hint('In the transcript, P resumes this bot. U then P lifts a global pause. Individual pauses stay in effect.');
  if (isError && m.meta?.code === 'usage_cap') hint('A usage cap stopped this run. Outside the message box, U shows caps, c edits global caps and b edits bot caps.');
  if (isError && m.meta?.code === 'context_length') hint('This chat is too long for the model. Pick a larger model or clear the chat from the command palette.');
  blocks.push({ kind: 'message', msgId: m.id, start: 0, end: lines.length, text: m.content });
  for (const c of md.code) blocks.push({ kind: 'code', msgId: m.id, start: off + c.line, end: off + c.line + c.height, text: c.code, code: c });
  return { lines, blocks };
}

export function statusView(status: string, t: Theme, ascii: boolean, frame: number): { icon: string; label: string; color: string | undefined } {
  switch (status) {
    case 'running': return { icon: (ascii ? SPINNER_ASCII : SPINNER)[frame % (ascii ? 4 : 10)], label: 'running', color: t.running || undefined };
    case 'awaiting_approval': return { icon: ascii ? '!' : '⚠', label: 'needs approval', color: t.warn || undefined };
    case 'error': return { icon: ascii ? 'x' : '✕', label: 'failed', color: t.err || undefined };
    case 'denied': return { icon: ascii ? '-' : '⊘', label: 'denied', color: t.err || undefined };
    case 'expired': return { icon: ascii ? '-' : '⌛', label: 'expired', color: t.dim || undefined };
    case 'interrupted': return { icon: ascii ? '!' : '⏸', label: 'interrupted', color: t.warn || undefined };
    default: return { icon: ascii ? 'v' : '✓', label: 'done', color: t.ok || undefined };
  }
}

function toolCard(m: Message, o: TranscriptOpts): Piece {
  const t = o.theme;
  const status = toolStatus(m);
  const st = statusView(status, t, o.ascii, o.frame);
  const waiting = status === 'awaiting_approval';
  const open = !!o.expanded[m.id] || waiting;
  const bg = t.raised || undefined;
  const W = o.width;
  const name = m.name ?? 'tool';
  const icon = o.ascii ? '>' : TOOL_ICON[name] ?? '⚙';
  const caret = open ? (o.ascii ? 'v' : '▾') : (o.ascii ? '>' : '▸');
  const right: Line = [{ text: `${st.icon} ${st.label}`, style: { fg: st.color, bg } }, ...(m.meta?.durationMs != null ? [{ text: ` · ${(m.meta.durationMs / 1000).toFixed(1)}s`, style: { fg: t.dim || undefined, bg } }] : []), { text: ' ', style: { bg } }];
  const leftL: Line = [{ text: ` ${caret} `, style: { fg: t.dim || undefined, bg } }, { text: `${icon} `, style: { fg: (waiting || status === 'interrupted' ? t.warn : t.accent2) || undefined, bg } }, { text: name, style: { fg: t.strong || undefined, bold: true, bg } }, { text: '  ' + sanitize(toolSummary(name, m.meta?.args)).replace(/\s+/g, ' '), style: { fg: t.dim || undefined, bg } }];
  const rw = lineWidth(right);
  const clipped = clipLine(leftL, Math.max(8, W - rw - 1));
  const gap = Math.max(1, W - lineWidth(clipped) - rw);
  const lines: Line[] = [[...clipped, { text: ' '.repeat(gap), style: { bg } }, ...right]];
  const pad = (l: Line): Line => { const w = lineWidth(l); return w < W ? [...l, { text: ' '.repeat(W - w), style: { bg } }] : l; };
  if (open) {
    const inner = W - 4;
    const ind: Line = [{ text: '   ', style: { bg } }];
    if (waiting && m.meta?.reason) for (const l of wrap([{ text: sanitize(String(m.meta.reason)), style: { fg: t.warn || undefined, bg } }], inner, ind, ind)) lines.push(pad(l));
    const args = m.meta?.args ? JSON.stringify(m.meta.args, null, 2) : '';
    if (args && args !== '{}') {
      const argLines = args.split('\n');
      for (const raw of argLines.slice(0, 12)) for (const l of wrap([{ text: sanitize(raw), style: { fg: t.dim || undefined, bg } }], inner, ind, ind)) lines.push(pad(l));
      if (argLines.length > 12) lines.push(pad([...ind, { text: `… ${argLines.length - 12} more lines`, style: { fg: t.faint || undefined, bg } }]));
    }
    if (waiting) lines.push(pad([...ind, { text: '^p review · i inspect arguments', style: { fg: t.dim || undefined, bg } }]));
    else if (m.content) {
      lines.push(pad([{ text: '', style: { bg } }]));
      const out = sanitize(m.content).split('\n');
      const LIMIT = 24;
      for (const raw of out.slice(0, LIMIT)) for (const l of wrap([{ text: raw || ' ', style: { fg: t.codeFg || undefined, bg } }], inner, ind, ind)) lines.push(pad(l));
      if (out.length > LIMIT) lines.push(pad([...ind, { text: `… ${out.length - LIMIT} more lines · select in chat, ^o`, style: { fg: t.dim || undefined, bg } }]));
      if (m.meta?.fullOutput) lines.push(pad([...ind, { text: `Full output saved in Files: ${m.meta.fullOutput}`, style: { fg: t.faint || undefined, bg } }]));
    }
    lines.push(pad([{ text: '', style: { bg } }]));
  }
  return { lines, blocks: [{ kind: 'tool', msgId: m.id, start: 0, end: lines.length, text: m.content, toolName: name }] };
}

// ---- bot-to-bot cards (docs/API.md "Agent messaging") ---------------------------------------------
interface CardSpec { fromId: string; fromName: string; toId: string; toName: string; when: number; status: string; body: string; reply?: string | null; error?: string | null; note?: string | null; title?: string; failed?: boolean; intent?: string; priority?: string }

function card(m: Message, c: CardSpec, o: TranscriptOpts): Piece {
  const t = o.theme;
  const W = o.width;
  const bg = t.raised || undefined;
  const failed = c.failed || c.status === 'failed' || c.status === 'rejected' || c.status === 'cancelled' || c.status === 'expired';
  const color = failed ? t.err : c.status === 'replied' ? t.ok : t.running;
  const from = o.agentsById.get(c.fromId), to = o.agentsById.get(c.toId);
  const blankSprite = [[{ text: '      ', style: { bg } }], [{ text: '      ', style: { bg } }]];
  const sprite = (a: Agent | undefined) => (a ? avatarLines(a, bg ?? '#000000', o.spriteMode).small : blankSprite);
  const fs = sprite(from);
  void to;
  const pad = (l: Line): Line => { const w = lineWidth(l); return w < W ? [...l, { text: ' '.repeat(W - w), style: { bg } }] : clipLine(l, W); };
  const arrow = o.ascii ? '->' : '→';
  const edge: Style = { fg: (failed ? t.err : t.accent2) || undefined, bg };
  const bar = { text: o.ascii ? '|' : '▎', style: edge };
  const live = c.status === 'queued' || c.status === 'running';
  const icon = live ? (o.ascii ? SPINNER_ASCII : SPINNER)[o.frame % (o.ascii ? 4 : 10)] : failed ? (o.ascii ? 'x' : '✕') : c.status === 'replied' ? (o.ascii ? 'v' : '✓') : (o.ascii ? '*' : '●');
  const statusText = c.status === 'running' ? 'working on it' : c.status;
  const bd = badges(c, o.ascii);
  const right: Line = [...(bd.length ? [{ text: `${bd.join(' · ')}  `, style: { fg: (c.priority === 'urgent' ? t.err : t.warn) || undefined, bg, bold: true } }] : []), { text: `${icon} ${statusText}`, style: { fg: color || undefined, bg } }, { text: `  ${clock(c.when)} `, style: { fg: t.dim || undefined, bg } }];
  const lines: Line[] = [];
  const name = (n: string): Span => ({ text: n, style: { bg, bold: true, fg: t.strong || undefined } });
  const head: Line = [bar, { text: ' ', style: { bg } }, ...fs[0], { text: ' ', style: { bg } }, ...(c.title ? [{ text: c.title, style: { bg, bold: true, fg: (failed ? t.err : t.strong) || undefined } }] : [name(c.fromName), { text: ` ${arrow} `, style: { bg, fg: t.dim || undefined } }, name(c.toName)])];
  const rw = lineWidth(right);
  const hl = clipLine(head, Math.max(10, W - rw - 1));
  lines.push([...hl, { text: ' '.repeat(Math.max(1, W - lineWidth(hl) - rw)), style: { bg } }, ...right]);
  // Body starts beside the sprite's second row, then keeps the same indent.
  const ind: Line = [bar, { text: ' '.repeat(8), style: { bg } }];
  const body = renderMarkdown(c.body || ' ', W - 9, { theme: t, ascii: o.ascii, base: { fg: t.fg || undefined, bg } }).lines;
  body.forEach((l, i) => lines.push(pad([...(i === 0 ? [bar, { text: ' ', style: { bg } }, ...fs[1], { text: ' ', style: { bg } }] : ind), ...l.map((sp) => ({ ...sp, style: { bg, ...sp.style } }))])));
  if (c.note) for (const l of wrap([{ text: c.note, style: { fg: t.warn || undefined, bg, italic: true } }], W - 4, ind, ind)) lines.push(pad(l));
  if (c.error) for (const l of wrap([{ text: c.error, style: { fg: t.err || undefined, bg } }], W - 4, ind, ind)) lines.push(pad(l));
  if (c.reply) {
    const open = !!o.expanded[m.id];
    lines.push(pad([...ind, { text: `${open ? (o.ascii ? 'v' : '▾') : (o.ascii ? '>' : '▸')} reply from ${c.toName}`, style: { bg, fg: t.accent || undefined, bold: true } }, ...(open ? [] : [{ text: `  ${sanitize(c.reply).replace(/\s+/g, ' ').slice(0, Math.max(0, W - 34))}`, style: { bg, fg: t.dim || undefined } }])]));
    if (open) for (const l of renderMarkdown(c.reply, W - 11, { theme: t, ascii: o.ascii, base: { fg: t.fg || undefined, bg } }).lines) lines.push(pad([...ind, { text: '  ', style: { bg } }, ...l.map((s) => ({ ...s, style: { bg, ...s.style } }))]));
  }
  lines.push(pad([bar]));
  return { lines, blocks: [{ kind: 'agent', msgId: m.id, start: 0, end: lines.length, text: c.reply || c.body }] };
}

const nameOf = (o: TranscriptOpts, id: string, fallback?: string) => o.agentsById.get(id)?.name ?? fallback ?? 'deleted bot';

/** Outgoing: the sender's send_to_agent tool message, joined with its AgentMessage record. */
function outgoingCard(m: Message, r: AgentMessage, o: TranscriptOpts): Piece {
  return card(m, { fromId: r.fromAgentId, fromName: nameOf(o, r.fromAgentId), toId: r.toAgentId, toName: nameOf(o, r.toAgentId), when: r.createdAt, status: r.status, body: r.message, reply: r.reply, error: r.error, note: r.note, intent: r.intent, priority: r.priority }, o);
}

/** Incoming (meta.kind agent_message) and reply (meta.kind agent_reply) cards. */
function agentCard(m: Message, o: TranscriptOpts): Piece {
  const meta = m.meta ?? {};
  const fromId = String(meta.fromAgentId ?? '');
  const fromName = nameOf(o, fromId, meta.fromAgentName);
  if (meta.kind === 'agent_reply') {
    const failed = meta.status === 'failed';
    return card(m, { fromId, fromName, toId: m.agentId, toName: o.agent.name, when: m.createdAt, status: String(meta.status ?? 'replied'), body: String(meta.text ?? m.content), title: failed ? `${fromName} couldn't answer` : `Reply from ${fromName}`, failed }, o);
  }
  return card(m, { fromId, fromName, toId: m.agentId, toName: o.agent.name, when: m.createdAt, status: 'message', body: String(meta.text ?? m.content), intent: typeof meta.intent === 'string' ? meta.intent : undefined, priority: typeof meta.priority === 'string' ? meta.priority : undefined }, o);
}
