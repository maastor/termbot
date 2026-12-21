import { Frame, type Rect } from '../term/frame.js';
import type { Line, Style } from '../term/style.js';
import { sanitize, sanitizeInline, truncate, width } from '../term/width.js';
import { filteredCommands } from '../state/commands.js';
import { SETTINGS_SCREENS } from '../state/apikeys.js';
import { KEYMAP, NOT_TYPING, type KeyCtx } from '../state/keymap.js';
import type { Model, Overlay } from '../state/model.js';
import { avatarLines } from './avatar.js';
import { ago, SPINNER, SPINNER_ASCII, toolSummary } from './format.js';
import { renderMarkdown } from './markdown.js';
import { ascii, spriteMode, summaryOf } from './view.js';
import { kindsText, policyLine, digestOf } from '../state/approvals.js';
import { adminFooter } from '../state/admin.js';
import type { AdminState } from '../state/model.js';
import { botRows, capsLine, chartLines, sparkline, fmtTokens, fmtUsd } from '../state/usage.js';
import { creatureFor } from './avatar.js';
import { buildTree } from '../state/botmsg.js';
import { statusGlyph, badges, viaLabel } from './badges.js';
import { activeTasksForThread, cardContextParts, chatsForAgent, isActiveTaskStatus, sortedTasksForThread, workspaceShortLabel } from '../state/chats.js';
import { selectedChatId } from '../state/model.js';
import { qrLines } from './browser.js';
import { security } from '../browser/protocol.js';
import { HIT_Z } from './hits.js';
import { clipLine, lineWidth, wrap } from './wrap.js';
import { computePopupRect, themeSafeMentionColor, wrapStyledInput, type ComposerPopupItem } from '../state/composer.js';
import { activeRoomPopup, formatRoomTaskStrip } from '../state/rooms.js';

const C = (c: string) => c || undefined;

export function overlayRect(m: Model, w: number, h: number, top = false): Rect {
  const W = Math.min(w, m.cols - 4), H = Math.min(h, m.rows - 2);
  return { x: Math.floor((m.cols - W) / 2), y: top ? Math.max(1, Math.floor(m.rows * 0.12)) : Math.floor((m.rows - H) / 2), w: W, h: H };
}

function panel(f: Frame, m: Model, r: Rect, title: string, footer?: string, accent?: string, top = false) {
  const t = m.theme;
  const bg = C(t.raised) ?? C(t.bg);
  f.fill(r, { bg, fg: C(t.fg) });
  // soft shadow
  if (t.name !== 'mono') for (let y = r.y + 1; y <= r.y + r.h && y < m.rows; y++) { const c = f.get(r.x + r.w, y); if (c) f.set(r.x + r.w, y, c.ch, { ...c.style, bg: '#05070f', fg: t.faint || undefined }); }
  f.box(r, { fg: C(accent ?? t.accent), bg }, { ascii: ascii(m), title: [{ text: title, style: { fg: C(t.strong), bold: true, bg } }], ...(footer ? { footerRight: [{ text: footer, style: { fg: C(t.dim), bg } }] } : {}) });
  if (top) f.hits.add(r, { kind: 'overlay-box' }, HIT_Z.overlayBox);
  return bg;
}

export function drawOverlay(f: Frame, m: Model, o: Overlay, top: boolean) {
  if (top) f.hits.add({ x: 0, y: 0, w: m.cols, h: m.rows }, { kind: 'overlay-backdrop' }, HIT_Z.overlayBackdrop);
  switch (o.kind) {
    case 'help': return help(f, m, o.scroll, top);
    case 'palette': return palette(f, m, o, top);
    case 'approvals': return approvals(f, m, o.idx, top);
    case 'chains': return chains(f, m, o, top);
    case 'rooms': return rooms(f, m, o, top);
    case 'chats': return chatsOverlay(f, m, o, top);
    case 'chat-tasks': return chatTasksOverlay(f, m, o, top);
    case 'admin': return adminView(f, m, o.a, top);
    case 'usage': return usageView(f, m, o, top);
    case 'qr': {
      const lines = qrLines(o.url, ascii(m));
      const qw = lines.length ? lineWidth(lines[0]) : 0;
      const note = o.note ? wrap([{ text: o.note, style: { fg: C(m.theme.dim) } }], Math.min(70, m.cols - 8)) : [];
      const fits = qw + 4 <= m.cols - 4 && lines.length + note.length + 6 <= m.rows - 2;
      const r = overlayRect(m, Math.max(fits ? qw + 6 : 0, 50, Math.min(74, m.cols - 4)), (fits ? lines.length + 1 : 0) + note.length + 5);
      const bg = panel(f, m, r, truncate(o.title, r.w - 8), 'y copy · esc close', undefined, top);
      let y = r.y + 2;
      if (fits) { const x = r.x + Math.floor((r.w - qw) / 2); for (const l of lines) f.line(x, y++, l, qw); y++; }
      else { f.text(r.x + 2, y++, truncate('Make the terminal bigger to show the QR code.', r.w - 4), { fg: C(m.theme.warn), bg }); }
      f.text(r.x + 2, y++, truncate(o.url, r.w - 4), { fg: C(m.theme.accent2), bg, link: o.url });
      for (const l of note) f.line(r.x + 2, y++, l.map((s) => ({ ...s, style: { ...s.style, bg } })), r.w - 4);
      return;
    }
    case 'form': return form(f, m, o, top);
    case 'confirm': {
      const r = overlayRect(m, 64, Math.min(m.rows - 4, Math.max(8, wrap([{ text: sanitize(o.body), style: {} }], 60).length + 5)));
      const footer = 'y yes · n no · esc cancel';
      const bg = panel(f, m, r, truncate(o.title, r.w - 6), footer, o.danger ? m.theme.err : undefined, top);
      wrap([{ text: sanitize(o.body), style: { fg: C(m.theme.fg), bg } }], r.w - 4).slice(0, r.h - 3).forEach((l, i) => f.line(r.x + 2, r.y + 2 + i, l, r.w - 4));
      if (top && r.w - 4 >= 4) {
        const fw = Math.min(footer.length + 2, r.w - 4);
        const fx = Math.max(r.x + 2, r.x + r.w - 2 - fw) + 1;
        const fy = r.y + r.h - 1;
        const maxFx = fx + Math.max(0, fw - 2);
        const addBtn = (off: number, len: number, choice: 'yes' | 'no' | 'cancel') => {
          const bx = fx + off;
          const bw = Math.max(0, Math.min(len, maxFx - bx));
          if (bw > 0) f.hits.add({ x: bx, y: fy, w: bw, h: 1 }, { kind: 'overlay-confirm', choice }, HIT_Z.overlayControl);
        };
        addBtn(0, 5, 'yes');
        addBtn(8, 4, 'no');
        addBtn(15, 10, 'cancel');
      }
      return;
    }
    case 'picker': {
      const w = Math.min(64, m.cols - 4);
      const noteLines = o.note ? wrap([{ text: o.note, style: { fg: C(m.theme.dim) } }], w - 6).slice(0, 3) : [];
      const extra = noteLines.length ? noteLines.length + 1 : 0;
      const r = overlayRect(m, 64, Math.min(o.items.length + 4 + extra, 22));
      const bg = panel(f, m, r, truncate(o.title, 56), o.sticky ? 'enter open · esc close' : 'enter pick · esc cancel', undefined, top);
      noteLines.forEach((l, i) => f.line(r.x + 2, r.y + 2 + i, l.map((s) => ({ ...s, style: { ...s.style, bg } })), r.w - 4));
      listInto(f, m, { x: r.x + 1, y: r.y + 2 + extra, w: r.w - 2, h: r.h - 3 - extra }, o.items.map((it) => ({ label: it.label, hint: it.disabled ?? it.hint, disabled: !!it.disabled })), o.idx, bg, top ? (idx, rect) => f.hits.add(rect, { kind: 'overlay-row', overlayKind: 'picker', idx, immediate: true }, HIT_Z.overlayControl) : undefined);
      return;
    }
    case 'detail': {
      const r = overlayRect(m, 100, m.rows - 2);
      const bg = panel(f, m, r, truncate(o.title, r.w - 8), '↑↓ scroll · y copy · esc close', undefined, top);
      const lines = o.markdown ? renderMarkdown(o.text, r.w - 4, { theme: m.theme, ascii: ascii(m), base: { fg: C(m.theme.fg), bg } }).lines : o.text.split('\n').flatMap((s) => wrap([{ text: s || ' ', style: { fg: C(m.theme.fg), bg } }], r.w - 4));
      const h = r.h - 3;
      const s = Math.max(0, Math.min(o.scroll, lines.length - h));
      for (let i = 0; i < h && s + i < lines.length; i++) f.line(r.x + 2, r.y + 2 + i, lines[s + i], r.w - 4, { bg });
      if (lines.length > h) f.text(r.x + r.w - 10, r.y, ` ${Math.round(((s + h) / lines.length) * 100)}% `, { fg: C(m.theme.dim), bg });
      return;
    }
  }
}

function listInto(f: Frame, m: Model, r: Rect, items: { label: string; hint?: string; group?: string; disabled?: boolean }[], idx: number, bg: string | undefined, onRow?: (idx: number, rect: Rect) => void) {
  const t = m.theme;
  const start = Math.max(0, Math.min(idx - Math.floor(r.h / 2), items.length - r.h));
  for (let i = 0; i < r.h && start + i < items.length; i++) {
    const itemIdx = start + i;
    const it = items[itemIdx];
    const sel = itemIdx === idx;
    const st: Style = sel ? (t.name === 'mono' ? { inverse: true } : { bg: C(t.selBg), fg: C(t.selFg) }) : { bg, fg: C(t.fg) };
    const rowRect = { x: r.x, y: r.y + i, w: r.w, h: 1 };
    f.fill(rowRect, st);
    // Hints never take more than half the row and never draw outside it.
    const hint = it.hint ? truncate(it.hint, Math.max(0, Math.floor((r.w - 6) * 0.5))) : '';
    f.text(r.x + 2, r.y + i, truncate(it.label, r.w - width(hint) - 6), it.disabled ? { ...st, fg: C(t.faint), bold: false } : { ...st, bold: sel });
    if (hint) f.text(r.x + r.w - width(hint) - 2, r.y + i, hint, { ...st, fg: sel ? st.fg : C(t.dim) });
    onRow?.(itemIdx, rowRect);
  }
}

function palette(f: Frame, m: Model, o: Extract<Overlay, { kind: 'palette' }>, top: boolean) {
  const t = m.theme;
  const cmds = filteredCommands(m, o.query.text);
  const r = overlayRect(m, 72, Math.min(cmds.length + 5, 24), true);
  const bg = panel(f, m, r, 'Commands', '↑↓ · enter run · esc close', undefined, top);
  f.text(r.x + 2, r.y + 1, ascii(m) ? '>' : '❯', { fg: C(t.accent), bold: true, bg });
  f.text(r.x + 4, r.y + 1, o.query.text || 'Type a command or a bot name…', o.query.text ? { fg: C(t.strong), bg } : { fg: C(t.faint), bg }, r.w - 6);
  if (top) f.cursor = { x: r.x + 4 + width(o.query.text.slice(0, o.query.cursor)), y: r.y + 1 };
  f.text(r.x + 1, r.y + 2, (ascii(m) ? '-' : '─').repeat(r.w - 2), { fg: C(t.rule), bg });
  if (!cmds.length) { f.text(r.x + 3, r.y + 3, 'Nothing matches.', { fg: C(t.dim), bg }); return; }
  listInto(f, m, { x: r.x + 1, y: r.y + 3, w: r.w - 2, h: r.h - 4 }, cmds.map((c) => ({ label: c.group === 'Open bot' ? `${ascii(m) ? '@' : '◉'} ${c.label}` : c.label, hint: c.key ?? (c.group === 'Open bot' ? 'open' : '') })), Math.min(o.idx, cmds.length - 1), bg, top ? (idx, rect) => f.hits.add(rect, { kind: 'overlay-row', overlayKind: 'palette', idx, immediate: true }, HIT_Z.overlayControl) : undefined);
}

const CTX_TITLE: Record<KeyCtx, string> = { global: 'Everywhere', bots: 'Bots list', chat: 'Chat transcript', input: 'Message box', approval: 'Approval bar', secret: 'Secret request card', takeover: 'Browser takeover card', panel: 'Tasks · Routines · Memory · Skills · Files · Settings' };

export function helpLines(m: Model, w: number): Line[] {
  const t = m.theme;
  const out: Line[] = [];
  const groups: KeyCtx[] = ['global', 'bots', 'chat', 'input', 'approval', ...(m.features.secrets ? ['secret' as const] : []), ...(m.features.takeover ? ['takeover' as const] : []), 'panel'];
  for (const g of groups) {
    out.push([{ text: CTX_TITLE[g], style: { fg: C(t.accent), bold: true } }]);
    const rows = [...KEYMAP, ...(g === 'global' ? NOT_TYPING : [])].filter((b) =>
      b.ctx === g && b.label
      && (b.action !== 'browser-view' || m.features.takeover)
      && (!['chats', 'prev-chat', 'next-chat'].includes(b.action) || m.features.multipleChats)
      && (b.action !== 'chat-tasks' || m.features.parallelTasks)
      && (b.action !== 'tables' || m.features.sharedTables)
    );
    for (const b of rows) {
      const view = b.views ? `  (${b.views.join(', ')})` : '';
      out.push(clipLine([{ text: `  ${b.label.padEnd(12)}`, style: { fg: C(t.strong), bold: true } }, { text: b.desc, style: { fg: C(t.fg) } }, { text: view, style: { fg: C(t.faint) } }], w));
    }
    out.push([]);
  }
  out.push([{ text: 'Slash commands in the message box', style: { fg: C(t.accent), bold: true } }]);
  const slashRows: [string, string][] = [
    ['/clear', 'Clear chat history'],
    ['/retry', 'Send your last message again'],
    ['/copy', 'Copy the last reply'],
    ['/stop', 'Stop the reply'],
    ...(m.features.multipleChats ? [['/chat', 'Open Chats switcher'] as [string, string]] : []),
    ...(m.features.parallelTasks ? [
      ['/task <prompt>', 'Start a parallel background task'] as [string, string],
      ['/steer #N <text>', 'Steer or redirect task #N'] as [string, string],
      ['/stop #N  |  /stop all', 'Cancel task #N or all active tasks'] as [string, string],
    ] : []),
    ['/attach <path>', 'Attach an image'],
    ['/theme [navy|light|contrast]', 'Switch theme'],
    ['/help', 'This screen'],
  ];
  for (const [k, d] of slashRows) out.push(clipLine([{ text: `  ${k.padEnd(30)}`, style: { fg: C(t.strong) } }, { text: d, style: { fg: C(t.fg) } }], w));
  out.push([]);
  out.push([{ text: 'Admin & parity screens (7 Settings or ^k)', style: { fg: C(t.accent), bold: true } }]);
  for (const sc of SETTINGS_SCREENS) {
    const keyHint = sc.shortcut ? ` (${sc.shortcut})` : '';
    out.push(clipLine([{ text: `  ${sc.label.padEnd(12)}`, style: { fg: C(t.strong), bold: true } }, { text: sc.desc, style: { fg: C(t.fg) } }, { text: keyHint, style: { fg: C(t.faint) } }], w));
  }
  out.push([]);
  out.push([{ text: 'Mouse: wheel scrolls the pane under the pointer; click a bot to open it.', style: { fg: C(t.dim) } }]);
  return out;
}

function help(f: Frame, m: Model, scroll: number, top: boolean) {
  const r = overlayRect(m, 90, m.rows - 2);
  const bg = panel(f, m, r, 'Keyboard shortcuts', '↑↓ scroll · esc close', undefined, top);
  const lines = helpLines(m, r.w - 4);
  const h = r.h - 3;
  const s = Math.max(0, Math.min(scroll, lines.length - h));
  for (let i = 0; i < h && s + i < lines.length; i++) f.line(r.x + 2, r.y + 2 + i, lines[s + i], r.w - 4, { bg });
}

function approvals(f: Frame, m: Model, idx: number, top: boolean) {
  const t = m.theme;
  const takeovers = m.features.takeover ? m.takeovers : [];
  const items = [...m.approvals.map((a) => ({ kind: 'approval' as const, a })), ...takeovers.map((tk) => ({ kind: 'takeover' as const, tk }))];
  const r = overlayRect(m, 84, Math.min(Math.max(items.length * 4 + 4, 8), m.rows - 2));
  const sel0 = items[Math.min(idx, items.length - 1)];
  const pol = m.features.approvalPolicy;
  const footer = sel0?.kind === 'takeover' ? 'o open · h window · v view · c link · d done · x cancel · enter chat' : pol ? 'y once · A always (bot) · g always (all) · Y/N all like this · B/D all · esc' : 'y approve · n deny · enter open chat · esc close';
  const bg = panel(f, m, r, `${m.features.takeover ? 'Waiting for you' : 'Pending approvals'} (${items.length})`, footer, t.warn, top);
  if (!items.length) { f.text(r.x + 3, r.y + 2, 'Nothing is waiting for you.', { fg: C(t.dim), bg }); return; }
  if (pol) {
    const ag = sel0?.kind === 'approval' ? sel0.a.agentId : null;
    const lvl = ag ? policyLine(m, ag) : null;
    const dg = m.approvals.length > 1 ? `${m.approvals.length} waiting · ${digestOf(m)}` : '';
    const line = [dg, lvl ? lvl : ''].filter(Boolean).join('   ·   ');
    if (line) f.text(r.x + 3, r.y + 1, truncate(line, r.w - 6), { fg: C(t.dim), bg });
  }
  const per = 4;
  const visible = Math.floor((r.h - 3) / per);
  const start = Math.max(0, Math.min(idx - visible + 1, items.length - visible));
  for (let i = 0; i < visible && start + i < items.length; i++) {
    const it = items[start + i];
    const sel = start + i === idx;
    const y = r.y + 2 + i * per;
    const st: Style = sel ? { bg: C(t.selBg) ?? bg, fg: C(t.selFg), inverse: t.name === 'mono' ? true : undefined } : { bg, fg: C(t.fg) };
    const rowRect = { x: r.x + 1, y, w: r.w - 2, h: 3 };
    f.fill(rowRect, st);
    if (top) f.hits.add(rowRect, { kind: 'overlay-row', overlayKind: 'approvals', idx: start + i }, HIT_Z.overlayControl);
    const agentId = it.kind === 'approval' ? it.a.agentId : it.tk.agentId;
    const agent = m.agents.find((x) => x.id === agentId);
    if (agent) { const sp = avatarLines(agent, (sel ? t.selBg : t.raised) || '#000000', spriteMode(m)).small; f.line(r.x + 2, y, sp[0], 6); f.line(r.x + 2, y + 1, sp[1], 6); }
    if (it.kind === 'approval') {
      const a = it.a;
      const ctxParts = cardContextParts(a, '');
      const where = ctxParts.length ? ` · ${ctxParts.join(' · ')}` : '';
      const exp = `expires ${ago(a.expiresAt, m.now)}`;
      f.line(r.x + 10, y, clipLine([{ text: agent?.name ?? 'Unknown bot', style: { ...st, bold: true } }, { text: `  wants to use ${a.tool}${where}`, style: { ...st, fg: sel ? st.fg : C(t.dim) } }], Math.max(10, r.w - 10 - width(exp) - 6)), r.w);
      f.text(r.x + r.w - width(exp) - 3, y, exp, { ...st, fg: sel ? st.fg : C(t.faint) });
      f.text(r.x + 10, y + 1, truncate(summaryOf(a), r.w - 13), { ...st, fg: sel ? st.fg : C(t.warn) });
      const viaPrefix = a.via ? `via ${viaLabel(a)} · ` : '';
      const reasonTxt = a.kinds?.length ? `always asks: ${kindsText(a)}${a.reason ? ` · ${a.reason}` : ''}` : a.reason || '';
      f.text(r.x + 10, y + 2, truncate(`${viaPrefix}${reasonTxt}`, r.w - 13), { ...st, fg: sel ? st.fg : C(a.kinds?.length ? t.warn : t.dim) });
    } else {
      const tk = it.tk;
      f.line(r.x + 10, y, [{ text: agent?.name ?? 'Unknown bot', style: { ...st, bold: true } }, { text: `  needs you in the browser`, style: { ...st, fg: sel ? st.fg : C(t.warn) } }], r.w - 13);
      const sec = security(tk.url);
      f.text(r.x + 10, y + 1, truncate(`${sec === 'insecure' ? (ascii(m) ? '[!] ' : '⚠ ') : ''}${tk.url || '(no page yet)'}`, r.w - 13), { ...st, fg: sel ? st.fg : C(t.accent2) });
      f.text(r.x + 10, y + 2, truncate(tk.reason || '', r.w - 13), { ...st, fg: sel ? st.fg : C(t.dim) });
    }
  }
}

function form(f: Frame, m: Model, o: Extract<Overlay, { kind: 'form' }>, top: boolean) {
  const t = m.theme;
  const heights = o.fields.map((fl) => (fl.multiline ? 5 : 1) + 2);
  const r = overlayRect(m, 70, heights.reduce((a, b) => a + b, 0) + 4 + (o.error ? 1 : 0));
  const bg = panel(f, m, r, o.title, `tab next field · enter ${o.submitLabel ?? 'save'} · esc cancel`, undefined, top);
  let y = r.y + 2;
  o.fields.forEach((fl, i) => {
    const active = i === o.idx;
    const labelY = y;
    f.line(r.x + 2, y, [{ text: fl.label, style: { fg: C(active ? t.accent : t.dim), bold: active, bg } }, ...(fl.hint ? [{ text: `  ${fl.hint}`, style: { fg: C(t.faint), bg } }] : [])], r.w - 4);
    y++;
    const h = fl.multiline ? 5 : 1;
    if (top) f.hits.add({ x: r.x + 2, y: labelY, w: r.w - 4, h: h + 1 }, { kind: 'overlay-form-field', idx: i }, HIT_Z.overlayControl);
    const fieldBg = C(t.bg) ?? bg;
    f.fill({ x: r.x + 2, y, w: r.w - 4, h }, { bg: fieldBg });
    const maskText = (s: string) => (fl.multiline ? Array.from(s, (c) => (c === '\n' ? '\n' : '•')).join('') : '•'.repeat(Array.from(s).length));
    const shown = fl.mask ? maskText(fl.value.text) : fl.value.text;
    if (!shown && fl.placeholder) f.text(r.x + 3, y, truncate(fl.placeholder, r.w - 6), { fg: C(t.faint), bg: fieldBg });
    const lines = shown.split('\n');
    // keep cursor line visible
    const before = (fl.mask ? maskText(fl.value.text.slice(0, fl.value.cursor)) : fl.value.text.slice(0, fl.value.cursor)).split('\n');
    const cy = before.length - 1;
    const s = Math.max(0, cy - h + 1);
    for (let k = 0; k < h && s + k < lines.length; k++) {
      const ln = lines[s + k];
      const cx = width(before[before.length - 1]);
      const off = k + s === cy ? Math.max(0, cx - (r.w - 8)) : 0;
      f.text(r.x + 3, y + k, Array.from(ln).slice(off).join(''), { fg: C(t.strong), bg: fieldBg }, r.w - 6);
    }
    if (active && top) { const cx = width(before[before.length - 1]); f.cursor = { x: r.x + 3 + Math.min(cx, r.w - 8), y: y + cy - s }; }
    y += h + 1;
  });
  if (o.error) f.text(r.x + 2, y, truncate(o.error, r.w - 4), { fg: C(t.err), bg });
}

export { lineWidth };

function chains(f: Frame, m: Model, o: Extract<Overlay, { kind: 'chains' }>, top: boolean) {
  const t = m.theme;
  const A = ascii(m);
  const name = (id: string) => m.agents.find((a) => a.id === id)?.name ?? 'a bot';
  const r = overlayRect(m, 100, Math.min(m.rows - 2, 26));
  const detail = !!o.chain;
  const bg = panel(f, m, r, detail ? 'Bot chain' : 'Bot chains', detail ? 'x cancel · t thread · a answer · g bot · esc back' : 'enter open · r refresh · esc close', t.accent2, top);
  const inner = r.w - 6;
  if (o.error) { f.text(r.x + 3, r.y + 2, truncate(o.error, inner), { fg: C(t.err), bg }); return; }
  const rows = detail ? o.chain!.messages : o.chains;
  if (!rows) { f.text(r.x + 3, r.y + 2, 'Loading…', { fg: C(t.dim), bg }); return; }
  if (!rows.length) { f.text(r.x + 3, r.y + 2, 'No bot has messaged another bot yet.', { fg: C(t.dim), bg }); return; }
  const sel = detail ? o.nodeIdx : o.idx;
  const visible = r.h - 4;
  const start = Math.max(0, Math.min(sel - visible + 1, rows.length - visible));
  const selSt: Style = { bg: C(t.selBg) ?? bg, fg: C(t.selFg), inverse: t.name === 'mono' ? true : undefined };
  const nodes = detail ? buildTree(o.chain!.messages) : [];
  for (let i = 0; i < visible && start + i < rows.length; i++) {
    const idx = start + i;
    const y = r.y + 2 + i;
    const st: Style = idx === sel ? selSt : { bg, fg: C(t.fg) };
    f.fill({ x: r.x + 1, y, w: r.w - 2, h: 1 }, st);
    if (detail) {
      const n = nodes[idx];
      const x = n.r;
      const color = x.status === 'replied' ? t.ok : ['failed', 'rejected', 'cancelled', 'expired'].includes(x.status) ? t.err : t.running;
      const bd = badges(x, A);
      const lead = `${'  '.repeat(Math.min(n.depth, 6))}${n.depth ? (A ? '`- ' : '└ ') : ''}`;
      const left: Line = [{ text: lead, style: { ...st, fg: idx === sel ? st.fg : C(t.faint) } }, { text: `${statusGlyph(x.status, A)} `, style: { ...st, fg: idx === sel ? st.fg : C(color) } }, { text: `${name(x.fromAgentId)} ${A ? '->' : '→'} ${name(x.toAgentId)}`, style: { ...st, bold: true } }, ...(bd.length ? [{ text: `  ${bd.join(' ')}`, style: { ...st, fg: idx === sel ? st.fg : C(x.priority === 'urgent' ? t.err : t.warn) } }] : []), { text: `  ${x.status}${x.attempts && x.attempts > 1 ? ` (try ${x.attempts})` : ''}  `, style: { ...st, fg: idx === sel ? st.fg : C(t.dim) } }, { text: (x.message || '').replace(/\s+/g, ' '), style: { ...st, fg: idx === sel ? st.fg : C(t.dim) } }];
      f.line(r.x + 3, y, clipLine(left, inner));
    } else {
      const c = o.chains![idx];
      const agents = c.agents.map(name).join(', ');
      const flag = c.active ? (A ? '* ' : '● ') : c.problems ? (A ? 'x ' : '✕ ') : (A ? 'v ' : '✓ ');
      const right = `${c.messages} msg${c.messages === 1 ? '' : 's'} · ${ago(c.updatedAt, m.now)}`;
      f.text(r.x + r.w - width(right) - 3, y, right, { ...st, fg: idx === sel ? st.fg : C(t.faint) });
      f.line(r.x + 3, y, clipLine([{ text: flag, style: { ...st, fg: idx === sel ? st.fg : C(c.active ? t.running : c.problems ? t.err : t.ok) } }, { text: agents, style: { ...st, bold: true } }, { text: `  ${(c.root?.message || '').replace(/\s+/g, ' ')}`, style: { ...st, fg: idx === sel ? st.fg : C(t.dim) } }], inner - width(right) - 2));
    }
  }
}

/** One room message as wrapped lines: you, a bot (coloured by its robot), or a centred system note. */
export function roomLines(m: Model, msgs: import('../api/types.js').RoomMessage[], w: number): Line[] {
  const t = m.theme; const A = ascii(m); const out: Line[] = [];
  for (const x of msgs) {
    if (x.author === 'system') {
      const err = x.meta?.kind === 'error';
      const text = `${A ? '-' : '·'} ${x.content} ${A ? '-' : '·'}`;
      out.push([{ text: ' '.repeat(Math.max(0, Math.floor((w - width(text)) / 2))) + text, style: { fg: C(err ? t.err : t.dim), italic: true } }]);
      continue;
    }
    const user = x.author === 'user';
    const ag = x.agentId ? m.agents.find((a) => a.id === x.agentId) : undefined;
    const col = ag ? creatureFor(ag).palette.b : t.accent2;
    const by = x.meta?.byAgentId ? m.agents.find((a) => a.id === x.meta!.byAgentId)?.name : undefined;
    const head: Line = [{ text: user ? 'You' : (x.authorName || ag?.name || 'Bot'), style: { fg: C(user ? t.accent : (col ?? t.accent2)), bold: true } }, ...(by ? [{ text: `  asked by ${by}`, style: { fg: C(t.dim) } }] : []), { text: `  ${new Date(x.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`, style: { fg: C(t.faint) } }];
    out.push(head);
    for (const l of renderMarkdown(x.content || ' ', Math.max(10, w - 2), { theme: t, ascii: A, base: { fg: C(t.fg) } }).lines) out.push([{ text: '  ' }, ...l]);
    out.push([]);
  }
  return out;
}

function rooms(f: Frame, m: Model, o: Extract<Overlay, { kind: 'rooms' }>, top: boolean) {
  const t = m.theme; const A = ascii(m);
  const r = overlayRect(m, 100, Math.min(m.rows - 2, 30));
  const inRoom = !!o.room;
  const bg = panel(f, m, r, inRoom ? o.room!.view.room.name : 'Group chats', inRoom ? truncate(r.w >= 78 ? 'enter send · tab @ · ^t tasks · ^k stop · ^e members · ^d clear · esc' : 'enter · ^t tasks · ^k stop · ^e · esc', r.w - 6) : 'enter open · n new · e edit · m members · d delete · esc', t.accent2, top);
  const inner = r.w - 6;
  if (o.error) { f.text(r.x + 3, r.y + 1, truncate(o.error, inner), { fg: C(t.err), bg }); }
  if (!inRoom) {
    const list = o.rooms ?? [];
    if (!list.length) { f.text(r.x + 3, r.y + 2, 'No group chats yet. n makes one: bots answer together when you @mention them.', { fg: C(t.dim), bg }); return; }
    const visible = r.h - 4; const start = Math.max(0, Math.min(o.idx - visible + 1, list.length - visible));
    for (let i = 0; i < visible && start + i < list.length; i++) {
      const rm = list[start + i]; const y = r.y + 2 + i; const sel = start + i === o.idx;
      const st: Style = sel ? { bg: C(t.selBg) ?? bg, fg: C(t.selFg), inverse: t.name === 'mono' ? true : undefined } : { bg, fg: C(t.fg) };
      f.fill({ x: r.x + 1, y, w: r.w - 2, h: 1 }, st);
      const names = rm.memberIds.map((id) => m.agents.find((a) => a.id === id)?.name ?? '?').join(', ');
      const right = ago(rm.updatedAt, m.now);
      f.text(r.x + r.w - width(right) - 3, y, right, { ...st, fg: sel ? st.fg : C(t.faint) });
      const un = m.roomUnread[rm.id] ?? 0;
      f.line(r.x + 3, y, clipLine([...(un ? [{ text: `(${un}) `, style: { ...st, bold: true, fg: sel ? st.fg : C(t.accent) } }] : []), { text: rm.name, style: { ...st, bold: true } }, { text: `  ${names}`, style: { ...st, fg: sel ? st.fg : C(t.dim) } }], inner - width(right) - 2));
    }
    return;
  }
  const room = o.room!;
  const strip = formatRoomTaskStrip(room.tasks ?? [], m.agents, inner, A);
  const bodyY = r.y + (strip ? 2 : 1);
  const bodyH = Math.max(1, r.h - (strip ? 7 : 6));
  if (strip) f.text(r.x + 3, r.y + 1, strip, { fg: C(t.accent2), bg, bold: true });
  const lines = roomLines(m, room.view.messages, inner);
  const maxScroll = Math.max(0, lines.length - bodyH);
  room.scroll = Math.min(room.scroll, maxScroll);
  const from = Math.max(0, lines.length - bodyH - room.scroll);
  for (let i = 0; i < bodyH && from + i < lines.length; i++) f.line(r.x + 3, bodyY + i, clipLine(lines[from + i], inner));
  const typing = (room.view.typing ?? []).map((id) => m.agents.find((a) => a.id === id)?.name ?? 'a bot');
  if (typing.length) f.text(r.x + 3, r.y + r.h - 5, truncate(`${(A ? SPINNER_ASCII : SPINNER)[m.frame % (A ? 4 : 10)]} ${typing.join(', ')} ${typing.length > 1 ? 'are' : 'is'} replying…`, inner), { fg: C(t.running), bg });
  f.box({ x: r.x + 1, y: r.y + r.h - 4, w: r.w - 2, h: 3 }, { fg: C(t.accent), bg }, { ascii: A });
  const txt = room.input.text;
  if (!txt) {
    f.text(r.x + 3, r.y + r.h - 3, truncate('Message the group · @name to ask one bot', Math.max(4, inner)), { fg: C(t.faint), bg });
  } else {
    const wrapped = wrapStyledInput(txt, room.input.cursor, Math.max(4, inner + 2), m.agents, t, { allowAll: true, highlightMcp: false });
    const rowIdx = Math.max(0, Math.min(wrapped.lines.length - 1, wrapped.cursor.y));
    f.line(r.x + 3, r.y + r.h - 3, clipLine(wrapped.lines[rowIdx] ?? [], inner), inner);
    if (top) f.cursor = { x: r.x + 3 + Math.min(Math.max(0, inner - 1), wrapped.cursor.x), y: r.y + r.h - 3 };
  }
  const pop = activeRoomPopup(m, o);
  if (top && pop) {
    const popRect = computePopupRect({ x: r.x + 2, y: r.y + 1, w: Math.max(10, r.w - 4), h: Math.max(1, r.h - 5) }, r.y + r.h - 4, pop.items.length);
    if (popRect) drawAutocompletePopup(f, m, popRect, pop.items, pop.idx);
  }
}

export function drawAutocompletePopup(f: Frame, m: Model, rect: Rect, items: ComposerPopupItem[], idx: number) {
  const t = m.theme;
  const A = ascii(m);
  const bg = C(t.raised);
  const safeIdx = Math.max(0, Math.min(idx, items.length - 1));
  const selected = items[safeIdx];
  const visibleRows = Math.max(1, rect.h - 3);
  const start = Math.max(0, Math.min(safeIdx - visibleRows + 1, items.length - visibleRows));
  f.fill(rect, { bg, fg: C(t.fg) });
  f.box(rect, { fg: C(t.accent), bg }, { ascii: A, title: [{ text: selected ? selected.group : 'Suggestions', style: { fg: C(t.accent), bold: true } }] });
  const inner = Math.max(4, rect.w - 4);
  for (let i = 0; i < visibleRows && start + i < items.length; i++) {
    const item = items[start + i];
    const active = start + i === safeIdx;
    const y = rect.y + 1 + i;
    const st: Style = active
      ? { bg: C(t.selBg) ?? bg, fg: C(t.selFg), inverse: t.name === 'mono' ? true : undefined }
      : { bg, fg: C(t.fg) };
    f.fill({ x: rect.x + 1, y, w: rect.w - 2, h: 1 }, st);
    const label = sanitizeInline(item.label);
    const badge = item.badge ? `[${sanitizeInline(item.badge)}]` : '';
    const desc = sanitizeInline(item.description);
    const labelColor = active ? st.fg : item.kind === 'mention' ? themeSafeMentionColor(item.isAll ? t.accent : item.color, t) : item.kind === 'mcp' ? C(t.accent2) : item.kind === 'skill' ? C(t.ok) : C(t.accent);
    const badgeW = badge ? width(badge) + 1 : 0;
    const labelText = truncate(label, Math.max(4, Math.min(24, inner - badgeW)));
    const used = width(labelText);
    const descBudget = inner - used - badgeW - 2;
    const line: Line = [
      { text: labelText, style: { ...st, fg: labelColor, bold: true } },
      ...(desc && descBudget >= 6 ? [{ text: `  ${truncate(desc, descBudget)}`, style: { ...st, fg: active ? st.fg : C(t.dim) } }] : []),
    ];
    f.line(rect.x + 2, y, clipLine(line, Math.max(1, inner - badgeW)), Math.max(1, inner - badgeW));
    if (badge && width(badge) <= inner) {
      f.text(rect.x + rect.w - 2 - width(badge), y, badge, { ...st, fg: active ? st.fg : C(t.faint) });
    }
  }
  const usageText = selected ? truncate(sanitizeInline(selected.usage), inner) : '';
  const footY = rect.y + rect.h - 2;
  f.fill({ x: rect.x + 1, y: footY, w: rect.w - 2, h: 1 }, { bg: C(t.panel), fg: C(t.dim) });
  f.text(rect.x + 2, footY, usageText, { fg: C(t.dim), bg: C(t.panel) });
}

function usageView(f: Frame, m: Model, o: Extract<Overlay, { kind: 'usage' }>, isTop: boolean) {
  const t = m.theme;
  const r = overlayRect(m, 92, Math.min(m.rows - 2, 26));
  const bg = panel(f, m, r, `Usage${m.pause.all ? ' · ALL BOTS PAUSED' : ''}`, 'c caps · b bot caps · e prices · m tokens/$ · d range · p pause · P all · r refresh', t.accent2, isTop);
  const inner = r.w - 6;
  if (o.error) { f.text(r.x + 3, r.y + 2, truncate(o.error, inner), { fg: C(t.err), bg }); return; }
  const d = o.data;
  if (!d) { f.text(r.x + 3, r.y + 2, 'Loading…', { fg: C(t.dim), bg }); return; }
  const tot = (n: string, x: { tokens: number; usd: number; calls: number } | undefined) => `${n}  ${fmtTokens(x?.tokens ?? 0)} tokens · ${fmtUsd(x?.usd ?? 0)} · ${x?.calls ?? 0} calls`;
  f.text(r.x + 3, r.y + 1, truncate(tot('Today', d.today), inner), { fg: C(t.strong), bg, bold: true });
  f.text(r.x + 3, r.y + 2, truncate(tot('Month', d.month), inner), { fg: C(t.strong), bg });
  f.text(r.x + 3, r.y + 3, truncate(`Cap for all bots: ${capsLine(d.caps?.global)}`, inner), { fg: C(t.dim), bg });
  const rows = botRows(m, d);
  const metric = o.metric ?? 'usd';
  const chartH = r.h >= 22 && (d.byDay?.length ?? 0) > 0 ? 5 : 0;
  let top = 5;
  if (chartH) {
    const lines = chartLines(d.byDay, metric, inner, chartH, ascii(m));
    f.text(r.x + 3, r.y + top, truncate(`Last ${o.days ?? 30} days by ${metric === 'usd' ? 'cost' : 'tokens'}`, inner), { fg: C(t.dim), bg });
    lines.forEach((l, i) => f.text(r.x + 3, r.y + top + 1 + i, truncate(l, inner), { fg: C(t.accent), bg }));
    top += lines.length + 2;
  } else if (d.byDay?.length) { f.text(r.x + 3, r.y + top - 1, truncate(`${o.days ?? 30}d ${sparkline(d.byDay, metric, Math.max(10, inner - 6), ascii(m))}`, inner), { fg: C(t.accent), bg }); }
  const visible = r.h - top - 2;
  const start = Math.max(0, Math.min(o.idx - visible + 1, rows.length - visible));
  if (!rows.length) f.text(r.x + 3, r.y + top, 'No usage yet this month.', { fg: C(t.dim), bg });
  for (let i = 0; i < visible && start + i < rows.length; i++) {
    const x = rows[start + i]; const y = r.y + top + i; const sel = start + i === o.idx;
    const st: Style = sel ? { bg: C(t.selBg) ?? bg, fg: C(t.selFg), inverse: t.name === 'mono' ? true : undefined } : { bg, fg: C(t.fg) };
    f.fill({ x: r.x + 1, y, w: r.w - 2, h: 1 }, st);
    const paused = m.pause.all || m.pause.bots.includes(x.id);
    const cap = capsLine(d.caps?.bots?.[x.id]);
    f.line(r.x + 3, y, clipLine([{ text: `${paused ? (ascii(m) ? '|| ' : '⏸ ') : ''}${x.name}`, style: { ...st, bold: true } }, { text: `  ${fmtTokens(x.t.tokens)} · ${fmtUsd(x.t.usd)} · ${x.t.calls} calls`, style: { ...st, fg: sel ? st.fg : C(t.dim) } }, { text: cap === 'no caps' ? '' : `  cap ${cap}`, style: { ...st, fg: sel ? st.fg : C(t.warn) } }], inner));
  }
}

function adminView(f: Frame, m: Model, a: AdminState, isTop: boolean) {
  const t = m.theme; const A = ascii(m);
  const head = a.head ?? [];
  const r = overlayRect(m, 100, Math.min(m.rows - 2, Math.max(10, head.length + a.rows.length + 5)));
  const bg = panel(f, m, r, truncate(a.title, r.w - 6), truncate(adminFooter(a, r.w - 6), r.w - 6), t.accent2, isTop);
  const inner = r.w - 6;
  head.forEach((h, i) => { if (i < r.h - 4) f.text(r.x + 3, r.y + 1 + i, truncate(h, inner), { fg: C(t.strong), bg }); });
  let top = r.y + 1 + head.length + (head.length ? 1 : 0);
  if (a.error) { f.text(r.x + 3, top, truncate(a.error, inner), { fg: C(t.err), bg }); if (!a.rows.length) return; top += 2; }
  if (a.loading && !a.rows.length) { f.text(r.x + 3, top, 'Loading…', { fg: C(t.dim), bg }); return; }
  if (!a.rows.length) { f.text(r.x + 3, top, truncate(a.empty ?? 'Nothing here yet.', inner), { fg: C(t.dim), bg }); return; }
  const visible = Math.max(1, r.y + r.h - 2 - top);
  const start = Math.max(0, Math.min(a.idx - visible + 1, a.rows.length - visible));
  const tone = (x: string | undefined) => (x === 'ok' ? t.ok : x === 'warn' ? t.warn : x === 'err' ? t.err : x === 'dim' ? t.dim : undefined);
  for (let i = 0; i < visible && start + i < a.rows.length; i++) {
    const row = a.rows[start + i]; const y = top + i; const sel = start + i === a.idx;
    const st: Style = sel ? { bg: C(t.selBg) ?? bg, fg: C(t.selFg), inverse: t.name === 'mono' ? true : undefined } : { bg, fg: C(t.fg) };
    f.fill({ x: r.x + 1, y, w: r.w - 2, h: 1 }, st);
    const box = row.checked === undefined ? '' : row.checked ? (A ? '[x] ' : '☑ ') : (A ? '[ ] ' : '☐ ');
    f.line(r.x + 3, y, clipLine([{ text: `${box}${row.label}`, style: { ...st, bold: true, fg: sel ? st.fg : C(tone(row.tone) ?? t.fg) } }, ...(row.detail ? [{ text: `  ${row.detail}`, style: { ...st, fg: sel ? st.fg : C(t.dim) } }] : [])], inner));
  }
}

function chatsOverlay(f: Frame, m: Model, o: Extract<Overlay, { kind: 'chats' }>, top: boolean) {
  const t = m.theme;
  const A = ascii(m);
  const bot = m.agents.find((a) => a.id === o.agentId);
  const list = o.items ?? chatsForAgent(m, o.agentId);
  const r = overlayRect(m, 86, Math.min(m.rows - 2, Math.max(10, list.length + 6)));
  const title = `Chats · ${bot?.name ?? 'Bot'}${o.showArchived ? ' (all + archived)' : ''}`;
  const selItem = list[Math.min(o.idx, Math.max(0, list.length - 1))];
  const footer = selItem?.main
    ? (r.w >= 78 ? 'enter open · n new · A archived · esc (main protected)' : 'enter · n new · A all · esc (main)')
    : (r.w >= 78 ? 'enter open · n new · r rename · a archive · d delete · A archived · esc' : 'enter · n new · r ren · a arch · d del · A all · esc');
  const bg = panel(f, m, r, truncate(title, r.w - 6), footer, t.accent, top);
  const inner = r.w - 6;
  if (o.error) { f.text(r.x + 3, r.y + 1, truncate(o.error, inner), { fg: C(t.err), bg }); }
  if (o.loading && !list.length) { f.text(r.x + 3, r.y + 2, 'Loading chats…', { fg: C(t.dim), bg }); return; }
  if (!list.length) { f.text(r.x + 3, r.y + 2, 'No chats yet. Press n to create one.', { fg: C(t.dim), bg }); return; }
  const activeId = selectedChatId(m, o.agentId);
  const visible = Math.max(1, r.h - 4);
  const start = Math.max(0, Math.min(o.idx - visible + 1, list.length - visible));
  const selSt: Style = { bg: C(t.selBg) ?? bg, fg: C(t.selFg), inverse: t.name === 'mono' ? true : undefined };
  for (let i = 0; i < visible && start + i < list.length; i++) {
    const idx = start + i;
    const c = list[idx];
    const y = r.y + 2 + i;
    const sel = idx === o.idx;
    const st: Style = sel ? selSt : { bg, fg: C(t.fg) };
    const rowRect = { x: r.x + 1, y, w: r.w - 2, h: 1 };
    f.fill(rowRect, st);
    if (top) f.hits.add(rowRect, { kind: 'overlay-row', overlayKind: 'chats', idx }, HIT_Z.overlayControl);
    const isCurrent = c.id === activeId;
    const taskCount = activeTasksForThread(m, c.threadId).length;
    const isRunning = m.running.has(c.threadId) || taskCount > 0;
    const sp = isRunning ? `${(A ? SPINNER_ASCII : SPINNER)[m.frame % (A ? 4 : 10)]} ` : '';
    const cursor = sel ? (A ? '> ' : '▸ ') : '  ';
    const lead = isCurrent ? (A ? '* ' : '● ') : '  ';
    const badgesTxt: string[] = [];
    if (c.main) badgesTxt.push('main');
    if (c.archived) badgesTxt.push('archived');
    if (taskCount > 0) badgesTxt.push(`${taskCount} task${taskCount > 1 ? 's' : ''}`);
    const right = [c.messageCount ? `${c.messageCount} msg` : '', c.lastMessageAt ? ago(c.lastMessageAt, m.now) : ''].filter(Boolean).join(' · ');
    if (right) f.text(r.x + r.w - width(right) - 3, y, right, { ...st, fg: sel ? st.fg : C(t.faint) });
    const leftBudget = Math.max(10, inner - (right ? width(right) + 2 : 0));
    const left: Line = [
      { text: cursor, style: { ...st, fg: sel ? st.fg : C(t.dim), bold: sel } },
      { text: lead, style: { ...st, fg: sel ? st.fg : C(t.accent), bold: isCurrent } },
      ...(sp ? [{ text: sp, style: { ...st, fg: sel ? st.fg : C(t.running) } }] : []),
      { text: c.title || 'Untitled chat', style: { ...st, bold: sel || isCurrent, fg: sel ? st.fg : C(c.archived ? t.dim : t.strong) } },
      ...(badgesTxt.length ? [{ text: `  [${badgesTxt.join(' · ')}]`, style: { ...st, fg: sel ? st.fg : C(c.archived ? t.warn : t.accent2) } }] : []),
      ...(c.preview ? [{ text: `  ${c.preview.replace(/\s+/g, ' ')}`, style: { ...st, fg: sel ? st.fg : C(t.dim) } }] : []),
    ];
    f.line(r.x + 3, y, clipLine(left, leftBudget));
  }
}

function chatTasksOverlay(f: Frame, m: Model, o: Extract<Overlay, { kind: 'chat-tasks' }>, top: boolean) {
  const t = m.theme;
  const A = ascii(m);
  const bot = m.agents.find((a) => a.id === o.agentId);
  const r = overlayRect(m, 96, Math.min(m.rows - 2, 28));
  const inner = r.w - 6;

  if (o.detail) {
    const d = o.detail;
    const tk = d.task;
    const title = `Task #${tk.taskNumber} · ${tk.title}`;
    const footer = r.w >= 70 ? '↑↓ scroll · s steer · x cancel · r refresh · esc list · q close' : '↑↓ · s steer · x cancel · esc list';
    const bg = panel(f, m, r, truncate(title, r.w - 6), footer, isActiveTaskStatus(tk.status) ? t.running : tk.status === 'error' ? t.err : t.accent2, top);
    const lines: Line[] = [];
    const statusText = tk.awaitingHuman !== 'none' ? `${tk.status} (needs ${tk.awaitingHuman})` : tk.status;
    lines.push(clipLine([
      { text: 'Status: ', style: { fg: C(t.dim), bg } },
      { text: statusText, style: { fg: C(tk.status === 'error' ? t.err : tk.status === 'done' ? t.ok : isActiveTaskStatus(tk.status) ? t.running : t.warn), bold: true, bg } },
      { text: `   Folder: ${workspaceShortLabel(tk.workspaceDir) || '(isolated)'}`, style: { fg: C(t.dim), bg } },
    ], inner));
    if (tk.error) lines.push(clipLine([{ text: `Error: ${tk.error}`, style: { fg: C(t.err), bg } }], inner));
    if (tk.summary) {
      lines.push([]);
      lines.push([{ text: 'Summary', style: { fg: C(t.accent), bold: true, bg } }]);
      for (const l of wrap([{ text: tk.summary, style: { fg: C(t.fg), bg } }], inner)) lines.push(l);
    }
    if (d.steers.length) {
      lines.push([]);
      lines.push([{ text: `Steer log (${d.steers.length})`, style: { fg: C(t.accent), bold: true, bg } }]);
      for (const st of d.steers) {
        const tag = `[${st.mode}${st.appliedAt ? ' · applied' : ' · pending'}]`;
        for (const l of wrap([{ text: `${tag} ${st.content}`, style: { fg: C(t.fg), bg } }], inner)) lines.push(l);
      }
    }
    if (d.files.length) {
      lines.push([]);
      lines.push([{ text: `Workspace files (${d.files.length})`, style: { fg: C(t.accent), bold: true, bg } }]);
      const names = d.files.slice(0, 12).map((x) => `${x.name}${x.dir ? '/' : ''}`).join(', ');
      for (const l of wrap([{ text: names, style: { fg: C(t.dim), bg } }], inner)) lines.push(l);
    }
    lines.push([]);
    const visibleMsgs: { who: string; body: string; isTool: boolean }[] = [];
    for (const msg of d.messages.slice(-24)) {
      const who = msg.role === 'user' ? 'Task brief' : msg.role === 'tool' ? `tool:${msg.name ?? 'tool'}` : (bot?.name ?? 'Bot');
      let body = (msg.content || (msg.meta?.streaming ? 'streaming…' : '')).replace(/\s+/g, ' ').trim();
      if (!body && msg.role === 'tool') {
        body = `${toolSummary(msg.name ?? 'tool', msg.meta?.args)} [${msg.meta?.status ?? 'running'}]`;
      }
      if (!body) continue;
      visibleMsgs.push({ who, body, isTool: msg.role === 'tool' });
    }
    lines.push([{ text: `Live transcript (${visibleMsgs.length} msgs)`, style: { fg: C(t.accent), bold: true, bg } }]);
    if (!visibleMsgs.length) {
      lines.push([{ text: 'No messages yet.', style: { fg: C(t.dim), bg } }]);
    } else {
      for (const mItem of visibleMsgs) {
        lines.push([{ text: `${mItem.who}: `, style: { fg: C(mItem.isTool ? t.accent2 : t.strong), bold: true, bg } }, { text: truncate(mItem.body, Math.max(10, inner - width(mItem.who) - 2)), style: { fg: C(t.fg), bg } }]);
      }
    }
    const h = Math.max(1, r.h - 4);
    const s = Math.max(0, Math.min(o.detailScroll, Math.max(0, lines.length - h)));
    o.detailScroll = s;
    for (let i = 0; i < h && s + i < lines.length; i++) f.line(r.x + 3, r.y + 2 + i, clipLine(lines[s + i], inner), inner, { bg });
    if (lines.length > h) f.text(r.x + r.w - 10, r.y, ` ${Math.round(((s + h) / lines.length) * 100)}% `, { fg: C(t.dim), bg });
    return;
  }

  const list = sortedTasksForThread(m, o.threadId);
  const title = `Parallel tasks · ${bot?.name ?? 'Bot'} (${list.length})`;
  const footer = r.w >= 64 ? 'enter inspect · s steer · x cancel · r refresh · esc close' : 'enter · s steer · x cancel · esc';
  const bg = panel(f, m, r, truncate(title, r.w - 6), footer, t.accent2, top);
  if (o.error) f.text(r.x + 3, r.y + 1, truncate(o.error, inner), { fg: C(t.err), bg });
  if (o.detailLoading) f.text(r.x + r.w - 13, r.y + 1, 'loading…', { fg: C(t.dim), bg });
  if (!list.length) {
    f.text(r.x + 3, r.y + 2, 'No parallel tasks in this chat yet. Send a request or /task <prompt>.', { fg: C(t.dim), bg });
    return;
  }
  const visible = Math.max(1, r.h - 4);
  const start = Math.max(0, Math.min(o.idx - visible + 1, list.length - visible));
  const selSt: Style = { bg: C(t.selBg) ?? bg, fg: C(t.selFg), inverse: t.name === 'mono' ? true : undefined };
  for (let i = 0; i < visible && start + i < list.length; i++) {
    const idx = start + i;
    const tk = list[idx];
    const y = r.y + 2 + i;
    const sel = idx === o.idx;
    const st: Style = sel ? selSt : { bg, fg: C(t.fg) };
    const rowRect = { x: r.x + 1, y, w: r.w - 2, h: 1 };
    f.fill(rowRect, st);
    if (top) f.hits.add(rowRect, { kind: 'overlay-row', overlayKind: 'chat-tasks', idx }, HIT_Z.overlayControl);
    const glyph = tk.awaitingHuman === 'approval' ? (A ? '!' : '⚠')
      : tk.awaitingHuman === 'secret' ? (A ? '*' : '🔑')
      : tk.status === 'running' ? (A ? SPINNER_ASCII : SPINNER)[m.frame % (A ? 4 : 10)]
      : tk.status === 'queued' ? (A ? '.' : '◌')
      : tk.status === 'done' ? (A ? 'v' : '✓')
      : tk.status === 'error' ? (A ? 'x' : '✕')
      : tk.status === 'interrupted' ? (A ? '||' : '⏸')
      : (A ? '-' : '⊘');
    const col = tk.awaitingHuman !== 'none' || tk.status === 'interrupted' ? t.warn
      : tk.status === 'running' ? t.running
      : tk.status === 'done' ? t.ok
      : tk.status === 'error' ? t.err
      : t.dim;
    const statusWord = tk.awaitingHuman !== 'none' ? `needs ${tk.awaitingHuman}` : tk.status;
    const right = `${statusWord} · ${ago(tk.updatedAt, m.now)}`;
    f.text(r.x + r.w - width(right) - 3, y, right, { ...st, fg: sel ? st.fg : C(t.faint) });
    const leftBudget = Math.max(10, inner - width(right) - 2);
    const folder = workspaceShortLabel(tk.workspaceDir);
    const cursor = sel ? (A ? '> ' : '▸ ') : '  ';
    const left: Line = [
      { text: cursor, style: { ...st, fg: sel ? st.fg : C(t.dim), bold: sel } },
      { text: `${glyph} `, style: { ...st, fg: sel ? st.fg : C(col) } },
      { text: `#${tk.taskNumber} `, style: { ...st, bold: true } },
      { text: tk.title, style: { ...st, bold: sel } },
      ...(folder ? [{ text: `  ${folder}`, style: { ...st, fg: sel ? st.fg : C(t.faint) } }] : []),
    ];
    f.line(r.x + 3, y, clipLine(left, leftBudget));
  }
}
