/**
 * Multiple Chats (#11) & Smart Parallel Requests (Phase 1) state, overlays, and SSE handlers.
 * Feature-detected from /api/health (`multiple-chats`, `parallel-tasks`) so older servers degrade cleanly.
 */
import type { AppEvent, ChatSummary, ChatTask, ChatTaskStatus, Message, RouteSummary, SteerMode } from '../api/types.js';
import type { Key } from '../term/input.js';
import { chatIdFromThread, DEFAULT_CHAT, focusedBotId, MAIN_CHAT_ID, pendingComposer, selectedChatId, threadForChat, type Model, type Overlay } from './model.js';
import { forgetDraft, switchDraft } from './drafts.js';
import { forgetRunProgress } from './progress.js';
import { claim, invalidate } from './ownership.js';
import { loadPolicy } from './approvals.js';
import { agentById, confirm, errText, field, form, loadRun, loadThread, markRead, resumeComposer, run, toast, type Ctx } from './update.js';

export const MULTIPLE_CHATS_FLAG = 'multiple-chats';
export const PARALLEL_TASKS_FLAG = 'parallel-tasks';

export function advertisesFeature(x: unknown, flag: string): boolean {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  if (Array.isArray(o.features) && o.features.includes(flag)) return true;
  const caps = o.capabilities && typeof o.capabilities === 'object' ? (o.capabilities as Record<string, unknown>) : o;
  if (caps[flag] === true) return true;
  if (Array.isArray(caps.features) && caps.features.includes(flag)) return true;
  return false;
}

export function isActiveTaskStatus(status: ChatTaskStatus | string): boolean {
  return status === 'queued' || status === 'running';
}

export function isHiddenMessage(msg: Message): boolean {
  return Boolean(msg.meta?.hidden || msg.meta?.internalWake || msg.meta?.kind === 'task_wake');
}

export function workspaceShortLabel(workspaceDir: string): string {
  if (!workspaceDir) return '';
  const parts = workspaceDir.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join('/') : workspaceDir;
}

/** Detect `multiple-chats` and `parallel-tasks` from health and hydrate initial data. */
export function detectChatsAndTasks(m: Model, ctx: Ctx) {
  const h = m.conn.health;
  const hasChats = advertisesFeature(h, MULTIPLE_CHATS_FLAG);
  const hasTasks = advertisesFeature(h, PARALLEL_TASKS_FLAG);
  m.features.multipleChats = hasChats;
  m.features.parallelTasks = hasTasks;
  if (hasChats) loadAllChats(m, ctx);
  if (hasTasks && m.openId) loadThreadTasks(m, m.openId, selectedChatId(m, m.openId), ctx);
}

/** Load every bot's non-archived chats in one request. */
export function loadAllChats(m: Model, ctx: Ctx) {
  if (!m.features.multipleChats) return;
  const current = claim(m, 'all-chats');
  const known = new Set([...m.agents.map((a) => a.id), ...Object.keys(m.local.selectedChat)]);
  const target = pendingComposer(m);
  if (target) {
    known.add(target.agentId);
    delete m.chats[target.agentId];
  }
  const claims = new Map([...known].map((id) => [id, claim(m.chats, id)]));
  const before = { ...m.chats };
  run(ctx, ctx.api.allChats('no'), (m, map) => {
    if (!current() || !map || typeof map !== 'object') return;
    for (const [id, rows] of Object.entries(map)) {
      if (!Array.isArray(rows) || m.chats[id] !== before[id] || claims.get(id)?.() === false) continue;
      m.chats[id] = rows;
      reconcileSelectedChats(m, ctx, id);
    }
  }, () => {});
}

export function loadAgentChats(
  m: Model,
  agentId: string,
  ctx: Ctx,
  opts?: { onDone?: (m: Model) => void; onError?: (m: Model, e: unknown) => void },
) {
  if (!m.features.multipleChats) {
    opts?.onDone?.(m);
    return;
  }
  const owner = m.chats;
  if (pendingComposer(m)?.agentId === agentId) delete owner[agentId];
  const current = claim(owner, agentId);
  run(ctx, ctx.api.agentChats(agentId, 'no'), (m, list) => {
    if (!current() || owner !== m.chats || !Array.isArray(list)) {
      opts?.onDone?.(m);
      return;
    }
    m.chats[agentId] = list;
    reconcileSelectedChats(m, ctx, agentId);
    refreshChatsOverlayIfOpen(m, agentId, ctx);
    opts?.onDone?.(m);
  }, (m, e) => {
    opts?.onError?.(m, e);
  });
}

export function pruneRoutesForThread(m: Model, threadId: string) {
  invalidate(m.chatTasks, threadId);
  invalidate(m.contextUsage, threadId);
  const msgs = m.threads[threadId]?.messages;
  if (!msgs) return;
  for (const msg of msgs) delete m.routes[msg.id];
}

export interface ChatTab {
  id: string;
  title: string;
  main: boolean;
  active: boolean;
  running: boolean;
  closeable: boolean;
}

function removeOpenChatTab(m: Model, agentId: string, chatId: string): boolean {
  const cur = m.local.openChatTabs[agentId];
  if (!cur || !cur.includes(chatId)) return false;
  const next = cur.filter((id) => id !== chatId);
  if (next.length) m.local.openChatTabs[agentId] = next;
  else delete m.local.openChatTabs[agentId];
  return true;
}

export function openChatTab(m: Model, agentId: string, chatId: string) {
  if (!chatId || chatId === MAIN_CHAT_ID) return;
  const cur = m.local.openChatTabs[agentId] ?? [];
  if (!cur.includes(chatId)) m.local.openChatTabs[agentId] = [...cur, chatId];
}

/**
 * Visible chat tabs for an agent: Main is always synthesized first (never closeable),
 * followed by open non-archived side chats in open order.
 */
export function openChatTabsForAgent(m: Model, agentId: string): ChatTab[] {
  const activeId = selectedChatId(m, agentId);
  const loaded = m.chats[agentId];
  const byId = Array.isArray(loaded) ? new Map(loaded.map((c) => [c.id, c])) : null;
  const mainSummary = byId?.get(MAIN_CHAT_ID);
  const mainThread = threadForChat(agentId, MAIN_CHAT_ID);
  const out: ChatTab[] = [{
    id: MAIN_CHAT_ID,
    title: 'Main',
    main: true,
    active: activeId === MAIN_CHAT_ID,
    running: mainSummary ? isChatRunning(m, mainSummary) : m.running.has(mainThread) || activeTasksForThread(m, mainThread).length > 0,
    closeable: false,
  }];
  const seen = new Set<string>([MAIN_CHAT_ID]);
  const ids: string[] = [];
  for (const cid of m.local.openChatTabs[agentId] ?? []) {
    if (typeof cid === 'string' && cid && !seen.has(cid)) {
      seen.add(cid);
      ids.push(cid);
    }
  }
  if (activeId !== MAIN_CHAT_ID && !seen.has(activeId)) {
    seen.add(activeId);
    ids.push(activeId);
  }
  for (const cid of ids) {
    if (byId) {
      const c = byId.get(cid);
      if (!c || c.main || c.archived) continue;
      out.push({
        id: c.id,
        title: c.title || 'Side chat',
        main: false,
        active: activeId === c.id,
        running: isChatRunning(m, c),
        closeable: true,
      });
    } else {
      const th = threadForChat(agentId, cid);
      out.push({
        id: cid,
        title: cid,
        main: false,
        active: activeId === cid,
        running: m.running.has(th) || activeTasksForThread(m, th).length > 0,
        closeable: true,
      });
    }
  }
  return out;
}

/** If a selected non-main chat disappeared or was archived, fall back cleanly to Main chat. */
function reconcileSelectedChats(m: Model, ctx: Ctx, agentId: string) {
  if (pendingComposer(m)?.agentId === agentId) resumeComposer(m, ctx);
  const list = m.chats[agentId] ?? [];
  let pruned = false;
  const openTabs = m.local.openChatTabs[agentId];
  if (Array.isArray(openTabs) && openTabs.length) {
    const valid = openTabs.filter((id) => list.some((c) => c.id === id && !c.main && !c.archived));
    if (valid.length !== openTabs.length) {
      if (valid.length) m.local.openChatTabs[agentId] = valid;
      else delete m.local.openChatTabs[agentId];
      pruned = true;
    }
  }
  const cid = m.local.selectedChat[agentId];
  if (!cid || cid === MAIN_CHAT_ID || list.some((c) => c.id === cid && !c.archived)) {
    if (pruned) ctx.persist();
    return;
  }
  const oldTh = threadForChat(agentId, cid);
  const mainTh = threadForChat(agentId, MAIN_CHAT_ID);
  forgetThread(m, oldTh);
  delete m.local.selectedChat[agentId];
  if (m.openId === agentId) {
    if (m.focus === 'input') m.focus = 'bots';
    switchDraft(m, mainTh, null);
    if (!m.threads[mainTh]?.loaded) loadThread(m, agentId, ctx, MAIN_CHAT_ID);
    if (m.features.parallelTasks) loadThreadTasks(m, agentId, MAIN_CHAT_ID, ctx);
    loadRun(m, agentId, ctx);
    loadPolicy(m, ctx, agentId);
  }
  ctx.persist();
}

export function forgetThread(m: Model, th: string) {
  pruneRoutesForThread(m, th);
  forgetDraft(m, th);
  delete m.threads[th];
  delete m.chat[th];
  delete m.chatTasks[th];
  delete m.contextUsage[th];
  delete m.compaction[th];
  forgetRunProgress(m, th);
  m.running.delete(th);
  m.overlays = m.overlays.filter((o) => o.kind !== 'chat-tasks' || o.threadId !== th);
}

export function chatsForAgent(m: Model, agentId: string): ChatSummary[] {
  const list = m.chats[agentId];
  if (list && list.length) return list;
  return [{
    id: MAIN_CHAT_ID,
    agentId,
    threadId: threadForChat(agentId, MAIN_CHAT_ID),
    title: 'Main chat',
    main: true,
    archived: false,
    createdAt: 0,
    updatedAt: 0,
    lastMessageAt: null,
    preview: '',
    messageCount: 0,
    running: m.running.has(threadForChat(agentId, MAIN_CHAT_ID)),
  }];
}

/** Non-main, non-archived chats for an agent. */
export function sideChatsForAgent(m: Model, agentId: string | null | undefined): ChatSummary[] {
  if (!agentId) return [];
  const list = m.chats[agentId];
  if (!Array.isArray(list)) return [];
  return list.filter((c) => c.main === false && !c.archived);
}

/** Whether a chat is currently running (from summary flag, live SSE run state, or active parallel tasks). */
export function isChatRunning(m: Model, c: ChatSummary): boolean {
  return Boolean(c.running || m.running.has(c.threadId) || activeTasksForThread(m, c.threadId).length > 0);
}

export function activeChat(m: Model, agentId: string): ChatSummary | undefined {
  const cid = selectedChatId(m, agentId);
  return chatsForAgent(m, agentId).find((c) => c.id === cid) ?? chatsForAgent(m, agentId)[0];
}

export function activeChatTitle(m: Model, agentId: string): string {
  return activeChat(m, agentId)?.title || 'Main chat';
}

export function tasksForThread(m: Model, threadId: string | null | undefined): ChatTask[] {
  if (!threadId) return [];
  return m.chatTasks[threadId] ?? [];
}

export function activeTasksForThread(m: Model, threadId: string | null | undefined): ChatTask[] {
  return tasksForThread(m, threadId).filter((t) => isActiveTaskStatus(t.status));
}

export function anyActiveChatTasks(m: Model): boolean {
  for (const list of Object.values(m.chatTasks)) {
    if (list.some((t) => isActiveTaskStatus(t.status))) return true;
  }
  return false;
}

export function agentActiveTaskCount(m: Model, agentId: string): number {
  let n = 0;
  for (const list of Object.values(m.chatTasks)) {
    for (const t of list) if (t.agentId === agentId && isActiveTaskStatus(t.status)) n++;
  }
  return n;
}

export function compareActiveTasks(a: ChatTask, b: ChatTask): number {
  return (a.awaitingHuman !== 'none' ? 0 : 1) - (b.awaitingHuman !== 'none' ? 0 : 1) || a.taskNumber - b.taskNumber;
}

export function sortedTasksForThread(m: Model, threadId: string | null | undefined): ChatTask[] {
  const list = tasksForThread(m, threadId);
  const active = list.filter((t) => isActiveTaskStatus(t.status)).sort(compareActiveTasks);
  const inactive = list.filter((t) => !isActiveTaskStatus(t.status)).sort((a, b) => a.taskNumber - b.taskNumber);
  return [...active, ...inactive];
}

export function agentRunningChatsCount(m: Model, agentId: string): number {
  const runningThreads = new Set<string>();
  const mainTh = threadForChat(agentId, MAIN_CHAT_ID);
  if (m.running.has(mainTh)) runningThreads.add(mainTh);
  for (const c of m.chats[agentId] ?? []) {
    if (m.running.has(c.threadId)) runningThreads.add(c.threadId);
  }
  for (const list of Object.values(m.chatTasks)) {
    for (const t of list) if (t.agentId === agentId && isActiveTaskStatus(t.status)) runningThreads.add(t.parentThreadId);
  }
  return runningThreads.size;
}

export function agentHasRunningWork(m: Model, agentId: string): boolean {
  return agentRunningChatsCount(m, agentId) > 0;
}

/** Resolve which agent owns a threadId (`agent:<id>` or `chat:<chatId>`). */
export function resolveAgentIdForThread(m: Model, threadId: string): string | null {
  if (threadId.startsWith('agent:')) return threadId.slice(6);
  if (threadId.startsWith('chat:')) {
    for (const [agentId, list] of Object.entries(m.chats)) {
      if (list.some((c) => c.threadId === threadId)) return agentId;
    }
  }
  return null;
}

export function upsertChatTask(m: Model, task: ChatTask) {
  const th = task.parentThreadId;
  const cur = m.chatTasks[th] ?? [];
  const idx = cur.findIndex((t) => t.id === task.id);
  const next = idx >= 0 ? cur.map((t, i) => (i === idx ? task : t)) : [...cur, task];
  next.sort((a, b) => a.taskNumber - b.taskNumber);
  m.chatTasks[th] = next;
}

/** Hydrate `hello.activeTasks` cleanly on connect/reconnect, dropping stale active tasks. */
export function hydrateActiveTasks(m: Model, active: ChatTask[] | undefined) {
  if (!Array.isArray(active)) return;
  invalidate(m.chatTasks);
  const liveIds = new Set(active.map((t) => t.id));
  // Drop tasks previously thought active that are no longer active on the server.
  for (const [th, list] of Object.entries(m.chatTasks)) {
    m.chatTasks[th] = list.filter((t) => !isActiveTaskStatus(t.status) || liveIds.has(t.id));
    if (!m.chatTasks[th].length) delete m.chatTasks[th];
  }
  for (const task of active) {
    if (task && typeof task.id === 'string' && typeof task.parentThreadId === 'string') upsertChatTask(m, task);
  }
}

export function loadThreadTasks(m: Model, agentId: string, chatId: string, ctx: Ctx) {
  if (!m.features.parallelTasks) return;
  const cid = chatId || MAIN_CHAT_ID;
  const th = threadForChat(agentId, cid);
  const merge = taskSnapshot(m, th);
  run(ctx, ctx.api.chatTasks(agentId, cid), (_, list) => { merge(list); }, () => {});
}

/** Keep rows replaced by events since this read began, including terminal states. */
export function taskSnapshot(m: Model, th: string) {
  const owner = m.chatTasks;
  const current = claim(owner, th);
  const before = new Set(owner[th]);
  return (list: ChatTask[]) => {
    if (!current() || owner !== m.chatTasks || !Array.isArray(list)) return;
    const rows = new Map(list.filter((t) => t.parentThreadId === th).map((t) => [t.id, t]));
    for (const t of owner[th] ?? []) {
      if (!before.has(t) || (rows.has(t.id) && t.updatedAt > rows.get(t.id)!.updatedAt)) rows.set(t.id, t);
    }
    return owner[th] = [...rows.values()].sort((a, b) => a.taskNumber - b.taskNumber);
  };
}

export function onChatTaskEvent(m: Model, e: AppEvent, ctx: Ctx): boolean {
  switch (e.type) {
    case 'chats_changed':
      m.features.multipleChats = true;
      loadAgentChats(m, e.agentId, ctx);
      return true;
    case 'chat_task.created':
    case 'chat_task.updated':
    case 'chat_task.steered':
    case 'chat_task.completed':
    case 'chat_task.failed':
    case 'chat_task.cancelled':
    case 'chat_task.interrupted': {
      const task = e.task;
      if (!task || typeof task.id !== 'string') return true;
      m.features.parallelTasks = true;
      upsertChatTask(m, task);
      // Refresh live detail view if the Chat Tasks overlay is inspecting this task.
      for (const o of m.overlays) {
        if (o.kind === 'chat-tasks' && o.detail?.task.id === task.id) {
          o.detail = { ...o.detail, task };
          if (e.type === 'chat_task.steered' && e.steer) {
            const exists = o.detail.steers.some((s) => s.id === e.steer!.id);
            if (!exists) o.detail = { ...o.detail, steers: [...o.detail.steers, e.steer!] };
          }
          if (e.type === 'chat_task.completed' || e.type === 'chat_task.failed' || e.type === 'chat_task.cancelled' || e.type === 'chat_task.interrupted') {
            loadTaskDetail(m, o, task.id, ctx);
          }
        }
      }
      return true;
    }
    case 'chat_route': {
      if (e.messageId && e.route) {
        m.features.parallelTasks = true;
        m.routes[e.messageId] = e.route;
        const th = m.threads[e.threadId];
        const msg = th?.messages.find((x) => x.id === e.messageId);
        if (msg) msg.meta = { ...(msg.meta ?? {}), route: e.route };
      }
      return true;
    }
    default:
      return false;
  }
}

/** Update live task detail transcript when messages/deltas stream on a `ptask:*` thread. */
export function onTaskThreadStreamEvent(m: Model, e: AppEvent) {
  const o = m.overlays.find((x): x is Extract<Overlay, { kind: 'chat-tasks' }> => x.kind === 'chat-tasks' && !!x.detail);
  if (!o?.detail) return;
  const ptaskThread = o.detail.task.threadId;
  if (e.type === 'message' || e.type === 'message_updated') {
    if (e.message.threadId !== ptaskThread) return;
    const list = o.detail.messages;
    const idx = list.findIndex((x) => x.id === e.message.id);
    if (idx >= 0) list[idx] = e.message;
    else list.push(e.message);
  } else if (e.type === 'delta') {
    if (e.threadId !== ptaskThread) return;
    const msg = o.detail.messages.find((x) => x.id === e.messageId);
    if (msg) msg.content += e.text;
  }
}

// ---- Chat switching & cycling ------------------------------------------------------------------------

export function switchChat(m: Model, agentId: string, chatId: string, ctx: Ctx, focusInput = true) {
  m.initialChat = undefined;
  const nextCid = m.features.multipleChats && chatId ? chatId : MAIN_CHAT_ID;
  const nextThread = threadForChat(agentId, nextCid);
  switchDraft(m, nextThread);
  if (nextCid === MAIN_CHAT_ID) delete m.local.selectedChat[agentId];
  else {
    m.local.selectedChat[agentId] = nextCid;
    openChatTab(m, agentId, nextCid);
  }
  m.chatTabShift = undefined;
  m.openId = agentId;
  m.botCursor = agentId;
  m.view = 'chat';
  m.local.lastOpen = agentId;
  markRead(m, agentId);
  if (!m.threads[nextThread]?.loaded) loadThread(m, agentId, ctx, nextCid);
  if (m.features.parallelTasks) loadThreadTasks(m, agentId, nextCid, ctx);
  loadRun(m, agentId, ctx);
  loadPolicy(m, ctx, agentId);
  const cs = (m.chat[nextThread] ??= DEFAULT_CHAT());
  cs.scroll = 0;
  cs.sel = null;
  cs.mouseSel = null;
  m.mouseDrag = null;
  if (focusInput) m.focus = 'input';
  ctx.persist();
}

export function closeChatTab(m: Model, agentId: string, chatId: string, ctx: Ctx) {
  if (!chatId || chatId === MAIN_CHAT_ID) {
    toast(m, 'Main tab cannot be closed.', 'info');
    return;
  }
  const tabsBefore = openChatTabsForAgent(m, agentId);
  const idxBefore = tabsBefore.findIndex((t) => t.id === chatId);
  removeOpenChatTab(m, agentId, chatId);
  if (selectedChatId(m, agentId) === chatId) {
    const prevTab = idxBefore > 0 ? tabsBefore[idxBefore - 1] : undefined;
    const nextId = prevTab && prevTab.id !== chatId ? prevTab.id : MAIN_CHAT_ID;
    switchChat(m, agentId, nextId, ctx, m.focus === 'input');
    return;
  }
  const remainingSide = Math.max(0, openChatTabsForAgent(m, agentId).length - 1);
  if (m.chatTabShift != null) {
    m.chatTabShift = remainingSide > 0 ? Math.min(m.chatTabShift, remainingSide - 1) : undefined;
  }
  ctx.persist();
}

export function closeActiveChatTab(m: Model, ctx: Ctx, agentId = focusedBotId(m)) {
  if (!m.features.multipleChats) {
    toast(m, 'Multiple chats need a newer Maestro.', 'info');
    return;
  }
  if (!agentId) { toast(m, 'Open a bot first.', 'info'); return; }
  closeChatTab(m, agentId, selectedChatId(m, agentId), ctx);
}

export function cycleChat(m: Model, dir: 1 | -1, ctx: Ctx) {
  if (!m.features.multipleChats) {
    toast(m, 'Multiple chats need a newer Maestro.', 'info');
    return;
  }
  const agentId = focusedBotId(m);
  if (!agentId) { toast(m, 'Open a bot first.', 'info'); return; }
  const openTabs = openChatTabsForAgent(m, agentId);
  const curId = selectedChatId(m, agentId);
  if (openTabs.length > 1) {
    const idx = Math.max(0, openTabs.findIndex((t) => t.id === curId));
    const next = openTabs[(idx + dir + openTabs.length) % openTabs.length];
    switchChat(m, agentId, next.id, ctx, m.focus === 'input');
    toast(m, `Chat: ${next.main ? 'Main chat' : next.title}`, 'info');
    return;
  }
  const list = chatsForAgent(m, agentId).filter((c) => !c.archived);
  if (list.length <= 1) {
    toast(m, 'Only Main chat so far — press c then n for a new chat.', 'info');
    return;
  }
  const idx = Math.max(0, list.findIndex((c) => c.id === curId));
  const next = list[(idx + dir + list.length) % list.length];
  switchChat(m, agentId, next.id, ctx, m.focus === 'input');
  toast(m, `Chat: ${next.title}`, 'info');
}

/** Create a new chat for this bot and switch to it. Main keeps running: chats are separate sessions. */
export function createSideChat(m: Model, ctx: Ctx, title?: string, agentId = m.openId) {
  if (!m.features.multipleChats) {
    toast(m, 'Multiple chats need a newer Maestro.', 'info');
    return;
  }
  if (!agentId) { toast(m, 'Open a bot first.', 'info'); return; }
  if (m.mutations.has(`create-chat:${agentId}`)) return;
  m.mutations.add(`create-chat:${agentId}`);
  const want = title?.trim() || undefined;
  run(ctx, ctx.api.createChat(agentId, want), (m, created) => {
    m.mutations.delete(`create-chat:${agentId}`);
    if (!created?.id) { toast(m, 'The server did not create a chat.', 'error'); return; }
    const cur = chatsForAgent(m, agentId).filter((c) => c.id !== created.id);
    m.chats[agentId] = [...cur, created];
    if (m.openId === agentId) switchChat(m, agentId, created.id, ctx, true);
    toast(m, `Created chat "${created.title}".`, 'ok');
  }, (m, e) => {
    m.mutations.delete(`create-chat:${agentId}`);
    toast(m, errText(e), 'error');
  });
}

export function goMainChat(m: Model, ctx: Ctx, agentId = m.openId) {
  if (!m.features.multipleChats) {
    toast(m, 'Multiple chats need a newer Maestro.', 'info');
    return;
  }
  if (!agentId) { toast(m, 'Open a bot first.', 'info'); return; }
  if (selectedChatId(m, agentId) === MAIN_CHAT_ID) {
    toast(m, 'Already in Main chat.', 'info');
    return;
  }
  switchChat(m, agentId, MAIN_CHAT_ID, ctx, true);
}

// ---- Chats overlay (`c` / `/chat`) -------------------------------------------------------------------

function refreshChatsOverlayIfOpen(m: Model, agentId: string, ctx: Ctx) {
  for (const o of m.overlays) {
    if (o.kind === 'chats' && o.agentId === agentId) reloadChatsOverlay(m, o, ctx);
  }
}

function reloadChatsOverlay(m: Model, o: Extract<Overlay, { kind: 'chats' }>, ctx: Ctx) {
  const reqId = (o.reqId ?? 0) + 1;
  o.reqId = reqId;
  const wantArchived = o.showArchived;
  o.loading = true;
  o.error = undefined;
  const archived = wantArchived ? 'yes' : 'no';
  run(ctx, ctx.api.agentChats(o.agentId, archived), (m, list) => {
    if (o.reqId !== reqId || !m.overlays.includes(o)) return;
    o.loading = false;
    const rows = Array.isArray(list) ? list : [];
    o.items = rows;
    if (!wantArchived) m.chats[o.agentId] = rows;
    const curId = selectedChatId(m, o.agentId);
    const keepIdx = o.idx < rows.length ? o.idx : rows.findIndex((c) => c.id === curId);
    o.idx = Math.max(0, Math.min(keepIdx >= 0 ? keepIdx : 0, Math.max(0, rows.length - 1)));
  }, (_m, e) => {
    if (o.reqId !== reqId || !m.overlays.includes(o)) return;
    o.loading = false;
    o.error = errText(e);
  });
}

export function openChatsOverlay(m: Model, ctx: Ctx, agentId = focusedBotId(m)) {
  if (!m.features.multipleChats) {
    toast(m, 'Multiple chats need a newer Maestro.', 'info');
    return;
  }
  if (!agentId) { toast(m, 'Open a bot first.', 'info'); return; }
  const cached = m.chats[agentId] ?? null;
  const curId = selectedChatId(m, agentId);
  const initialIdx = cached ? Math.max(0, cached.findIndex((c) => c.id === curId)) : 0;
  const o: Extract<Overlay, { kind: 'chats' }> = {
    kind: 'chats',
    agentId,
    idx: initialIdx,
    showArchived: false,
    items: cached,
    loading: true,
  };
  m.overlays.push(o);
  reloadChatsOverlay(m, o, ctx);
}

export function chatsOverlayKey(m: Model, o: Extract<Overlay, { kind: 'chats' }>, k: Key, ctx: Ctx, close: () => void) {
  const list = o.items ?? chatsForAgent(m, o.agentId);
  const sel = list[Math.min(o.idx, Math.max(0, list.length - 1))];
  if (k.id === 'q') { close(); return; }
  if (k.id === 'up' || k.id === 'k') { o.idx = Math.max(0, o.idx - 1); return; }
  if (k.id === 'down' || k.id === 'j') { o.idx = Math.min(Math.max(0, list.length - 1), o.idx + 1); return; }
  if (k.id === 'home' || k.id === 'g') { o.idx = 0; return; }
  if (k.id === 'end' || k.id === 'G') { o.idx = Math.max(0, list.length - 1); return; }
  if (k.id === 'A') {
    o.showArchived = !o.showArchived;
    reloadChatsOverlay(m, o, ctx);
    return;
  }
  if (k.id === 'R' || k.id === 'ctrl+l') {
    reloadChatsOverlay(m, o, ctx);
    return;
  }
  if (k.id === 'enter' && sel) {
    if (sel.archived) {
      toast(m, 'Unarchive this chat first (press a).', 'info');
      return;
    }
    close();
    switchChat(m, o.agentId, sel.id, ctx, true);
    return;
  }
  if (k.id === 'n') {
    const botName = agentById(m, o.agentId)?.name ?? 'bot';
    form(m, `New chat with ${botName}`, [field('title', 'Title', '', { hint: 'optional — untitled chats name themselves on first message', placeholder: 'e.g. Trip planning' })], (vals) => {
      m.overlays.pop();
      run(ctx, ctx.api.createChat(o.agentId, vals.title.trim() || undefined), (m, created) => {
        if (m.overlays.at(-1) !== o) return;
        const cur = chatsForAgent(m, o.agentId).filter((c) => c.id !== created.id);
        m.chats[o.agentId] = [...cur, created];
        // Close Chats overlay and jump right into the new chat
        const idx = m.overlays.indexOf(o);
        if (idx >= 0) m.overlays.splice(idx, 1);
        switchChat(m, o.agentId, created.id, ctx, true);
        toast(m, `Created chat "${created.title}".`, 'ok');
      });
    }, 'create');
    return;
  }
  if (k.id === 'r' && sel) {
    if (sel.main || sel.id === MAIN_CHAT_ID) {
      toast(m, 'Main chat cannot be renamed.', 'info');
      return;
    }
    form(m, `Rename "${sel.title}"`, [field('title', 'Title', sel.title)], (vals) => {
      const title = vals.title.trim();
      if (!title) {
        const top = m.overlays[m.overlays.length - 1];
        if (top?.kind === 'form') top.error = 'A title is needed.';
        return;
      }
      m.overlays.pop();
      run(ctx, ctx.api.updateChat(o.agentId, sel.id, { title }), (m, updated) => {
        if (o.items) o.items = o.items.map((c) => (c.id === updated.id ? { ...c, ...updated } : c));
        if (m.chats[o.agentId]) m.chats[o.agentId] = m.chats[o.agentId].map((c) => (c.id === updated.id ? { ...c, ...updated } : c));
        toast(m, `Renamed to "${updated.title}".`, 'ok');
        loadAgentChats(m, o.agentId, ctx);
      });
    }, 'rename');
    return;
  }
  if (k.id === 'a' && sel) {
    if (sel.main || sel.id === MAIN_CHAT_ID) {
      toast(m, 'Main chat cannot be archived.', 'info');
      return;
    }
    const nextArchived = !sel.archived;
    run(ctx, ctx.api.updateChat(o.agentId, sel.id, { archived: nextArchived }), (m) => {
      toast(m, nextArchived ? `Archived "${sel.title}".` : `Unarchived "${sel.title}".`, 'ok');
      if (nextArchived) {
        const removed = removeOpenChatTab(m, o.agentId, sel.id);
        if (selectedChatId(m, o.agentId) === sel.id) {
          if (m.openId === o.agentId) switchChat(m, o.agentId, MAIN_CHAT_ID, ctx, false);
          else { delete m.local.selectedChat[o.agentId]; ctx.persist(); }
        } else if (removed) {
          ctx.persist();
        }
      }
      loadAgentChats(m, o.agentId, ctx);
    });
    return;
  }
  if ((k.id === 'd' || k.id === 'x' || k.id === 'delete') && sel) {
    if (sel.main || sel.id === MAIN_CHAT_ID) {
      toast(m, 'Main chat cannot be deleted.', 'info');
      return;
    }
    confirm(m, `Delete chat "${sel.title}"?`, 'Stops any running work and permanently deletes its messages on the server.', () => {
      run(ctx, ctx.api.deleteChat(o.agentId, sel.id), (m) => {
        removeOpenChatTab(m, o.agentId, sel.id);
        if (selectedChatId(m, o.agentId) === sel.id) {
          if (m.openId === o.agentId) switchChat(m, o.agentId, MAIN_CHAT_ID, ctx, false);
          else delete m.local.selectedChat[o.agentId];
        }
        forgetThread(m, sel.threadId);
        ctx.persist();
        toast(m, `Deleted "${sel.title}".`, 'ok');
        loadAgentChats(m, o.agentId, ctx);
      });
    }, true);
    return;
  }
}

// ---- Chat Tasks overlay (`t` / `/tasks`) -------------------------------------------------------------

export function loadTaskDetail(m: Model, o: Extract<Overlay, { kind: 'chat-tasks' }>, taskId: string, ctx: Ctx) {
  const before = m.chatTasks[o.threadId]?.find((t) => t.id === taskId);
  const reqId = (o.detailReqId ?? 0) + 1;
  o.detailReqId = reqId;
  o.activeDetailTaskId = taskId;
  o.detailLoading = true;
  o.error = undefined;
  run(ctx, ctx.api.chatTaskDetail(o.agentId, o.chatId, taskId), (m, detail) => {
    if (o.detailReqId !== reqId || o.activeDetailTaskId !== taskId || !m.overlays.includes(o)) return;
    o.detailLoading = false;
    const current = m.chatTasks[o.threadId]?.find((t) => t.id === taskId);
    if (current && (current !== before || current.updatedAt > detail.task.updatedAt)) {
      o.detail = { ...detail, task: current };
    } else {
      o.detail = detail;
      upsertChatTask(m, detail.task);
    }
  }, (_m, e) => {
    if (o.detailReqId !== reqId || o.activeDetailTaskId !== taskId || !m.overlays.includes(o)) return;
    o.detailLoading = false;
    o.error = errText(e);
  });
}

export function openChatTasksOverlay(m: Model, ctx: Ctx, initialTaskId?: string, agentId = focusedBotId(m)) {
  if (!m.features.parallelTasks) {
    toast(m, 'Parallel tasks need a newer Maestro.', 'info');
    return;
  }
  if (!agentId) { toast(m, 'Open a bot first.', 'info'); return; }
  const chatId = selectedChatId(m, agentId);
  const threadId = threadForChat(agentId, chatId);
  const list = sortedTasksForThread(m, threadId);
  const initialIdx = initialTaskId ? Math.max(0, list.findIndex((t) => t.id === initialTaskId)) : Math.max(0, list.findIndex((t) => isActiveTaskStatus(t.status)));
  const o: Extract<Overlay, { kind: 'chat-tasks' }> = {
    kind: 'chat-tasks',
    agentId,
    threadId,
    chatId,
    idx: initialIdx >= 0 ? initialIdx : 0,
    detail: null,
    detailLoading: false,
    detailScroll: 0,
    activeDetailTaskId: null,
  };
  m.overlays.push(o);
  loadThreadTasks(m, agentId, chatId, ctx);
  if (initialTaskId) loadTaskDetail(m, o, initialTaskId, ctx);
}

function openSteerForm(m: Model, o: Extract<Overlay, { kind: 'chat-tasks' }>, task: ChatTask, ctx: Ctx) {
  if (!isActiveTaskStatus(task.status)) {
    toast(m, `Task #${task.taskNumber} is already ${task.status}.`, 'info');
    return;
  }
  form(m, `Steer task #${task.taskNumber}: ${task.title}`, [
    field('content', 'Instruction', '', { multiline: true, placeholder: 'Add detail or redirect the task…' }),
    field('mode', 'Mode', 'steer', { hint: 'steer (add detail) · redirect (change direction)' }),
  ], (vals) => {
    const content = vals.content.trim();
    if (!content) {
      const top = m.overlays[m.overlays.length - 1];
      if (top?.kind === 'form') top.error = 'Enter a steering instruction.';
      return;
    }
    const modeRaw = vals.mode.trim().toLowerCase();
    const mode: SteerMode = modeRaw === 'redirect' ? 'redirect' : 'steer';
    m.overlays.pop();
    run(ctx, ctx.api.steerChatTask(o.agentId, o.chatId, task.id, content, mode), (m, res) => {
      if (res?.task) upsertChatTask(m, res.task);
      toast(m, `${mode === 'redirect' ? 'Redirected' : 'Steered'} #${task.taskNumber}.`, 'ok');
      if (o.detail?.task.id === task.id) loadTaskDetail(m, o, task.id, ctx);
    });
  }, 'send');
}

export function chatTasksOverlayKey(m: Model, o: Extract<Overlay, { kind: 'chat-tasks' }>, k: Key, ctx: Ctx, close: () => void) {
  const list = sortedTasksForThread(m, o.threadId);
  const sel = o.detail?.task ?? list[Math.min(o.idx, Math.max(0, list.length - 1))];
  if (k.id === 'q') { close(); return; }

  if (o.detail) {
    const page = Math.max(4, m.rows - 8);
    if (k.id === 'escape' || k.id === 'backspace') {
      o.detail = null;
      o.activeDetailTaskId = null;
      o.detailLoading = false;
      o.detailReqId = (o.detailReqId ?? 0) + 1;
      o.detailScroll = 0;
      o.error = undefined;
      return;
    }
    if (k.id === 'down' || k.id === 'j') { o.detailScroll++; return; }
    if (k.id === 'up' || k.id === 'k') { o.detailScroll = Math.max(0, o.detailScroll - 1); return; }
    if (k.id === 'pagedown' || k.id === 'space') { o.detailScroll += page; return; }
    if (k.id === 'pageup') { o.detailScroll = Math.max(0, o.detailScroll - page); return; }
    if (k.id === 'home' || k.id === 'g') { o.detailScroll = 0; return; }
    if (k.id === 'end' || k.id === 'G') { o.detailScroll = 1e6; return; }
    if (k.id === 'r' || k.id === 'ctrl+l') { loadTaskDetail(m, o, o.detail.task.id, ctx); return; }
    if (k.id === 's') { openSteerForm(m, o, o.detail.task, ctx); return; }
    if (k.id === 'x') {
      const tk = o.detail.task;
      if (!isActiveTaskStatus(tk.status)) { toast(m, `Task #${tk.taskNumber} is already ${tk.status}.`, 'info'); return; }
      confirm(m, `Cancel Task #${tk.taskNumber}?`, `Stop "${tk.title}" now?`, () => {
        run(ctx, ctx.api.cancelChatTask(o.agentId, o.chatId, tk.id), (m, res) => {
          if (res?.task) upsertChatTask(m, res.task);
          toast(m, `Cancelled #${tk.taskNumber}.`, 'info');
          if (o.detail?.task.id === tk.id) loadTaskDetail(m, o, tk.id, ctx);
        });
      }, true);
      return;
    }
    return;
  }

  if (k.id === 'escape') { close(); return; }
  if (k.id === 'up' || k.id === 'k') { o.idx = Math.max(0, o.idx - 1); return; }
  if (k.id === 'down' || k.id === 'j') { o.idx = Math.min(Math.max(0, list.length - 1), o.idx + 1); return; }
  if (k.id === 'home' || k.id === 'g') { o.idx = 0; return; }
  if (k.id === 'end' || k.id === 'G') { o.idx = Math.max(0, list.length - 1); return; }
  if (k.id === 'r' || k.id === 'ctrl+l') { loadThreadTasks(m, o.agentId, o.chatId, ctx); return; }
  if (k.id === 'enter' && sel) { o.detailScroll = 0; loadTaskDetail(m, o, sel.id, ctx); return; }
  if (k.id === 's' && sel) { openSteerForm(m, o, sel, ctx); return; }
  if (k.id === 'x' && sel) {
    const tk = sel;
    if (!isActiveTaskStatus(tk.status)) { toast(m, `Task #${tk.taskNumber} is already ${tk.status}.`, 'info'); return; }
    confirm(m, `Cancel Task #${tk.taskNumber}?`, `Stop "${tk.title}" now?`, () => {
      run(ctx, ctx.api.cancelChatTask(o.agentId, o.chatId, tk.id), (m, res) => {
        if (res?.task) upsertChatTask(m, res.task);
        toast(m, `Cancelled #${tk.taskNumber}.`, 'info');
      });
    }, true);
    return;
  }
}

/** Resolve a chat title or id entered in a routine form to a valid chatId (or null for Main chat). */
export function resolveRoutineChatInput(m: Model, agentId: string, raw: string): { ok: true; chatId: string | null } | { ok: false; error: string } {
  const s = raw.trim();
  if (!s || s.toLowerCase() === 'main' || s.toLowerCase() === 'main chat') return { ok: true, chatId: null };
  const list = chatsForAgent(m, agentId);
  const byId = list.find((c) => c.id === s);
  if (byId) return { ok: true, chatId: byId.main ? null : byId.id };
  const byTitle = list.filter((c) => c.title.toLowerCase() === s.toLowerCase());
  if (byTitle.length === 1) return { ok: true, chatId: byTitle[0].main ? null : byTitle[0].id };
  if (byTitle.length > 1) return { ok: false, error: `Multiple chats match "${s}"; enter its chat id.` };
  return { ok: false, error: `No chat named "${s}". Use "Main chat" or an existing chat title.` };
}

export function routineChatLabel(m: Model, agentId: string, chatId?: string | null): string {
  if (!chatId || chatId === MAIN_CHAT_ID) return 'Main chat';
  return chatsForAgent(m, agentId).find((c) => c.id === chatId)?.title ?? chatId;
}

/** Compact context tag for Approval & Secret cards (Security Finding #7). */
export function cardContextParts(
  x: { chatTitle?: string; taskNumber?: number; taskTitle?: string; taskId?: string | null; routineRunId?: string | null; via?: { kind: string; fromAgentName?: string } | null },
  viaText: string,
): string[] {
  const parts: string[] = [];
  if (x.chatTitle) parts.push(x.chatTitle);
  if (x.taskNumber != null) parts.push(`Task #${x.taskNumber}${x.taskTitle ? `: ${x.taskTitle}` : ''}`);
  else if (x.taskId) parts.push('background task');
  else if (x.routineRunId) parts.push('routine');
  if (viaText) parts.push(`via ${viaText}`);
  return parts;
}

export function routeChipLabel(route: RouteSummary | undefined, ascii: boolean): string | null {
  if (!route) return null;
  if (route.action === 'new_task' && route.taskNumber != null) return `${ascii ? '->' : '→'} #${route.taskNumber}`;
  if (route.action === 'steer' && route.taskNumber != null) return `${route.mode === 'redirect' ? (ascii ? '>>' : '↳ Redirect') : (ascii ? '->' : '↳ Steer')} #${route.taskNumber}`;
  if (route.action === 'cancel' && route.taskNumbers?.length) return `${ascii ? 'x' : '✕'} Stopped ${route.taskNumbers.map((n) => `#${n}`).join(', ')}`;
  return null;
}

export function chatIdForApprovalOrSecret(x: { chatId?: string; parentThreadId?: string; threadId?: string | null }): string {
  if (x.chatId) return x.chatId;
  if (x.parentThreadId) return chatIdFromThread(x.parentThreadId);
  if (x.threadId?.startsWith('chat:')) return x.threadId.slice(5);
  return MAIN_CHAT_ID;
}
