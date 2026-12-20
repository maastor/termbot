/** Group chats (Maestro docs/GROUP-CHATS.md): a list, a room with a composer, `@` completion, live replies. */
import { ApiError } from '../api/client.js';
import type { Room, RoomMessage } from '../api/types.js';
import type { Key } from '../term/input.js';
import { ed, editKey } from './editor.js';
import { applyComposerCompletion, buildComposerPopupItems, detectComposerTrigger, type ComposerPopupItem, type ComposerTrigger } from './composer.js';
import type { Model } from './model.js';
import { openAdmin } from './admin.js';
import { agentById, confirm, errText, field, form, run, toast, type Ctx } from './update.js';

type RoomsOverlay = Extract<Model['overlays'][number], { kind: 'rooms' }>;
export const roomsOverlay = (m: Model): RoomsOverlay | null => (m.overlays.find((o) => o.kind === 'rooms') as RoomsOverlay | undefined) ?? null;

export function loadRooms(m: Model, ctx: Ctx) {
  run(ctx, ctx.api.rooms(), (m, l) => {
    m.features.rooms = true; m.rooms = Array.isArray(l) ? l : [];
    const o = roomsOverlay(m); if (o) { o.rooms = m.rooms; o.idx = Math.min(o.idx, Math.max(0, m.rooms.length - 1)); o.error = undefined; }
    seedRoomUnread(m, ctx);
  }, (m) => { m.features.rooms = false; m.rooms = []; });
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
    run(ctx, ctx.api.roomMessages(room.id), (m, v) => {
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
    const viewing = !!msg && o?.room?.view.room.id === msg.roomId && m.termFocused;
    if (msg && o?.room && o.room.view.room.id === msg.roomId && !o.room.view.messages.some((x) => x.id === msg.id)) { o.room.view.messages.push(msg); if (o.room.scroll) o.room.scroll++; }
    if (msg && countsAsReply(msg)) {
      if (viewing) markSeen(m, msg.roomId, msg.createdAt);
      else if (msg.createdAt > (m.local.lastRead[seenKey(msg.roomId)] ?? 0)) m.roomUnread[msg.roomId] = (m.roomUnread[msg.roomId] ?? 0) + 1;
    }
  } else if (e.type === 'run_state' && typeof e.threadId === 'string' && e.threadId.startsWith('room:')) {
    // room:<roomId>:<botId> — the "… is replying" indicator
    const [, roomId, botId] = e.threadId.split(':'); const o = roomsOverlay(m);
    if (o?.room && o.room.view.room.id === roomId && botId) {
      const t = new Set(o.room.view.typing ?? []); if (e.running) t.add(botId); else t.delete(botId);
      o.room.view.typing = [...t];
    }
  }
}

export function openRooms(m: Model, ctx: Ctx) {
  if (!m.features.rooms) { toast(m, 'This server has no group chats. Update Maestro.', 'info'); return; }
  if (!roomsOverlay(m)) m.overlays.push({ kind: 'rooms', idx: 0, rooms: m.rooms, room: null });
  loadRooms(m, ctx);
}

export function readRoom(m: Model, id: string, ctx: Ctx, enter = true) {
  run(ctx, ctx.api.roomMessages(id), (m, v) => {
    const o = roomsOverlay(m); if (!o) return;
    const msgs = Array.isArray(v?.messages) ? v.messages : [];
    const view = { ...v, messages: msgs, typing: Array.isArray(v?.typing) ? v.typing : [] };
    if (o.room && o.room.view.room.id === id) o.room.view = view;
    else if (enter) o.room = { view, input: ed(''), scroll: 0 };
    if (o.room?.view.room.id === id) markSeen(m, id, Math.max(0, ...msgs.map((x) => x.createdAt)));
  }, (m, e) => { const o = roomsOverlay(m); if (o) o.error = errText(e); });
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
    m.overlays.pop();
    const body = { name, maxHops: hops, memberIds: mem.ids, ...(lead ? { leadAgentId: lead.ids[0] } : {}) };
    run(ctx, room ? ctx.api.updateRoom(room.id, body) : ctx.api.createRoom(body), (m, r) => { toast(m, room ? 'Saved.' : `Created ${r.name}`, 'ok'); loadRooms(m, ctx); if (!room) readRoom(m, r.id, ctx); }, (m, e) => toast(m, `Couldn't save the group: ${errText(e)}`, 'error'));
  }, room ? 'save' : 'create');
}

/**
 * A checklist of every bot: space toggles a member, `l` makes the highlighted bot the lead, enter saves.
 * Used when a new group is made without typing names, and from the list (`m`) / room (^e) for an existing one.
 */
export function memberPicker(m: Model, ctx: Ctx, room?: Room, draft?: { name: string; maxHops: number }) {
  const chosen = new Set(room?.memberIds ?? []); let lead = room?.leadAgentId ?? null;
  const paint = (a: import('./model.js').AdminState) => { for (const r of a.rows) { r.checked = chosen.has(r.id); r.detail = lead === r.id && chosen.has(r.id) ? 'lead' : r.data.title ?? ''; } a.head = [`${chosen.size} member${chosen.size === 1 ? '' : 's'}${lead && chosen.has(lead) ? ` · lead ${agentById(m, lead)?.name}` : ''}`]; };
  const a = openAdmin(m, ctx, {
    screen: 'room-members', title: room ? `Members of ${room.name}` : `New group: ${draft?.name ?? ''}`, empty: 'No bots yet.',
    keys: [
      { keys: ['space'], label: 'space add/remove', needsRow: true, run: (_m, _c, row, a) => { if (chosen.has(row!.id)) { chosen.delete(row!.id); if (lead === row!.id) lead = null; } else chosen.add(row!.id); paint(a); } },
      { keys: ['l'], label: 'l lead', needsRow: true, run: (_m, _c, row, a) => { chosen.add(row!.id); lead = lead === row!.id ? null : row!.id; paint(a); } },
      { keys: ['a'], label: 'a all', run: (m, _c, _r, a) => { for (const g of m.agents) chosen.add(g.id); paint(a); } },
      { keys: ['enter'], label: 'enter save', run: (m, ctx, _r, a) => {
        if (!chosen.size) { a.error = 'Pick at least one bot.'; return; }
        const memberIds = m.agents.map((g) => g.id).filter((id) => chosen.has(id));
        const body = { memberIds, leadAgentId: lead && chosen.has(lead) ? lead : null, ...(draft ? { name: draft.name, maxHops: draft.maxHops } : {}) };
        run(ctx, room ? ctx.api.updateRoom(room.id, body) : ctx.api.createRoom(body as any), (m, r) => {
          const i = m.overlays.findIndex((o) => o.kind === 'admin' && o.a.screen === 'room-members'); if (i >= 0) m.overlays.splice(i, 1);
          toast(m, room ? 'Members saved.' : `Created ${r.name}`, 'ok'); loadRooms(m, ctx);
          const o = roomsOverlay(m); if (room && o?.room?.view.room.id === room.id) readRoom(m, room.id, ctx, false); else if (!room) readRoom(m, r.id, ctx);
        }, (m, e) => { a.error = errText(e); });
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

export function sendRoom(m: Model, o: RoomsOverlay, ctx: Ctx) {
  const r = o.room; if (!r) return;
  const text = r.input.text.trim(); if (!text) return;
  r.input = ed('');
  run(ctx, ctx.api.postRoomMessage(r.view.room.id, text), (m, res) => {
    const o = roomsOverlay(m);
    if (res?.message && o?.room && o.room.view.room.id === res.message.roomId && !o.room.view.messages.some((x) => x.id === res.message.id)) o.room.view.messages.push(res.message);
  }, (m, e) => { const o = roomsOverlay(m); if (o?.room) o.room.input = ed(text); toast(m, e instanceof ApiError && e.status === 404 ? 'That group is gone.' : `Couldn't send: ${errText(e)}`, 'error'); });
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
    if (k.id === 'escape') { o.room = null; loadRooms(m, ctx); return; }
    if (k.id === 'enter') return sendRoom(m, o, ctx);
    if (k.id === 'ctrl+e') return memberPicker(m, ctx, r.view.room);
    if (k.id === 'ctrl+x') { run(ctx, ctx.api.stopRoom(r.view.room.id), (m) => toast(m, 'Stopped.', 'info')); return; }
    if (k.id === 'ctrl+d') { confirm(m, 'Clear this group chat?', 'Every message in it is deleted.', () => run(ctx, ctx.api.clearRoom(r.view.room.id), (m) => { const o = roomsOverlay(m); if (o?.room) o.room.view.messages = []; }), true); return; }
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
  if (k.id === 'd' || k.id === 'x') confirm(m, `Delete ${sel.name}?`, 'The group and its messages are deleted. The bots stay.', () => run(ctx, ctx.api.deleteRoom(sel.id), (m) => { toast(m, 'Deleted.', 'ok'); loadRooms(m, ctx); }, (m, e) => toast(m, `Couldn't delete: ${errText(e)}`, 'error')), true);
}
