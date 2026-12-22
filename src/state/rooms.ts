/** Group chats (Maestro docs/GROUP-CHATS.md): a list, a room with a composer, `@` completion, live replies. */
import { ApiError } from '../api/client.js';
import type { ChatTask, Room, RoomMessage } from '../api/types.js';
import type { Key } from '../term/input.js';
import { sanitizeInline, truncate, width } from '../term/width.js';
import { ed, editKey } from './editor.js';
import { applyComposerCompletion, buildComposerPopupItems, detectComposerTrigger, sideCommand, type ComposerPopupItem, type ComposerTrigger } from './composer.js';
import type { AdminRow, AdminState, Model } from './model.js';
import { loadRows, openAdmin } from './admin.js';
import { activeTasksForThread, isActiveTaskStatus, taskSnapshot } from './chats.js';
import { beginSend, chooseFailed, deliveryUncertain, draftLabel, failedSend, forgetDraft, recoverSend } from './drafts.js';
import { claim, invalidate, LiveList, whileCurrent } from './ownership.js';
import { agentById, confirm, errText, field, form, run, submitForm, toast, type Ctx } from './update.js';

const ROOM_TASK_EVENTS = [
  'chat_task.created',
  'chat_task.updated',
  'chat_task.steered',
  'chat_task.completed',
  'chat_task.failed',
  'chat_task.cancelled',
  'chat_task.interrupted',
];

function roomTaskRank(t: ChatTask): number {
  if (t.awaitingHuman === 'approval') return 0;
  if (t.awaitingHuman === 'secret') return 1;
  if (t.status === 'running') return 2;
  return 3;
}

function clipToWidth(raw: string, w: number, isAscii: boolean): string {
  if (w <= 0) return '';
  const cleaned = isAscii ? sanitizeInline(raw).replace(/[^\x20-\x7e]/g, '?') : sanitizeInline(raw);
  if (width(cleaned) <= w) return cleaned;
  if (isAscii) return w <= 3 ? cleaned.slice(0, w) : `${cleaned.slice(0, w - 3)}...`;
  return truncate(cleaned, w);
}

/** Pure 1-line Room Task Strip formatter, clipped safely to `w` columns (strict ASCII when `isAscii`). */
export function formatRoomTaskStrip(
  tasks: ChatTask[],
  agents: { id: string; name: string }[],
  w: number,
  isAscii: boolean,
): string {
  if (w <= 0) return '';
  const active = tasks
    .filter((t) => t.status === 'queued' || t.status === 'running')
    .sort((a, b) => roomTaskRank(a) - roomTaskRank(b) || a.taskNumber - b.taskNumber);
  if (!active.length) return '';
  const byId = new Map(agents.map((a) => [a.id, a.name]));
  const parts = active.map((t) => {
    const icon = t.awaitingHuman === 'approval'
      ? (isAscii ? '[!]' : '⚠')
      : t.awaitingHuman === 'secret'
        ? (isAscii ? '[K]' : '🔑')
        : t.status === 'running'
          ? (isAscii ? '>' : '●')
          : (isAscii ? '.' : '○');
    const nameRaw = sanitizeInline(byId.get(t.agentId) ?? 'bot');
    const name = (isAscii ? nameRaw.replace(/[^\x20-\x7e]/g, '?') : nameRaw).slice(0, 10);
    return `${icon} #${t.taskNumber} ${name}`;
  });
  const suffix = isAscii ? ' | ^t tasks ^x stop' : ' · ^t tasks · ^x stop';
  const joined = parts.join(isAscii ? ' ' : '  ');
  const full = width(joined + suffix) <= w ? joined + suffix : width(joined) <= w ? joined : clipToWidth(joined, w, isAscii);
  return clipToWidth(full, w, isAscii);
}

const roomPages = new LiveList<RoomMessage>();

type RoomsOverlay = Extract<Model['overlays'][number], { kind: 'rooms' }>;
export const roomsOverlay = (m: Model): RoomsOverlay | null => (m.overlays.find((o) => o.kind === 'rooms') as RoomsOverlay | undefined) ?? null;

export function loadRooms(m: Model, ctx: Ctx) {
  run(whileCurrent(ctx, claim(m, 'rooms')), ctx.api.rooms(), (m, l) => {
    if (!Array.isArray(l)) return;
    for (const room of m.rooms) if (!l.some(row => row.id === room.id)) forgetDraft(m, seenKey(room.id));
    m.features.rooms = true; m.rooms = l;
    const o = roomsOverlay(m);
    if (o) {
      if (o.room && !l.some(row => row.id === o.room?.view.room.id)) {
        roomPages.invalidate(o);
        o.loadingId = undefined;
        o.room = null;
      }
      const selected = o.rooms?.[o.idx]?.id;
      o.rooms = m.rooms;
      const idx = l.findIndex((r) => r.id === selected);
      o.idx = idx < 0 ? Math.min(o.idx, Math.max(0, l.length - 1)) : idx;
      if (!o.room && !o.loadingId) o.error = undefined;
    }
    seedRoomUnread(m, ctx);
    ctx.persist();
  }, (m, e) => {
    if (e instanceof ApiError && (e.status === 404 || e.status === 405)) { m.features.rooms = false; m.rooms = []; }
    const o = roomsOverlay(m);
    if (o) o.error = errText(e);
  });
}

const seenKey = (id: string) => `room:${id}`;
export const roomUnreadTotal = (m: Model) => Object.values(m.roomUnread).reduce((a, b) => a + b, 0);
const countsAsReply = (x: { author: string }) => x.author !== 'user' && x.author !== 'system';
const markSeen = (m: Model, roomId: string, at: number) => { m.local.lastRead[seenKey(roomId)] = Math.max(m.local.lastRead[seenKey(roomId)] ?? 0, at); delete m.roomUnread[roomId]; };

/** Once per room per connection: count replies newer than the last time you looked. A room met for the first time starts at zero. */
function seedRoomUnread(m: Model, ctx: Ctx) {
  const live = new Set(m.rooms.map((r) => r.id));
  for (const id of Object.keys(m.roomUnread)) if (!live.has(id)) delete m.roomUnread[id];
  for (const k of Object.keys(m.local.lastRead)) if (k.startsWith('room:') && !live.has(k.slice(5))) delete m.local.lastRead[k];
  for (const room of m.rooms.slice(0, 30)) {
    if (m.roomSeeded.has(room.id)) continue;
    m.roomSeeded.add(room.id);
    const seen = m.local.lastRead[seenKey(room.id)];
    if (seen === undefined) { m.local.lastRead[seenKey(room.id)] = room.updatedAt; continue; }
    if (room.updatedAt <= seen) continue;
    run(whileCurrent(ctx, claim(m.roomSeeded, room.id)), ctx.api.roomMessages(room.id), (m, v) => {
      if (!m.rooms.some((r) => r.id === room.id)) return;
      const o = roomsOverlay(m);
      if (o?.room?.view.room.id === room.id) return;
      const n = (v?.messages ?? []).filter((x) => countsAsReply(x) && x.createdAt > (m.local.lastRead[seenKey(room.id)] ?? 0)).length;
      if (n) m.roomUnread[room.id] = Math.max(m.roomUnread[room.id] ?? 0, n);
    }, () => { m.roomSeeded.delete(room.id); });
  }
}

export function onRoomEvent(m: Model, e: { type: string; [k: string]: any }, ctx: Ctx): void {
  if (e.type === 'rooms_changed') {
    loadRooms(m, ctx);
    const o = roomsOverlay(m);
    if (o?.room && (!e.roomId || e.roomId === o.room.view.room.id)) readRoom(m, o.room.view.room.id, ctx, false);
  } else if (e.type === 'room_message') {
    m.features.rooms = true;
    const msg = e.message as RoomMessage | undefined; const o = roomsOverlay(m);
    if (msg && o?.loadingId === msg.roomId) roomPages.upsert(o, msg);
    const viewing = !!msg && o?.room?.view.room.id === msg.roomId && m.termFocused;
    if (msg && o?.room && o.room.view.room.id === msg.roomId && !o.room.view.messages.some((x) => x.id === msg.id)) { o.room.view.messages.push(msg); if (o.room.scroll) o.room.scroll++; }
    if (msg && countsAsReply(msg)) {
      if (viewing) { markSeen(m, msg.roomId, msg.createdAt); ctx.persist(); }
      else if (msg.createdAt > (m.local.lastRead[seenKey(msg.roomId)] ?? 0)) m.roomUnread[msg.roomId] = (m.roomUnread[msg.roomId] ?? 0) + 1;
    }
  } else if (e.type === 'run_state' && typeof e.threadId === 'string' && e.threadId.startsWith('room:')) {
    // room:<roomId>:<botId> — the "… is replying" indicator
    const [, roomId, botId] = e.threadId.split(':'); const o = roomsOverlay(m);
    if (o?.room && o.room.view.room.id === roomId && botId) {
      const t = new Set(o.room.view.typing ?? []); if (e.running) t.add(botId); else t.delete(botId);
      o.room.view.typing = [...t];
    }
  } else if (ROOM_TASK_EVENTS.includes(e.type) && e.task && typeof e.task.parentThreadId === 'string' && e.task.parentThreadId.startsWith('room:')) {
    const task = e.task as ChatTask;
    const roomId = task.parentThreadId.slice(5);
    const o = roomsOverlay(m);
    if (o?.room && o.room.view.room.id === roomId) {
      o.room.tasks = activeTasksForThread(m, task.parentThreadId);
    }
  }
}

export function openRooms(m: Model, ctx: Ctx) {
  if (!m.features.rooms) { toast(m, 'This server has no group chats. Update Maestro.', 'info'); return; }
  if (!roomsOverlay(m)) m.overlays.push({ kind: 'rooms', idx: 0, rooms: m.rooms, room: null });
  loadRooms(m, ctx);
}

export function readRoom(m: Model, id: string, ctx: Ctx, enter = true) {
  const o = roomsOverlay(m);
  if (!o || (!enter && (o.room?.view.room.id !== id || (o.loadingId && o.loadingId !== id)))) return;
  const read = roomPages.begin(o);
  const th = seenKey(id);
  const beforeTyping = o.room?.view.typing;
  o.loadingId = id;
  o.error = undefined;
  run(ctx, ctx.api.roomMessages(id), (m, v) => {
    if (roomsOverlay(m) !== o || o.loadingId !== id) return;
    const msgs = read.merge(Array.isArray(v?.messages) ? v.messages : []);
    if (!msgs) return;
    o.loadingId = undefined;
    if (v?.room?.id !== id) { o.error = 'The requested room is no longer available.'; return; }
    const typing = o.room?.view.room.id === id && beforeTyping !== o.room.view.typing ? o.room.view.typing : v.typing;
    const view = { ...v, messages: msgs, typing: Array.isArray(typing) ? typing : [] };
    if (o.room && o.room.view.room.id === id) o.room.view = view;
    else if (enter) o.room = { view, tasks: activeTasksForThread(m, th), input: ed(m.drafts[th]), scroll: 0 };
    const room = o.room;
    if (!room || room.view.room.id !== id) return;
    if (m.termFocused && m.overlays.at(-1) === o) {
      markSeen(m, id, Math.max(0, ...msgs.map((x) => x.createdAt)));
      ctx.persist();
    }
    if (!m.features.unifiedOrchestration || typeof ctx.api.roomTasks !== 'function') return;
    const merge = taskSnapshot(m, th);
    run(whileCurrent(ctx, () => roomsOverlay(m)?.room === room), ctx.api.roomTasks(id), (_, tasks) => {
      const rows = merge(tasks);
      if (rows) room.tasks = rows.filter((t) => isActiveTaskStatus(t.status));
    }, () => {});
  }, (m, e) => {
    if (roomsOverlay(m) !== o || !read.finish()) return;
    o.loadingId = undefined;
    o.error = errText(e);
  });
}

export function openRoomTasks(m: Model, room: Room, ctx: Ctx) {
  if (!m.features.unifiedOrchestration || typeof ctx.api.roomTasks !== 'function') return toast(m, 'Room tasks need a newer Maestro.');
  const th = seenKey(room.id);
  const load = (mm: Model, cc: Ctx, a: AdminState) => {
    const merge = taskSnapshot(mm, th);
    loadRows(mm, cc, a, cc.api.roomTasks(room.id), (list: ChatTask[]) => {
      const items = [...(merge(list) ?? mm.chatTasks[th] ?? [])].sort((x, y) => roomTaskRank(x) - roomTaskRank(y) || x.taskNumber - y.taskNumber);
      const open = roomsOverlay(mm)?.room;
      if (open?.view.room.id === room.id) open.tasks = activeTasksForThread(mm, th);
      const rows: AdminRow[] = items.map((t) => {
        const name = agentById(mm, t.agentId)?.name ?? 'bot';
        const status = t.awaitingHuman !== 'none' ? `awaiting ${t.awaitingHuman}` : t.status;
        return {
          id: t.id,
          label: `#${t.taskNumber} ${name}`,
          detail: `${status} · ${sanitizeInline(t.title)}`,
          tone: t.awaitingHuman !== 'none' ? 'warn' : t.status === 'error' ? 'err' : t.status === 'done' ? 'ok' : t.status === 'running' ? 'ok' : 'dim',
          data: t,
        };
      });
      const activeN = items.filter((x) => x.status === 'queued' || x.status === 'running').length;
      return {
        head: [`${activeN} active · ${items.length} total in ${room.name}`],
        rows,
      };
    });
  };
  openAdmin(m, ctx, {
    screen: `room-tasks:${room.id}`,
    title: `Room tasks · ${room.name}`,
    empty: 'No room tasks yet.',
    on: ROOM_TASK_EVENTS,
    reload: load,
    keys: [
      {
        keys: ['enter'],
        label: 'enter view',
        needsRow: true,
        run: (mm, _cc, row) => {
          const t = row?.data as ChatTask | undefined;
          if (!t) return;
          mm.overlays.push({
            kind: 'detail',
            title: `#${t.taskNumber} ${t.title}`,
            text: [`Status: ${t.status}`, `Awaiting: ${t.awaitingHuman}`, `Bot: ${agentById(mm, t.agentId)?.name ?? t.agentId}`, `Error: ${t.error ?? '-'}`, '', t.summary || t.result || t.prompt].join('\n'),
            scroll: 0,
          });
        },
      },
      {
        keys: ['s'],
        label: 's steer',
        needsRow: true,
        run: (mm, cc, row, a) => {
          const t = row?.data as ChatTask | undefined;
          if (!t) return;
          if (t.status !== 'queued' && t.status !== 'running') {
            toast(mm, `Task #${t.taskNumber} is already ${t.status}.`, 'info');
            return;
          }
          form(mm, `Steer #${t.taskNumber}`, [
            field('content', 'Instruction', '', { placeholder: 'Add guidance or redirect…' }),
            field('mode', 'Mode (steer/redirect)', 'steer'),
          ], (vals) => {
            const content = (vals.content ?? '').trim();
            if (!content) return;
            const mode = vals.mode?.trim() === 'redirect' ? 'redirect' : 'steer';
            mm.overlays.pop();
            run(cc, cc.api.steerRoomTask(room.id, t.id, content, mode), (m2) => {
              toast(m2, `${mode === 'redirect' ? 'Redirected' : 'Steered'} #${t.taskNumber}.`, 'ok');
              load(m2, cc, a);
            }, (m2, e) => { a.error = errText(e); toast(m2, errText(e), 'error'); });
          }, 'send');
        },
      },
      {
        keys: ['x', 'd'],
        label: 'x cancel',
        needsRow: true,
        run: (mm, cc, row, a) => {
          const t = row?.data as ChatTask | undefined;
          if (!t) return;
          if (t.status !== 'queued' && t.status !== 'running') {
            toast(mm, `Task #${t.taskNumber} is already ${t.status}.`, 'info');
            return;
          }
          confirm(mm, `Cancel room task #${t.taskNumber}?`, `Stops only ${agentById(mm, t.agentId)?.name ?? 'this bot'}'s task #${t.taskNumber}.`, () => {
            run(cc, cc.api.cancelRoomTask(room.id, t.id), (m2) => {
              toast(m2, `Cancelled #${t.taskNumber}.`, 'ok');
              load(m2, cc, a);
            }, (m2, e) => { a.error = errText(e); toast(m2, errText(e), 'error'); });
          }, true);
        },
      },
    ],
  });
}

/** Resolve "Ana, Bo" (case-insensitive, exact or unique prefix) to bot ids. */
export function resolveMembers(m: Model, text: string): { ids: string[]; unknown: string[] } {
  const ids: string[] = []; const unknown: string[] = [];
  for (const raw of text.split(/[,\n]/).map((s) => s.trim().replace(/^@/, '')).filter(Boolean)) {
    const q = raw.toLowerCase();
    const exact = m.agents.filter((a) => a.name.toLowerCase() === q);
    const pre = exact.length ? exact : m.agents.filter((a) => a.name.toLowerCase().startsWith(q));
    if (pre.length === 1) { if (!ids.includes(pre[0].id)) ids.push(pre[0].id); } else unknown.push(raw);
  }
  return { ids, unknown };
}

export function newRoom(m: Model, ctx: Ctx, room?: Room) {
  const names = (room?.memberIds ?? []).map((id) => agentById(m, id)?.name ?? '').filter(Boolean).join(', ');
  form(m, room ? `Edit ${room.name}` : 'New group chat', [
    field('name', 'Name', room?.name ?? '', { placeholder: 'e.g. Trip planning' }),
    field('members', 'Members', names, { placeholder: 'Ana, Bo', hint: `bot names, comma separated · leave empty to pick from a list · ${m.agents.slice(0, 3).map((a) => a.name).join(', ')}${m.agents.length > 3 ? '…' : ''}` }),
    field('maxHops', 'Hand-off limit', String(room?.maxHops ?? 3), { hint: '0–10: how many times bots may pass the turn to each other per message (0 = never)' }),
    field('lead', 'Lead', room?.leadAgentId ? agentById(m, room.leadAgentId)?.name ?? '' : '', { hint: 'answers when nobody is @mentioned · optional, default first member' }),
  ], (v) => {
    const top = m.overlays[m.overlays.length - 1];
    const err = (t: string) => { if (top?.kind === 'form') top.error = t; };
    const name = v.name.trim(); if (!name) return err('A name is needed.');
    const hops = Number(v.maxHops.trim());
    if (v.maxHops.trim() === '' || !Number.isInteger(hops) || hops < 0 || hops > 10) return err('The hand-off limit is a whole number from 0 to 10.');
    const mem = resolveMembers(m, v.members);
    if (mem.unknown.length) return err(`No single bot matches: ${mem.unknown.join(', ')}`);
    if (!mem.ids.length && !v.members.trim()) { m.overlays.pop(); memberPicker(m, ctx, room, { name, maxHops: hops }); return; }
    if (!mem.ids.length) return err('Add at least one bot.');
    const lead = v.lead.trim() ? resolveMembers(m, v.lead) : null;
    if (lead && (lead.unknown.length || lead.ids.length !== 1 || !mem.ids.includes(lead.ids[0]))) return err('The lead must be one of the members.');
    const body = { name, maxHops: hops, memberIds: mem.ids, ...(lead ? { leadAgentId: lead.ids[0] } : {}) };
    submitForm(m, ctx, () => room ? ctx.api.updateRoom(room.id, body) : ctx.api.createRoom(body), (m, r) => {
      toast(m, room ? 'Saved.' : `Created ${r.name}`, 'ok');
      loadRooms(m, ctx);
      if (!room) readRoom(m, r.id, ctx);
    });
  }, room ? 'save' : 'create');
}

/**
 * A checklist of every bot: space toggles a member, `l` makes the highlighted bot the lead, enter saves.
 * Used when a new group is made without typing names, and from the list (`m`) / room (^e) for an existing one.
 */
export function memberPicker(m: Model, ctx: Ctx, room?: Room, draft?: { name: string; maxHops: number }) {
  const chosen = new Set(room?.memberIds ?? []); let lead = room?.leadAgentId ?? null;
  const paint = (a: AdminState) => {
    for (const r of a.rows) {
      r.checked = chosen.has(r.id);
      r.detail = lead === r.id && r.checked ? 'lead' : r.data.title ?? '';
    }
    a.head = [`${chosen.size} member${chosen.size === 1 ? '' : 's'}${lead && chosen.has(lead) ? ` · lead ${agentById(m, lead)?.name}` : ''}`];
  };
  const a = openAdmin(m, ctx, {
    screen: 'room-members', title: room ? `Members of ${room.name}` : `New group: ${draft?.name ?? ''}`, empty: 'No bots yet.',
    keys: [
      { keys: ['space'], label: 'space add/remove', needsRow: true, run: (_m, _c, row, a) => { if (chosen.has(row!.id)) { chosen.delete(row!.id); if (lead === row!.id) lead = null; } else chosen.add(row!.id); paint(a); } },
      { keys: ['l'], label: 'l lead', needsRow: true, run: (_m, _c, row, a) => { chosen.add(row!.id); lead = lead === row!.id ? null : row!.id; paint(a); } },
      { keys: ['a'], label: 'a all', run: (m, _c, _r, a) => { for (const g of m.agents) chosen.add(g.id); paint(a); } },
      { keys: ['enter'], label: 'enter save', run: (m, ctx, _r, a) => {
        if (a.loading || m.conn.state !== 'online') return;
        if (!chosen.size) { a.error = 'Pick at least one bot.'; return; }
        const memberIds = m.agents.map((g) => g.id).filter((id) => chosen.has(id));
        const body = { memberIds, leadAgentId: lead && chosen.has(lead) ? lead : null, ...(draft ? { name: draft.name, maxHops: draft.maxHops } : {}) };
        const editor = m.overlays.at(-1);
        a.loading = true;
        run(whileCurrent(ctx, () => m.overlays.at(-1) === editor), room ? ctx.api.updateRoom(room.id, body) : ctx.api.createRoom(body as any), (m, r) => {
          m.overlays.pop();
          toast(m, room ? 'Members saved.' : `Created ${r.name}`, 'ok'); loadRooms(m, ctx);
          const o = roomsOverlay(m); if (room && o?.room?.view.room.id === room.id) readRoom(m, room.id, ctx, false); else if (!room) readRoom(m, r.id, ctx);
        }, (m, e) => { a.loading = false; a.error = errText(e); });
      } },
    ],
  });
  a.rows = m.agents.map((g) => ({ id: g.id, label: g.name, data: { title: g.title ?? '' } }));
  a.loading = false; paint(a);
}

export function activeRoomPopup(
  m: Model,
  o: RoomsOverlay,
): { trigger: ComposerTrigger; items: ComposerPopupItem[]; idx: number } | null {
  if (!o.room) return null;
  const trigger = detectComposerTrigger(o.room.input.text, o.room.input.cursor, m.agents);
  if (!trigger || trigger.kind !== 'mention') return null;
  const dis = o.room.popup?.dismissed;
  if (dis && dis.start === trigger.start && dis.kind === trigger.kind) return null;
  const memberIds = o.room.view.room.memberIds;
  const members = m.agents.filter((a) => memberIds.includes(a.id));
  const items = buildComposerPopupItems(trigger, {
    agents: members,
    roomMemberIds: memberIds,
    maxItems: 50,
  });
  if (!items.length) return null;
  const rawIdx = o.room.popup?.idx ?? 0;
  return { trigger, items, idx: Math.max(0, Math.min(rawIdx, items.length - 1)) };
}

/** Tab completes the `@name` before the cursor from the room's members. */
export function completeMention(m: Model, o: RoomsOverlay): boolean {
  if (!o.room) return false;
  const pop = activeRoomPopup(m, o);
  if (pop) {
    const applied = applyComposerCompletion(o.room.input.text, pop.trigger, pop.items[pop.idx].insertText);
    o.room.input = ed(applied.text);
    o.room.input.cursor = applied.cursor;
    o.room.popup = { idx: 0, dismissed: null };
    return true;
  }
  const e = o.room.input; const before = e.text.slice(0, e.cursor);
  const mt = /(^|\s)@([\p{L}\p{N}_-]*)$/u.exec(before);
  if (!mt) return false;
  const q = mt[2].toLowerCase();
  const names = o.room.view.room.memberIds.map((id) => agentById(m, id)?.name).filter((n): n is string => !!n && n.toLowerCase().startsWith(q));
  if (!names.length) return false;
  const pick = names[0].replace(/\s+/g, '');
  const start = before.length - mt[2].length;
  o.room.input = ed(`${e.text.slice(0, start)}${pick} ${e.text.slice(e.cursor)}`); o.room.input.cursor = start + pick.length + 1;
  return true;
}

export function sendRoom(m: Model, o: RoomsOverlay, ctx: Ctx, retry?: string, confirmed = false) {
  const r = o.room; if (!r) return;
  const text = retry ?? r.input.text.trim(); if (!text) return;
  if (sideCommand.test(text)) return toast(m, '/btw is only available in a bot chat.');
  if (m.conn.state !== 'online') return toast(m, 'Offline. Reconnect before sending.', 'error');
  if (!m.features.rooms || o.error || roomsOverlay(m) !== o) return toast(m, 'Reopen this room before sending.', 'error');
  const id = r.view.room.id;
  const th = seenKey(id);
  if (m.clearing.has(th)) return toast(m, 'Wait for this room to finish clearing.');
  const draft = { text, attachments: [] };
  const failed = failedSend(m, th, draft);
  if (!confirmed && failed?.uncertain) {
    return confirm(m, 'Send again?', `Delivery is uncertain. Check this room first to avoid sending a duplicate.\n${draftLabel(draft).slice(0, 200)}`, () => {
      if (roomsOverlay(m)?.room === r && failedSend(m, th, draft) === failed) sendRoom(m, o, ctx, text, true);
    }, true);
  }
  const pending = beginSend(m, th, draft);
  if (!pending) return toast(m, 'Already sending this message.');
  if (r.input.text.trim() === text) {
    r.input = ed();
    delete m.drafts[th];
    m.localDrafts?.clear(m, th);
  }
  const post = ctx.api.postRoomMessage(id, text).then(res => {
    if (res?.message?.roomId !== id || res.message.author !== 'user') throw new Error('The server did not confirm this room.');
    return res.message;
  });
  run(whileCurrent(ctx, pending.current), post, (m, message) => {
    pending.finish();
    const current = roomsOverlay(m), room = current?.room;
    if (room?.view.room.id !== id) return;
    if (current?.loadingId === id) roomPages.upsert(current, message);
    if (!room.view.messages.some((x) => x.id === message.id)) room.view.messages.push(message);
  }, (m, e) => {
    pending.finish();
    const uncertain = pending.operation.uncertain || deliveryUncertain(e);
    recoverSend(m, th, pending.operation, uncertain);
    toast(m, `${r.view.room.name}: ${uncertain ? 'Delivery uncertain' : 'Not sent'}: ${errText(e)}`, 'error');
  });
}

export function leaveRoom(m: Model, o: RoomsOverlay) {
  if (o.room) {
    m.localDrafts?.sync(m, o.room);
    m.drafts[seenKey(o.room.view.room.id)] = o.room.input.text;
  }
  roomPages.invalidate(o);
  o.loadingId = undefined;
  o.room = null;
}

export function roomsKey(m: Model, o: RoomsOverlay, k: Key, ctx: Ctx, close: () => void) {
  if (o.room) {
    const r = o.room;
    const pop = activeRoomPopup(m, o);
    if (pop) {
      if (k.id === 'escape') {
        r.popup = { idx: 0, dismissed: { start: pop.trigger.start, kind: pop.trigger.kind } };
        return;
      }
      if (k.id === 'up' || k.id === 'ctrl+p') {
        r.popup = { idx: (pop.idx - 1 + pop.items.length) % pop.items.length, dismissed: null };
        return;
      }
      if (k.id === 'down' || k.id === 'ctrl+n') {
        r.popup = { idx: (pop.idx + 1) % pop.items.length, dismissed: null };
        return;
      }
      if (k.id === 'tab' || k.id === 'enter') {
        const applied = applyComposerCompletion(r.input.text, pop.trigger, pop.items[pop.idx].insertText);
        r.input = ed(applied.text);
        r.input.cursor = applied.cursor;
        r.popup = { idx: 0, dismissed: null };
        return;
      }
    }
    if (k.id === 'escape') { leaveRoom(m, o); loadRooms(m, ctx); return; }
    if (k.id === 'enter') return sendRoom(m, o, ctx);
    if (k.id === 'ctrl+r') {
      const th = seenKey(r.view.room.id);
      if (!m.failedSends[th]?.length) return toast(m, 'No failed messages in this room.');
      return chooseFailed(m, th, draft => {
        if (roomsOverlay(m)?.room === r) sendRoom(m, o, ctx, draft.text);
      });
    }
    if (k.id === 'ctrl+e') return memberPicker(m, ctx, r.view.room);
    if (k.id === 'ctrl+t') { openRoomTasks(m, r.view.room, ctx); return; }
    if (k.id === 'ctrl+x' || (k.id === 'ctrl+k' && !r.input.text)) {
      if (m.conn.state !== 'online') return toast(m, 'Offline. Reconnect before stopping room tasks.', 'error');
      run(whileCurrent(ctx, () => roomsOverlay(m)?.room === r), ctx.api.stopRoom(r.view.room.id), (m, result) => {
        const n = result?.stopped;
        toast(m, typeof n === 'number' && n > 0 ? `Stopped ${n} room task${n === 1 ? '' : 's'}.` : 'No room task cancellations confirmed.');
      });
      return;
    }
    if (k.id === 'ctrl+d') {
      const id = r.view.room.id;
      const th = seenKey(id);
      confirm(m, `Clear ${r.view.room.name}?`, 'Every message in this group is deleted.', () => {
        if (roomsOverlay(m)?.room !== r || m.conn.state !== 'online' || m.clearing.has(th)) return;
        m.clearing.add(th);
        run(ctx, ctx.api.clearRoom(id), (m) => {
          if (!m.clearing.delete(th)) return;
          invalidate(m.chatTasks, th);
          invalidate(m.roomSeeded, id);
          delete m.chatTasks[th];
          m.sending.delete(th);
          delete m.failedSends[th];
          delete m.roomUnread[id];
          if (roomsOverlay(m)?.room !== r) return;
          roomPages.invalidate(o);
          o.loadingId = undefined;
          r.view.messages = []; r.view.typing = []; r.tasks = []; r.scroll = 0;
        }, (m, e) => { if (m.clearing.delete(th)) toast(m, errText(e), 'error'); });
      }, true);
      return;
    }
    if (k.id === 'tab') { completeMention(m, o); return; }
    if (k.id === 'pageup') { r.scroll += 8; return; }
    if (k.id === 'pagedown') { r.scroll = Math.max(0, r.scroll - 8); return; }
    if (k.id === 'up') { r.scroll += 1; return; }
    if (k.id === 'down') { r.scroll = Math.max(0, r.scroll - 1); return; }
    const e = editKey(r.input, k.id, k.text, false);
    if (e) {
      r.input = e;
      const nextTrig = detectComposerTrigger(e.text, e.cursor, m.agents);
      const dis = r.popup?.dismissed;
      const keepDis = dis && nextTrig && dis.start === nextTrig.start && dis.kind === nextTrig.kind ? dis : null;
      r.popup = { idx: 0, dismissed: keepDis };
    }
    return;
  }
  const list = o.rooms ?? [];
  if (k.id === 'escape' || k.id === 'q') return close();
  if (k.id === 'up' || k.id === 'k') { o.idx = Math.max(0, o.idx - 1); return; }
  if (k.id === 'down' || k.id === 'j') { o.idx = Math.min(Math.max(0, list.length - 1), o.idx + 1); return; }
  if (k.id === 'n') return newRoom(m, ctx);
  const sel = list[o.idx];
  if (!sel) return;
  if (k.id === 'enter') return readRoom(m, sel.id, ctx);
  if (k.id === 'e') return newRoom(m, ctx, sel);
  if (k.id === 'm') return memberPicker(m, ctx, sel);
  if (k.id === 'd' || k.id === 'x') confirm(m, `Delete ${sel.name}?`, 'The group and its messages are deleted. The bots stay.', () => run(ctx, ctx.api.deleteRoom(sel.id), (m) => { forgetDraft(m, seenKey(sel.id)); toast(m, 'Deleted.', 'ok'); loadRooms(m, ctx); }, (m, e) => toast(m, `Couldn't delete: ${errText(e)}`, 'error')), true);
}
