/** Group chats (Maestro docs/GROUP-CHATS.md): a list, a room with a composer, `@` completion, live replies. */
import { ApiError } from '../api/client.js';
import type { Room, RoomMessage } from '../api/types.js';
import type { Key } from '../term/input.js';
import { ed, editKey } from './editor.js';
import type { Model } from './model.js';
import { agentById, confirm, errText, field, form, run, toast, type Ctx } from './update.js';

type RoomsOverlay = Extract<Model['overlays'][number], { kind: 'rooms' }>;
export const roomsOverlay = (m: Model): RoomsOverlay | null => (m.overlays.find((o) => o.kind === 'rooms') as RoomsOverlay | undefined) ?? null;

export function loadRooms(m: Model, ctx: Ctx) {
  run(ctx, ctx.api.rooms(), (m, l) => {
    m.features.rooms = true; m.rooms = Array.isArray(l) ? l : [];
    const o = roomsOverlay(m); if (o) { o.rooms = m.rooms; o.idx = Math.min(o.idx, Math.max(0, m.rooms.length - 1)); o.error = undefined; }
  }, (m) => { m.features.rooms = false; m.rooms = []; });
}

export function onRoomEvent(m: Model, e: { type: string; [k: string]: any }, ctx: Ctx): void {
  if (e.type === 'rooms_changed') {
    loadRooms(m, ctx);
    const o = roomsOverlay(m);
    if (o?.room && (!e.roomId || e.roomId === o.room.view.room.id)) readRoom(m, o.room.view.room.id, ctx, false);
  } else if (e.type === 'room_message') {
    m.features.rooms = true;
    const msg = e.message as RoomMessage | undefined; const o = roomsOverlay(m);
    if (msg && o?.room && o.room.view.room.id === msg.roomId && !o.room.view.messages.some((x) => x.id === msg.id)) { o.room.view.messages.push(msg); if (o.room.scroll) o.room.scroll++; }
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
    field('members', 'Members', names, { placeholder: 'Ana, Bo', hint: `bot names, comma separated · ${m.agents.slice(0, 4).map((a) => a.name).join(', ')}${m.agents.length > 4 ? '…' : ''}` }),
    field('lead', 'Lead', room?.leadAgentId ? agentById(m, room.leadAgentId)?.name ?? '' : '', { hint: 'answers when nobody is @mentioned · optional, default first member' }),
  ], (v) => {
    const top = m.overlays[m.overlays.length - 1];
    const err = (t: string) => { if (top?.kind === 'form') top.error = t; };
    const name = v.name.trim(); if (!name) return err('A name is needed.');
    const mem = resolveMembers(m, v.members);
    if (mem.unknown.length) return err(`No single bot matches: ${mem.unknown.join(', ')}`);
    if (!mem.ids.length) return err('Add at least one bot.');
    const lead = v.lead.trim() ? resolveMembers(m, v.lead) : null;
    if (lead && (lead.unknown.length || lead.ids.length !== 1 || !mem.ids.includes(lead.ids[0]))) return err('The lead must be one of the members.');
    m.overlays.pop();
    const body = { name, memberIds: mem.ids, ...(lead ? { leadAgentId: lead.ids[0] } : {}) };
    run(ctx, room ? ctx.api.updateRoom(room.id, body) : ctx.api.createRoom(body), (m, r) => { toast(m, room ? 'Saved.' : `Created ${r.name}`, 'ok'); loadRooms(m, ctx); if (!room) readRoom(m, r.id, ctx); }, (m, e) => toast(m, `Couldn't save the group: ${errText(e)}`, 'error'));
  }, room ? 'save' : 'create');
}

/** Tab completes the `@name` before the cursor from the room's members. */
export function completeMention(m: Model, o: RoomsOverlay): boolean {
  if (!o.room) return false;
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
    if (k.id === 'escape') { o.room = null; loadRooms(m, ctx); return; }
    if (k.id === 'enter') return sendRoom(m, o, ctx);
    if (k.id === 'ctrl+x') { run(ctx, ctx.api.stopRoom(r.view.room.id), (m) => toast(m, 'Stopped.', 'info')); return; }
    if (k.id === 'ctrl+d') { confirm(m, 'Clear this group chat?', 'Every message in it is deleted.', () => run(ctx, ctx.api.clearRoom(r.view.room.id), (m) => { const o = roomsOverlay(m); if (o?.room) o.room.view.messages = []; }), true); return; }
    if (k.id === 'tab') { completeMention(m, o); return; }
    if (k.id === 'pageup') { r.scroll += 8; return; }
    if (k.id === 'pagedown') { r.scroll = Math.max(0, r.scroll - 8); return; }
    if (k.id === 'up') { r.scroll += 1; return; }
    if (k.id === 'down') { r.scroll = Math.max(0, r.scroll - 1); return; }
    const e = editKey(r.input, k.id, k.text, false);
    if (e) r.input = e;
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
  if (k.id === 'd' || k.id === 'x') confirm(m, `Delete ${sel.name}?`, 'The group and its messages are deleted. The bots stay.', () => run(ctx, ctx.api.deleteRoom(sel.id), (m) => { toast(m, 'Deleted.', 'ok'); loadRooms(m, ctx); }, (m, e) => toast(m, `Couldn't delete: ${errText(e)}`, 'error')), true);
}
