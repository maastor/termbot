import { viaLabel, isOutsideEvent } from './badges.js';
import type { Agent, Approval, ChatTask, Message } from '../api/types.js';
import { Frame, type Rect } from '../term/frame.js';
import type { Line, Style } from '../term/style.js';
import { sanitizeInline, truncate, width } from '../term/width.js';
import { hints, type KeyCtx } from '../state/keymap.js';
import { activeThread, DEFAULT_CHAT, MAIN_CHAT_ID, selectedChatId, thread, VIEWS, type Model, type View } from '../state/model.js';
import { activeChatTitle, activeTasksForThread, agentActiveTaskCount, agentHasRunningWork, cardContextParts, compareActiveTasks, isActiveTaskStatus, openChatTabsForAgent, tasksForThread, type ChatTab } from '../state/chats.js';
import { activeRunProgress, activeRunProgressForAgent, formatRunProgress, liveElapsedMs } from '../state/progress.js';
import { avatarLines } from './avatar.js';
import { shortWhen, SPINNER, SPINNER_ASCII, startOfDay } from './format.js';
import { formatContextMeter } from './context-meter.js';
import { runLabel } from '../state/runsettings.js';
import { HIT_Z } from './hits.js';
import { BOTS_PAD, botsLayout, effectiveBotScroll, layout, MIN_ATTACH_WIDTH, MIN_COLS, MIN_ROWS, ROW_H, type Layout } from './layout.js';
import { drawAutocompletePopup, drawOverlay } from './overlays.js';
import { computePopupRect, wrapStyledInput } from '../state/composer.js';
import { activeComposerPopup } from '../state/update.js';
import { drawPanel } from './panels.js';
import { isPaused } from '../state/usage.js';
import { displayedCard, focusedCard, previewCard } from '../state/pending.js';
import { peerLabel } from '../state/botmsg.js';
import { isUntrusted, kindsText, policyLine, provenanceText } from '../state/approvals.js';
import { CARD_H, drawTakeoverCard, drawViewer } from './browser.js';
import { security } from '../browser/protocol.js';
import { buildTranscript, messageRevision, prependTranscript, visible, type Transcript } from './transcript.js';
import { clipLine, lineWidth, wrap } from './wrap.js';
import { cellInSel } from '../state/mouse-select.js';
import type { Theme } from './theme.js';

export const spriteMode = (m: Model): 'color' | 'ascii' => (m.cfg.avatars === 'ascii' || !m.caps.unicode || m.caps.color === 0 ? 'ascii' : m.cfg.avatars === 'color' ? 'color' : 'color');
export const ascii = (m: Model) => !m.caps.unicode;
const C = (c: string) => c || undefined;

export function keyCtx(m: Model): KeyCtx {
  if (m.view !== 'chat' && m.focus !== 'bots') return 'panel';
  return focusedCard(m)?.kind ?? m.focus;
}

export function pendingForOpen(m: Model): Approval | null {
  const card = displayedCard(m);
  return card?.kind === 'approval' ? card.request : null;
}

export const unreadOf = (m: Model, id: string) => (m.unread[id] ?? 0) + (m.agentUnread[id] ?? 0);
export function unreadTotal(m: Model) { return m.agents.reduce((a, x) => a + unreadOf(m, x.id), 0); }

// ---- chat geometry (shared with update for paging and mouse) -------------------------------------
export interface ChatGeom { header: Rect; tabs: number; chatTabs: number | null; taskStrip: Rect | null; body: Rect; input: Rect; bigAvatar: boolean; inputLines: Line[]; inputCursor: { x: number; y: number } | null }

export function inputLayout(m: Model, w: number, agent: Agent | undefined): { lines: Line[]; cursor: { x: number; y: number } } {
  const t = m.theme;
  const text = m.input.text;
  const inner = Math.max(4, w - 4);
  if (!text) return { lines: [[{ text: `Message ${agent?.name ?? ''}`, style: { fg: C(t.faint), dim: !t.faint } }]], cursor: { x: 0, y: 0 } };
  return wrapStyledInput(text, m.input.cursor, inner, m.agents, t, { allowAll: false, highlightMcp: true });
}

export const CHAT_HEADER_H = 3;

export function chatGeom(m: Model, r: Rect): ChatGeom {
  const agent = m.agents.find((a) => a.id === m.openId);
  const bigAvatar = false;
  const headerH = CHAT_HEADER_H;
  const header = { x: r.x, y: r.y, w: r.w, h: headerH };
  const tabs = r.y + headerH;
  const il = inputLayout(m, r.w - 2, agent);
  const maxInput = Math.max(1, Math.min(8, Math.floor(r.h / 4)));
  const shown = Math.min(maxInput, il.lines.length);
  const card = displayedCard(m);
  const ih = card?.kind === 'takeover' ? CARD_H : card ? 4 : shown + 2;
  const input = { x: r.x + 1, y: r.y + r.h - ih, w: r.w - 2, h: ih };
  const thId = activeThread(m);
  const hasStrip = m.features.parallelTasks && !!thId && tasksForThread(m, thId).length > 0 && r.h >= 12;
  const stripH = hasStrip ? 1 : 0;
  const taskStrip = hasStrip ? { x: r.x + 2, y: input.y - 1, w: Math.max(10, r.w - 4), h: 1 } : null;
  const chatTabs = m.features.multipleChats && m.view === 'chat' ? tabs + 1 : null;
  const bodyTop = (chatTabs !== null ? chatTabs : tabs) + 1;
  const gap = r.h >= 24 ? 1 : 0;
  const body = { x: r.x + 2, y: bodyTop + gap, w: r.w - 4, h: Math.max(1, input.y - stripH - bodyTop - gap * 2) };
  // scroll the composer so the cursor stays visible
  const start = Math.max(0, Math.min(il.lines.length - shown, il.cursor.y - shown + 1));
  const lines = il.lines.slice(start, start + shown);
  const inputCursor = m.focus === 'input' && !card ? { x: input.x + 2 + il.cursor.x, y: input.y + 1 + il.cursor.y - start } : null;
  return { header, tabs, chatTabs, taskStrip, body, input, bigAvatar, inputLines: lines, inputCursor };
}

export function transcriptOf(m: Model, agentId: string, w: number): Transcript {
  const agent = m.agents.find((a) => a.id === agentId)!;
  const thId = activeThread(m, agentId) ?? thread(agentId);
  const th = m.threads[thId];
  const messages = th?.messages ?? [];
  // A page prepend only needs to render the prefix if every revision in the old tail still matches.
  const hasRoutes = Object.keys(m.routes).length > 0;
  const revision = (x: Message) => messageRevision(x, hasRoutes ? m.routes[x.id] : undefined);
  const expanded = m.chat[thId]?.expanded ?? {};
  const progress = activeRunProgress(m, thId);
  const progressSig = progress ? [progress.phase, progress.tool ?? '', progress.label ?? '', progress.at, Math.floor(liveElapsedMs(progress, m.now) / 1000)] : null;
  const envSig = JSON.stringify([w, m.theme.name, ascii(m), spriteMode(m), m.running.has(thId), progressSig, startOfDay(m.now),
    expanded, m.agentMessages, m.agents.map(a => [a.id, a.name, a.avatar, a.color])]);
  const hit = memo.get(thId);
  const delta = messages.length - (hit?.revisions.length ?? 0);
  const sameTail = hit && delta >= 0 && hit.envSig === envSig && (!hit.tr.live || hit.frame === m.frame)
    && hit.revisions.every((rev, i) => rev === revision(messages[delta + i]));
  if (sameTail && !delta) return hit.tr;
  const opts = {
    theme: m.theme, width: w, agent, agentsById: new Map(m.agents.map((a) => [a.id, a])), sentBy: new Map(m.agentMessages.filter((r) => r.senderMessageId).map((r) => [r.senderMessageId!, r])), routes: m.routes, expanded,
    running: m.running.has(thId), progress, frame: m.frame, now: m.now, ascii: ascii(m), spriteMode: spriteMode(m),
  };
  const older = sameTail && !hit.tr.live && hit.firstVis ? messages.slice(0, delta) : null;
  const tr = (older && hit?.firstVis && prependTranscript(older, hit.tr, hit.firstVis, opts, true)) || buildTranscript(messages, opts);
  const revisions = older && hit ? older.map(revision).concat(hit.revisions) : messages.map(revision);
  const firstVis = messages.find(visible) ?? null;
  memo.set(thId, { envSig, revisions, firstVis, frame: m.frame, tr });
  if (memo.size > 50) memo.delete(memo.keys().next().value!);
  return tr;
}

const memo = new Map<string, { envSig: string; revisions: ReturnType<typeof messageRevision>[]; firstVis: Message | null; frame: number; tr: Transcript }>();

// ---- the whole screen --------------------------------------------------------------------------------
export function view(m: Model): Frame {
  const t = m.theme;
  const f = new Frame(m.cols, m.rows, { bg: C(t.bg), fg: C(t.fg) });
  const L = layout(m);
  if (L.tooSmall) { tooSmall(f, m); return f; }
  if (m.browser) { drawViewer(f, m); drawOverlays(f, m); return f; }
  if (m.conn.state !== 'online' && !m.conn.everOnline) { connectionScreen(f, m); drawOverlays(f, m); return f; }
  f.box(L.frame, { fg: C(t.frame), bg: C(t.bg) }, { ascii: ascii(m) });
  if (L.left) drawBots(f, m, L.left, L);
  if (L.rule !== null) {
    for (let y = L.frame.y + 1; y < L.footer.y; y++) f.text(L.rule, y, ascii(m) ? '|' : '│', { fg: C(t.rule) });
    if (!ascii(m)) f.text(L.rule, L.frame.y, '┬', { fg: C(t.frame) });
  }
  if (L.right) {
    if (!m.openId) emptyRight(f, m, L.right);
    else if (m.view === 'chat') drawChat(f, m, L.right);
    else drawPanel(f, m, L.right, chatHeaderH(L.right));
  }
  if (L.attach && L.attachRule !== null && L.right) {
    for (let y = L.frame.y + 1; y < L.footer.y; y++) f.text(L.attachRule, y, ascii(m) ? '|' : '│', { fg: C(t.rule) });
    drawAttach(f, m, L.attach, L.right.w - 4);
  }
  drawFooter(f, m, L);
  drawOverlays(f, m);
  return f;
}

const chatHeaderH = (_r: Rect) => CHAT_HEADER_H;

export function fileScrollMax(m: Model): number {
  const r = layout(m).right;
  const file = m.panels.files;
  if (!r || file?.type !== 'file') return 0;
  const text = (file.notice ? `${file.notice}\n` : '') + file.content;
  const rows = r.h - chatHeaderH(r) - 4; // tabs, gap, title, gap
  return Math.max(0, wrap([{ text }], r.w - 4).length - rows);
}

function drawOverlays(f: Frame, m: Model) {
  if (m.overlays.length) {
    // Blank the body so transcript and pane text cannot show beside a modal.
    const t = m.theme;
    f.fill({ x: 1, y: 1, w: m.cols - 2, h: Math.max(0, m.rows - 3) }, { bg: C(t.bg), fg: C(t.fg) });
  }
  for (let i = 0; i < m.overlays.length; i++) drawOverlay(f, m, m.overlays[i], i === m.overlays.length - 1);
  if (m.toast && m.now - m.toast.at < 4000) {
    const t = m.theme;
    const color = m.toast.kind === 'error' ? t.err : m.toast.kind === 'ok' ? t.ok : t.accent;
    const icon = m.toast.kind === 'error' ? (ascii(m) ? '!' : '✕') : m.toast.kind === 'ok' ? (ascii(m) ? '*' : '✓') : (ascii(m) ? 'i' : '●');
    const text = truncate(m.toast.text, Math.max(10, m.cols - 12));
    const w = width(text) + 6;
    const x = Math.max(1, m.cols - w - 2), y = m.rows - 2;
    const st: Style = { bg: C(t.raised), fg: C(t.strong) };
    f.fill({ x, y, w, h: 1 }, st);
    f.line(x, y, [{ text: ` ${icon} `, style: { ...st, fg: C(color), bold: true } }, { text, style: st }, { text: '  ', style: st }], w);
  }
}

function tooSmall(f: Frame, m: Model) {
  const t = m.theme;
  const msg = [`Terminal too small`, `${m.cols}×${m.rows} — needs at least ${MIN_COLS}×${MIN_ROWS}`, 'Make the window bigger or the font smaller.'];
  const y0 = Math.max(0, Math.floor(m.rows / 2) - 2);
  msg.forEach((s, i) => { const tx = truncate(s, m.cols); f.text(Math.max(0, Math.floor((m.cols - width(tx)) / 2)), y0 + i, tx, i ? { fg: C(t.dim) } : { fg: C(t.strong), bold: true }); });
}

// ---- left pane -------------------------------------------------------------------------------------------
function drawBots(f: Frame, m: Model, r: Rect, L: Layout) {
  const t = m.theme;
  f.hits.add(r, { kind: 'bots-area' }, HIT_Z.container);
  const pad = BOTS_PAD;
  const inner = { x: r.x + pad, y: r.y, w: r.w - pad * 2, h: r.h };
  // header
  const total = unreadTotal(m);
  if (m.filter.active || m.filter.text.text) {
    const q = m.filter.text.text;
    f.text(inner.x, inner.y + 1, '/ ', { fg: C(t.accent), bold: true });
    f.text(inner.x + 2, inner.y + 1, q || 'filter bots…', q ? { fg: C(t.strong) } : { fg: C(t.faint) }, inner.w - 2);
    if (m.filter.active) f.cursor = { x: inner.x + 2 + width(q.slice(0, m.filter.text.cursor)), y: inner.y + 1 };
  } else {
    f.text(inner.x, inner.y + 1, 'termBot', { fg: C(t.strong), bold: true });
    const right = total ? `${total} unread` : L.single ? connLabel(m).text : '';
    if (right) f.text(inner.x + inner.w - width(right), inner.y + 1, right, total ? { fg: C(t.dim) } : { fg: C(connLabel(m).color) });
  }
  const list = { x: inner.x, y: inner.y + 3, w: inner.w, h: r.h - 4 };
  const bl = botsLayout(m, list.w);
  const scroll = effectiveBotScroll(bl, m.botScroll, list.h);
  const vis = (y: number) => y - scroll;
  if (bl.empty) {
    const msg = bl.filtered ? 'No bots match.' : 'No bots yet — press n to create one.';
    f.text(list.x, list.y + 1, truncate(msg, list.w), { fg: C(t.dim) });
  }
  for (const h of bl.headers) {
    const y = list.y + vis(h.y);
    if (y < list.y || y >= list.y + list.h) continue;
    const title = truncate(h.name.toUpperCase(), Math.max(4, list.w - 4));
    f.text(list.x, y, title, { fg: C(t.dim), bold: true });
    const ruleX = list.x + width(title) + 1;
    const ruleW = list.x + list.w - ruleX;
    if (ruleW > 0) f.text(ruleX, y, (ascii(m) ? '-' : '─').repeat(ruleW), { fg: C(t.rule) });
  }
  for (const e of bl.entries) {
    const a = m.agents.find((x) => x.id === e.id);
    if (!a) continue;
    const y = list.y + vis(e.y);
    if (y + e.h <= list.y || y >= list.y + list.h) continue;
    const clip = { top: list.y, bottom: list.y + list.h };
    const topY = Math.max(clip.top, y);
    const botY = Math.min(clip.bottom, y + e.h);
    if (e.kind === 'tile') {
      // Never draw partially sliced pinned tiles at either the top or bottom edge.
      if (y < clip.top || y + e.h > clip.bottom) continue;
      drawTile(f, m, a, { x: list.x + e.x, y, w: e.w, h: e.h }, clip, e.id === m.botCursor);
      f.hits.add({ x: list.x + e.x, y, w: Math.max(e.w, 1), h: e.h }, { kind: 'bot', agentId: e.id }, HIT_Z.control);
    } else {
      drawRow(f, m, a, { x: list.x, y, w: list.w, h: ROW_H }, clip, e.id === m.botCursor);
      if (botY > topY) f.hits.add({ x: list.x - 1, y: topY, w: list.w + 2, h: botY - topY }, { kind: 'bot', agentId: e.id }, HIT_Z.control);
    }
  }
  // scrollbar
  if (bl.height > list.h) {
    const maxS = Math.max(1, effectiveBotScroll(bl, bl.height, list.h));
    const th = Math.max(1, Math.round((list.h * list.h) / bl.height));
    const ty = Math.min(list.h - th, Math.round((scroll / maxS) * (list.h - th)));
    for (let i = 0; i < list.h; i++) f.text(r.x + r.w - 1, list.y + i, i >= ty && i < ty + th ? (ascii(m) ? '#' : '┃') : ' ', { fg: C(t.faint) });
  }
}

function badges(m: Model, a: Agent): Line {
  const t = m.theme;
  const out: Line = [];
  const n = m.approvals.filter((x) => x.agentId === a.id).length + (m.features.takeover ? m.takeovers.filter((x) => x.agentId === a.id).length : 0) + (m.features.secrets ? m.secrets.filter((x) => x.agentId === a.id).length : 0);
  if (n) out.push({ text: `${ascii(m) ? '!' : '⚠'}${n} `, style: { fg: C(t.warn), bold: true } });
  if (isPaused(m, a.id)) out.push({ text: `${ascii(m) ? '||' : '⏸'} `, style: { fg: C(t.warn) } });
  const activeTasks = m.features.parallelTasks ? agentActiveTaskCount(m, a.id) : 0;
  if (activeTasks > 0) out.push({ text: `${ascii(m) ? 'T' : '⇉'}${activeTasks} `, style: { fg: C(t.accent2), bold: true } });
  if (agentHasRunningWork(m, a.id) || !!activeRunProgressForAgent(m, a.id)) out.push({ text: `${(ascii(m) ? SPINNER_ASCII : SPINNER)[m.frame % (ascii(m) ? 4 : 10)]} `, style: { fg: C(t.running) } });
  return out;
}

function drawTile(f: Frame, m: Model, a: Agent, r: Rect, clip: { top: number; bottom: number }, selected: boolean) {
  const t = m.theme;
  const sp = avatarLines(a, t.bg || '#000000', spriteMode(m)).pinned;
  const sx = r.x + Math.max(0, Math.floor((r.w - 10) / 2));
  sp.forEach((l, i) => { const y = r.y + i; if (y >= clip.top && y < clip.bottom) f.line(sx, y, l, 10); });
  const unread = unreadOf(m, a.id);
  if (unread && r.y >= clip.top) f.text(Math.min(r.x + r.w - 1, sx + 9), r.y, ascii(m) ? '*' : '●', { fg: C(t.unread) });
  const star = m.local.primary === a.id ? (ascii(m) ? '* ' : '★ ') : '';
  const b = badges(m, a);
  const bw = lineWidth(b);
  const focused = selected && m.focus === 'bots';
  const open = a.id === m.openId;
  const pill = focused || open;
  const padW = pill ? 2 : 0;
  const labelW = Math.max(3, r.w - width(star) - bw - padW);
  const name = truncate(a.name, labelW);
  const st: Style = focused
    ? (t.name === 'mono' ? { inverse: true, bold: true } : { bg: C(t.selBg), fg: C(t.selFg), bold: true })
    : open
      ? (t.name === 'mono' ? { underline: true, bold: true } : { bg: C(t.pinActiveBg), fg: C(t.pinActiveFg), bold: true })
      : { fg: C(t.fg) };
  const label: Line = [
    ...b,
    ...(star ? [{ text: star, style: { fg: C(t.star) } }] : []),
    { text: pill ? ` ${name} ` : name, style: st },
  ];
  const lw = lineWidth(label);
  const y = r.y + 5;
  if (y >= clip.top && y < clip.bottom) f.line(r.x + Math.max(0, Math.floor((r.w - lw) / 2)), y, label, r.w + 1);
}

function drawRow(f: Frame, m: Model, a: Agent, r: Rect, clip: { top: number; bottom: number }, selected: boolean) {
  const t = m.theme;
  const focused = selected && m.focus === 'bots';
  const open = a.id === m.openId;
  const bg = focused ? C(t.selBg) : open ? C(t.raised) : undefined;
  const mono = t.name === 'mono';
  if (bg) for (let i = 0; i < r.h; i++) if (r.y + i >= clip.top && r.y + i < clip.bottom) f.fill({ x: r.x - 1, y: r.y + i, w: r.w + 2, h: 1 }, { bg });
  const sp = avatarLines(a, bg ?? (t.bg || '#000000'), spriteMode(m)).small;
  const nameX = r.x + 7;
  const pv = m.previews[a.id];
  const when = pv ? shortWhen(pv.at, m.now) : '';
  const b = badges(m, a);
  const unread = unreadOf(m, a.id);
  const unreadDot: Line = unread ? [{ text: `${when ? ' ' : ''}${ascii(m) ? '*' : '●'}`, style: { fg: C(t.unread) } }] : [];
  const right: Line = [...b, ...(when ? [{ text: when, style: { fg: C(focused ? t.selFg : t.dim) } }] : []), ...unreadDot];
  const rw = lineWidth(right);
  const star = m.local.primary === a.id ? (ascii(m) ? ' *' : ' ★') : '';
  const nameSt: Style = { fg: C(focused ? t.selFg : t.strong), bold: true, inverse: mono && focused ? true : undefined };
  const draw = (dy: number, fn: (y: number) => void) => { const y = r.y + dy; if (y >= clip.top && y < clip.bottom) fn(y); };
  draw(0, (y) => {
    f.line(r.x, y, sp[0], 6);
    const nm = truncate(a.name, Math.max(3, r.w - 8 - rw - width(star)));
    f.text(nameX, y, nm, nameSt);
    if (star) f.text(nameX + width(nm), y, star, { fg: C(focused ? t.selFg : t.star) });
    if (rw) f.line(r.x + r.w - rw, y, focused ? right.map(s => ({ ...s, style: { ...s.style, fg: C(t.selFg) } })) : right, rw);
  });
  draw(1, (y) => {
    f.line(r.x, y, sp[1] ?? [], 6);
    const prog = activeRunProgressForAgent(m, a.id);
    if (prog) {
      f.text(nameX, y, formatRunProgress(prog, m.now, Math.max(3, r.w - 7), ascii(m)), { fg: C(focused ? t.selFg : t.running), dim: mono });
      return;
    }
    const text = pv?.text ? (pv.role === 'user' ? `You: ${pv.text}` : pv.text) : a.title || a.description || 'No messages yet';
    f.text(nameX, y, truncate(text, Math.max(3, r.w - 7)), { fg: C(focused ? t.selFg : t.dim), dim: mono });
  });
}

// ---- right pane -----------------------------------------------------------------------------------------
function connLabel(m: Model): { text: string; color: string } {
  const t = m.theme;
  const a = ascii(m);
  switch (m.conn.state) {
    case 'online': return { text: `${a ? '*' : '●'} connected`, color: t.faint };
    case 'retrying': case 'connecting': case 'discovering': case 'starting': {
      const secs = m.conn.nextRetryAt ? Math.max(0, Math.ceil((m.conn.nextRetryAt - m.now) / 1000)) : 0;
      return { text: `${a ? 'o' : '◌'} reconnecting${secs ? ` in ${secs}s` : '…'}`, color: t.warn };
    }
    default: return { text: `${a ? 'x' : '✕'} offline`, color: t.err };
  }
}

function emptyRight(f: Frame, m: Model, r: Rect) {
  const t = m.theme;
  const a: Agent = { id: 'grok-bot-empty', name: '', title: '', description: '', systemPrompt: '', avatar: '👻', color: '#86a8ff', createdAt: 0 };
  const sp = avatarLines(a, t.bg || '#000000', spriteMode(m)).big;
  const y0 = r.y + Math.max(1, Math.floor(r.h / 2) - 6);
  const cx = r.x + Math.floor(r.w / 2);
  sp.forEach((l, i) => f.line(cx - 6, y0 + i, l, 12));
  const lines = [m.agents.length ? 'Pick a bot to start chatting' : 'Create your first bot', m.agents.length ? 'enter opens the highlighted bot · ^k for everything else' : 'press n to create one'];
  lines.forEach((s, i) => { const tx = truncate(s, r.w - 2); f.text(cx - Math.floor(width(tx) / 2), y0 + 8 + i, tx, i ? { fg: C(t.dim) } : { fg: C(t.strong), bold: true }); });
}

export function drawHeader(f: Frame, m: Model, r: Rect, agent: Agent, big: boolean) {
  const t = m.theme;
  const av = avatarLines(agent, t.bg || '#000000', spriteMode(m));
  const sp = big ? av.big : av.small;
  const sw = big ? 12 : 6;
  // Small header: the sprite and three text rows fit in the 3 rows above the tab strip.
  sp.slice(0, big ? undefined : 3).forEach((l, i) => f.line(r.x + 2, r.y + i, l, sw));
  const tx = r.x + 2 + sw + 2;
  const ty = big ? r.y + 2 : r.y;
  const conn = connLabel(m);
  const cw = width(conn.text);
  const nameW = r.w - (tx - r.x) - 2 - (big ? 0 : cw + 2);
  f.text(r.x + r.w - cw - 2, r.y + (big ? 1 : 0), conn.text, { fg: C(conn.color) });
  const star = m.local.primary === agent.id ? (ascii(m) ? ' *' : ' ★') : '';
  const chatTitle = m.features.multipleChats ? activeChatTitle(m, agent.id) : '';
  if (chatTitle) {
    const onMain = selectedChatId(m, agent.id) === MAIN_CHAT_ID;
    const plus = ' +';
    const mainBtn = onMain ? '' : ' Main';
    const reserve = width(plus) + width(mainBtn);
    const headLine: Line = [
      { text: agent.name, style: { fg: C(t.strong), bold: true } },
      ...(star ? [{ text: star, style: { fg: C(t.star) } }] : []),
      { text: ' · ', style: { fg: C(t.faint) } },
      { text: chatTitle, style: { fg: C(chatTitle === 'Main chat' ? t.dim : t.accent2) } },
    ];
    const clippedHead = clipLine(headLine, Math.max(8, nameW - reserve));
    f.line(tx, ty, clippedHead);
    f.hits.add({ x: tx, y: ty, w: lineWidth(clippedHead), h: 1 }, { kind: 'header-chats' }, HIT_Z.control);
    let hx = tx + lineWidth(clippedHead);
    if (mainBtn && hx + width(mainBtn) + width(plus) <= tx + nameW) {
      f.text(hx, ty, mainBtn, { fg: C(t.accent), bold: true });
      f.hits.add({ x: hx, y: ty, w: width(mainBtn), h: 1 }, { kind: 'header-main-chat' }, HIT_Z.control);
      hx += width(mainBtn);
    }
    if (hx + width(plus) <= tx + Math.max(nameW, width(plus))) {
      f.text(hx, ty, plus, { fg: C(t.accent), bold: true });
      f.hits.add({ x: hx, y: ty, w: width(plus), h: 1 }, { kind: 'header-new-chat' }, HIT_Z.control);
    }
  } else {
    f.text(tx, ty, truncate(agent.name, nameW), { fg: C(t.strong), bold: true });
    if (star) f.text(tx + width(truncate(agent.name, nameW)), ty, star, { fg: C(t.star) });
  }
  const sub: { text: string; style: Style; hit?: 'header-tasks' | 'header-approvals' }[] = [];
  const thId = activeThread(m, agent.id) ?? thread(agent.id);
  const running = m.running.has(thId);
  const progress = activeRunProgress(m, thId);
  const subMaxW = r.w - (tx - r.x) - 2;
  const activeTaskN = m.features.parallelTasks ? activeTasksForThread(m, thId).length : 0;
  if (progress) {
    const spin = (ascii(m) ? SPINNER_ASCII : SPINNER)[m.frame % (ascii(m) ? 4 : 10)];
    const stopHint = running ? (ascii(m) ? ' - ^c to stop' : ' · ^c to stop') : '';
    const budget = Math.max(8, subMaxW - width(spin) - 1 - width(stopHint));
    sub.push({ text: `${spin} ${formatRunProgress(progress, m.now, budget, ascii(m))}${stopHint}`, style: { fg: C(t.running) } });
  } else if (running) sub.push({ text: `${(ascii(m) ? SPINNER_ASCII : SPINNER)[m.frame % (ascii(m) ? 4 : 10)]} working · ^c to stop`, style: { fg: C(t.running) } });
  else if (activeTaskN > 0) sub.push({ text: `${(ascii(m) ? SPINNER_ASCII : SPINNER)[m.frame % (ascii(m) ? 4 : 10)]} ${activeTaskN} task${activeTaskN > 1 ? 's' : ''} active · ${m.focus === 'input' ? '/tasks' : 't inspect'}`, style: { fg: C(t.running) }, hit: 'header-tasks' });
  const peer = m.features.messagingV2 ? peerLabel(m.peers[agent.id]) : null;
  if (peer && !running && !progress) sub.push({ text: `${sub.length ? '  ' : ''}${ascii(m) ? '*' : '●'} ${peer}`, style: { fg: C(t.accent2) } });
  if (isPaused(m, agent.id)) {
    const typing = m.focus === 'input';
    const otherBot = m.botCursor !== agent.id;
    const leaveInput = otherBot || activeComposerPopup(m) ? 'S-tab' : 'esc';
    const action = m.pause.all ? `${typing ? `${leaveInput} · ` : ''}U then P`
      : typing ? `${leaveInput} then P` : m.focus === 'bots' && otherBot ? 'tab then P' : 'P resumes';
    const showAction = !focusedCard(m) && !m.filter.active;
    const label = `${m.pause.all ? 'all bots ' : ''}paused${showAction ? ` · ${action}` : ''}`;
    sub.unshift({ text: `${ascii(m) ? '||' : '⏸'} ${label}${sub.length ? '  ' : ''}`, style: { fg: C(t.warn), bold: true } });
  }
  const pend = m.approvals.filter((a) => a.agentId === agent.id).length;
  if (pend) sub.push({ text: `${sub.length ? '  ' : ''}${ascii(m) ? '!' : '⚠'} ${pend} pending approval${pend > 1 ? 's' : ''}`, style: { fg: C(t.warn) }, hit: 'header-approvals' });
  if (m.features.takeover && m.takeovers.some((x) => x.agentId === agent.id)) sub.push({ text: `${sub.length ? '  ' : ''}${ascii(m) ? '||' : '⏸'} waiting for you in the browser`, style: { fg: C(t.warn), bold: true } });
  if (sub.length) {
    f.line(tx, ty + 1, clipLine(sub, subMaxW));
    let off = 0;
    for (const seg of sub) {
      const segW = width(seg.text);
      const visW = Math.max(0, Math.min(segW, subMaxW - off));
      if (seg.hit && visW > 0) {
        const leadPad = seg.text.startsWith('  ') ? 2 : 0;
        if (visW > leadPad) f.hits.add({ x: tx + off + leadPad, y: ty + 1, w: visW - leadPad, h: 1 }, { kind: seg.hit }, HIT_Z.control);
      }
      off += segW;
      if (off >= subMaxW) break;
    }
  }
  {
    const h = m.conn.health;
    const level = policyLine(m, agent.id);
    const fallbackModel = m.contextUsage[thId]?.resolvedModel || h?.model || '';
    const label = [runLabel(m.runSettings[agent.id], h || fallbackModel ? { provider: h?.provider ?? '', model: fallbackModel } : undefined), level ? `approvals: ${level.replace(/\s*\(.*\)$/, '')}` : ''].filter(Boolean).join('  ·  ');
    const w = r.w - (tx - r.x) - 2;
    const meterMaxW = Math.max(0, Math.min(18, Math.floor(w * 0.45)));
    const queued = m.compaction[thId]?.phase === 'queued';
    const meter = formatContextMeter(m.contextUsage[thId], meterMaxW, ascii(m), queued);
    const compactBtn = !meter && meterMaxW >= width('Compact') ? 'Compact' : '';
    const rightW = meter ? width(meter.text) : width(compactBtn);
    const rightReserve = rightW > 0 ? rightW + 2 : 0;
    const leftW = Math.max(0, w - rightReserve);
    if (label && leftW > 0) {
      const hint = '  m change';
      const showHint = m.focus === 'chat' && width(label) + width(hint) <= leftW;
      const shown = truncate(label, showHint ? leftW - width(hint) : leftW);
      f.text(tx, ty + 2, shown, { fg: C(t.faint) });
      if (showHint) f.text(tx + width(label), ty + 2, hint, { fg: C(t.dim) });
      const hitW = showHint ? width(label) + width(hint) : width(shown);
      if (hitW > 0) f.hits.add({ x: tx, y: ty + 2, w: hitW, h: 1 }, { kind: 'header-model' }, HIT_Z.control);
    }
    if (meter && rightW <= w) {
      const meterFg = meter.tone === 'compacting' ? t.accent2 : meter.tone === 'danger' ? t.err : meter.tone === 'warn' ? t.warn : t.dim;
      const mx = tx + w - rightW;
      f.text(mx, ty + 2, meter.text, { fg: C(meterFg), bold: meter.tone !== 'normal' });
      f.hits.add({ x: mx, y: ty + 2, w: rightW, h: 1 }, { kind: 'header-compact' }, HIT_Z.control);
    } else if (compactBtn && rightW <= w) {
      const cx = tx + w - rightW;
      f.text(cx, ty + 2, compactBtn, { fg: C(t.dim) });
      f.hits.add({ x: cx, y: ty + 2, w: rightW, h: 1 }, { kind: 'header-compact' }, HIT_Z.control);
    }
  }
}

export function drawTabs(f: Frame, m: Model, r: Rect, y: number) {
  const t = m.theme;
  const a = ascii(m);
  f.text(r.x, y, (a ? '-' : '─').repeat(r.w), { fg: C(t.rule) });
  const names = { chat: 'Chat', 'side-chats': 'Side chats', tasks: 'Tasks', routines: 'Routines', memory: 'Memory', skills: 'Skills', files: 'Files', settings: 'Settings', identity: 'Identity' } as const;
  const shortNames = { chat: 'Chat', 'side-chats': 'Chats', tasks: 'Tasks', routines: 'Routines', memory: 'Mem', skills: 'Skills', files: 'Files', settings: 'Prefs', identity: 'ID' } as const;
  const shown = VIEWS.map((v, i) => ({ v, i })).filter(({ v }) => v !== 'identity' || m.features.identity); // identity only when the server has it
  const fullL = (v: View, i: number) => `${i + 1} ${names[v]}`;
  const compactL = (v: View, i: number) => `${i + 1} ${m.view === v ? names[v] : shortNames[v]}`;
  const maxW = Math.max(0, r.w - 2);
  const spanWith = (lbl: (v: View, i: number) => string, from: number, to: number) =>
    shown.slice(from, to).reduce((n, { v, i }, idx) => n + width(lbl(v, i)) + (idx ? 1 : 0), 0);
  // Full names when all tabs fit; otherwise compact inactive labels (active stays full) so 120-wide terminals show every tab.
  const labelOf = spanWith(fullL, 0, shown.length) <= maxW ? fullL : compactL;
  const activeAt = Math.max(0, shown.findIndex(({ v }) => v === m.view));
  let start = 0, end = shown.length;
  const span = (from: number, to: number) => spanWith(labelOf, from, to);
  if (span(0, shown.length) > maxW) {
    start = m.tabShift ?? activeAt; end = Math.min(shown.length, start + 1);
    if (m.tabShift == null) {
      start = activeAt; end = activeAt + 1;
      while (start > 0 && span(start - 1, end) + 2 <= maxW) start--;
    } else start = Math.max(0, Math.min(start, shown.length - 1));
    end = start + 1;
    while (end < shown.length && span(start, end + 1) + 2 <= maxW) end++;
    while (start > 0 && span(start - 1, end) + 2 <= maxW) start--;
  }
  const bar: Line = [];
  const tabRects: { view: View; offset: number; w: number }[] = [];
  let used = 0;
  const shiftAt: { dir: -1 | 1; offset: number }[] = [];
  if (start > 0) { shiftAt.push({ dir: -1, offset: 0 }); bar.push({ text: '‹', style: { fg: C(t.faint), bg: C(t.bg) } }); used += 1; }
  for (const { v, i } of shown.slice(start, end)) {
    const active = m.view === v;
    const label = labelOf(v, i);
    const gap = bar.length ? 1 : 0;
    const lw = width(label);
    if (used + gap + lw > maxW) break;
    if (gap) { bar.push({ text: ' ', style: { bg: C(t.bg) } }); used += 1; }
    tabRects.push({ view: v, offset: used, w: lw });
    bar.push({
      text: label,
      style: active
        ? (t.name === 'mono' ? { inverse: true, bold: true } : { fg: C(t.strong), bold: true, bg: C(t.raised) })
        : { fg: C(t.faint), bg: C(t.bg) },
    });
    used += lw;
  }
  if (end < shown.length) { shiftAt.push({ dir: 1, offset: used }); bar.push({ text: '›', style: { fg: C(t.faint), bg: C(t.bg) } }); used += 1; }
  if (!bar.length) return;
  const pad = used <= r.w - 4 ? 2 : 1;
  const rightAlign = m.view === 'chat' && r.w >= 64;
  const x = rightAlign ? Math.max(r.x + pad, r.x + r.w - pad - used) : r.x + pad;
  f.line(x, y, bar, used);
  for (const tr of tabRects) f.hits.add({ x: x + tr.offset, y, w: tr.w, h: 1 }, { kind: 'tab', view: tr.view }, HIT_Z.control);
  for (const s of shiftAt) f.hits.add({ x: x + s.offset, y, w: 1, h: 1 }, { kind: 'tab-shift', dir: s.dir }, HIT_Z.control);
}

interface SideTabItem {
  tab: ChatTab;
  runPrefix: string;
  title: string;
  bodyW: number;
  closeW: number;
  totalW: number;
}

export function computeChatTabWindow(m: Model, r: Rect): {
  mainTab: ChatTab;
  mainRunPrefix: string;
  sideItems: SideTabItem[];
  start: number;
  end: number;
  availW: number;
} | null {
  if (!m.openId) return null;
  const maxW = Math.max(0, r.w - 4);
  if (maxW < 8) return null;
  const a = ascii(m);
  const spin = (a ? SPINNER_ASCII : SPINNER)[m.frame % (a ? 4 : 10)];
  const allTabs = openChatTabsForAgent(m, m.openId);
  const mainTab = allTabs[0];
  const sideTabs = allTabs.slice(1);
  const mainRunPrefix = mainTab.running ? `${spin} ` : '';
  const mainW = width(` ${mainRunPrefix}${mainTab.title} `);
  const plusW = 4; // ' ' + ' + '
  const availW = Math.max(0, maxW - mainW - 1 - plusW);
  const titleCap = Math.min(16, Math.max(4, availW - 10));
  const sideItems: SideTabItem[] = sideTabs.map((tab) => {
    const runPrefix = tab.running ? `${spin} ` : '';
    const title = truncate(sanitizeInline(tab.title).replace(/\s+/g, ' ').trim() || 'Side chat', titleCap);
    const bodyW = width(` ${runPrefix}${title} `);
    const closeW = 2; // '× ' or 'x '
    return { tab, runPrefix, title, bodyW, closeW, totalW: bodyW + closeW };
  });
  if (!sideItems.length || availW <= 0) {
    return { mainTab, mainRunPrefix, sideItems, start: 0, end: 0, availW };
  }
  const spanW = (from: number, to: number) => {
    let w = 0;
    for (let i = from; i < to; i++) w += sideItems[i].totalW + (i > from ? 1 : 0);
    return w;
  };
  const rightArrowW = (e: number) => {
    if (e >= sideItems.length) return 0;
    const hidden = sideItems.length - e;
    const full = width(` +${hidden}${a ? '>' : '›'}`);
    return full;
  };
  const leftArrowW = (s: number) => (s > 0 ? 2 : 0); // '‹ '
  const fits = (s: number, e: number) => spanW(s, e) + leftArrowW(s) + rightArrowW(e) <= availW;

  let start = 0;
  let end = sideItems.length;
  if (spanW(0, sideItems.length) > availW) {
    if (m.chatTabShift == null) {
      const activeIdx = sideItems.findIndex((it) => it.tab.active);
      const anchor = activeIdx >= 0 ? activeIdx : 0;
      start = anchor;
      end = anchor + 1;
      while (end < sideItems.length && fits(start, end + 1)) end++;
      while (start > 0 && fits(start - 1, end)) start--;
      while (end < sideItems.length && fits(start, end + 1)) end++;
    } else {
      start = Math.max(0, Math.min(m.chatTabShift, sideItems.length - 1));
      end = start + 1;
      while (end < sideItems.length && fits(start, end + 1)) end++;
      while (start > 0 && fits(start - 1, end)) start--;
    }
  }
  return { mainTab, mainRunPrefix, sideItems, start, end, availW };
}

export function drawChatTabs(f: Frame, m: Model, r: Rect, y: number) {
  const win = computeChatTabWindow(m, r);
  if (!win) return;
  const t = m.theme;
  const a = ascii(m);
  const x0 = r.x + 2;
  const maxW = Math.max(0, r.w - 4);
  const rightLimit = x0 + maxW;
  const closeGlyph = a ? 'x' : '×';
  f.fill({ x: r.x, y, w: r.w, h: 1 }, { bg: C(t.bg) });

  const tabStyle = (active: boolean): Style => active
    ? (t.name === 'mono' ? { inverse: true, bold: true } : { fg: C(t.strong), bold: true, bg: C(t.raised) })
    : { fg: C(t.dim), bg: C(t.bg) };
  const closeStyle = (active: boolean): Style => active
    ? (t.name === 'mono' ? { inverse: true } : { fg: C(t.dim), bg: C(t.raised) })
    : { fg: C(t.faint), bg: C(t.bg) };

  let x = x0;
  // 1. Pinned Main tab (always first, never closeable)
  const mainSt = tabStyle(win.mainTab.active);
  const mainLine: Line = [
    { text: ' ', style: mainSt },
    ...(win.mainRunPrefix ? [{ text: win.mainRunPrefix, style: { ...mainSt, fg: C(t.running) } }] : []),
    { text: `${win.mainTab.title} `, style: mainSt },
  ];
  const mainW = Math.min(lineWidth(mainLine), rightLimit - x);
  if (mainW > 0) {
    f.line(x, y, clipLine(mainLine, mainW), mainW);
    f.hits.add({ x, y, w: mainW, h: 1 }, { kind: 'chat-tab', chatId: MAIN_CHAT_ID }, HIT_Z.control);
    x += mainW;
  }

  // Reserve space for the trailing ' + ' button
  const plusText = ' + ';
  const plusW = width(plusText);
  const sideEndLimit = Math.max(x, rightLimit - plusW - 1);

  if (win.sideItems.length > 0 && x + 1 < sideEndLimit) {
    x += 1; // gap after Main
    if (win.start > 0 && x + 1 < sideEndLimit) {
      const leftCh = a ? '<' : '‹';
      f.text(x, y, leftCh, { fg: C(t.accent), bold: true, bg: C(t.bg) });
      f.hits.add({ x, y, w: 1, h: 1 }, { kind: 'chat-tab-shift', dir: -1 }, HIT_Z.control);
      x += 2; // arrow + gap
    }

    const hiddenRight = Math.max(0, win.sideItems.length - win.end);
    const fullRightLbl = hiddenRight > 0 ? `+${hiddenRight}${a ? '>' : '›'}` : '';
    const shortRightLbl = hiddenRight > 0 ? (a ? '>' : '›') : '';
    const rightArrowReserve = hiddenRight > 0 ? Math.min(width(fullRightLbl) + 1, Math.max(0, sideEndLimit - x)) : 0;
    const tabsLimit = Math.max(x, sideEndLimit - rightArrowReserve);

    for (let i = win.start; i < win.end; i++) {
      const it = win.sideItems[i];
      if (i > win.start) {
        if (x + 1 >= tabsLimit) break;
        x += 1;
      }
      const rem = tabsLimit - x;
      if (rem < 4) break;
      const st = tabStyle(it.tab.active);
      const cst = closeStyle(it.tab.active);
      const maxBodyW = Math.max(2, rem - it.closeW);
      const bodyLine: Line = [
        { text: ' ', style: st },
        ...(it.runPrefix ? [{ text: it.runPrefix, style: { ...st, fg: C(t.running) } }] : []),
        { text: `${it.title} `, style: st },
      ];
      const clippedBody = clipLine(bodyLine, maxBodyW);
      const drawnBodyW = lineWidth(clippedBody);
      f.line(x, y, clippedBody, drawnBodyW);
      f.hits.add({ x, y, w: drawnBodyW, h: 1 }, { kind: 'chat-tab', chatId: it.tab.id }, HIT_Z.control);
      x += drawnBodyW;

      const closeW = Math.min(it.closeW, tabsLimit - x);
      if (closeW > 0) {
        const closeText = closeW >= 2 ? `${closeGlyph} ` : closeGlyph;
        f.text(x, y, closeText, cst);
        f.hits.add({ x, y, w: closeW, h: 1 }, { kind: 'chat-tab-close', chatId: it.tab.id, label: 'Close tab' }, HIT_Z.control);
        x += closeW;
      }
    }

    if (hiddenRight > 0 && x < sideEndLimit) {
      const rem = sideEndLimit - x;
      const lbl = rem >= width(fullRightLbl) + 1 ? fullRightLbl : (rem >= width(shortRightLbl) + 1 ? shortRightLbl : (rem >= 1 ? shortRightLbl : ''));
      if (lbl) {
        if (rem >= width(lbl) + 1) x += 1;
        const lw = Math.min(width(lbl), sideEndLimit - x);
        if (lw > 0) {
          f.text(x, y, truncate(lbl, lw), { fg: C(t.accent), bold: true, bg: C(t.bg) });
          f.hits.add({ x, y, w: lw, h: 1 }, { kind: 'chat-tab-shift', dir: 1 }, HIT_Z.control);
          x += lw;
        }
      }
    }
  }

  // Trailing '+' button
  const plusX = Math.min(x + 1, rightLimit - plusW);
  if (plusX >= x0 && plusX + plusW <= rightLimit) {
    f.text(plusX, y, plusText, { fg: C(t.accent), bold: true, bg: C(t.bg) });
    f.hits.add({ x: plusX, y, w: plusW, h: 1 }, { kind: 'header-new-chat' }, HIT_Z.control);
  }
}

function drawChat(f: Frame, m: Model, r: Rect) {
  const t = m.theme;
  const agent = m.agents.find((a) => a.id === m.openId);
  if (!agent) return emptyRight(f, m, r);
  const g = chatGeom(m, r);
  f.hits.add(g.body, { kind: 'chat-body' }, HIT_Z.container);
  f.hits.add(g.input, { kind: 'chat-input' }, HIT_Z.container);
  drawHeader(f, m, g.header, agent, g.bigAvatar);
  drawTabs(f, m, r, g.tabs);
  if (g.chatTabs !== null) drawChatTabs(f, m, r, g.chatTabs);
  const thId = activeThread(m, agent.id) ?? thread(agent.id);
  const th = m.threads[thId];
  const cs = m.chat[thId] ?? DEFAULT_CHAT();
  const tr = transcriptOf(m, agent.id, g.body.w);
  const total = tr.lines.length;
  const maxScroll = Math.max(0, total - g.body.h);
  const scroll = Math.min(cs.scroll, maxScroll);
  const start = Math.max(0, total - g.body.h - scroll);
  const sel = cs.sel !== null ? tr.blocks[cs.sel] : undefined;
  if (!th || (!th.loaded && th.loading)) {
    f.text(g.body.x, g.body.y + 1, 'Loading…', { fg: C(t.dim) });
  } else if (th.error && !th.messages.length) {
    f.text(g.body.x, g.body.y + 1, truncate(`Couldn't load this chat: ${th.error}`, g.body.w), { fg: C(t.err) });
  } else if (!total) {
    const hello = [`Say hi to ${agent.name}`, agent.description || agent.title || 'Ask anything. Tools, memory and skills are on the server.'];
    hello.forEach((s, i) => wrap([{ text: s }], g.body.w).forEach((l, j) => f.line(g.body.x, g.body.y + 1 + i * 2 + j, l, g.body.w, i ? { fg: C(t.dim) } : { fg: C(t.strong), bold: true })));
  }
  for (let i = 0; i < g.body.h; i++) {
    const li = start + i;
    const l = tr.lines[li];
    if (!l) continue;
    const inSel = sel && li >= sel.start && li < sel.end && m.focus === 'chat';
    if (inSel) f.text(g.body.x - 2, g.body.y + i, ascii(m) ? '>' : '▌', { fg: C(t.accent) });
    f.line(g.body.x, g.body.y + i, l, g.body.w);
    if (cs.mouseSel) {
      const paint = t.name === 'mono' ? { inverse: true } : { bg: C(t.selBg), fg: C(t.selFg) };
      for (let col = 0; col < g.body.w; col++) {
        if (cellInSel(cs.mouseSel, li, col)) f.recolor(g.body.x + col, g.body.y + i, paint);
      }
    }
  }
  const cardActive = !!focusedCard(m);
  if (start === 0 && th?.hasMore) {
    const load = m.focus === 'input' ? 'pgup' : 'g';
    const label = th.loadingOlder ? 'Loading older messages…' : cardActive || m.focus === 'bots' ? 'Older messages available' : `Older messages · ${load} to load`;
    f.fill({ ...g.body, h: 1 }, { bg: C(t.bg) });
    f.text(g.body.x, g.body.y, label, { fg: C(t.dim), italic: true }, g.body.w);
  }
  if (scroll > 0) {
    const jump = m.focus === 'input' && m.input.cursor !== m.input.text.length ? '^end' : 'end';
    const suffix = cardActive || m.focus === 'bots' ? '' : ` · ${jump} to jump down`;
    const label = ` ${ascii(m) ? 'v' : '↓'} ${scroll} more line${scroll === 1 ? '' : 's'}${suffix} `;
    const topAnchor = g.taskStrip ? g.taskStrip.y : g.input.y;
    const y = topAnchor > g.body.y + g.body.h ? topAnchor - 1 : m.rows - 1;
    f.text(g.body.x + Math.max(0, Math.floor((g.body.w - width(label)) / 2)), y, label, { fg: C(t.dim) }, g.body.w);
  }
  if (g.taskStrip) drawTaskStrip(f, m, g.taskStrip, tasksForThread(m, thId));
  drawInput(f, m, g, agent);
  if (!m.overlays.length) {
    const pop = activeComposerPopup(m);
    if (pop) {
      const anchorY = g.taskStrip ? g.taskStrip.y : g.input.y;
      const popRect = computePopupRect(g.body, anchorY, pop.items.length);
      if (popRect) drawAutocompletePopup(f, m, popRect, pop.items, pop.idx);
    }
  }
}

/** Compact 1-line parallel task strip safe at 80×24: `Tasks: [#1 ⠋ …] [#2 ◌ …] (t inspect)`. */
export function drawTaskStrip(f: Frame, m: Model, r: Rect, tasks: ChatTask[]) {
  if (!tasks.length || r.w < 12) return;
  const t = m.theme;
  const A = ascii(m);
  const active = tasks.filter((x) => isActiveTaskStatus(x.status)).sort(compareActiveTasks);
  const recent = tasks
    .filter((x) => !isActiveTaskStatus(x.status) && !(active.length > 0 && x.status === 'cancelled'))
    .sort((a, b) => (b.finishedAt ?? b.updatedAt) - (a.finishedAt ?? a.updatedAt))
    .slice(0, active.length ? 1 : 2);
  const shown = [...active, ...recent];
  const prefix = 'Tasks: ';
  const suffix = m.focus === 'input' ? ' (/tasks)' : (r.w >= 48 ? ' (t inspect)' : ' (t)');
  const budget = Math.max(8, r.w - width(prefix) - width(suffix));
  const glyph = (tk: ChatTask): { icon: string; color: string | undefined } => {
    if (tk.awaitingHuman === 'approval') return { icon: A ? '!' : '⚠', color: t.warn };
    if (tk.awaitingHuman === 'secret') return { icon: A ? '*' : '🔑', color: t.warn };
    switch (tk.status) {
      case 'running': return { icon: (A ? SPINNER_ASCII : SPINNER)[m.frame % (A ? 4 : 10)], color: t.running };
      case 'queued': return { icon: A ? '.' : '◌', color: t.dim };
      case 'done': return { icon: A ? 'v' : '✓', color: t.ok };
      case 'error': return { icon: A ? 'x' : '✕', color: t.err };
      case 'cancelled': return { icon: A ? '-' : '⊘', color: t.dim };
      case 'interrupted': return { icon: A ? '||' : '⏸', color: t.warn };
    }
  };
  const line: Line = [{ text: prefix, style: { fg: C(t.dim), bold: true } }];
  let used = 0;
  let rendered = 0;
  const maxTitle = shown.length === 1 ? Math.max(8, budget - 10) : shown.length === 2 ? Math.max(6, Math.floor(budget / 2) - 9) : Math.max(4, Math.floor(budget / 3) - 9);
  for (let i = 0; i < shown.length; i++) {
    const tk = shown[i];
    const g = glyph(tk);
    const safeTitle = sanitizeInline(tk.title);
    const cleanTitle = safeTitle.replace(/^(?:\s*(?:\/task\s+|run:\s*))+/i, '').replace(/\s+/g, ' ').trim() || safeTitle.replace(/\s+/g, ' ');
    const title = truncate(cleanTitle, Math.min(20, maxTitle));
    const pillText = `[#${tk.taskNumber} ${g.icon} ${title}]`;
    const gap = rendered > 0 ? 1 : 0;
    const moreReserve = i < shown.length - 1 ? 5 : 0;
    if (used + gap + width(pillText) + moreReserve > budget) {
      const shortPill = `[#${tk.taskNumber} ${g.icon}]`;
      if (used + gap + width(shortPill) + moreReserve <= budget) {
        if (gap) line.push({ text: ' ' });
        line.push({ text: `[#${tk.taskNumber} `, style: { fg: C(t.dim) } }, { text: g.icon, style: { fg: C(g.color ?? t.fg) } }, { text: ']', style: { fg: C(t.dim) } });
        used += gap + width(shortPill);
        rendered++;
        continue;
      }
      break;
    }
    if (gap) line.push({ text: ' ' });
    line.push(
      { text: `[#${tk.taskNumber} `, style: { fg: C(t.strong), bold: isActiveTaskStatus(tk.status) } },
      { text: `${g.icon} `, style: { fg: C(g.color ?? t.fg) } },
      { text: title, style: { fg: C(isActiveTaskStatus(tk.status) ? t.fg : t.dim) } },
      { text: ']', style: { fg: C(t.dim) } },
    );
    used += gap + width(pillText);
    rendered++;
  }
  const hidden = shown.length - rendered;
  if (hidden > 0) line.push({ text: ` +${hidden}`, style: { fg: C(t.dim) } });
  line.push({ text: suffix, style: { fg: C(t.faint) } });
  f.fill(r, { bg: C(t.bg) });
  f.line(r.x, r.y, clipLine(line, r.w), r.w);
  f.hits.add(r, { kind: 'task-strip' }, HIT_Z.control);
}

function drawInput(f: Frame, m: Model, g: ChatGeom, agent: Agent) {
  const t = m.theme;
  const card = displayedCard(m);
  const active = !!focusedCard(m);
  const focused = m.focus === 'input';
  const review = focused ? '^p review · type to compose' : '^p review';
  if (card?.kind === 'approval') {
    const pending = card.request;
    const st = { fg: C(t.warn) };
    const lvl = policyLine(m, pending.agentId);
    const shortLvl = lvl ? lvl.replace(/\s*\(.*\)$/, '') : null;
    const keys = !active ? review : m.features.approvalPolicy
      ? (pending.kinds?.length
        ? 'y once · n deny · esc later'
        : g.input.w < 68
          ? 'y once · A bot · g all · n deny · esc'
          : 'y once · A always (bot) · g always (all) · n deny · esc later')
      : 'y approve · n deny · esc later';
    const ctxParts = cardContextParts({ chatTitle: pending.chatTitle, taskNumber: pending.taskNumber, taskTitle: pending.taskTitle, taskId: pending.taskId, routineRunId: pending.routineRunId }, '');
    const titleLabel = ctxParts.length ? `${ascii(m) ? '!' : '⚠'} Approval needed · ${ctxParts.join(' · ')}` : `${ascii(m) ? '!' : '⚠'} Approval needed`;
    let rightLvl: string | null = null;
    if (lvl) {
      const fullLvl = truncate(lvl, Math.max(10, g.input.w - 30));
      if (g.input.w - 6 - width(titleLabel) >= width(fullLvl) + 4) {
        rightLvl = fullLvl;
      } else if (shortLvl) {
        const shortMax = Math.max(18, g.input.w - 6 - width(shortLvl) - 6);
        if (g.input.w - 6 - width(truncate(titleLabel, shortMax)) >= width(shortLvl) + 4) rightLvl = shortLvl;
      }
    }
    const rightReserve = rightLvl ? width(rightLvl) + 6 : 0;
    const titleMax = Math.max(18, g.input.w - 6 - rightReserve);
    const showRight = !!rightLvl && g.input.w - 6 - width(truncate(titleLabel, titleMax)) >= width(rightLvl) + 4;
    f.box(g.input, st, { ascii: ascii(m), title: [{ text: truncate(titleLabel, titleMax), style: { fg: C(t.warn), bold: true } }], ...(showRight && rightLvl ? { titleRight: [{ text: rightLvl, style: { fg: C(t.dim) } }] } : {}), footerRight: [{ text: keys, style: { fg: C(t.dim) } }] });
    const summary = `${pending.tool}: ${summaryOf(pending)}`;
    f.text(g.input.x + 2, g.input.y + 1, truncate(summary, g.input.w - 4), { fg: C(t.strong), bold: true });
    const originTxt = pending.provenance ? provenanceText(pending) : pending.via ? `via ${viaLabel(pending)}` : '';
    const rawReason = pending.reason || '';
    const displayReason = showRight
      ? rawReason
          .replace(/\s*\([^()]*inherited:[^()]*\)/gi, '')
          .replace(/\s*[:;,\-–—]?\s*\((Balanced|Cautious|Autonomous|Ask for everything|Custom rules|Inherit[^)]*)\)\s*$/i, '')
          .trim()
      : rawReason;
    const reasonTxt = pending.kinds?.length
      ? `always asks: ${kindsText(pending)}${displayReason ? ` · ${displayReason}` : ''}`
      : displayReason || 'The bot wants to run a tool that needs your OK.';
    const why = [originTxt, reasonTxt].filter(Boolean).join(' · ');
    f.text(g.input.x + 2, g.input.y + 2, truncate(why, g.input.w - 4), { fg: isUntrusted(pending) || pending.kinds?.length || isOutsideEvent(pending) ? C(t.warn) : C(t.dim) });
    return;
  }
  if (card?.kind === 'secret') {
    const sec = card.request;
    const st = { fg: C(t.warn) };
    const secCtx = cardContextParts({ chatTitle: sec.chatTitle, taskNumber: sec.taskNumber, taskTitle: sec.taskTitle, taskId: sec.taskId }, '');
    const secTitle = secCtx.length
      ? `${ascii(m) ? '*' : '🔑'} ${sec.agentName || 'A bot'} needs a secret · ${secCtx.join(' · ')}`
      : `${ascii(m) ? '*' : '🔑'} ${sec.agentName || 'A bot'} needs a secret`;
    const keys = active ? 'enter type it (masked) · x decline · esc later' : focused ? 'M-s focus · type to compose' : 'S type it (masked)';
    f.box(g.input, st, { ascii: ascii(m), title: [{ text: truncate(secTitle, Math.max(18, g.input.w - 6)), style: { fg: C(t.warn), bold: true } }], footerRight: [{ text: keys, style: { fg: C(t.dim) } }] });
    f.text(g.input.x + 2, g.input.y + 1, truncate(`${sec.label || sec.name}${sec.origin ? ` · for ${sec.origin}` : ''}`, g.input.w - 4), { fg: C(t.strong), bold: true });
    const secVia = sec.via ? `via ${viaLabel(sec)} · ` : '';
    const secWhy = secVia + (sec.reason || 'The bot is paused until you answer. It only gets a reference, never the value.');
    f.text(g.input.x + 2, g.input.y + 2, truncate(secWhy, g.input.w - 4), { fg: isOutsideEvent(sec) ? C(t.warn) : C(t.dim) });
    return;
  }
  if (card?.kind === 'takeover') {
    const tk = card.request;
    if (active) return drawTakeoverCard(f, m, g.input, tk);
    const lock = security(tk.url) === 'secure' ? (ascii(m) ? '[s]' : '🔒') : '!';
    f.box(g.input, { fg: C(t.warn) }, { ascii: ascii(m), title: [{ text: 'Needs you in the browser' }], footerRight: [{ text: review }] });
    f.text(g.input.x + 2, g.input.y + 1, truncate(tk.reason, g.input.w - 4), { fg: C(t.strong), bold: true });
    f.text(g.input.x + 2, g.input.y + 2, truncate(`${lock} ${tk.url}`, g.input.w - 4), { fg: C(t.accent2) });
    return;
  }
  const border = focused ? t.accent : t.rule;
  const thId = activeThread(m, agent.id) ?? thread(agent.id);
  const running = m.running.has(thId);
  const failed = m.failedSends[thId]?.length;
  const missing = (m.localDrafts?.requiredImages.get(thId) ?? 0) - m.attachments.length;
  const att = missing > 0 ? [{ text: `Reattach ${missing} image${missing > 1 ? 's' : ''} (^x)`, style: { fg: C(t.warn) } }]
    : m.attachments.length ? [{ text: `${ascii(m) ? '+' : '📎'} ${m.attachments.length} image${m.attachments.length > 1 ? 's' : ''}`, style: { fg: C(t.accent2) } }] : undefined;
  const runningLabel = m.features.parallelTasks ? 'replying · type anytime · ^c stop' : 'working · ^c stop';
  const waiting = previewCard(m);
  const hint = waiting?.kind === 'secret' ? (focused ? 'M-s secret' : 'S secret') : waiting ? '^p review' : '';
  const focusLabel: Line = focused
    ? [{ text: ascii(m) ? '> Compose' : '▸ Compose', style: { fg: C(t.accent), bold: true } }]
    : [{ text: g.input.w >= 34 ? 'Nav (enter/i to type)' : 'Nav (i)', style: { fg: C(t.dim) } }];
  const title: Line = att ? [...focusLabel, { text: ' · ', style: { fg: C(t.faint) } }, ...att] : focusLabel;
  const footerText = failed
    ? `${failed} failed · ^k retry`
    : missing > 0
      ? 'enter review · ^j new line'
      : focused
        ? 'enter send · ^j new line'
        : 'enter/i compose · 1-9 views';
  f.box(g.input, { fg: C(border), ...(focused ? { bold: true } : {}) }, {
    ascii: ascii(m),
    title,
    footerRight: [{ text: `${hint ? `${hint} · ` : ''}${footerText}`, style: { fg: C(hint || failed ? t.warn : t.dim) } }],
    ...(running ? { titleRight: [{ text: `${(ascii(m) ? SPINNER_ASCII : SPINNER)[m.frame % (ascii(m) ? 4 : 10)]} ${runningLabel}`, style: { fg: C(t.running) } }] } : {}),
  });
  g.inputLines.forEach((l, i) => f.line(g.input.x + 2, g.input.y + 1 + i, l, g.input.w - 4));
  if (g.inputCursor && !m.overlays.length) f.cursor = g.inputCursor;
}

export function summaryOf(a: Approval): string {
  const args = a.args as any;
  if (a.tool === 'shell') return `$ ${args?.command ?? ''}`;
  return Object.values(args ?? {}).map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(' ').replace(/\s+/g, ' ');
}

// ---- attach pane -----------------------------------------------------------------------------------------
function drawAttach(f: Frame, m: Model, r: Rect, transcriptWidth: number) {
  const t = m.theme;
  const x = r.x + 2, w = r.w - 3;
  let y = r.y + 1;
  f.text(x, y, 'Attach pane', { fg: C(t.strong), bold: true });
  f.text(x + w - 2, y, '^g', { fg: C(t.faint) });
  y += 2;
  const agentId = m.openId;
  const thId = activeThread(m);
  const msgs = thId ? m.threads[thId]?.messages ?? [] : [];
  const cs = thId ? m.chat[thId] : undefined;
  let tool = msgs.findLast(x => x.role === 'tool');
  let selectedTool = false;
  if (agentId && cs?.sel != null) {
    const tr = transcriptOf(m, agentId, transcriptWidth);
    const b = tr.blocks[cs.sel];
    const sm = b?.kind === 'tool' && msgs.find((x) => x.id === b.msgId && x.role === 'tool');
    if (sm) { tool = sm; selectedTool = true; }
  }
  const bottom = r.y + r.h - 1;
  const put = (l: Line) => { if (y < bottom) { f.line(x, y, l, w); y++; } };
  if (!tool) put([{ text: 'No tool calls in this chat yet.', style: { fg: C(t.dim) } }]);
  else {
    put([{ text: tool.name ?? 'tool', style: { fg: C(t.accent2), bold: true } }, { text: `  ${tool.meta?.status ?? 'ok'}`, style: { fg: C(t.dim) } }]);
    const args = JSON.stringify(tool.meta?.args ?? {}, null, 2).split('\n');
    for (const a of args.slice(0, 10)) for (const l of wrap([{ text: a, style: { fg: C(t.dim) } }], w)) put(l);
    put([]);
    const out = (tool.content || '(no output yet)').split('\n');
    const tasksRoom = 8;
    output: for (const o of out) {
      for (const l of wrap([{ text: o || ' ', style: { fg: C(t.codeFg), bg: C(t.codeBg) } }], w)) {
        if (y >= bottom - tasksRoom) {
          const hint = tool.meta?.fullOutput ? 'full output: 7 Files'
            : m.focus === 'chat' && selectedTool ? '^o full output' : 'transcript: [ ] then ^o';
          put([{ text: `… ${hint}`, style: { fg: C(t.dim) } }]);
          break output;
        }
        put(l);
      }
    }
  }
  y = Math.max(y + 1, bottom - 7);
  put([{ text: 'Background tasks', style: { fg: C(t.strong), bold: true } }]);
  const tasks = (m.panels.tasks ?? []).filter((x) => x.agentId === agentId).slice(0, 5);
  if (!tasks.length) put([{ text: 'None', style: { fg: C(t.dim) } }]);
  for (const tk of tasks) put([{ text: `${tk.status === 'running' ? (ascii(m) ? '*' : '●') : tk.status === 'done' ? (ascii(m) ? 'v' : '✓') : (ascii(m) ? '-' : '○')} `, style: { fg: C(tk.status === 'error' ? t.err : tk.status === 'done' ? t.ok : t.running) } }, { text: truncate(tk.title, w - 2), style: { fg: C(t.fg) } }]);
}

// ---- footer ------------------------------------------------------------------------------------------------
function updateBadge(m: Model): { text: string; color: string } | null {
  const u = m.update;
  if (!u) return null;
  const up = ascii(m) ? '^' : '↑';
  if (u.status === 'staged' && u.latest) return { text: ` ${up} v${u.latest} ready `, color: m.theme.ok };
  if (u.status === 'rolled-back') return { text: ' ! update rollback ', color: m.theme.warn };
  if (u.latest) return { text: ` ${up} v${u.latest} `, color: m.theme.accent2 };
  return null;
}

function drawFooter(f: Frame, m: Model, L: Layout) {
  const t = m.theme;
  const badge = updateBadge(m);
  const badgeW = badge ? width(badge.text) : 0;
  const hintsW = badge && L.footer.w > badgeW + 12 ? L.footer.w - badgeW - 1 : L.footer.w;
  const overlay = m.overlays.at(-1);
  const ctx = overlay ? null : keyCtx(m);
  const items = ctx ? hints(ctx, m.view)
    : overlay?.kind === 'approvals' && overlay.selected?.kind === 'approval' ? [{ key: 'i', desc: 'inspect approval · enter focus · esc close', action: 'inspect-approval' as const }]
    : [{ key: 'esc', desc: 'close', action: 'escape' as const }];
  const canHelp = ctx === 'chat' || ctx === 'bots' || ctx === 'panel' || ctx === 'input';
  if (ctx === 'input' && hintsW < 100) {
    for (const act of ['run-code', 'attach-file'] as const) {
      const idx = items.findIndex(h => h.action === act);
      if (idx >= 0) items.push(...items.splice(idx, 1));
    }
  }
  if (ctx === 'chat' && hintsW < 100) {
    const attach = items.findIndex(h => h.action === 'attach-pane');
    if (attach >= 0) items.splice(2, 0, ...items.splice(attach, 1));
  }
  const parts: Line = [];
  let w = 0;
  if (ctx === 'input' || ctx === 'bots' || ctx === 'chat' || ctx === 'panel') {
    const modeTag = ctx === 'input' ? '[COMPOSE]' : '[NAV]';
    const modeW = width(modeTag);
    if (modeW + 6 <= hintsW) {
      parts.push({
        text: modeTag,
        style: ctx === 'input'
          ? { fg: C(t.accent), bold: true, inverse: t.name === 'mono' ? true : undefined }
          : { fg: C(t.dim), bold: true },
      });
      w += modeW;
    }
  }
  for (const h of items) {
    if ((h.action === 'chats' || h.action === 'close-chat-tab') && !m.features.multipleChats) continue;
    if (h.action === 'help' && !canHelp) continue;
    if (h.action === 'attach-pane' && (!m.openId || m.view !== 'chat' || (!L.attach && (L.right?.w ?? 0) < MIN_ATTACH_WIDTH))) continue;
    if (h.action === 'memory-type' && !m.features.identity) continue;
    const seg = `${h.key} ${h.desc}`;
    const sep = parts.length ? 3 : 0;
    const segW = width(seg);
    const add = sep + segW;
    const reserve = canHelp && ctx !== 'input' && h.action !== 'help' ? width(' · ? help') : 0;
    if (w + add + reserve > hintsW) continue;
    if (parts.length) parts.push({ text: ' · ', style: { fg: C(t.faint) } });
    const chipX = L.footer.x + w + sep;
    parts.push({ text: h.key, style: { fg: C(t.fg), bold: true } }, { text: ` ${h.desc}`, style: { fg: C(t.dim) } });
    if (ctx && !['approve', 'deny', 'secret-decline', 'takeover-done', 'takeover-cancel', 'panel-cancel'].includes(h.action)) f.hits.add({ x: chipX, y: L.footer.y, w: segW, h: 1 }, { kind: 'footer-hint', action: h.action }, HIT_Z.control);
    w += add;
  }
  f.line(L.footer.x, L.footer.y, parts, hintsW);
  if (badge && w + badgeW + 1 <= L.footer.w) {
    f.text(L.footer.x + L.footer.w - badgeW, L.footer.y, badge.text, { fg: C(badge.color) });
  }
}

// ---- before the first connection ----------------------------------------------------------------------------
function connectionScreen(f: Frame, m: Model) {
  const t = m.theme;
  f.box({ x: 0, y: 0, w: m.cols, h: m.rows }, { fg: C(t.frame) }, { ascii: ascii(m) });
  const ghost: Agent = { id: m.conn.state === 'incompatible' ? 'oops' : 'grok-bot-offline', name: '', title: '', description: '', systemPrompt: '', avatar: m.conn.state === 'connecting' || m.conn.state === 'discovering' || m.conn.state === 'starting' ? '🤖' : '👻', color: '#86a8ff', createdAt: 0 };
  const sp = avatarLines(ghost, t.bg || '#000000', spriteMode(m)).big;
  const w = Math.min(76, m.cols - 6);
  let y = Math.max(1, Math.floor(m.rows / 2) - 10);
  if (m.rows >= 22) {
    sp.forEach((l, i) => f.line(Math.floor(m.cols / 2) - 6, y + i, l, 12));
    y += 8;
  }
  const say = (s: string, st: Style, limit = 2) => {
    const lines = wrap([{ text: sanitizeInline(s), style: st }], w);
    for (const l of lines.slice(0, limit)) f.line(Math.floor((m.cols - lineWidth(l)) / 2), y++, l, w);
  };
  const busy = m.conn.state === 'connecting' || m.conn.state === 'discovering' || m.conn.state === 'starting';
  if (busy) {
    say(m.conn.state === 'discovering' ? 'Looking for Maestro on this computer…' : m.conn.state === 'starting' ? 'Starting Maestro…' : `Connecting to ${m.conn.url}…`, { fg: C(t.strong), bold: true });
    if (m.conn.state === 'starting') { y++; say('It keeps running in the background for the web UI. termbot server stop stops it.', { fg: C(t.dim) }); }
    return;
  }
  const incompatible = m.conn.state === 'incompatible';
  const secs = m.conn.nextRetryAt ? Math.max(0, Math.ceil((m.conn.nextRetryAt - m.now) / 1000)) : 0;
  if (m.firstRun) say('Welcome to termBot', { fg: C(t.strong), bold: true });
  say(incompatible ? "This server can't be used" : "Can't reach Maestro", { fg: C(t.err), bold: true });
  if (m.conn.url) say(truncate(m.conn.url, w), { fg: C(t.fg) });
  if (m.conn.error) say(m.conn.error, { fg: C(t.fg) }, 3);
  y++;
  say('Diagnostics: termbot doctor', { fg: C(t.strong) });
  if (!incompatible) say('Bundled Maestro: termbot server logs', { fg: C(t.dim) });
  if (m.conn.state === 'retrying' || secs) say(secs ? `Retrying in ${secs}s` : 'Retrying…', { fg: C(t.dim) });
  say('r retry now · s server URL · q quit', { fg: C(t.accent) });
}

export type { Theme };
