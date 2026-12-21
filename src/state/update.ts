import type { Api } from '../api/client.js';
import { CONTEXT_CHOICES, emptyRun, fetchRun, layerOf, sourceLabel, threadLlmPath, tokens, type RunInfo } from './runsettings.js';
import { ApiError } from '../api/client.js';
import { negotiateCapabilities } from '../api/capabilities.js';
import { VERSION } from '../version.js';
import type { StreamStatus } from '../api/events.js';
import { MEMORY_TYPES, type Agent, type AppEvent, type Hello, type IdentityFile, type McpServerView, type MemoryType, type Message, type SidebarInput, type SidebarState } from '../api/types.js';
import { applyComposerCompletion, buildComposerPopupItems, detectComposerTrigger, termbotSlashCommands, type ComposerPopupItem, type ComposerTrigger } from './composer.js';
import type { Config, ThemeName } from '../config.js';
import { DEFAULT_SECTION, HISTORY_MAX, type ServerLocal } from '../localstate.js';
import { key as mkKey, printable, type InputEvent, type Key } from '../term/input.js';
import type { Caps } from '../term/caps.js';
import { isMaestroHealth } from '../discover.js';
import { BOTS_PAD, botsLayout, effectiveBotScroll, layout, pinnedAgents, sectionNames, TILE_H } from '../ui/layout.js';
import { clampPanelIdx, panelItems, stepPanelIdx } from '../ui/panels.js';
import { previewOf } from '../ui/format.js';
import { themeByName, THEMES } from '../ui/theme.js';
import { visible } from '../ui/transcript.js';
import { chatGeom, keyCtx, pendingForOpen, transcriptOf, view } from '../ui/view.js';
import { filteredCommands } from './commands.js';
import { CARD_KEYS, detect, isOpen, onTakeoverEvent, openViewer, takeoverAction, takeoverForOpen, viewerKey, viewerMouse, viewerPaste, type TakeoverAction } from './takeover.js';
import { detectMessaging, onBotMsgEvent, refreshPeer, openChains, cancelMessage, answerQuestion, chainsKey, isLive } from './botmsg.js';
import { adminKey, onAdminEvent } from './admin.js';
import { openPolicy, pickLevel, openSecretsList, openMcp } from './manage.js';
import { openTriggers } from './triggers.js';
import { exportBot, importBot } from './portable.js';
import { editUpkeepHelperModel, exportMemoryMd, importMemoryMd, isMemoryBudget, openMemoryUpkeep, pickMemoryEmbeddings, toggleMemoryRecall } from './memory-ops.js';
import { editSharedUser, openIdentityHistory, pickIdentityApproval, saveWithConflict } from './identity-extras.js';
import { openBackups } from './backups.js';
import { assignComputerToOpenBot, openComputers } from './computers.js';
import { openChannels } from './channels.js';
import { canClearProviderKey, providerKeyPatch, redactSecret, SETTINGS_SCREENS } from './apikeys.js';
import { canEditWorkspaceFile, extOf, isSafeTextContent, splitDirAndName, validateFileName, validateWorkspacePath } from './files.js';
import { loadRooms, onRoomEvent, openRooms, roomsKey } from './rooms.js';
import { openSharedTables } from './tables.js';
import { loadPause, onUsageEvent, openUsage, openPrices, usageKey, togglePauseBot, togglePauseAll } from './usage.js';
import { checkOnboarding } from './onboarding.js';
import { loadSecrets, onSecretEvent, pendingSecretForOpen, answerSecret, declineSecret, answerFirstSecret } from './secrets.js';
import { detectApprovals, onApprovalEvent, decideApproval, decideLike, decideAll, loadPolicy } from './approvals.js';
import { ed, editKey, insert, vertical, type Editor } from './editor.js';
import { isBound, lookup, lookupNotTyping, type Action } from './keymap.js';
import { DEFAULT_CHAT, activeThread, MAIN_CHAT_ID, selectedChatId, thread, threadForChat, VIEWS, type ChatState, type FormField, type Model, type Overlay, type View } from './model.js';
import { activeTasksForThread, advertisesFeature, chatIdForApprovalOrSecret, chatsForAgent, chatsOverlayKey, chatTasksOverlayKey, cycleChat, detectChatsAndTasks, hydrateActiveTasks, isHiddenMessage, loadThreadTasks, MULTIPLE_CHATS_FLAG, onChatTaskEvent, onTaskThreadStreamEvent, openChatsOverlay, openChatTasksOverlay, PARALLEL_TASKS_FLAG, pruneRoutesForThread, resolveAgentIdForThread, resolveRoutineChatInput, routineChatLabel, sortedTasksForThread, switchChat } from './chats.js';

/** Side effects the update function may request. The runtime implements them; tests fake them. */
export interface Ctx {
  /** Read a text file (UTF-8). Tests fake it. */
  readText(path: string, maxBytes?: number): Promise<string>;
  /** Binary file I/O for bot export/import (`~` is expanded; writes never overwrite). */
  readBytes(path: string, maxBytes?: number): Promise<Buffer>;
  writeBytes(path: string, data: Uint8Array): Promise<string>;
  api: Api;
  /** Apply a change later (async results) and redraw. */
  dispatch(fn: (m: Model) => void): void;
  persist(): void;
  saveConfig(c: Config): void;
  copy(text: string): void;
  /** Open $EDITOR on `text`; resolves to the edited text or null when unchanged/cancelled. */
  edit(text: string, ext?: string): Promise<string | null>;
  page(text: string): Promise<void>;
  /** Bell / OSC 9 per the notify setting; `urgent` rings the bell even when notifications are off. */
  notify(title: string, body: string, urgent?: boolean): void;
  /** Open a URL in the system browser (xdg-open / open / start). Rejects when nothing could open it. */
  openUrl(url: string): Promise<void>;
  /** This machine: can it show a browser window, and are we over SSH? */
  host: { display: boolean; ssh: boolean };
  /** The live browser websocket (src/browser/session.ts); one viewer at a time. */
  browser: { open(o: { agentId: string; takeoverId: string | null; mode: 'watch' | 'control'; url: string }): void; send(msg: import('../browser/protocol.js').ClientMsg): void; close(): void };
  quit(code?: number): void;
  /** Point the app at a (new) server URL and reconnect. */
  connect(url: string): void;
  reconnectNow(): void;
  readImage(path: string): Promise<{ name: string; dataUrl: string; size: number }>;
  log: { info(m: string, f?: Record<string, unknown>): void; warn(m: string, f?: Record<string, unknown>): void; error(m: string, f?: Record<string, unknown>): void };
}

export interface InitOpts { cfg: Config; caps: Caps; cols: number; rows: number; local: ServerLocal; url: string; firstRun: boolean; now?: number }

export function createModel(o: InitOpts): Model {
  const theme = o.caps.color === 0 ? THEMES.mono : themeByName(o.cfg.theme);
  return {
    cfg: o.cfg, caps: o.caps, theme, cols: o.cols, rows: o.rows, now: o.now ?? Date.now(), frame: 0,
    conn: { state: o.url ? 'connecting' : 'discovering', attempt: 0, everOnline: false, url: o.url },
    agents: [], running: new Set(), approvals: [], dismissedApprovals: new Set(), previews: {}, unread: {}, counted: new Set(),
    local: o.local, focus: 'bots', botCursor: null, botScroll: 0, filter: { active: false, text: ed() },
    openId: null, view: 'chat', threads: {}, chat: {}, input: ed(), drafts: {}, histIdx: null, histDraft: '', attachments: [],
    panels: { idx: 0, loading: false, filesPath: '.', scroll: 0, memType: 'all', memScope: 'all', memBudget: null, memSettings: null }, attachPane: false, overlays: [], toast: null, quitArmedAt: 0, termFocused: true,
    takeovers: [], dismissedTakeovers: new Set(), browserSessions: {}, browser: null, termInfo: { cell: null, pixelMouse: false, da1: null },
    features: { agentMessaging: false, identity: false, takeover: false, messagingV2: false, approvalPolicy: false, secrets: false, rooms: false, usage: false, multipleChats: false, parallelTasks: false, scheduledBackups: false, sidebarSync: false, hybridMemory: false, unifiedOrchestration: false, sharedTables: false }, sidebarRevision: 0, composerSkills: {}, composerMcp: {}, composerPopup: { idx: 0, dismissed: null }, chats: {}, chatTasks: {}, routes: {}, lastBootId: null, templates: [], runSettings: {}, contextUsage: {}, agentMessages: [], peers: {}, policy: {}, secrets: [], dismissedSecrets: new Set(), rooms: [], roomUnread: {}, roomSeeded: new Set(), pause: { all: false, bots: [] }, onboardingAsked: false, digest: null, agentUnread: {}, update: null, firstRun: o.firstRun,
  } as Model;
}

// ---- helpers --------------------------------------------------------------------------------------
export function toast(m: Model, text: string, kind: 'info' | 'ok' | 'error' = 'info') { m.toast = { text, kind, at: m.now }; }
export const errText = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));

export function run<T>(ctx: Ctx, p: Promise<T>, ok?: (m: Model, v: T) => void, err?: (m: Model, e: unknown) => void) {
  p.then((v) => ctx.dispatch((m) => ok?.(m, v)), (e) => ctx.dispatch((m) => {
    if (err) return err(m, e);
    if (e instanceof ApiError && e.offline) toast(m, 'Offline: the server is unreachable. Changes need a connection.', 'error');
    else toast(m, errText(e), 'error');
  }));
}

const chatOf = (m: Model, id: string): ChatState => (m.chat[id] ??= DEFAULT_CHAT());
export const agentById = (m: Model, id: string | null) => (id ? m.agents.find((a) => a.id === id) : undefined);
const writable = (m: Model) => { if (m.conn.state !== 'online') { toast(m, 'Offline: reconnect to make changes.', 'error'); return false; } return true; };

function setTheme(m: Model, name: ThemeName, ctx: Ctx) {
  if (m.caps.color === 0) { toast(m, 'Colours are off (NO_COLOR).', 'info'); return; }
  m.cfg = { ...m.cfg, theme: name };
  m.theme = themeByName(name);
  ctx.saveConfig(m.cfg);
  toast(m, `Theme: ${name}`, 'ok');
}

// ---- loading ----------------------------------------------------------------------------------------
export function onHealth(m: Model, h: unknown, ctx: Ctx): boolean {
  if (!isMaestroHealth(h)) {
    m.conn = { ...m.conn, state: 'incompatible', error: `${m.conn.url} answered, but it isn't a Maestro server (no version in /api/health).` };
    return false;
  }
  const compat = negotiateCapabilities(h, VERSION);
  if (compat.kind === 'client-too-old' || compat.kind === 'server-too-old') {
    m.conn = { ...m.conn, state: 'incompatible', error: compat.reason, health: h };
    return false;
  }
  m.conn = { ...m.conn, health: h };
  m.features.multipleChats = advertisesFeature(h, MULTIPLE_CHATS_FLAG);
  m.features.parallelTasks = advertisesFeature(h, PARALLEL_TASKS_FLAG);
  m.features.scheduledBackups = advertisesFeature(h, 'scheduled-backups');
  m.features.sidebarSync = advertisesFeature(h, 'sidebar-sync');
  m.features.hybridMemory = advertisesFeature(h, 'hybrid-memory');
  m.features.unifiedOrchestration = advertisesFeature(h, 'unified-orchestration');
  m.features.sharedTables = advertisesFeature(h, 'shared-tables');
  ctx.log.info('server', { version: h.version, apiVersion: compat.apiVersion, schema: h.schemaVersion });
  return true;
}

function isValidSidebarState(x: unknown): x is SidebarState {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const s = x as Partial<SidebarState>;
  return Array.isArray(s.pins)
    && (s.primary === null || typeof s.primary === 'string')
    && !!s.sections && typeof s.sections === 'object' && !Array.isArray(s.sections)
    && Array.isArray(s.sectionOrder)
    && typeof s.revision === 'number';
}

function hasLocalSidebarPrefs(l: ServerLocal): boolean {
  return l.pins.length > 0 || l.primary !== null || Object.keys(l.sections).length > 0 || l.sectionOrder.length > 0;
}

function snapshotSidebarLocal(l: ServerLocal): SidebarInput {
  return {
    pins: [...l.pins],
    primary: l.primary,
    sections: { ...l.sections },
    sectionOrder: [...l.sectionOrder],
  };
}

function applySidebarState(m: Model, s: SidebarState, ctx: Ctx) {
  m.local.pins = [...s.pins];
  m.local.primary = s.primary;
  m.local.sections = { ...s.sections };
  m.local.sectionOrder = [...s.sectionOrder];
  m.sidebarRevision = s.revision;
  ctx.persist();
}

export function syncSidebarOnConnect(m: Model, ctx: Ctx) {
  if (!m.features.sidebarSync || typeof ctx.api.sidebar !== 'function') return;
  run(ctx, ctx.api.sidebar(), (m, serverState) => {
    if (!isValidSidebarState(serverState)) return;
    if (serverState.revision === 0 && !m.local.sidebarMigrated && hasLocalSidebarPrefs(m.local)) {
      const payload = snapshotSidebarLocal(m.local);
      run(ctx, ctx.api.migrateSidebar(payload), (m, res) => {
        if (isValidSidebarState(res?.sidebar)) {
          m.local.sidebarMigrated = true;
          applySidebarState(m, res.sidebar, ctx);
        }
      }, () => { /* leave sidebarMigrated unset to retry on next connect */ });
      return;
    }
    m.local.sidebarMigrated = true;
    applySidebarState(m, serverState, ctx);
  }, (m, e) => {
    if (e instanceof ApiError && (e.status === 404 || e.status === 405)) {
      m.features.sidebarSync = false;
    }
  });
}

export function persistSidebarChange(m: Model, next: SidebarInput, ctx: Ctx) {
  const prev = snapshotSidebarLocal(m.local);
  const prevRev = m.sidebarRevision;
  m.local.pins = [...next.pins];
  m.local.primary = next.primary;
  m.local.sections = { ...next.sections };
  m.local.sectionOrder = [...next.sectionOrder];
  ctx.persist();
  if (!m.features.sidebarSync || typeof ctx.api.putSidebar !== 'function') return;
  run(ctx, ctx.api.putSidebar({ ...next, baseRevision: prevRev }), (m, saved) => {
    if (isValidSidebarState(saved)) applySidebarState(m, saved, ctx);
  }, (m, e) => {
    const conflictSidebar = e instanceof ApiError && e.status === 409 ? (e.body as { sidebar?: unknown } | undefined)?.sidebar : undefined;
    if (isValidSidebarState(conflictSidebar)) {
      applySidebarState(m, conflictSidebar, ctx);
      toast(m, 'Sidebar updated from another client.', 'info');
      return;
    }
    m.local.pins = prev.pins;
    m.local.primary = prev.primary;
    m.local.sections = prev.sections;
    m.local.sectionOrder = prev.sectionOrder;
    m.sidebarRevision = prevRev;
    ctx.persist();
    toast(m, `Couldn't save sidebar: ${errText(e)}`, 'error');
  });
}

function loadComposerSkills(_m: Model, id: string, ctx: Ctx) {
  if (typeof ctx.api.botSkills === 'function') {
    run(ctx, ctx.api.botSkills(id), (m, list) => {
      m.composerSkills[id] = asList(list);
    }, () => {
      if (typeof ctx.api.skills !== 'function') return;
      run(ctx, ctx.api.skills(), (m, list) => { m.composerSkills[id] = asList(list); }, () => {});
    });
    return;
  }
  if (typeof ctx.api.skills !== 'function') return;
  run(ctx, ctx.api.skills(), (m, list) => {
    m.composerSkills[id] = asList(list);
  }, () => {});
}

function loadComposerMcp(_m: Model, id: string, ctx: Ctx) {
  if (typeof ctx.api.mcpServers !== 'function') return;
  run(ctx, ctx.api.mcpServers(id), (m, list) => {
    m.composerMcp[id] = Array.isArray(list) ? (list as McpServerView[]) : [];
  }, () => {});
}

export function activeComposerPopup(
  m: Model,
): { trigger: ComposerTrigger; items: ComposerPopupItem[]; idx: number } | null {
  if (!m.openId || m.view !== 'chat' || m.focus !== 'input') return null;
  if (pendingForOpen(m) || pendingSecretForOpen(m) || takeoverForOpen(m)) return null;
  const trigger = detectComposerTrigger(m.input.text, m.input.cursor, m.agents);
  if (!trigger) return null;
  const dis = m.composerPopup.dismissed;
  if (dis && dis.start === trigger.start && dis.kind === trigger.kind) return null;
  const items = buildComposerPopupItems(trigger, {
    agents: m.agents,
    skills: m.composerSkills[m.openId] ?? [],
    mcpServers: m.composerMcp[m.openId] ?? [],
    commands: termbotSlashCommands({ multipleChats: m.features.multipleChats, parallelTasks: m.features.parallelTasks }),
    maxItems: 50,
  });
  if (!items.length) return null;
  return {
    trigger,
    items,
    idx: Math.max(0, Math.min(m.composerPopup.idx, items.length - 1)),
  };
}

export function loadAll(m: Model, ctx: Ctx) {
  run(ctx, ctx.api.agents(), (m, agents) => { setAgents(m, agents, ctx); loadPreviews(m, ctx); });
  run(ctx, ctx.api.approvals(), (m, a) => { m.approvals = a; });
  run(ctx, ctx.api.tasks(), (m, t) => { m.panels.tasks = asList(t); }, () => {});
  loadAgentMessages(m, ctx);
  loadSecrets(m, ctx);
  loadRooms(m, ctx);
  loadPause(m, ctx);
  checkOnboarding(m, ctx);
  // bot identity (typed memory, scoped skills, templates) is a newer server feature: detect it, never assume it
  run(ctx, ctx.api.templates(), (m, t) => { m.templates = asList(t); m.features.identity = m.templates.length > 0; }, (m) => { m.templates = []; m.features.identity = false; });
  // browser takeover, messaging, approvals, multiple chats, parallel tasks, and sidebar sync: advertised in /api/health `features`
  run(ctx, ctx.api.health(), (m, h) => {
    if (isMaestroHealth(h)) {
      m.conn.health = h;
      m.features.sidebarSync = advertisesFeature(h, 'sidebar-sync');
  m.features.hybridMemory = advertisesFeature(h, 'hybrid-memory');
  m.features.unifiedOrchestration = advertisesFeature(h, 'unified-orchestration');
  m.features.sharedTables = advertisesFeature(h, 'shared-tables');
    }
    detect(m, ctx); detectMessaging(m, ctx); detectApprovals(m, ctx); detectChatsAndTasks(m, ctx);
    if (m.features.sidebarSync) syncSidebarOnConnect(m, ctx);
  }, (m) => {
    detect(m, ctx); detectMessaging(m, ctx); detectApprovals(m, ctx); detectChatsAndTasks(m, ctx);
    if (m.features.sidebarSync) syncSidebarOnConnect(m, ctx);
  });
  if (m.openId) {
    loadThread(m, m.openId, ctx);
    loadComposerSkills(m, m.openId, ctx);
    loadComposerMcp(m, m.openId, ctx);
  }
  if (m.view !== 'chat') loadPanel(m, ctx);
}

function loadAgentMessages(_m: Model, ctx: Ctx) {
  run(ctx, ctx.api.agentMessages({ limit: 500 }), (m, r) => {
    m.features.agentMessaging = !!r;
    m.agentMessages = r?.messages ?? [];
    m.agentUnread = r?.unread ?? {};
    if (r && m.openId && (r.unread?.[m.openId] ?? 0) > 0) markAgentRead(m, m.openId, ctx);
  }, () => {});
}

function markAgentRead(m: Model, agentId: string, ctx: Ctx) {
  if (!m.features.agentMessaging) return;
  m.agentUnread[agentId] = 0;
  run(ctx, ctx.api.markAgentRead(agentId), (m, r) => { m.agentUnread = { ...r.unread }; if (m.openId) m.agentUnread[m.openId] = 0; }, () => {});
}

const restored = new WeakSet<Model>();

function setAgents(m: Model, agents: Agent[], ctx: Ctx) {
  m.agents = agents;
  const ids = new Set(agents.map((a) => a.id));
  // forget local prefs of deleted agents
  const l = m.local;
  l.pins = l.pins.filter((id) => ids.has(id));
  if (l.primary && !ids.has(l.primary)) l.primary = null;
  for (const k of Object.keys(l.sections)) if (!ids.has(k)) delete l.sections[k];
  for (const k of Object.keys(l.lastRead)) if (!ids.has(k)) delete l.lastRead[k];
  for (const k of Object.keys(l.selectedChat)) if (!ids.has(k)) delete l.selectedChat[k];
  for (const k of Object.keys(m.chats)) {
    if (!ids.has(k)) {
      for (const c of m.chats[k] ?? []) {
        pruneRoutesForThread(m, c.threadId);
        delete m.threads[c.threadId];
        delete m.chat[c.threadId];
        delete m.drafts[c.threadId];
        delete m.chatTasks[c.threadId];
      }
      delete m.chats[k];
    }
  }
  for (const [th, list] of Object.entries(m.chatTasks)) {
    const owner = th.startsWith('agent:') ? th.slice(6) : list[0]?.agentId;
    if (owner && !ids.has(owner)) delete m.chatTasks[th];
  }
  if (m.openId && !ids.has(m.openId)) { m.openId = null; m.focus = 'bots'; m.view = 'chat'; }
  if (!m.botCursor || !ids.has(m.botCursor)) m.botCursor = (l.lastOpen && ids.has(l.lastOpen) ? l.lastOpen : null) ?? firstVisible(m) ?? null;
  // Restore the last open chat on first load (wide terminals show it next to the list).
  if (!restored.has(m)) { restored.add(m); if (!m.openId && l.lastOpen && ids.has(l.lastOpen) && m.cols >= 100) openAgent(m, l.lastOpen, ctx, false); }
  ctx.persist();
}

function firstVisible(m: Model): string | null {
  const bl = botsLayout(m, 40);
  return bl.entries[0]?.id ?? null;
}

const PREVIEW_PAGE = 30;
function loadPreviews(m: Model, ctx: Ctx) {
  const queue = m.agents.map((a) => a.id);
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      const agentId = id;
      try {
        const p = await ctx.api.page(agentId, { limit: PREVIEW_PAGE });
        ctx.dispatch((m) => applyPreview(m, agentId, p.messages));
      } catch { /* deleted meanwhile, or offline: no preview */ }
    }
  };
  for (let i = 0; i < 6; i++) void worker();
}

function applyPreview(m: Model, agentId: string, msgs: Message[]) {
  const last = [...msgs].reverse().find((x) => (x.role === 'user' || x.role === 'assistant') && !isHiddenMessage(x) && (x.content || x.meta?.text) && !x.meta?.streaming);
  if (last) m.previews[agentId] = { text: previewOf(String(last.meta?.text ?? last.content)), at: last.createdAt, role: last.role };
  else if (!m.previews[agentId]) delete m.previews[agentId];
  // First time we see this agent: everything so far counts as read.
  if (m.local.lastRead[agentId] === undefined) { m.local.lastRead[agentId] = last?.createdAt ?? 0; return; }
  if (agentId === m.openId) { m.unread[agentId] = 0; return; }
  const since = m.local.lastRead[agentId];
  let n = 0;
  for (const x of msgs) if (isReply(x) && x.createdAt > since) { n++; m.counted.add(x.id); }
  m.unread[agentId] = n;
}

const isReply = (x: Message) => x.role === 'assistant' && !isHiddenMessage(x) && !x.meta?.streaming && !!x.content && x.meta?.kind !== 'summary';

export function loadThread(m: Model, id: string, ctx: Ctx, chatId?: string) {
  const cid = chatId ?? selectedChatId(m, id);
  const thId = threadForChat(id, cid);
  const th = (m.threads[thId] ??= { messages: [], hasMore: false, oldestId: null, loaded: false, loading: false, loadingOlder: false });
  th.loading = true;
  const pageReq = cid === MAIN_CHAT_ID ? ctx.api.page(id, { limit: 200 }) : ctx.api.page(id, { limit: 200 }, cid);
  run(ctx, pageReq, (m, p) => {
    const t = m.threads[thId];
    if (!t) return;
    // Keep anything that streamed in while the page was in flight.
    const msgs = Array.isArray(p?.messages) ? p.messages : [];
    const have = new Map(msgs.map((x) => [x.id, x]));
    const extra = t.messages.filter((x) => !have.has(x.id) && x.createdAt >= (msgs[msgs.length - 1]?.createdAt ?? 0));
    t.messages = [...msgs, ...extra].sort(byTime);
    for (const msg of t.messages) {
      if (msg.meta?.route) m.routes[msg.id] = msg.meta.route;
      else if (m.routes[msg.id]) msg.meta = { ...(msg.meta ?? {}), route: m.routes[msg.id] };
    }
    t.hasMore = p.hasMore; t.oldestId = p.oldestId; t.loaded = true; t.loading = false; t.error = undefined;
    if (cid === MAIN_CHAT_ID) applyPreview(m, id, t.messages);
  }, (m, e) => { const t = m.threads[thId]; if (t) { t.loading = false; t.error = errText(e); } });
}

function loadOlder(m: Model, id: string, ctx: Ctx, chatId?: string) {
  const cid = chatId ?? selectedChatId(m, id);
  const thId = threadForChat(id, cid);
  const th = m.threads[thId];
  if (!th?.hasMore || !th.oldestId || th.loadingOlder) return;
  th.loadingOlder = true;
  const pageReq = cid === MAIN_CHAT_ID ? ctx.api.page(id, { before: th.oldestId, limit: 200 }) : ctx.api.page(id, { before: th.oldestId, limit: 200 }, cid);
  run(ctx, pageReq, (m, p) => {
    const t = m.threads[thId];
    if (!t) return;
    const have = new Set(t.messages.map((x) => x.id));
    t.messages = [...p.messages.filter((x) => !have.has(x.id)), ...t.messages];
    t.hasMore = p.hasMore; t.oldestId = p.oldestId ?? t.oldestId; t.loadingOlder = false;
  }, (m, e) => { const t = m.threads[thId]; if (t) t.loadingOlder = false; toast(m, `Couldn't load older messages: ${errText(e)}`, 'error'); });
}

const byTime = (a: Message, b: Message) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);

export function loadPanel(m: Model, ctx: Ctx) {
  const v = m.view;
  m.panels.loading = true; m.panels.error = undefined;
  const done = (m: Model) => { m.panels.loading = false; clampPanel(m); };
  const fail = (m: Model, e: unknown) => { m.panels.loading = false; m.panels.error = errText(e); };
  switch (v) {
    case 'tasks': return run(ctx, ctx.api.tasks(), (m, x) => { m.panels.tasks = asList(x); done(m); }, fail);
    case 'routines': return run(ctx, ctx.api.routines(), (m, x) => { m.panels.routines = asList(x); done(m); }, fail);
    case 'memory': {
      if (typeof ctx.api.memoryBudget === 'function') {
        run(ctx, ctx.api.memoryBudget(m.openId ?? undefined), (m, b) => { m.panels.memBudget = isMemoryBudget(b) ? b : null; }, () => { m.panels.memBudget = null; });
      }
      return run(ctx, ctx.api.memory(), (m, x) => { m.panels.memory = asList(x); done(m); }, fail);
    }
    case 'skills': {
      // with bot identity: this bot's own skills plus the shared ones, with an on/off switch for the shared ones
      const id = m.openId;
      return run(ctx, id && m.features.identity ? ctx.api.botSkills(id) : ctx.api.skills(), (m, x) => { m.panels.skills = asList(x); done(m); }, fail);
    }
    case 'identity': {
      const id = m.openId;
      if (!id) { m.panels.loading = false; return; }
      return run(ctx, ctx.api.identity(id), (m, x) => { if (m.openId === id) m.panels.identity = x; done(m); }, fail);
    }
    case 'files': return run(ctx, ctx.api.workspace(m.panels.filesPath), (m, x) => { m.panels.files = x; done(m); }, fail);
    case 'settings': {
      if (m.openId && !m.runSettings[m.openId]?.loaded) loadRun(m, m.openId, ctx);
      run(ctx, ctx.api.settings(), (m, x) => { m.panels.settings = x; }, () => {});
      if (typeof ctx.api.memorySettings === 'function') {
        run(ctx, ctx.api.memorySettings(), (m, ms) => { if (ms && typeof ms === 'object') m.panels.memSettings = ms; }, () => {});
      }
      return run(ctx, ctx.api.providers(), (m, x) => { m.panels.providers = x; done(m); }, fail);
    }
    default: m.panels.loading = false;
  }
}

function clampPanel(m: Model) { m.panels.idx = clampPanelIdx(panelItems(m), m.panels.idx, 1); }

// ---- connection events ------------------------------------------------------------------------------------
export function onStreamStatus(m: Model, s: StreamStatus) {
  if (s.state === 'open') { m.conn = { ...m.conn, state: 'online', attempt: 0, error: undefined, nextRetryAt: undefined }; return; }
  if (s.state === 'retrying') m.conn = { ...m.conn, state: m.conn.everOnline ? 'retrying' : 'offline', attempt: s.attempt, error: s.error ? humanNetError(s.error, m.conn.url) : m.conn.error, nextRetryAt: s.nextRetryMs ? m.now + s.nextRetryMs : undefined };
  else if (s.state === 'connecting' && !m.conn.everOnline && m.conn.state !== 'offline') m.conn = { ...m.conn, state: 'connecting' };
}

function humanNetError(e: string, url: string): string {
  if (/ECONNREFUSED/.test(e)) return `Nothing is listening at ${url} (connection refused).`;
  if (/ENOTFOUND|EAI_AGAIN/.test(e)) return `The host in ${url} can't be resolved.`;
  if (/HTTP 403/.test(e)) return `The server refused this client (HTTP 403). If you reach it by a host name, add that name to the server's ALLOWED_HOSTS.`;
  if (/HTTP 404/.test(e)) return `${url} answered, but has no /api/events. Is it Maestro?`;
  if (/stalled/.test(e)) return 'The connection went quiet; reconnecting.';
  return e;
}

export function onHello(m: Model, h: Hello, reconnect: boolean, ctx: Ctx) {
  const first = !m.conn.everOnline;
  const bootChanged = !!m.lastBootId && !!h.bootId && m.lastBootId !== h.bootId;
  if (h.bootId) m.lastBootId = h.bootId;
  m.conn = { ...m.conn, state: 'online', everOnline: true, attempt: 0, error: undefined };
  m.running = new Set(h.running);
  if (Array.isArray(h.approvals)) m.approvals = h.approvals;
  if (Array.isArray(h.takeovers)) { m.takeovers = h.takeovers.filter((t) => t && typeof t.id === 'string' && isOpen({ ...t, status: t.status ?? 'pending' })); if (m.takeovers.length) m.features.takeover = true; }
  if (Array.isArray(h.activeTasks)) { hydrateActiveTasks(m, h.activeTasks); if (h.activeTasks.length) m.features.parallelTasks = true; }
  if (first) { loadAll(m, ctx); if (m.firstRun) onboard(m, ctx); }
  else if (reconnect && (h.replay !== 'exact' || bootChanged)) { loadAll(m, ctx); toast(m, 'Reconnected — refreshed everything.', 'ok'); }
  else if (reconnect) {
    if (m.features.parallelTasks && m.openId) loadThreadTasks(m, m.openId, selectedChatId(m, m.openId), ctx);
    toast(m, 'Reconnected.', 'ok');
  }
  ctx.log.info('hello', { replay: h.replay, reconnect, bootChanged });
}

/** One entry of GET /api/cli. auth.state: subscription | api_key | token | login | logged_out | unknown. */
type CliInfo = { id: string; label?: string; installed?: boolean; install?: string; login?: string; auth?: { state?: string; detail?: string } };
const signedOut = (c: CliInfo) => c.auth?.state === 'logged_out';

/**
 * First run: if the server has no working provider yet, offer the coding-agent CLIs it detected
 * (GET /api/cli: claude, cursor-agent, gemini, codex, grok, agy) with mock as the fallback.
 * Servers without /api/cli skip this silently.
 */
export function onboard(m: Model, ctx: Ctx) {
  if (m.local.onboarded) return;
  run(ctx, Promise.all([ctx.api.providers(), ctx.api.get<{ clis?: CliInfo[] }>('/api/cli')]), (m, [pv, cl]) => {
    if (!Array.isArray(cl?.clis) || !Array.isArray(pv?.providers)) return;
    const def = pv.default?.provider;
    const cur = pv.providers.find((p) => p.id === def);
    const ready = !!def && def !== 'mock' && (cur?.kind === 'cli' || !cur?.needsKey || !!cur?.keySet);
    const done = () => { m.local.onboarded = true; ctx.persist(); };
    if (ready) return done();
    const items: { label: string; value: string; hint?: string; disabled?: string }[] = [];
    // installed and signed in first, then installed but signed out, then the missing ones (disabled)
    const rank = (c: CliInfo) => (c.installed ? (signedOut(c) ? 1 : 0) : 2);
    const sorted = [...cl.clis].sort((a, b) => rank(a) - rank(b));
    for (const c of sorted) {
      items.push({ label: c.label ?? c.id, value: c.id, hint: c.installed ? (signedOut(c) ? 'installed · sign in first' : c.auth?.state === 'api_key' ? 'installed · API key' : 'installed') : undefined, disabled: c.installed ? undefined : 'not installed' });
    }
    items.push({ label: 'Mock (offline demo, no AI)', value: 'mock', hint: def === 'mock' ? 'current' : '' });
    items.push({ label: 'Decide later', value: '' });
    const found = cl.clis.filter((c) => c.installed).length;
    m.overlays.push({ kind: 'picker', title: 'Welcome to termBot: pick a brain for your bots', idx: 0,
      note: found ? `Found ${found} coding-agent CLI${found > 1 ? 's' : ''} on this computer. They use your own subscription; no API key needed. Change it any time in 7 Settings, or per bot with m.` : 'No coding-agent CLIs found (claude, cursor-agent, gemini, codex, grok, agy). Mock works offline; add an API key or install a CLI later in 7 Settings.',
      items, pick: (v) => {
        done();
        if (!v) return;
        const model = (pv.providers.find((p) => p.id === v) as { staticModels?: string[] } | undefined)?.staticModels?.[0] ?? '';
        const cli = (cl.clis ?? []).find((c) => c.id === v);
        run(ctx, ctx.api.putSettings({ provider: v, model }), (m) => { toast(m, v === 'mock' ? 'Using the mock provider.' : cli && signedOut(cli) ? `Your bots now use ${cli.label ?? v}. Sign in first: ${cli.login ?? 'see 7 Settings'}` : `Your bots now use ${items.find((i) => i.value === v)?.label}.`, 'ok'); for (const id of Object.keys(m.runSettings)) loadRun(m, id, ctx); });
      } });
  }, () => {});
}

export function onReset(m: Model, ctx: Ctx) { loadAll(m, ctx); }

export function onEvent(m: Model, e: AppEvent, ctx: Ctx) {
  if (onTakeoverEvent(m, e, ctx)) return;
  const isChatTaskEvt = e.type.startsWith('chat_task.');
  const handledChatTask = onChatTaskEvent(m, e, ctx);
  if (isChatTaskEvt && m.view === 'tasks') {
    run(ctx, ctx.api.tasks(m.openId ?? undefined), (mm, t) => { mm.panels.tasks = asList(t); }, () => {});
  }
  if (handledChatTask && !isChatTaskEvt) return;
  onTaskThreadStreamEvent(m, e);
  onBotMsgEvent(m, e, ctx);
  if (onSecretEvent(m, e, ctx)) return;
  onRoomEvent(m, e, ctx);
  onAdminEvent(m, e, ctx);
  onUsageEvent(m, e, ctx);
  if (e.type === 'approval_policy_changed' && m.openId) loadPolicy(m, ctx, m.openId);
  if (onApprovalEvent(m, e, ctx)) return;
  switch (e.type) {
    case 'message': case 'message_updated': upsertMessage(m, e.message, ctx); break;
    case 'message_deleted':
      for (const t of Object.values(m.threads)) t.messages = t.messages.filter((x) => x.id !== e.id);
      break;
    case 'delta': {
      const t = m.threads[e.threadId];
      const msg = t?.messages.find((x) => x.id === e.messageId);
      if (msg) msg.content += e.text;
      break;
    }
    case 'run_state': {
      const was = m.running.has(e.threadId);
      if (e.running) m.running.add(e.threadId); else m.running.delete(e.threadId);
      const id = resolveAgentIdForThread(m, e.threadId) ?? e.agentId;
      if (was && !e.running && id && (e.threadId.startsWith('agent:') || e.threadId.startsWith('chat:'))) {
        const a = agentById(m, id);
        if (a && (!m.termFocused || m.openId !== id || activeThread(m) !== e.threadId)) ctx.notify(`${a.name} ${e.error ? 'stopped with an error' : 'replied'}`, m.previews[id]?.text ?? '');
        if (e.error && m.openId === id && activeThread(m) === e.threadId) toast(m, e.error, 'error');
      }
      break;
    }
    case 'context.usage': {
      const u = e.usage;
      if (u && typeof u.threadId === 'string') {
        m.contextUsage[u.threadId] = u;
      }
      break;
    }
    case 'compaction.status': {
      if (typeof e.threadId === 'string') {
        const cur = m.contextUsage[e.threadId];
        const compacting = Boolean(e.compacting);
        const compactionCount = typeof e.compactionCount === 'number' ? e.compactionCount : (cur?.compactionCount ?? 0);
        const lastCompactedAt = e.lastCompactedAt !== undefined ? e.lastCompactedAt : (cur?.lastCompactedAt ?? null);
        if (cur) {
          m.contextUsage[e.threadId] = { ...cur, compacting, compactionCount, lastCompactedAt, updatedAt: m.now };
        } else {
          m.contextUsage[e.threadId] = {
            threadId: e.threadId,
            agentId: typeof e.agentId === 'string' ? e.agentId : '',
            usedTokens: 0,
            maxTokens: 0,
            budgetTokens: 0,
            percent: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            compacting,
            compactionCount,
            lastCompactedAt,
            toolLevel: 0,
            overBudget: false,
            updatedAt: m.now,
          };
        }
      }
      break;
    }
    case 'approval_request': {
      if (!m.approvals.some((x) => x.id === e.approval.id)) m.approvals.push(e.approval);
      const a = agentById(m, e.approval.agentId);
      const targetTh = e.approval.parentThreadId ?? e.approval.threadId;
      if (!m.termFocused || m.openId !== e.approval.agentId || (targetTh && activeThread(m) !== targetTh)) ctx.notify(`${a?.name ?? 'A bot'} needs approval`, `${e.approval.tool}: ${e.approval.reason ?? ''}`);
      break;
    }
    case 'approval_resolved': m.approvals = m.approvals.filter((x) => x.id !== e.id); m.dismissedApprovals.delete(e.id); break;
    case 'task': {
      const list = m.panels.tasks ?? [];
      const i = list.findIndex((x) => x.id === e.task.id);
      if (i >= 0) list[i] = e.task; else list.unshift(e.task);
      m.panels.tasks = list;
      break;
    }
    case 'routine': case 'routine_run': if (m.view === 'routines') loadPanel(m, ctx); break;
    case 'memory_changed': if (m.view === 'memory') loadPanel(m, ctx); break;
    case 'identity_changed': if (m.view === 'identity' && (!e.agentId || e.agentId === m.openId)) loadPanel(m, ctx); break;
    case 'skills_changed':
      if (m.view === 'skills' && (!e.agentId || e.agentId === m.openId)) loadPanel(m, ctx);
      if (m.openId && (!e.agentId || e.agentId === m.openId)) loadComposerSkills(m, m.openId, ctx);
      break;
    case 'mcp_changed': case 'mcp_server':
      if (m.openId) loadComposerMcp(m, m.openId, ctx);
      break;
    case 'sidebar_changed':
      if (isValidSidebarState((e as { sidebar?: unknown }).sidebar)) {
        applySidebarState(m, (e as { sidebar: SidebarState }).sidebar, ctx);
      } else if (m.features.sidebarSync) {
        syncSidebarOnConnect(m, ctx);
      }
      break;
    case 'agents_changed':
      run(ctx, ctx.api.agents(), (m, a) => {
        setAgents(m, a, ctx);
        if (m.features.sidebarSync) syncSidebarOnConnect(m, ctx);
      });
      break;
    case 'agent_message.created': case 'agent_message.updated': {
      const r = e.agentMessage;
      if (!r) break;
      m.features.agentMessaging = true;
      const i = m.agentMessages.findIndex((x) => x.id === r.id);
      if (i >= 0) m.agentMessages[i] = r; else m.agentMessages.push(r);
      if (m.agentMessages.length > 2000) m.agentMessages.splice(0, m.agentMessages.length - 2000);
      // Pings: incoming message for a bot that isn't open; a reply that arrived for the sender.
      const ping = (id: string) => { if (id === m.openId && m.termFocused) markAgentRead(m, id, ctx); else { m.agentUnread[id] = (m.agentUnread[id] ?? 0) + 1; run(ctx, ctx.api.agentUnread(), (m, u) => { m.agentUnread = u; }, () => {}); } }; // optimistic, then server truth
      if (e.type === 'agent_message.created' && r.readAt == null) ping(r.toAgentId);
      if (e.type === 'agent_message.updated' && r.replyMessageId && r.replyReadAt == null) ping(r.fromAgentId);
      break;
    }
  }
}

function upsertMessage(m: Model, msg: Message, ctx: Ctx) {
  if (msg.threadId.startsWith('task:') && m.view === 'tasks') { loadPanel(m, ctx); return; }
  const isChatThread = msg.threadId.startsWith('agent:') || msg.threadId.startsWith('chat:');
  if (!isChatThread) return;
  if (msg.meta?.route) m.routes[msg.id] = msg.meta.route;
  else if (m.routes[msg.id]) msg = { ...msg, meta: { ...(msg.meta ?? {}), route: m.routes[msg.id] } };
  const t = m.threads[msg.threadId];
  if (t) {
    const i = t.messages.findIndex((x) => x.id === msg.id);
    if (i >= 0) t.messages[i] = msg;
    else {
      const last = t.messages[t.messages.length - 1];
      if (!last || byTime(last, msg) <= 0) t.messages.push(msg); else { t.messages.push(msg); t.messages.sort(byTime); }
    }
  }
  const id = resolveAgentIdForThread(m, msg.threadId) ?? msg.agentId;
  if (!id) return;
  if ((msg.role === 'user' || msg.role === 'assistant') && !isHiddenMessage(msg) && (msg.content || msg.meta?.text) && !msg.meta?.streaming) {
    m.previews[id] = { text: previewOf(String(msg.meta?.text ?? msg.content)), at: msg.createdAt, role: msg.role };
  }
  if (isReply(msg) && !m.counted.has(msg.id)) {
    m.counted.add(msg.id);
    if (id === m.openId && activeThread(m) === msg.threadId && m.termFocused) m.local.lastRead[id] = Math.max(m.local.lastRead[id] ?? 0, msg.createdAt);
    else if (msg.createdAt > (m.local.lastRead[id] ?? 0)) m.unread[id] = (m.unread[id] ?? 0) + 1;
    ctx.persist();
  }
}

// ---- navigation ------------------------------------------------------------------------------------------
export function openAgent(m: Model, id: string, ctx: Ctx, focusInput = true) {
  const prevTh = activeThread(m);
  const cid = selectedChatId(m, id);
  const nextTh = threadForChat(id, cid);
  if (prevTh && prevTh !== nextTh) m.drafts[prevTh] = m.input.text;
  if (prevTh !== nextTh) { m.input = ed(m.drafts[nextTh] ?? ''); m.histIdx = null; m.attachments = []; m.composerPopup = { idx: 0, dismissed: null }; }
  m.openId = id;
  m.botCursor = id;
  m.view = 'chat';
  m.local.lastOpen = id;
  markRead(m, id);
  markAgentRead(m, id, ctx);
  if (!m.threads[nextTh]?.loaded) loadThread(m, id, ctx, cid);
  if (m.features.parallelTasks) loadThreadTasks(m, id, cid, ctx);
  if (m.features.multipleChats || !m.runSettings[id]?.loaded) loadRun(m, id, ctx);
  loadComposerSkills(m, id, ctx);
  loadComposerMcp(m, id, ctx);
  loadPolicy(m, ctx, id);
  refreshPeer(m, ctx, id);
  chatOf(m, nextTh).scroll = 0;
  if (focusInput) m.focus = 'input';
  ctx.persist();
}

export function markRead(m: Model, id: string) {
  m.unread[id] = 0;
  const thId = activeThread(m, id) ?? thread(id);
  const msgs = m.threads[thId]?.messages ?? [];
  const last = Math.max(m.previews[id]?.at ?? 0, msgs[msgs.length - 1]?.createdAt ?? 0, m.local.lastRead[id] ?? 0);
  m.local.lastRead[id] = last;
}

function botsListHeight(m: Model): number { const L = layout(m); return L.left ? L.left.h - 4 : m.rows; }
function botsListWidth(m: Model): number { const L = layout(m); return L.left ? L.left.w - BOTS_PAD * 2 : m.cols - BOTS_PAD * 2; }

function moveBot(m: Model, dir: 'up' | 'down' | 'left' | 'right' | 'top' | 'bottom') {
  const bl = botsLayout(m, botsListWidth(m));
  const list = bl.entries;
  if (!list.length) return;
  let i = list.findIndex((e) => e.id === m.botCursor);
  if (i < 0) i = 0;
  const cur = list[i];
  if (dir === 'top') i = 0;
  else if (dir === 'bottom') i = list.length - 1;
  else if (dir === 'left' || dir === 'right') { if (cur.kind === 'tile') i = Math.max(0, Math.min(list.length - 1, i + (dir === 'left' ? -1 : 1))); if (list[i].kind !== 'tile') i = list.indexOf(cur); }
  else if (cur.kind === 'tile') {
    const tiles = list.filter((e) => e.kind === 'tile');
    const ti = tiles.indexOf(cur);
    if (dir === 'down') { const nx = ti + bl.gridCols; i = nx < tiles.length ? list.indexOf(tiles[nx]) : Math.min(list.length - 1, list.indexOf(tiles[tiles.length - 1]) + 1); }
    else { const pv = ti - bl.gridCols; i = pv >= 0 ? list.indexOf(tiles[pv]) : i; }
  } else {
    i = Math.max(0, Math.min(list.length - 1, i + (dir === 'down' ? 1 : -1)));
    if (dir === 'up' && list[i].kind === 'tile' && cur.kind === 'row') {
      // land on the tile in the same column of the last grid row: just the last tile
      i = list.filter((e) => e.kind === 'tile').length - 1;
    }
  }
  m.botCursor = list[i].id;
  ensureBotVisible(m);
}

export function ensureBotVisible(m: Model) {
  const bl = botsLayout(m, botsListWidth(m));
  const e = bl.entries.find((x) => x.id === m.botCursor);
  const h = botsListHeight(m);
  if (!e) { m.botScroll = effectiveBotScroll(bl, m.botScroll, h); return; }
  if (e.kind === 'tile') {
    if (e.y < m.botScroll) m.botScroll = e.y;
    else if (e.y + e.h > m.botScroll + h) m.botScroll = Math.ceil((e.y + e.h - h) / TILE_H) * TILE_H;
  } else {
    // Show the section header above the first row of a section, too.
    const top = e.y - (bl.headers.some((x) => x.y === e.y - 1) ? 1 : 0);
    if (top < m.botScroll) m.botScroll = top;
    else if (e.y + e.h > m.botScroll + h) m.botScroll = e.y + e.h - h + 1;
  }
  m.botScroll = effectiveBotScroll(bl, m.botScroll, h);
}

function cycleFocus(m: Model, dir: 1 | -1) {
  const order: ('bots' | 'chat' | 'input')[] = m.openId ? ['bots', 'chat', 'input'] : ['bots'];
  const i = order.indexOf(m.focus);
  m.focus = order[(i + dir + order.length) % order.length];
  if (m.focus !== 'bots' && m.view !== 'chat' && m.focus === 'input') m.view = 'chat';
}

function chatScroll(m: Model, delta: number, ctx: Ctx) {
  if (!m.openId) return;
  const thId = activeThread(m)!;
  const g = currentChatGeom(m);
  if (!g) return;
  const tr = transcriptOf(m, m.openId, g.body.w);
  const max = Math.max(0, tr.lines.length - g.body.h);
  const cs = chatOf(m, thId);
  cs.scroll = Math.max(0, Math.min(max, cs.scroll + delta));
  if (cs.scroll >= max && delta > 0) loadOlder(m, m.openId, ctx);
}

export function currentChatGeom(m: Model) {
  const L = layout(m);
  return L.right ? chatGeom(m, L.right) : null;
}

/** Called before each render: keeps a scrolled-up view still while new lines arrive, clamps selection. */
export function reconcile(m: Model) {
  if (m.openId && m.view === 'chat') {
    const thId = activeThread(m)!;
    const g = currentChatGeom(m);
    if (g) {
      const tr = transcriptOf(m, m.openId, g.body.w);
      const cs = chatOf(m, thId);
      if (cs.scroll > 0 && cs.lastTotal && tr.lines.length > cs.lastTotal) cs.scroll += tr.lines.length - cs.lastTotal;
      cs.lastTotal = tr.lines.length;
      cs.scroll = Math.min(cs.scroll, Math.max(0, tr.lines.length - g.body.h));
      if (cs.sel !== null && cs.sel >= tr.blocks.length) cs.sel = tr.blocks.length ? tr.blocks.length - 1 : null;
    }
  }
  ensureBotVisible(m);
}

function selectBlock(m: Model, dir: 1 | -1) {
  if (!m.openId) return;
  const thId = activeThread(m)!;
  const g = currentChatGeom(m);
  if (!g) return;
  const tr = transcriptOf(m, m.openId, g.body.w);
  if (!tr.blocks.length) return;
  const cs = chatOf(m, thId);
  const total = tr.lines.length;
  if (cs.sel === null) {
    // start from the block nearest the bottom of the viewport
    const bottomLine = total - cs.scroll - 1;
    let i = tr.blocks.length - 1;
    while (i > 0 && tr.blocks[i].start > bottomLine) i--;
    cs.sel = i;
  } else cs.sel = Math.max(0, Math.min(tr.blocks.length - 1, cs.sel + dir));
  const b = tr.blocks[cs.sel];
  // scroll so the block is visible
  const top = total - g.body.h - cs.scroll;
  if (b.start < top) cs.scroll = Math.max(0, total - g.body.h - b.start);
  else if (b.end > top + g.body.h) cs.scroll = Math.max(0, total - b.end);
}

function selectedBlock(m: Model) {
  if (!m.openId) return null;
  const thId = activeThread(m)!;
  const g = currentChatGeom(m);
  if (!g) return null;
  const tr = transcriptOf(m, m.openId, g.body.w);
  const cs = chatOf(m, thId);
  return cs.sel !== null ? tr.blocks[cs.sel] ?? null : null;
}

function lastReply(m: Model): Message | undefined {
  const thId = activeThread(m);
  const msgs = thId ? m.threads[thId]?.messages ?? [] : [];
  return [...msgs].reverse().find((x) => x.role === 'assistant' && x.content && visible(x));
}
function lastUser(m: Model): Message | undefined {
  const thId = activeThread(m);
  const msgs = thId ? m.threads[thId]?.messages ?? [] : [];
  return [...msgs].reverse().find((x) => x.role === 'user' && x.content && !x.meta?.kind && !isHiddenMessage(x));
}

// ---- sending -------------------------------------------------------------------------------------------
function send(m: Model, ctx: Ctx, text?: string) {
  const id = m.openId;
  if (!id) return;
  const cid = selectedChatId(m, id);
  const thId = threadForChat(id, cid);
  const content = (text ?? m.input.text).replace(/\s+$/, '');
  if (!content.trim() && !m.attachments.length) return;
  if (!text && content.startsWith('/') && slash(m, content, ctx)) return;
  if (!writable(m)) return;
  if (!m.features.parallelTasks && m.running.has(thId)) { toast(m, `${agentById(m, id)?.name ?? 'The bot'} is still working — ^c stops it.`, 'info'); return; }
  const atts = m.attachments.map((a) => ({ type: 'image' as const, name: a.name, dataUrl: a.dataUrl }));
  if (!text) {
    const h = m.local.history;
    if (h[h.length - 1] !== content) h.push(content);
    if (h.length > HISTORY_MAX) h.splice(0, h.length - HISTORY_MAX);
    m.input = ed(); m.drafts[thId] = ''; m.histIdx = null; m.attachments = [];
  }
  chatOf(m, thId).scroll = 0;
  chatOf(m, thId).sel = null;
  if (!m.features.parallelTasks) m.running.add(thId); // legacy optimistic; parallel servers emit run_state/chat_task
  ctx.persist();
  const sendReq = cid === MAIN_CHAT_ID ? ctx.api.send(id, content, atts) : ctx.api.send(id, content, atts, cid);
  run(ctx, sendReq, (m, res) => {
    if (res?.messageId && res?.route) {
      m.routes[res.messageId] = res.route;
      const msg = m.threads[thId]?.messages.find((x) => x.id === res.messageId);
      if (msg) msg.meta = { ...(msg.meta ?? {}), route: res.route };
    }
  }, (m, e) => {
    if (!m.features.parallelTasks) m.running.delete(thId);
    if (!text) {
      if (activeThread(m) === thId && !m.input.text) {
        m.input = ed(content);
        m.attachments = atts.map((a) => ({ name: a.name ?? 'image', dataUrl: a.dataUrl, size: a.dataUrl.length }));
      } else if (!m.drafts[thId]) {
        m.drafts[thId] = content;
      }
    }
    toast(m, `Not sent: ${errText(e)}`, 'error');
  });
}

const KNOWN_SLASH_CMDS = new Set(['/clear', '/retry', '/copy', '/chat', '/chats', '/tasks', '/stop', '/cancel', '/steer', '/task', '/help', '/theme', '/attach']);

function slash(m: Model, s: string, ctx: Ctx): boolean {
  const [cmd, ...rest] = s.trim().split(/\s+/);
  const arg = rest.join(' ');
  const clear = () => { m.input = ed(); };
  switch (cmd) {
    case '/clear': clear(); act(m, 'clear-chat', ctx); return true;
    case '/retry': clear(); act(m, 'retry', ctx); return true;
    case '/copy': clear(); act(m, 'copy-last', ctx); return true;
    case '/chat': case '/chats': clear(); openChatsOverlay(m, ctx); return true;
    case '/tasks': clear(); openChatTasksOverlay(m, ctx); return true;
    case '/stop': {
      if (!arg) {
        const thId = activeThread(m);
        if (thId && m.running.has(thId)) { clear(); stop(m, ctx); return true; }
        if (m.features.parallelTasks && thId && activeTasksForThread(m, thId).length > 0) return false;
        clear(); toast(m, 'Nothing is running in this chat.', 'info'); return true;
      }
      if (!m.features.parallelTasks) { clear(); toast(m, 'Parallel tasks need a newer Maestro.', 'info'); return true; }
      return false; // let Maestro Stage 1 router handle `/stop #N` and `/stop all`
    }
    case '/cancel':
      if (!m.features.parallelTasks) { clear(); toast(m, 'Parallel tasks need a newer Maestro.', 'info'); return true; }
      return false; // let Maestro Stage 1 router handle `/cancel` and `/cancel #N`
    case '/steer':
      if (!m.features.parallelTasks) { clear(); toast(m, 'Parallel tasks need a newer Maestro.', 'info'); return true; }
      if (!arg) { clear(); toast(m, 'Usage: /steer #N <instruction>', 'info'); return true; }
      return false; // let Maestro Stage 1 router handle `/steer #N <text>`
    case '/task':
      if (!arg) { clear(); openChatTasksOverlay(m, ctx); return true; }
      if (!m.features.parallelTasks) { clear(); toast(m, 'Parallel tasks need a newer Maestro.', 'info'); return true; }
      return false; // let Maestro Stage 1 router handle `/task <prompt>`
    case '/help': clear(); m.overlays.push({ kind: 'help', scroll: 0 }); return true;
    case '/theme': clear(); setTheme(m, (['navy', 'light', 'contrast'].includes(arg) ? arg : nextTheme(m)) as ThemeName, ctx); return true;
    case '/attach': clear(); if (arg) attachPath(m, arg, ctx); else act(m, 'attach-file', ctx); return true;
  }
  return false; // not a command: send as text ("/usr/bin is…")
}

const nextTheme = (m: Model): ThemeName => (m.cfg.theme === 'navy' ? 'light' : m.cfg.theme === 'light' ? 'contrast' : 'navy');

function stop(m: Model, ctx: Ctx): boolean {
  const id = m.openId;
  if (!id) return false;
  const cid = selectedChatId(m, id);
  const thId = threadForChat(id, cid);
  if (!m.running.has(thId)) return false;
  const req = cid === MAIN_CHAT_ID ? ctx.api.stop(id) : ctx.api.stop(id, cid);
  run(ctx, req, (m) => toast(m, 'Stopped.', 'info'));
  return true;
}

function attachPath(m: Model, p: string, ctx: Ctx) {
  run(ctx, ctx.readImage(p.replace(/^['"]|['"]$/g, '').replace(/\\ /g, ' ')), (m, img) => {
    if (m.attachments.length >= 4) { toast(m, 'At most 4 images per message.', 'error'); return; }
    m.attachments.push(img); toast(m, `Attached ${img.name}`, 'ok');
  });
}

// ---- dialogs -------------------------------------------------------------------------------------------
export function field(key: string, label: string, value = '', more: Partial<FormField> = {}): FormField { return { key, label, value: ed(value), ...more }; }

export function form(m: Model, title: string, fields: FormField[], submit: (v: Record<string, string>) => void, submitLabel?: string) {
  m.overlays.push({ kind: 'form', title, fields, idx: 0, submit, submitLabel });
}

function agentForm(m: Model, ctx: Ctx, a?: Agent) {
  const fields = [
    field('name', 'Name', a?.name ?? '', { placeholder: 'e.g. Shopping' }),
    field('title', 'Title', a?.title ?? '', { placeholder: 'One line under the name', hint: 'optional' }),
    field('avatar', 'Emoji', a?.avatar && !a.avatar.startsWith('data:') ? a.avatar : '', { hint: '🤖 default robot; 🍄 👻 🐱 🫧 pick a creature', placeholder: '🤖' }),
    field('section', 'Section', a ? m.local.sections[a.id] ?? '' : '', { hint: `local to this terminal · default ${DEFAULT_SECTION}`, placeholder: DEFAULT_SECTION }),
    field('systemPrompt', 'Instructions', a?.systemPrompt ?? '', { multiline: true, hint: '^j new line · ^o $EDITOR' }),
  ];
  form(m, a ? `Edit ${a.name}` : 'New bot', fields, (v) => {
    const name = v.name.trim();
    if (!name) { const o = m.overlays[m.overlays.length - 1]; if (o?.kind === 'form') o.error = 'A name is needed.'; return; }
    if (!writable(m)) return;
    m.overlays.pop();
    const body = { name, title: v.title.trim(), avatar: v.avatar.trim(), systemPrompt: v.systemPrompt };
    const section = v.section.trim();
    run(ctx, a ? ctx.api.updateAgent(a.id, body) : ctx.api.createAgent({ ...body, description: '' }), (m, saved) => {
      const prevSection = m.local.sections[saved.id] ?? '';
      const nextSection = section && section !== DEFAULT_SECTION ? section : '';
      const i = m.agents.findIndex((x) => x.id === saved.id);
      if (i >= 0) m.agents[i] = { ...m.agents[i], ...saved }; else m.agents.push(saved);
      if (nextSection !== prevSection) {
        const nextSidebar = snapshotSidebarLocal(m.local);
        if (nextSection) {
          nextSidebar.sections[saved.id] = nextSection;
          if (!nextSidebar.sectionOrder.includes(nextSection)) nextSidebar.sectionOrder.push(nextSection);
        } else {
          delete nextSidebar.sections[saved.id];
        }
        persistSidebarChange(m, nextSidebar, ctx);
      }
      if (!a) { m.botCursor = saved.id; openAgent(m, saved.id, ctx); toast(m, `Created ${saved.name}`, 'ok'); } else toast(m, 'Saved.', 'ok');
      ctx.persist();
    });
  }, a ? 'save' : 'create');
}

export function confirm(m: Model, title: string, body: string, yes: () => void, danger = false) { m.overlays.push({ kind: 'confirm', title, body, yes, danger }); }

function pickSection(m: Model, a: Agent, ctx: Ctx) {
  const names = sectionNames(m);
  const items = [...names.map((s) => ({ label: s, value: s, hint: s === (m.local.sections[a.id] || DEFAULT_SECTION) ? 'current' : '' })), { label: 'New section…', value: '\u0000new' }];
  m.overlays.push({ kind: 'picker', title: `Move ${a.name} to`, items, idx: 0, pick: (v) => {
    if (v === '\u0000new') { form(m, 'New section', [field('name', 'Section name', '', { placeholder: 'e.g. Research' })], (r) => { m.overlays.pop(); setSection(m, a, r.name.trim(), ctx); }); return; }
    setSection(m, a, v, ctx);
  } });
}
function setSection(m: Model, a: Agent, s: string, ctx: Ctx) {
  const next = snapshotSidebarLocal(m.local);
  if (!s || s === DEFAULT_SECTION) delete next.sections[a.id]; else next.sections[a.id] = s;
  if (s && !next.sectionOrder.includes(s) && s !== DEFAULT_SECTION) next.sectionOrder.push(s);
  next.pins = next.pins.filter((x) => x !== a.id);
  if (next.primary === a.id) next.primary = null;
  persistSidebarChange(m, next, ctx);
  toast(m, `${a.name} → ${s || DEFAULT_SECTION}`, 'ok');
}

// ---- actions ---------------------------------------------------------------------------------------------
function targetAgent(m: Model): Agent | undefined { return agentById(m, m.focus === 'bots' ? m.botCursor : m.openId ?? m.botCursor); }

/** Server lists are checked at the boundary: anything that isn't an array (or { items: [] }) is empty. */
function asList<T>(x: T): T { const v = x as unknown as { items?: unknown }; return (Array.isArray(x) ? x : Array.isArray(v?.items) ? v.items : []) as T; }

function refreshRunOverlays(m: Model) {
  for (const o of m.overlays) if (o.kind === 'picker' && o.refresh) o.refresh();
}

export function loadContextUsage(m: Model, id: string, thId: string, ctx: Ctx) {
  if (typeof ctx.api.context !== 'function') return;
  run(ctx, ctx.api.context(id, thId), (m, view) => {
    if (view?.usage && typeof view.usage.threadId === 'string') {
      m.contextUsage[view.usage.threadId] = view.usage;
    }
  }, () => { /* optional on older Maestro servers */ });
}

export function loadRun(m: Model, id: string, ctx: Ctx) {
  const thId = activeThread(m, id) ?? thread(id);
  loadContextUsage(m, id, thId, ctx);
  run(ctx, fetchRun(ctx.api, id, m.runSettings[id]?.scope, thId), (m, r) => {
    if ((activeThread(m, id) ?? thread(id)) !== thId) return;
    m.runSettings[id] = r;
    refreshRunOverlays(m);
  }, (m, e) => {
    if ((activeThread(m, id) ?? thread(id)) !== thId) return;
    m.runSettings[id] = { ...emptyRun(), loaded: true, error: errText(e) };
    refreshRunOverlays(m);
  });
}

function openOrToast(m: Model): Agent | null {
  const a = m.agents.find((x) => x.id === m.openId);
  if (!a) toast(m, 'Open a bot first.', 'info');
  return a ?? null;
}

const unsupported = 'needs a newer Maestro';

function runMenuContent(m: Model, a: Agent) {
  const r = m.runSettings[a.id];
  const modSrc = r.layered
    ? sourceLabel(r.sources.model || r.sources.provider, r.cliConfigSource)
    : (r.overrideModel ? 'this bot' : 'server default');
  const ctxSrc = sourceLabel(r.windowSource);
  const effSrc = r.layered ? sourceLabel(r.sources.effort, r.cliConfigSource) : '';
  const items = [
    { label: `Model      ${r.provider && r.layered && r.provider !== r.model ? `${r.provider} · ` : ''}${r.model || '—'}${modSrc ? `  (${modSrc})` : ''}`, value: 'model', disabled: r.modelSupported ? undefined : unsupported },
    { label: `Context    ${r.window ? tokens(r.window) : '—'}${ctxSrc ? `  (${ctxSrc})` : ''}`, value: 'context', disabled: r.contextSupported || r.contextPerBot ? undefined : unsupported },
    { label: `Effort     ${r.effortSupported ? `${r.effort ?? 'default'}${effSrc ? `  (${effSrc})` : ''}` : '—'}`, value: 'effort', disabled: r.effortSupported ? undefined : r.layered ? r.effortNote ?? 'not supported by this model' : unsupported },
  ];
  if (r.layered) items.push({ label: `Applies to ${r.scope === 'chat' ? 'this chat only' : `${a.name} (all its chats)`}`, value: 'scope', disabled: undefined });
  const note = r.layered ? `Chat › bot › server: the nearest setting wins.${r.effortNote && r.effortSupported ? ` ${r.effortNote}.` : ''}` : 'Applies to this bot\'s chat.';
  return { title: `${a.name}: model settings`, note, items };
}

/** The run-settings menu: sticky live overlay for Model, Context window, Effort, and Scope. */
function runMenu(m: Model, a: Agent, ctx: Ctx) {
  const r = m.runSettings[a.id];
  if (!r?.loaded) { loadRun(m, a.id, ctx); toast(m, 'Loading model settings…', 'info'); return; }
  const existing = m.overlays.find((o): o is Extract<Overlay, { kind: 'picker' }> => o.kind === 'picker' && o.id === 'run-settings');
  if (existing) { existing.refresh?.(); return; }
  const content = runMenuContent(m, a);
  const overlay: Extract<Overlay, { kind: 'picker' }> = {
    kind: 'picker',
    id: 'run-settings',
    sticky: true,
    title: content.title,
    note: content.note,
    items: content.items,
    idx: 0,
    refresh: () => {
      if (!m.runSettings[a.id]?.loaded) return;
      const next = runMenuContent(m, a);
      overlay.title = next.title;
      overlay.note = next.note;
      overlay.items = next.items;
      overlay.idx = Math.max(0, Math.min(overlay.idx, next.items.length - 1));
    },
    pick: (v) => {
      const cur = m.runSettings[a.id];
      if (!cur) return;
      if (v === 'scope') {
        cur.scope = cur.scope === 'chat' ? 'agent' : 'chat';
        overlay.refresh?.();
        return;
      }
      if (v === 'model') pickModel(m, a, ctx);
      else if (v === 'context') pickContext(m, a, ctx);
      else pickEffort(m, a, ctx);
    },
  };
  m.overlays.push(overlay);
}

function needRun(m: Model, a: Agent, ctx: Ctx, ok: (r: RunInfo) => boolean, what: string): RunInfo | null {
  const r = m.runSettings[a.id];
  if (!r?.loaded) { loadRun(m, a.id, ctx); toast(m, 'Loading model settings…', 'info'); return null; }
  if (!ok(r)) { toast(m, `${what} can't be changed on this server (${unsupported}).`, 'error'); return null; }
  return r;
}

function applyOptimisticLlm(r: RunInfo, body: Record<string, unknown>, full: Record<string, unknown>) {
  if (r.layered) {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(full)) if (v !== undefined && v !== null && v !== '') clean[k] = v;
    if (r.scope === 'chat') r.chatOverride = clean as RunInfo['chatOverride'];
    else r.agentOverride = clean as RunInfo['agentOverride'];
    if ('provider' in body && typeof body.provider === 'string' && body.provider) {
      r.provider = body.provider;
      r.sources.provider = r.scope;
    }
    if ('model' in body) {
      if (typeof body.model === 'string' && body.model) { r.model = body.model; r.sources.model = r.scope; r.cliConfigSource = undefined; }
      else if (body.model === undefined && body.provider === undefined) { r.sources.model = r.scope === 'chat' ? 'agent' : 'global'; }
    }
    if ('effort' in body) {
      r.effort = typeof body.effort === 'string' && body.effort ? body.effort : null;
      r.sources.effort = r.effort ? r.scope : 'default';
    }
    if ('contextWindow' in body) {
      r.contextOverride = typeof body.contextWindow === 'number' ? body.contextWindow : null;
      if (typeof body.contextWindow === 'number') {
        r.window = body.contextWindow;
        r.windowSource = r.scope;
        r.sources.contextWindow = r.scope;
      }
    }
    r.overrideProvider = r.agentOverride.provider ?? '';
    r.overrideModel = r.chatOverride.model ?? r.agentOverride.model ?? '';
    return;
  }
  if ('provider' in body) {
    r.overrideProvider = typeof body.provider === 'string' ? body.provider : '';
    if (r.overrideProvider) r.provider = r.overrideProvider;
  }
  if ('model' in body) {
    r.overrideModel = typeof body.model === 'string' ? body.model : '';
    if (r.overrideModel) r.model = r.overrideModel;
  }
  if ('effort' in body) r.effort = typeof body.effort === 'string' && body.effort ? body.effort : null;
  if ('contextWindow' in body) {
    r.contextOverride = typeof body.contextWindow === 'number' ? body.contextWindow : null;
    if (typeof body.contextWindow === 'number') r.window = body.contextWindow;
  }
}

function cloneRun(r: RunInfo): RunInfo {
  return {
    ...r,
    agentOverride: { ...r.agentOverride },
    chatOverride: { ...r.chatOverride },
    sources: { ...r.sources },
    efforts: [...r.efforts],
  };
}

function rollbackRun(m: Model, agentId: string, expected: RunInfo, snap: RunInfo, e: unknown) {
  if (m.runSettings[agentId] === expected) m.runSettings[agentId] = snap;
  refreshRunOverlays(m);
  if (e instanceof ApiError && e.offline) toast(m, 'Offline: the server is unreachable. Changes need a connection.', 'error');
  else toast(m, errText(e), 'error');
}

function putLlm(m: Model, a: Agent, body: Record<string, unknown>, ctx: Ctx, what: string) {
  if (!writable(m)) return;
  const r = m.runSettings[a.id];
  const where = r?.layered && r.scope === 'chat' ? 'this chat' : a.name;
  const savedMsg = `Saved for ${where}: ${what}`;
  const snap = r ? cloneRun(r) : null;
  const onErr = (m: Model, e: unknown) => {
    if (r && snap) rollbackRun(m, a.id, r, snap, e);
    else if (e instanceof ApiError && e.offline) toast(m, 'Offline: the server is unreachable. Changes need a connection.', 'error');
    else toast(m, errText(e), 'error');
  };
  if (r?.layered) {
    // PUT replaces the layer's whole override: start from that layer, drop cleared fields.
    const full: Record<string, unknown> = { ...layerOf(r), ...body };
    for (const k of Object.keys(full)) if (full[k] === undefined || full[k] === null || full[k] === '') delete full[k];
    applyOptimisticLlm(r, body, full);
    refreshRunOverlays(m);
    const path = r.scope === 'chat' ? threadLlmPath(a.id, activeThread(m, a.id) ?? thread(a.id)) : `/api/agents/${encodeURIComponent(a.id)}/llm`;
    run(ctx, ctx.api.put(path, full), (m) => { toast(m, savedMsg, 'ok'); loadRun(m, a.id, ctx); }, onErr);
    return;
  }
  // PUT replaces the whole override, so carry the other fields along.
  const full: Record<string, unknown> = { provider: r?.overrideProvider || undefined, model: r?.overrideModel || undefined, ...(r?.effortSupported && r.effort ? { effort: r.effort } : {}), ...(r?.contextPerBot && r.contextOverride ? { contextWindow: r.contextOverride } : {}), ...body };
  if (r) { applyOptimisticLlm(r, body, full); refreshRunOverlays(m); }
  run(ctx, ctx.api.put(`/api/agents/${encodeURIComponent(a.id)}/llm`, full), (m) => { toast(m, savedMsg, 'ok'); loadRun(m, a.id, ctx); }, onErr);
}

function pickModel(m: Model, a: Agent, ctx: Ctx) {
  const r = needRun(m, a, ctx, (r) => r.modelSupported, 'The model');
  if (!r) return;
  const clis = r.layered ? ctx.api.get<{ clis?: { id: string; installed?: boolean; install?: string; auth?: { state?: string } }[] }>('/api/cli').catch(() => ({ clis: [] })) : Promise.resolve({ clis: [] });
  run(ctx, Promise.all([ctx.api.providers(), clis]), (m, [pv, cl]) => {
    const provs = pv.providers ?? [];
    const cliById = new Map((cl.clis ?? []).map((c) => [c.id, c]));
    const inherited = r.layered ? !layerOf(r).model && !layerOf(r).provider : !r.overrideModel;
    const items: { label: string; value: string; hint?: string; disabled?: string }[] = [{ label: r.layered ? (r.scope === 'chat' ? 'Use the bot\'s model' : 'Use the server default') : 'Server default', value: '\u0000default', hint: inherited ? 'current' : '' }];
    const ordered = [...provs.filter((p) => p.kind !== 'cli'), ...provs.filter((p) => p.kind === 'cli')];
    for (const p of ordered) {
      const isCli = p.kind === 'cli';
      const st = cliById.get(p.id);
      const usable = isCli ? st?.installed !== false : !p.needsKey || p.keySet;
      const why = isCli ? 'not installed' : 'no API key';
      const name = isCli ? `CLI · ${p.label ?? p.id}` : String(p.label ?? p.id);
      const models = ((p.models ?? (p as { staticModels?: string[] }).staticModels ?? []) as string[]).slice(0, 40);
      if (isCli && !models.length) items.push({ label: `${name} · its default model`, value: `${p.id}\u0001`, hint: p.id === r.provider ? 'current' : '', disabled: usable ? undefined : why });
      for (const mod of models) items.push({ label: `${name} · ${mod}`, value: `${p.id}\u0001${mod}`, hint: mod === r.model && p.id === r.provider ? 'current' : '', disabled: usable ? undefined : why });
    }
    items.push({ label: 'Type a model name…', value: '\u0000custom' });
    const missing = ordered.filter((p) => p.kind === 'cli' && cliById.get(p.id)?.installed === false).map((p) => cliById.get(p.id)?.install).filter(Boolean);
    const note = r.layered ? `API keys and CLI sign-in live in 7 Settings.${missing.length ? ` Install a CLI with e.g. ${missing[0]}` : ''}` : undefined;
    m.overlays.push({ kind: 'picker', title: `Model for ${a.name}`, note, idx: Math.max(0, items.findIndex((i) => i.hint === 'current')), items, pick: (v) => {
      if (v === '\u0000default') return putLlm(m, a, { provider: undefined, model: undefined }, ctx, r.layered && r.scope === 'chat' ? 'bot default model' : 'server default model');
      if (v === '\u0000custom') return form(m, `Model for ${a.name}`, [field('model', 'Model id', r.model, { placeholder: 'e.g. grok-4' })], (res) => { m.overlays.pop(); const mod = res.model.trim(); putLlm(m, a, { provider: r.provider || undefined, model: mod || undefined }, ctx, mod ? (r.provider && r.provider !== mod ? `${r.provider} · ${mod}` : mod) : 'default model'); });
      const [provider, model] = v.split('\u0001');
      const cur = m.runSettings[a.id] ?? r;
      const sameProvider = !!cur.provider && provider === cur.provider;
      const curLayer = layerOf(cur);
      const cleared: string[] = [];
      if (cur.layered && !sameProvider) {
        if (curLayer.effort) cleared.push('effort');
        if (curLayer.contextWindow != null) cleared.push('context');
      }
      const clearedNote = cleared.length ? ` (cleared ${cleared.join(' & ')})` : '';
      const label = model && model !== provider ? `${provider} · ${model}` : provider;
      putLlm(m, a, { provider, model: model || undefined, ...(cur.layered && !sameProvider ? { effort: undefined, contextWindow: undefined } : {}) }, ctx, `${label}${clearedNote}`);
    } });
  });
}

function pickContext(m: Model, a: Agent, ctx: Ctx) {
  const r = needRun(m, a, ctx, (r) => r.contextSupported || r.contextPerBot, 'The context window');
  if (!r) return;
  const scope = r.contextPerBot ? `for ${a.name}` : `for ${r.model || 'this model'} (all bots on this model)`;
  const current = r.contextOverride;
  const items = [{ label: 'Automatic', value: 'auto', hint: current ? '' : 'current' }, ...CONTEXT_CHOICES.map((n) => ({ label: `${tokens(n)} tokens`, value: String(n), hint: current === n ? 'current' : '' })), { label: 'Custom…', value: 'custom' }];
  const apply = (n: number | null) => {
    if (!writable(m)) return;
    const label = n ? `${tokens(n)} tokens` : 'automatic';
    if (r.contextPerBot) return putLlm(m, a, { contextWindow: n ?? undefined }, ctx, `context ${n ? tokens(n) : 'auto'}`);
    const snap = cloneRun(r);
    r.contextOverride = n;
    if (n) r.window = n;
    refreshRunOverlays(m);
    run(ctx, ctx.api.put('/api/context', { model: r.model || undefined, contextWindow: n }), (m) => { toast(m, `Saved for ${r.model || 'this model'} (all bots): context ${label}`, 'ok'); for (const id of Object.keys(m.runSettings)) loadRun(m, id, ctx); }, (m, e) => rollbackRun(m, a.id, r, snap, e));
  };
  const winSrc = sourceLabel(r.windowSource);
  m.overlays.push({ kind: 'picker', title: `Context window ${scope}`, note: winSrc ? `Now ${r.window ? tokens(r.window) : '—'} (${winSrc}).` : undefined, idx: Math.max(0, items.findIndex((i) => i.hint === 'current')), items, pick: (v) => {
    if (v === 'auto') return apply(null);
    if (v === 'custom') return form(m, `Context window ${scope}`, [field('n', 'Tokens', current ? String(current) : '', { placeholder: 'e.g. 200000' })], (res) => {
      const n = Number(res.n.replace(/[_,\s]/g, '').replace(/k$/i, '000'));
      const o = m.overlays.at(-1);
      if (!Number.isFinite(n) || n < 1000) { if (o?.kind === 'form') o.error = 'Enter a number of tokens, at least 1000 (e.g. 128000 or 128k).'; return; }
      m.overlays.pop(); apply(Math.round(n));
    });
    apply(Number(v));
  } });
}

function pickEffort(m: Model, a: Agent, ctx: Ctx) {
  const pre = m.runSettings[a.id];
  if (pre?.loaded && pre.layered && !pre.effortSupported) { toast(m, `Reasoning effort: ${pre.effortNote ?? 'not supported by this model'}.`, 'info'); return; }
  const r = needRun(m, a, ctx, (r) => r.effortSupported, 'Reasoning effort');
  if (!r) return;
  const items = [{ label: 'Model default', value: '', hint: r.effort ? '' : 'current' }, ...r.efforts.map((e) => ({ label: e, value: e, hint: r.effort === e ? 'current' : '' }))];
  m.overlays.push({ kind: 'picker', title: `Reasoning effort for ${a.name}`, idx: Math.max(0, items.findIndex((i) => i.hint === 'current')), items, pick: (v) => putLlm(m, a, { effort: v || undefined }, ctx, `effort ${v || 'default'}`) });
}

export function act(m: Model, a: Action | string, ctx: Ctx) {
  const agent = targetAgent(m);
  switch (a) {
    case 'run-settings': if (openOrToast(m)) runMenu(m, openOrToast(m)!, ctx); return;
    case 'pick-model': if (openOrToast(m)) pickModel(m, openOrToast(m)!, ctx); return;
    case 'pick-context': if (openOrToast(m)) pickContext(m, openOrToast(m)!, ctx); return;
    case 'pick-effort': if (openOrToast(m)) pickEffort(m, openOrToast(m)!, ctx); return;
    case 'quit': ctx.quit(0); return;
    case 'palette': m.overlays.push({ kind: 'palette', query: ed(), idx: 0 }); return;
    case 'help': m.overlays.push({ kind: 'help', scroll: 0 }); return;
    case 'approvals': m.overlays.push({ kind: 'approvals', idx: 0 }); return;
    case 'rooms': openRooms(m, ctx); return;
    case 'tables': openSharedTables(m, ctx); return;
    case 'usage': openUsage(m, ctx); return;
    case 'policy': openPolicy(m, ctx); return;
    case 'policy-bot': pickLevel(m, ctx, 'agent'); return;
    case 'policy-chat': pickLevel(m, ctx, 'chat'); return;
    case 'stored-secrets': openSecretsList(m, ctx); return;
    case 'mcp': openMcp(m, ctx); return;
    case 'backups': openBackups(m, ctx); return;
    case 'computers': openComputers(m, ctx); return;
    case 'assign-computer': assignComputerToOpenBot(m, ctx); return;
    case 'channels': openChannels(m, ctx); return;
    case 'triggers': openTriggers(m, ctx); return;
    case 'prices': openPrices(m, ctx); return;
    case 'export-bot': exportBot(m, ctx); return;
    case 'import-bot': importBot(m, ctx); return;
    case 'memory-recall': toggleMemoryRecall(m, ctx); return;
    case 'memory-upkeep': openMemoryUpkeep(m, ctx); return;
    case 'memory-export': exportMemoryMd(m, ctx); return;
    case 'memory-import': importMemoryMd(m, ctx); return;
    case 'identity-user': editSharedUser(m, ctx); return;
    case 'identity-approval': pickIdentityApproval(m, ctx); return;
    case 'pause-bot': togglePauseBot(m, ctx); return;
    case 'pause-all': togglePauseAll(m, ctx); return;
    case 'answer-secret': answerFirstSecret(m, ctx); return;
    case 'chains': openChains(m, ctx); return;
    case 'chats': openChatsOverlay(m, ctx); return;
    case 'prev-chat': cycleChat(m, -1, ctx); return;
    case 'next-chat': cycleChat(m, 1, ctx); return;
    case 'chat-tasks': openChatTasksOverlay(m, ctx); return;
    case 'cancel-message': {
      const b = selectedBlock(m);
      const rec = b && m.features.messagingV2 ? m.agentMessages.find((r) => r.senderMessageId === b.msgId) : undefined;
      if (!rec) { toast(m, 'Select a bot message card first ([ ]).', 'info'); return; }
      cancelMessage(m, rec.id, ctx); return;
    }
    case 'answer-question': {
      const b = selectedBlock(m);
      const rec = (b ? m.agentMessages.find((r) => r.intent === 'question' && (r.targetMessageId === b.msgId || r.replyMessageId === b.msgId || r.senderMessageId === b.msgId)) : undefined) ?? m.agentMessages.filter((r) => r.intent === 'question' && r.toAgentId === m.openId && isLive(r)).at(-1);
      if (!rec) { toast(m, 'No bot is waiting on an answer here.', 'info'); return; }
      answerQuestion(m, rec, ctx); return;
    }
    case 'browser-view': {
      const id = agent?.id;
      if (!id) { toast(m, 'Pick a bot first.', 'info'); return; }
      openViewer(m, ctx, id);
      return;
    }
    case 'attach-pane':
      m.attachPane = !m.attachPane;
      if (m.attachPane && (layout(m).right?.w ?? 0) < 70 && !layout(m).attach) toast(m, 'The attach pane needs a wider terminal (about 130 columns).', 'info');
      if (m.attachPane) run(ctx, ctx.api.tasks(), (m, t) => { m.panels.tasks = asList(t); }, () => {});
      return;
    case 'theme': setTheme(m, nextTheme(m), ctx); return;
    case 'focus-next': cycleFocus(m, 1); return;
    case 'focus-prev': cycleFocus(m, -1); return;
    case 'reconnect': ctx.reconnectNow(); return;
    case 'server': serverForm(m, ctx); return;
    case 'notify': {
      const order = ['off', 'bell', 'osc', 'all'] as const;
      m.cfg = { ...m.cfg, notify: order[(order.indexOf(m.cfg.notify) + 1) % order.length] };
      ctx.saveConfig(m.cfg);
      toast(m, `Notifications: ${m.cfg.notify}`, 'ok');
      return;
    }
    case 'update-auto': {
      const order = ['apply', 'notify', 'off'] as const;
      const cur = m.cfg.autoUpdate ?? 'apply';
      const next = order[(order.indexOf(cur) + 1) % order.length];
      m.cfg = { ...m.cfg, autoUpdate: next };
      ctx.saveConfig(m.cfg);
      toast(m, `Auto-update: ${next}`, 'ok');
      return;
    }
    case 'update-channel': {
      const next = m.cfg.updateChannel === 'latest' ? 'stable' : 'latest';
      m.cfg = { ...m.cfg, updateChannel: next };
      ctx.saveConfig(m.cfg);
      toast(m, `Update channel: ${next}`, 'ok');
      return;
    }
    case 'stop': if (!stop(m, ctx)) toast(m, 'Nothing is running.', 'info'); return;
  }
  if (a.startsWith('view-')) {
    const v = a.slice(5) as View;
    if (!VIEWS.includes(v)) return;
    if (v === 'identity' && !m.features.identity) { toast(m, 'This server has no bot identity files. Update Maestro to use 8 Identity.', 'info'); return; }
    if (!m.openId && v !== 'chat' && m.botCursor) openAgent(m, m.botCursor, ctx, false);
    m.view = v;
    m.panels.idx = 0; m.panels.scroll = 0;
    if (v === 'chat') { if (m.focus === 'bots' && m.cols < 100) m.focus = 'input'; }
    else { m.focus = 'chat'; clampPanel(m); loadPanel(m, ctx); } // asking for a panel puts the keys there (n, e, x… act on it)
    return;
  }
  if (a.startsWith('open:')) { openAgent(m, a.slice(5), ctx); return; }
  switch (a) {
    case 'new-agent': newBot(m, ctx); return;
    case 'edit-agent': if (agent) agentForm(m, ctx, agent); return;
    case 'rename-agent': if (agent) form(m, `Rename ${agent.name}`, [field('name', 'Name', agent.name)], (v) => {
      const name = v.name.trim(); if (!name) return; if (!writable(m)) return; m.overlays.pop();
      run(ctx, ctx.api.updateAgent(agent.id, { name }), (m, s) => { const i = m.agents.findIndex((x) => x.id === s.id); if (i >= 0) m.agents[i] = { ...m.agents[i], ...s }; toast(m, 'Renamed.', 'ok'); });
    }, 'rename'); return;
    case 'delete-agent': if (agent) confirm(m, `Delete ${agent.name}?`, `This deletes ${agent.name}'s chat history, tasks and routines on the server. It can't be undone.`, () => {
      if (!writable(m)) return;
      run(ctx, ctx.api.deleteAgent(agent.id), (m) => {
        m.agents = m.agents.filter((x) => x.id !== agent.id);
        pruneRoutesForThread(m, thread(agent.id));
        delete m.threads[thread(agent.id)];
        delete m.chat[thread(agent.id)];
        delete m.drafts[thread(agent.id)];
        delete m.chatTasks[thread(agent.id)];
        delete m.contextUsage[thread(agent.id)];
        for (const c of m.chats[agent.id] ?? []) {
          pruneRoutesForThread(m, c.threadId);
          delete m.threads[c.threadId];
          delete m.chat[c.threadId];
          delete m.drafts[c.threadId];
          delete m.chatTasks[c.threadId];
          delete m.contextUsage[c.threadId];
        }
        for (const [thId, snap] of Object.entries(m.contextUsage)) {
          if (snap?.agentId === agent.id || thId.startsWith(`${thread(agent.id)}:`)) {
            delete m.contextUsage[thId];
          }
        }
        delete m.chats[agent.id];
        delete m.local.selectedChat[agent.id];
        if (m.openId === agent.id) { m.openId = null; m.focus = 'bots'; }
        m.botCursor = firstVisible(m);
        toast(m, `Deleted ${agent.name}.`, 'ok');
      });
    }, true); return;
    case 'pin': if (agent) {
      const next = snapshotSidebarLocal(m.local);
      if (next.pins.includes(agent.id)) {
        next.pins = next.pins.filter((x) => x !== agent.id);
        if (next.primary === agent.id) next.primary = null;
        toast(m, `Unpinned ${agent.name}`, 'info');
      } else {
        next.pins.push(agent.id);
        toast(m, `Pinned ${agent.name}`, 'ok');
      }
      persistSidebarChange(m, next, ctx);
      ensureBotVisible(m);
    } return;
    case 'primary': if (agent) {
      const next = snapshotSidebarLocal(m.local);
      next.primary = next.primary === agent.id ? null : agent.id;
      if (next.primary) next.pins = [agent.id, ...next.pins.filter((x) => x !== agent.id)];
      persistSidebarChange(m, next, ctx);
      toast(m, next.primary ? `${agent.name} is your primary bot ★` : 'No primary bot.', 'ok');
    } return;
    case 'section': if (agent) pickSection(m, agent, ctx); return;
    case 'retry': {
      const u = lastUser(m);
      if (!u) { toast(m, 'Nothing to retry.', 'info'); return; }
      send(m, ctx, u.content); return;
    }
    case 'copy-last': {
      const r = lastReply(m);
      if (!r) { toast(m, 'No reply to copy yet.', 'info'); return; }
      ctx.copy(r.content); toast(m, 'Copied the last reply.', 'ok'); return;
    }
    case 'clear-chat': if (m.openId) { const id = m.openId; const cid = selectedChatId(m, id); const thId = threadForChat(id, cid); const name = agentById(m, id)?.name ?? 'this bot'; confirm(m, 'Clear chat history?', `Deletes every message in this chat with ${name} on the server.`, () => {
      if (!writable(m)) return;
      const req = cid === MAIN_CHAT_ID ? ctx.api.clear(id) : ctx.api.clear(id, cid);
      run(ctx, req, (m) => { pruneRoutesForThread(m, thId); const t = m.threads[thId]; if (t) { t.messages = []; t.hasMore = false; t.oldestId = null; } delete m.chatTasks[thId]; delete m.contextUsage[thId]; if (cid === MAIN_CHAT_ID) delete m.previews[id]; loadContextUsage(m, id, thId, ctx); toast(m, 'Chat cleared.', 'ok'); });
    }, true); } return;
    case 'attach-file': form(m, 'Attach an image', [field('path', 'File path', '', { placeholder: '~/Pictures/screenshot.png', hint: 'png, jpg, gif or webp · up to 8 MB' })], (v) => { m.overlays.pop(); if (v.path.trim()) attachPath(m, v.path.trim(), ctx); }, 'attach'); return;
    case 'editor': {
      const id = m.openId;
      run(ctx, ctx.edit(m.input.text, 'md'), (m, text) => { if (text !== null && m.openId === id) { m.input = ed(text.replace(/\n$/, '')); m.focus = 'input'; } });
      return;
    }
    case 'new-task': if (m.openId) newTask(m, ctx); return;
    case 'new-routine': if (m.openId) newRoutine(m, ctx); return;
    case 'add-memory': form(m, 'Remember', [field('content', 'Fact', '', { multiline: true, placeholder: 'e.g. I prefer window seats' }), field('scope', 'Only for this bot? (y/n)', 'n'), ...(m.features.identity ? [field('type', 'Type', 'fact', { hint: MEMORY_TYPES.join(' · ') })] : [])], (v) => {
      if (!v.content.trim() || !writable(m)) return;
      const type = m.features.identity ? MEMORY_TYPES.find((t) => t === (v.type ?? '').trim().toLowerCase()) : undefined;
      if (m.features.identity && !type) { const o = m.overlays[m.overlays.length - 1]; if (o?.kind === 'form') o.error = `Type is one of: ${MEMORY_TYPES.join(', ')}.`; return; }
      m.overlays.pop();
      run(ctx, ctx.api.addMemory(v.content.trim(), /^y/i.test(v.scope) ? m.openId : null, type), (m) => { toast(m, 'Remembered.', 'ok'); if (m.view === 'memory') loadPanel(m, ctx); });
    }, 'save'); return;
  }
}

function serverForm(m: Model, ctx: Ctx) {
  form(m, 'Server', [field('url', 'Maestro server URL', m.conn.url, { placeholder: 'http://127.0.0.1:7777', hint: 'saved to your config' })], (v) => {
    let url = v.url.trim();
    if (!url) return;
    if (!/^https?:\/\//.test(url)) url = `http://${url}`;
    try { new URL(url); } catch { const o = m.overlays[m.overlays.length - 1]; if (o?.kind === 'form') o.error = 'That is not a valid URL.'; return; }
    m.overlays.pop();
    m.cfg = { ...m.cfg, server: url };
    ctx.saveConfig(m.cfg);
    ctx.connect(url);
  }, 'connect');
}

function newTask(m: Model, ctx: Ctx) {
  const id = m.openId!;
  form(m, 'New background task', [field('title', 'Title', '', { hint: 'optional' }), field('prompt', 'What should the bot do?', '', { multiline: true })], (v) => {
    if (!v.prompt.trim() || !writable(m)) return; m.overlays.pop();
    run(ctx, ctx.api.createTask(id, v.prompt.trim(), v.title.trim() || undefined), (m) => { toast(m, 'Task started.', 'ok'); m.view = 'tasks'; loadPanel(m, ctx); });
  }, 'start');
}
function newRoutine(m: Model, ctx: Ctx) {
  const id = m.openId!;
  const curChat = m.features.multipleChats ? routineChatLabel(m, id, selectedChatId(m, id)) : '';
  const fields: FormField[] = [
    field('name', 'Name'),
    field('cron', 'Schedule (cron)', '0 9 * * 1-5', { hint: 'min hour day month weekday · empty = no schedule (triggers only: T in Routines)' }),
    field('prompt', 'Prompt', '', { multiline: true }),
    ...(m.features.multipleChats ? [field('chat', 'Deliver to chat', curChat, { hint: 'Main chat or a chat title/id for this bot' })] : []),
  ];
  form(m, 'New routine', fields, (v) => {
    if (!v.name.trim() || !v.prompt.trim() || !writable(m)) return;
    let chatId: string | null | undefined = undefined;
    if (m.features.multipleChats && v.chat !== undefined) {
      const resolved = resolveRoutineChatInput(m, id, v.chat);
      if (!resolved.ok) { const o = m.overlays[m.overlays.length - 1]; if (o?.kind === 'form') o.error = resolved.error; return; }
      chatId = resolved.chatId;
    }
    run(ctx, ctx.api.createRoutine({ agentId: id, name: v.name.trim(), cron: v.cron.trim(), prompt: v.prompt, ...(chatId !== undefined ? { chatId } : {}) }), (m) => { m.overlays.pop(); toast(m, 'Routine saved.', 'ok'); m.view = 'routines'; loadPanel(m, ctx); }, (m, e) => { const o = m.overlays[m.overlays.length - 1]; if (o?.kind === 'form') o.error = errText(e); });
  }, 'save');
}

function runCode(m: Model, ctx: Ctx) {
  let b = selectedBlock(m);
  if (!b || b.kind !== 'code') {
    if (!m.openId) return;
    const g = currentChatGeom(m);
    const tr = g ? transcriptOf(m, m.openId, g.body.w) : null;
    b = tr ? [...tr.blocks].reverse().find((x) => x.kind === 'code') ?? null : null;
  }
  if (!b?.code) { toast(m, 'No code block to run. Select one with [ and ].', 'info'); return; }
  const lang = b.code.lang.toLowerCase();
  const code = b.code.code;
  let cmd: string;
  if (!lang || /^(sh|bash|shell|zsh|console)$/.test(lang)) cmd = code.split('\n').map((l) => l.replace(/^\$\s+/, '')).join('\n');
  else if (/^(py|python|python3)$/.test(lang)) cmd = `python3 - <<'TERMBOT_EOF'\n${code}\nTERMBOT_EOF`;
  else if (/^(js|javascript|node|mjs)$/.test(lang)) cmd = `node --input-type=module - <<'TERMBOT_EOF'\n${code}\nTERMBOT_EOF`;
  else if (/^(ts|typescript)$/.test(lang)) cmd = `npx --yes tsx - <<'TERMBOT_EOF'\n${code}\nTERMBOT_EOF`;
  else { toast(m, `Don't know how to run ${lang} code.`, 'info'); return; }
  m.input = ed(`run: ${cmd}`);
  m.focus = 'input';
  toast(m, 'Review the command, then enter sends it to the bot (its shell tool asks for approval as usual).', 'info');
}

// ---- input dispatch ------------------------------------------------------------------------------------
export function update(m: Model, ev: InputEvent, ctx: Ctx) {
  if (ev.type === 'focus') { m.termFocused = ev.focused; if (ev.focused && m.openId) { markRead(m, m.openId); markAgentRead(m, m.openId, ctx); } return; }
  if (ev.type === 'report') return report(m, ev);
  if (m.browser && !m.overlays.length) {
    if (ev.type === 'paste') return viewerPaste(m, ev.text, ctx);
    if (ev.type === 'mouse') return viewerMouse(m, ev, ctx);
    return viewerKey(m, ev.key, ctx);
  }
  if (ev.type === 'paste') return paste(m, ev.text);
  if (ev.type === 'mouse') return mouse(m, ev, ctx);
  return key(m, ev.key, ctx);
}

/** Replies to the terminal queries sent at start (cell size, SGR-pixel mouse support, device attributes). */
function report(m: Model, ev: Extract<InputEvent, { type: 'report' }>) {
  if (ev.kind === 'cellsize') { if (ev.w > 0 && ev.h > 0) m.termInfo.cell = { w: ev.w, h: ev.h }; }
  else if (ev.kind === 'mode') { if (ev.mode === 1016) m.termInfo.pixelMouse = ev.supported; }
  else m.termInfo.da1 = ev.attrs;
}

function paste(m: Model, text: string) {
  const o = m.overlays[m.overlays.length - 1];
  if (o?.kind === 'form') { const f = o.fields[o.idx]; f.value = insert(f.value, f.multiline ? text : text.replace(/\n/g, ' ')); return; }
  if (o?.kind === 'palette') { o.query = insert(o.query, text.replace(/\n/g, ' ')); o.idx = 0; return; }
  if (o) return;
  if (m.filter.active) { m.filter.text = insert(m.filter.text, text.replace(/\n/g, ' ')); return; }
  if (!m.openId) return;
  m.focus = 'input';
  m.view = 'chat';
  m.input = insert(m.input, text);
  m.composerPopup = { idx: 0, dismissed: null };
}

const DOUBLE_CLICK_MS = 400;
const KEEP_PALETTE_OPEN = new Set(['run-settings', 'pick-model', 'pick-context', 'pick-effort', 'theme']);
const NO_MOUSE_FOOTER_ACTIONS = new Set<Action>(['approve', 'panel-cancel']);

function dispatchContextAction(m: Model, ctxName: ReturnType<typeof keyCtx>, a: Action, ctx: Ctx) {
  if (ctxName === 'input') {
    if (a === 'escape') { m.focus = 'bots'; return; }
    if (a === 'send') { send(m, ctx); return; }
    if (a === 'newline') { m.input = insert(m.input, '\n'); return; }
    if (a === 'page-up' || a === 'page-down') { chatAction(m, a, ctx); return; }
    if (a === 'run-code') { runCode(m, ctx); return; }
    act(m, a, ctx);
    return;
  }
  if (ctxName === 'takeover') {
    if (a.startsWith('takeover-')) {
      const t = takeoverForOpen(m);
      if (t) takeoverAction(m, t, a.replace('takeover-', '') as TakeoverAction, ctx);
      return;
    }
    act(m, a, ctx);
    return;
  }
  if (ctxName === 'secret') {
    const r = pendingSecretForOpen(m);
    if (a === 'secret-answer') { if (r) answerSecret(m, r, ctx); return; }
    if (a === 'secret-decline') { if (r) declineSecret(m, r, ctx); return; }
    if (a === 'secret-later') { if (r) { m.dismissedSecrets.add(r.id); toast(m, 'Left pending. S answers it any time; the bot waits.', 'info'); } return; }
    act(m, a, ctx);
    return;
  }
  if (ctxName === 'approval') {
    const p = pendingForOpen(m);
    if (a === 'approve') { if (p) decideApproval(m, p, true, ctx); return; }
    if (a === 'deny') { if (p) decideApproval(m, p, false, ctx); return; }
    if (a === 'approve-bot') { if (p) decideApproval(m, p, true, ctx, 'agent'); return; }
    if (a === 'approve-all-bots') { if (p) decideApproval(m, p, true, ctx, 'global'); return; }
    if (a === 'approve-like') { if (p) decideLike(m, p, true, ctx); return; }
    if (a === 'deny-like') { if (p) decideLike(m, p, false, ctx); return; }
    if (a === 'later') { if (p) { m.dismissedApprovals.add(p.id); toast(m, 'Left pending. ^p shows every approval.', 'info'); } return; }
    act(m, a, ctx);
    return;
  }
  if (ctxName === 'bots') return botsAction(m, a, ctx);
  if (ctxName === 'chat') return chatAction(m, a, ctx);
  if (ctxName === 'panel') {
    if (a === 'palette' || a === 'help' || a === 'approvals' || a === 'attach-pane' || a === 'theme' || a === 'focus-next' || a === 'focus-prev' || a === 'run-settings') return act(m, a, ctx);
    return panelAction(m, a, ctx);
  }
}

function mouse(m: Model, ev: Extract<InputEvent, { type: 'mouse' }>, ctx: Ctx) {
  if (ev.action === 'wheelup' || ev.action === 'wheeldown') {
    if (m.overlays.length) {
      const o = m.overlays[m.overlays.length - 1];
      const d = ev.action === 'wheelup' ? -3 : 3;
      if (o.kind === 'help' || o.kind === 'detail') o.scroll = Math.max(0, o.scroll + d);
      else if (o.kind === 'chat-tasks' && o.detail) o.detailScroll = Math.max(0, o.detailScroll + d);
      else if (o.kind === 'palette' || o.kind === 'picker' || o.kind === 'approvals' || o.kind === 'chats' || o.kind === 'chat-tasks') {
        const listLen = o.kind === 'palette' ? filteredCommands(m, o.query.text).length
          : o.kind === 'picker' ? o.items.length
            : o.kind === 'approvals' ? m.approvals.length + (m.features.takeover ? m.takeovers.length : 0)
              : o.kind === 'chats' ? (o.items ?? chatsForAgent(m, o.agentId)).length
                : sortedTasksForThread(m, o.threadId).length;
        o.idx = Math.max(0, Math.min(Math.max(0, listLen - 1), o.idx + Math.sign(d)));
      }
      return;
    }
    const L = layout(m);
    const inside = (r: { x: number; y: number; w: number; h: number } | null) => !!r && ev.x >= r.x && ev.x < r.x + r.w && ev.y >= r.y && ev.y < r.y + r.h;
    const d = ev.action === 'wheelup' ? -1 : 1;
    if (inside(L.left)) {
      const bl = botsLayout(m, botsListWidth(m));
      const h = botsListHeight(m);
      let next = m.botScroll + d * 3;
      if (d < 0 && m.botScroll > 0 && m.botScroll <= bl.pinnedHeight) next = Math.max(0, Math.floor((m.botScroll - 1) / TILE_H) * TILE_H);
      else if (d > 0 && m.botScroll < bl.pinnedHeight) next = Math.min(bl.pinnedHeight, (Math.floor(m.botScroll / TILE_H) + 1) * TILE_H);
      m.botScroll = effectiveBotScroll(bl, next, h);
    }
    else if (inside(L.right)) {
      if (m.view === 'chat') chatScroll(m, -d * 3, ctx);
      else { const items = panelItems(m); m.panels.idx = stepPanelIdx(items, clampPanelIdx(items, m.panels.idx, 1), d); }
    }
    return;
  }
  if (ev.action !== 'down' || ev.button !== 0) return;
  const hit = view(m).hits.hitTest(ev.x, ev.y);
  if (!hit) return;
  const h = hit.action;
  switch (h.kind) {
    case 'overlay-backdrop': overlayKey(m, mkKey('escape'), ctx); return;
    case 'overlay-box': return;
    case 'overlay-confirm':
      if (h.choice === 'yes') overlayKey(m, mkKey('y', {}, 'y'), ctx);
      else if (h.choice === 'no') overlayKey(m, mkKey('n', {}, 'n'), ctx);
      else overlayKey(m, mkKey('escape'), ctx);
      return;
    case 'overlay-form-field': {
      const o = m.overlays[m.overlays.length - 1];
      if (o?.kind === 'form') o.idx = Math.max(0, Math.min(o.fields.length - 1, h.idx));
      return;
    }
    case 'overlay-row': {
      const o = m.overlays[m.overlays.length - 1];
      if (!o || o.kind !== h.overlayKind) return;
      if (h.immediate) {
        o.idx = h.idx;
        m.lastClick = undefined;
        overlayKey(m, mkKey('enter'), ctx);
        return;
      }
      const clickId = `overlay:${o.kind}:${h.idx}`;
      const wasSel = o.idx === h.idx;
      const dbl = !!m.lastClick && m.lastClick.id === clickId && (m.now - m.lastClick.at) < DOUBLE_CLICK_MS;
      o.idx = h.idx;
      if (wasSel || dbl) { m.lastClick = undefined; overlayKey(m, mkKey('enter'), ctx); }
      else m.lastClick = { at: m.now, id: clickId };
      return;
    }
    case 'tab': act(m, `view-${h.view}`, ctx); return;
    case 'bot': m.botCursor = h.agentId; openAgent(m, h.agentId, ctx, true); return;
    case 'bots-area': m.focus = 'bots'; return;
    case 'header-model': act(m, 'run-settings', ctx); return;
    case 'header-chats': act(m, 'chats', ctx); return;
    case 'header-tasks': case 'task-strip': act(m, 'chat-tasks', ctx); return;
    case 'header-approvals': act(m, 'approvals', ctx); return;
    case 'chat-input': if (m.openId) m.focus = 'input'; return;
    case 'chat-body': if (m.openId) m.focus = 'chat'; return;
    case 'panel-row': {
      if (h.immediate) {
        m.focus = 'chat';
        m.panels.idx = h.idx;
        m.lastClick = undefined;
        panelAction(m, 'open', ctx);
        return;
      }
      const clickId = `panel:${m.view}:${h.key}`;
      const wasSel = m.focus === 'chat' && m.panels.idx === h.idx;
      const dbl = !!m.lastClick && m.lastClick.id === clickId && (m.now - m.lastClick.at) < DOUBLE_CLICK_MS;
      m.focus = 'chat';
      m.panels.idx = h.idx;
      if (wasSel || dbl) { m.lastClick = undefined; panelAction(m, 'open', ctx); }
      else m.lastClick = { at: m.now, id: clickId };
      return;
    }
    case 'footer-hint': if (!NO_MOUSE_FOOTER_ACTIONS.has(h.action)) dispatchContextAction(m, keyCtx(m), h.action, ctx); return;
  }
}

function key(m: Model, k: Key, ctx: Ctx) {
  if (m.toast && k.id !== 'ctrl+c') m.toast = m.now - m.toast.at > 1500 ? null : m.toast;
  // Before the first connection only a few keys mean anything.
  if (!m.conn.everOnline && m.conn.state !== 'online') {
    if (m.overlays.length) return overlayKey(m, k, ctx);
    if (k.id === 'q' || k.id === 'ctrl+c' || k.id === 'escape') { ctx.quit(m.conn.state === 'incompatible' ? 2 : 1); return; }
    if (k.id === 'r') ctx.reconnectNow();
    if (k.id === 's') serverForm(m, ctx);
    return;
  }
  if (k.id === 'ctrl+c') return ctrlC(m, ctx);
  // ESC and the next key can arrive in one read when we were busy (a big render, a slow terminal link):
  // the terminal can't tell that apart from alt+key. An unbound alt+char is ESC followed by that char.
  const alt = /^alt\+(.)$/u.exec(k.id);
  if (alt && !isBound(k.id)) { key(m, mkKey('escape'), ctx); key(m, printable(alt[1]), ctx); return; }
  m.quitArmedAt = 0;
  if (m.overlays.length) return overlayKey(m, k, ctx);
  if (m.filter.active) return filterKey(m, k, ctx);
  const ctxName = keyCtx(m);
  if (ctxName === 'input') {
    const pop = activeComposerPopup(m);
    if (pop) {
      if (k.id === 'up' || k.id === 'ctrl+p') {
        m.composerPopup = { idx: (pop.idx - 1 + pop.items.length) % pop.items.length, dismissed: null };
        return;
      }
      if (k.id === 'down' || k.id === 'ctrl+n') {
        m.composerPopup = { idx: (pop.idx + 1) % pop.items.length, dismissed: null };
        return;
      }
      const exactSlash = k.id === 'enter'
        && pop.trigger.kind === 'slash'
        && KNOWN_SLASH_CMDS.has(m.input.text.trim().toLowerCase());
      if ((k.id === 'tab' || k.id === 'enter') && !exactSlash) {
        const applied = applyComposerCompletion(m.input.text, pop.trigger, pop.items[pop.idx].insertText);
        m.input = ed(applied.text);
        m.input.cursor = applied.cursor;
        m.composerPopup = { idx: 0, dismissed: null };
        m.histIdx = null;
        return;
      }
      if (k.id === 'escape') {
        m.composerPopup = { idx: 0, dismissed: { start: pop.trigger.start, kind: pop.trigger.kind } };
        return;
      }
    }
  }
  const typing = ctxName === 'input' || ctxName === 'approval' || ctxName === 'takeover' || ctxName === 'secret';
  const globalA = lookup('global', k.id);
  if (globalA && !(typing && k.id === 'tab' && false)) return act(m, globalA, ctx);
  if (ctxName === 'panel') {
    const pa = lookup('panel', k.id, m.view);
    if (pa) return panelAction(m, pa, ctx);
  }
  if (!typing) { const na = lookupNotTyping(k.id); if (na) return act(m, na, ctx); }
  const a = lookup(ctxName, k.id, m.view);
  if (ctxName === 'input') return inputKey(m, k, a, ctx);
  if (!a) return;
  if (ctxName === 'takeover') {
    const t = takeoverForOpen(m);
    if (t) takeoverAction(m, t, a.replace('takeover-', '') as TakeoverAction, ctx);
    return;
  }
  if (ctxName === 'secret') {
    const r = pendingSecretForOpen(m);
    if (!r) return;
    if (a === 'secret-answer') answerSecret(m, r, ctx);
    else if (a === 'secret-decline') declineSecret(m, r, ctx);
    else if (a === 'secret-later') { m.dismissedSecrets.add(r.id); toast(m, 'Left pending. S answers it any time; the bot waits.', 'info'); }
    return;
  }
  if (ctxName === 'approval') {
    const p = pendingForOpen(m);
    if (!p) return;
    if (a === 'approve') decideApproval(m, p, true, ctx);
    else if (a === 'deny') decideApproval(m, p, false, ctx);
    else if (a === 'approve-bot') decideApproval(m, p, true, ctx, 'agent');
    else if (a === 'approve-all-bots') decideApproval(m, p, true, ctx, 'global');
    else if (a === 'approve-like') decideLike(m, p, true, ctx);
    else if (a === 'deny-like') decideLike(m, p, false, ctx);
    else if (a === 'later') { m.dismissedApprovals.add(p.id); toast(m, 'Left pending. ^p shows every approval.', 'info'); }
    return;
  }
  if (ctxName === 'bots') return botsAction(m, a, ctx);
  if (ctxName === 'chat') return chatAction(m, a, ctx);
  if (ctxName === 'panel') return panelAction(m, a, ctx);
}

function ctrlC(m: Model, ctx: Ctx) {
  if (m.overlays.length) { m.overlays.pop(); m.quitArmedAt = m.now; return; }
  if (stop(m, ctx)) { m.quitArmedAt = m.now; return; }
  if (m.focus === 'input' && m.input.text) { m.input = ed(); m.quitArmedAt = m.now; toast(m, 'Cleared. ^c again to quit.', 'info'); return; }
  if (m.filter.active || m.filter.text.text) { m.filter = { active: false, text: ed() }; m.quitArmedAt = m.now; return; }
  if (m.quitArmedAt && m.now - m.quitArmedAt < 1500) { ctx.quit(0); return; }
  m.quitArmedAt = m.now;
  toast(m, 'Press ^c again to quit.', 'info');
}

function botsAction(m: Model, a: Action, ctx: Ctx) {
  switch (a) {
    case 'up': case 'down': case 'left': case 'right': case 'top': case 'bottom': moveBot(m, a); return;
    case 'open': if (m.botCursor) openAgent(m, m.botCursor, ctx); return;
    case 'filter': m.filter = { active: true, text: m.filter.text }; return;
    default: act(m, a, ctx);
  }
}

function filterKey(m: Model, k: Key, ctx: Ctx) {
  const visibleIds = () => botsLayout(m, botsListWidth(m)).entries.map((e) => e.id);
  if (k.id === 'escape') { m.filter = { active: false, text: ed() }; ensureBotVisible(m); return; }
  if (k.id === 'enter') {
    m.filter.active = false;
    const ids = visibleIds();
    const id = ids.includes(m.botCursor ?? '') ? m.botCursor : ids[0];
    m.filter.text = ed();
    if (id) openAgent(m, id, ctx);
    return;
  }
  if (k.id === 'up' || k.id === 'down' || k.id === 'ctrl+n' || k.id === 'ctrl+p') { moveBot(m, k.id === 'up' || k.id === 'ctrl+p' ? 'up' : 'down'); return; }
  const e = editKey(m.filter.text, k.id, k.text);
  if (e) { m.filter.text = e; const ids = visibleIds(); if (!ids.includes(m.botCursor ?? '')) m.botCursor = ids[0] ?? m.botCursor; m.botScroll = 0; ensureBotVisible(m); }
}

function chatAction(m: Model, a: Action, ctx: Ctx) {
  const g = currentChatGeom(m);
  const page = Math.max(1, (g?.body.h ?? 10) - 2);
  switch (a) {
    case 'escape': m.focus = 'bots'; if (m.openId) chatOf(m, activeThread(m)!).sel = null; return;
    case 'up': return chatScroll(m, 1, ctx);
    case 'down': return chatScroll(m, -1, ctx);
    case 'page-up': return chatScroll(m, page, ctx);
    case 'page-down': return chatScroll(m, -page, ctx);
    case 'half-up': return chatScroll(m, Math.ceil(page / 2), ctx);
    case 'half-down': return chatScroll(m, -Math.ceil(page / 2), ctx);
    case 'top': if (m.openId) { chatScroll(m, 1e9, ctx); loadOlder(m, m.openId, ctx); } return;
    case 'bottom': if (m.openId) { const cs = chatOf(m, activeThread(m)!); cs.scroll = 0; cs.sel = null; } return;
    case 'prev-block': return selectBlock(m, -1);
    case 'next-block': return selectBlock(m, 1);
    case 'toggle-block': {
      const b = selectedBlock(m);
      if (!b || !m.openId) { selectBlock(m, -1); return; }
      if (b.kind === 'tool' || b.kind === 'agent' || b.hasRecalled) { const cs = chatOf(m, activeThread(m)!); cs.expanded = { ...cs.expanded, [b.msgId]: !cs.expanded[b.msgId] }; }
      else m.overlays.push({ kind: 'detail', title: b.kind === 'code' ? `Code (${b.code?.lang || 'text'})` : 'Message', text: b.kind === 'code' ? b.text : b.text, markdown: b.kind === 'message', scroll: 0 });
      return;
    }
    case 'copy-block': { const b = selectedBlock(m); if (!b) return act(m, 'copy-last', ctx); ctx.copy(b.text); toast(m, `Copied ${b.kind === 'code' ? 'code' : b.kind === 'tool' ? 'tool output' : 'message'}.`, 'ok'); return; }
    case 'pager': { const b = selectedBlock(m) ?? (() => { const r = lastReply(m); return r ? { text: r.content } : null; })(); if (b) run(ctx, ctx.page(b.text)); return; }
    case 'run-code': return runCode(m, ctx);
    case 'focus-input': m.focus = 'input'; return;
    default: act(m, a, ctx);
  }
}

function inputKey(m: Model, k: Key, a: Action | null, ctx: Ctx) {
  switch (a) {
    case 'escape': m.focus = 'bots'; return;
    case 'send': return send(m, ctx);
    case 'newline': m.input = insert(m.input, '\n'); return;
    case 'page-up': case 'page-down': return chatAction(m, a, ctx);
    case 'run-code': return runCode(m, ctx);
    case 'editor': case 'attach-file': return act(m, a, ctx);
  }
  if (k.id === 'up' || k.id === 'down') {
    const v = vertical(m.input, k.id === 'up' ? -1 : 1);
    if (v) { m.input = v; return; }
    history(m, k.id === 'up' ? -1 : 1);
    return;
  }
  // "end to jump down" (shown under a scrolled transcript) works from the composer once the cursor is
  // already at the end of the text, so it never fights normal line editing.
  if ((k.id === 'end' || k.id === 'ctrl+end') && (k.id === 'ctrl+end' || m.input.cursor === m.input.text.length)) return chatAction(m, 'bottom', ctx);
  const e = editKey(m.input, k.id, k.text, true);
  if (e) {
    m.input = e;
    m.histIdx = null;
    const nextTrig = detectComposerTrigger(e.text, e.cursor, m.agents);
    const dis = m.composerPopup.dismissed;
    const keepDis = dis && nextTrig && dis.start === nextTrig.start && dis.kind === nextTrig.kind ? dis : null;
    m.composerPopup = { idx: 0, dismissed: keepDis };
  }
}

function history(m: Model, dir: -1 | 1) {
  const h = m.local.history;
  if (!h.length) return;
  if (m.histIdx === null) { if (dir > 0) return; m.histDraft = m.input.text; m.histIdx = h.length; }
  const n = m.histIdx + dir;
  if (n < 0) return;
  if (n >= h.length) { m.histIdx = null; m.input = ed(m.histDraft); return; }
  m.histIdx = n;
  m.input = ed(h[n]);
}

const TYPE_HINT: Record<MemoryType, string> = { fact: 'stable facts', preference: 'how you like things done', workstream: 'ongoing projects', journal: 'dated notes (newest 5 in the prompt)' };

/** Edit one identity file in $EDITOR and save it with the server's conflict check (baseHash). */
function editIdentity(m: Model, ctx: Ctx, agentId: string, f: IdentityFile) {
  run(ctx, ctx.edit(f.content, 'md'), (m, text) => {
    if (text === null) return;
    if (text === f.content) return void toast(m, 'No changes.', 'info');
    saveIdentity(m, ctx, agentId, f.file, text, f.hash);
  });
}

function saveIdentity(m: Model, ctx: Ctx, agentId: string, file: string, text: string, baseHash: string | undefined) {
  saveWithConflict(m, ctx, {
    label: file,
    text,
    baseHash,
    save: (content, hash) => ctx.api.putIdentity(agentId, file, content, hash),
  });
}

/** n: a template picker first (servers with identity), then the usual form. */
function newBot(m: Model, ctx: Ctx) {
  if (!m.features.identity || !m.templates.length) return agentForm(m, ctx);
  const items = [{ label: 'Blank bot', value: '', hint: 'your own instructions' }, ...m.templates.map((t) => ({ label: `${t.avatar ? `${t.avatar} ` : ''}${t.name}`, value: t.id, hint: t.title }))];
  m.overlays.push({ kind: 'picker', title: 'New bot: start from a template', note: 'A template gives the bot its soul, rules and skills. Edit them any time in 8 Identity.', idx: 0, items, pick: (id) => {
    if (!id) return agentForm(m, ctx);
    const t = m.templates.find((x) => x.id === id)!;
    form(m, `New ${t.name}`, [field('name', 'Name', t.name), field('section', 'Section', '', { hint: `local to this terminal · default ${DEFAULT_SECTION}`, placeholder: DEFAULT_SECTION })], (v) => {
      const name = v.name.trim();
      if (!name) { const o = m.overlays[m.overlays.length - 1]; if (o?.kind === 'form') o.error = 'A name is needed.'; return; }
      if (!writable(m)) return;
      m.overlays.pop();
      const section = v.section.trim();
      run(ctx, ctx.api.createFromTemplate(t.id, name), (m, saved) => {
        if (!m.agents.some((x) => x.id === saved.id)) m.agents.push(saved);
        if (section && section !== DEFAULT_SECTION) {
          const nextSidebar = snapshotSidebarLocal(m.local);
          nextSidebar.sections[saved.id] = section;
          if (!nextSidebar.sectionOrder.includes(section)) nextSidebar.sectionOrder.push(section);
          persistSidebarChange(m, nextSidebar, ctx);
        }
        m.botCursor = saved.id; openAgent(m, saved.id, ctx); toast(m, `Created ${saved.name} from ${t.name}`, 'ok');
        ctx.persist();
      });
    }, 'create');
  } });
}

function panelAction(m: Model, a: Action, ctx: Ctx) {
  const items = panelItems(m);
  const curIdx = clampPanelIdx(items, m.panels.idx, 1);
  m.panels.idx = curIdx;
  const sel = items[curIdx];
  const v = m.view;
  switch (a) {
    case 'escape':
      if (v === 'files' && m.panels.files?.type === 'file') return panelAction(m, 'panel-up-dir', ctx);
      m.view = 'chat'; m.focus = m.cols >= 100 ? 'input' : 'input'; return;
    case 'up': if (v === 'files' && m.panels.files?.type === 'file') { m.panels.scroll = Math.max(0, m.panels.scroll - 1); return; } m.panels.idx = stepPanelIdx(items, curIdx, -1); return;
    case 'down': if (v === 'files' && m.panels.files?.type === 'file') { m.panels.scroll++; return; } m.panels.idx = stepPanelIdx(items, curIdx, 1); return;
    case 'panel-refresh': if (v === 'settings' && m.openId) loadRun(m, m.openId, ctx); loadPanel(m, ctx); return;
  }
  if (a === 'memory-type' || a === 'memory-scope') {
    if (v !== 'memory') return;
    if (a === 'memory-type') { const order = ['all', ...MEMORY_TYPES] as const; m.panels.memType = order[(order.indexOf(m.panels.memType) + 1) % order.length]; }
    else { const order = ['all', 'bot', 'shared'] as const; m.panels.memScope = order[(order.indexOf(m.panels.memScope) + 1) % order.length]; }
    m.panels.idx = 0; m.panels.scroll = 0;
    return;
  }
  if (!sel && a !== 'panel-new' && a !== 'panel-up-dir' && a !== 'memory-upkeep' && a !== 'memory-export' && a !== 'memory-import' && a !== 'memory-recall') return;
  switch (v) {
    case 'tasks':
      if (a === 'panel-new') return newTask(m, ctx);
      if (a === 'open') { m.overlays.push({ kind: 'detail', title: 'Task', text: sel.detail, markdown: true, scroll: 0 }); return; }
      if (a === 'panel-cancel') { if (!writable(m)) return; run(ctx, ctx.api.cancelTask(sel.key), (m, r) => { toast(m, r.ok ? 'Cancelled.' : 'It had already finished.', 'info'); loadPanel(m, ctx); }); }
      return;
    case 'routines': {
      const r = m.panels.routines?.find((x) => x.id === sel?.key);
      if (a === 'panel-new') return newRoutine(m, ctx);
      if (!r) return;
      if (a === 'open') { m.overlays.push({ kind: 'detail', title: r.name, text: sel.detail, markdown: true, scroll: 0 }); return; }
      if (!writable(m)) return;
      if (a === 'panel-toggle') run(ctx, ctx.api.updateRoutine(r.id, { enabled: !r.enabled }), (m) => { toast(m, r.enabled ? 'Paused.' : 'Enabled.', 'ok'); loadPanel(m, ctx); });
      if (a === 'panel-triggers') return openTriggers(m, ctx, r.id);
      if (a === 'panel-run') run(ctx, ctx.api.runRoutine(r.id), (m) => { toast(m, `Running ${r.name}…`, 'ok'); loadPanel(m, ctx); });
      if (a === 'panel-delete') confirm(m, `Delete routine ${r.name}?`, 'Its schedule and run history are removed.', () => run(ctx, ctx.api.deleteRoutine(r.id), (m) => { toast(m, 'Deleted.', 'ok'); loadPanel(m, ctx); }), true);
      if (a === 'panel-edit') {
        const fields: FormField[] = [
          field('name', 'Name', r.name),
          field('cron', 'Schedule (cron)', r.cron, { hint: 'empty = no schedule (triggers only)' }),
          field('prompt', 'Prompt', r.prompt, { multiline: true }),
          ...(m.features.multipleChats ? [field('chat', 'Deliver to chat', routineChatLabel(m, r.agentId, r.chatId), { hint: 'Main chat or a chat title/id for this bot' })] : []),
        ];
        form(m, `Edit ${r.name}`, fields, (vals) => {
          let chatId: string | null | undefined = undefined;
          if (m.features.multipleChats && vals.chat !== undefined) {
            const resolved = resolveRoutineChatInput(m, r.agentId, vals.chat);
            if (!resolved.ok) { const o = m.overlays[m.overlays.length - 1]; if (o?.kind === 'form') o.error = resolved.error; return; }
            chatId = resolved.chatId;
          }
          run(ctx, ctx.api.updateRoutine(r.id, { name: vals.name.trim(), cron: vals.cron.trim(), prompt: vals.prompt, ...(chatId !== undefined ? { chatId } : {}) }), (m) => { m.overlays.pop(); toast(m, 'Saved.', 'ok'); loadPanel(m, ctx); }, (m, e) => { const o = m.overlays[m.overlays.length - 1]; if (o?.kind === 'form') o.error = errText(e); });
        });
      }
      return;
    }
    case 'memory': {
      if (a === 'panel-new') return act(m, 'add-memory', ctx);
      if (a === 'memory-upkeep') return openMemoryUpkeep(m, ctx);
      if (a === 'memory-export') return exportMemoryMd(m, ctx);
      if (a === 'memory-import') return importMemoryMd(m, ctx);
      if (a === 'memory-recall') return toggleMemoryRecall(m, ctx);
      const mem = m.panels.memory?.find((x) => x.id === sel?.key);
      if (!mem) return;
      if (a === 'open') { m.overlays.push({ kind: 'detail', title: `Memory${mem.type ? ` · ${mem.type}` : ''}`, text: mem.content, scroll: 0 }); return; }
      if (!writable(m)) return;
      const changed = (what: string) => (m: Model) => { toast(m, what, 'ok'); loadPanel(m, ctx); };
      if (a === 'panel-delete') confirm(m, 'Forget this?', mem.content.slice(0, 200), () => run(ctx, ctx.api.deleteMemory(mem.id), changed('Forgotten.')), true);
      if (a === 'panel-edit') run(ctx, ctx.edit(mem.content, 'md'), (m, text) => { if (text?.trim()) run(ctx, ctx.api.editMemory(mem.id, text.trim()), changed('Saved.')); });
      if (a === 'memory-set-type') {
        if (!m.features.identity) return void toast(m, 'This server has untyped memory. Update Maestro for fact / preference / workstream / journal.', 'info');
        const items = MEMORY_TYPES.map((t) => ({ label: t, value: t, hint: t === mem.type ? 'current' : TYPE_HINT[t] }));
        m.overlays.push({ kind: 'picker', title: 'Memory type', idx: Math.max(0, items.findIndex((i) => i.hint === 'current')), items, pick: (t) => run(ctx, ctx.api.patchMemory(mem.id, { type: t as MemoryType }), changed(`Now a ${t}.`)) });
      }
      if (a === 'memory-move') {
        if (!m.features.identity) return void toast(m, 'This server has no per-bot memory scope. Update Maestro.', 'info');
        const to: string | null = mem.agentId ? null : m.openId; // null = shared with every bot
        if (!mem.agentId && !to) return void toast(m, 'Open a bot first: it becomes the owner of this memory.', 'info');
        run(ctx, ctx.api.patchMemory(mem.id, { agentId: to }), changed(to ? `Only ${agentById(m, to)?.name ?? 'this bot'} sees it now.` : 'Shared with every bot.'));
      }
      return;
    }
    case 'skills': {
      const id = m.openId, scoped = m.features.identity && !!id;
      const reload = (what: string) => (m: Model) => { toast(m, what, 'ok'); loadPanel(m, ctx); };
      if (a === 'panel-new') return form(m, 'New skill', [field('name', 'Name', '', { hint: 'letters, digits, - and _' }), field('description', 'Description'), ...(scoped ? [field('own', 'Only for this bot? (y/n)', 'y', { hint: 'n = shared with every bot' })] : [])], (vals) => {
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(vals.name.trim())) { const o = m.overlays[m.overlays.length - 1]; if (o?.kind === 'form') o.error = 'Use letters, digits, - and _ (max 64).'; return; }
        const own = scoped && !/^n/i.test(vals.own ?? 'y');
        m.overlays.pop();
        run(ctx, ctx.edit(`# ${vals.name.trim()}\n\nSteps the bot should follow…\n`, 'md'), (m, body) => {
          const text = body ?? `# ${vals.name.trim()}\n`;
          run(ctx, own ? ctx.api.saveBotSkill(id!, vals.name.trim(), vals.description.trim(), text) : ctx.api.saveSkill(vals.name.trim(), vals.description.trim(), text), reload(own ? 'Skill saved for this bot.' : 'Skill saved.'));
        });
      }, 'next');
      const s = m.panels.skills?.find((x) => x.name === sel?.key);
      if (!s) return;
      if (a === 'open') { m.overlays.push({ kind: 'detail', title: `${s.name}${s.scope ? ` · ${s.scope === 'bot' ? 'this bot' : 'shared'}` : ''}`, text: s.body, markdown: true, scroll: 0 }); return; }
      if (!writable(m)) return;
      const own = scoped && s.scope === 'bot';
      if (a === 'panel-toggle') {
        if (!scoped) return;
        if (own) return void toast(m, 'This is the bot\'s own skill: it is always on. x deletes it.', 'info');
        run(ctx, ctx.api.setSharedSkill(id!, s.name, s.enabled === false), reload(s.enabled === false ? `${s.name} is on for this bot.` : `${s.name} is off for this bot.`));
        return;
      }
      if (a === 'panel-delete') confirm(m, `Delete skill ${s.name}?`, own ? 'Only this bot loses it.' : 'Bots can no longer load it.' + (scoped ? ' It is shared: every bot loses it. To only switch it off for this bot, press space.' : ''), () => run(ctx, own ? ctx.api.deleteBotSkill(id!, s.name) : ctx.api.deleteSkill(s.name), reload('Deleted.')), true);
      if (a === 'panel-edit') run(ctx, ctx.edit(s.body, 'md'), (m, body) => { if (body !== null) run(ctx, own ? ctx.api.saveBotSkill(id!, s.name, s.description, body) : ctx.api.saveSkill(s.name, s.description, body), reload(own || !scoped ? 'Saved.' : 'Saved (shared: every bot gets the change).')); });
      return;
    }
    case 'identity': {
      const id = m.openId, iv = m.panels.identity;
      if (!id || !iv) return;
      const row = sel?.key ?? '';
      const file = iv.files.find((x) => x.file === row);
      if (row === ':workspace' && (a === 'open' || a === 'identity-workspace')) {
        if (!writable(m)) return;
        const to = iv.config?.workspace === 'shared' ? 'own' : 'shared';
        run(ctx, ctx.api.patchAgentConfig(id, { workspace: to }), (m) => { toast(m, to === 'own' ? 'This bot now works in its own folder.' : 'This bot now shares the workspace folder with other bots.', 'ok'); loadPanel(m, ctx); });
        return;
      }
      if (row === ':prompt' || a === 'identity-prompt') {
        run(ctx, ctx.api.prompt(id), (m, p) => { m.overlays.push({ kind: 'detail', title: `System prompt · ${p.chars.toLocaleString('en-US')} chars${p.truncated ? ' · cut' : ''}`, text: p.text, scroll: 0 }); });
        return;
      }
      if (row === ':shared-user') {
        if (a === 'identity-history') return openIdentityHistory(m, ctx, { scope: 'shared' });
        if (a === 'open' || a === 'panel-edit') { if (writable(m)) editSharedUser(m, ctx); return; }
        return;
      }
      if (row === ':approval') {
        if (a === 'open' || a === 'panel-edit') { if (writable(m)) pickIdentityApproval(m, ctx); return; }
        return;
      }
      if (!file) return;
      if (a === 'identity-history') return openIdentityHistory(m, ctx, { scope: 'bot', agentId: id, file: file.file });
      if (a === 'open') { m.overlays.push({ kind: 'detail', title: `${file.file} · ${file.title}`, text: file.content || `(empty)\n\n${file.purpose}`, markdown: true, scroll: 0 }); return; }
      if (!writable(m)) return;
      if (a === 'panel-edit') return editIdentity(m, ctx, id, file);
      if (a === 'panel-delete') {
        if (file.required) return void toast(m, `${file.file} can't be deleted. e edits it.`, 'info');
        if (!file.exists) return void toast(m, `${file.file} doesn't exist yet. e writes it.`, 'info');
        confirm(m, `Remove ${file.file}?`, 'The bot goes back to having none (or the shared one). The last 20 versions are kept in its history folder.', () => run(ctx, ctx.api.deleteIdentity(id, file.file), (m) => { toast(m, `${file.file} removed.`, 'ok'); loadPanel(m, ctx); }), true);
      }
      return;
    }
    case 'files': {
      const cur = m.panels.filesPath;
      const view = m.panels.files;
      if (a === 'panel-up-dir') {
        if (cur === '.' || cur === '') return;
        m.panels.filesPath = cur.includes('/') ? cur.slice(0, cur.lastIndexOf('/')) || '.' : '.';
        m.panels.idx = 0; m.panels.scroll = 0; loadPanel(m, ctx); return;
      }
      const saveFileText = (dir: string, name: string, text: string, overwrite: boolean, okMsg: string, onDone?: (m: Model) => void) => {
        if (!writable(m)) return;
        const safe = isSafeTextContent(text);
        if (!safe.ok) { toast(m, safe.reason, 'error'); return; }
        run(ctx, ctx.api.uploadFile({ dir, name, dataBase64: Buffer.from(text, 'utf8').toString('base64'), overwrite }), (m) => {
          toast(m, okMsg, 'ok');
          if (onDone) onDone(m);
          else loadPanel(m, ctx);
        });
      };
      const editLoadedFile = (fileView: Extract<NonNullable<Model['panels']['files']>, { type: 'file' }>) => {
        const editable = canEditWorkspaceFile(fileView);
        if (!editable.ok) { toast(m, editable.reason, 'error'); return; }
        const parts = splitDirAndName(fileView.path);
        if (!parts.ok) { toast(m, parts.error, 'error'); return; }
        const { dir, name } = parts.value;
        run(ctx, ctx.edit(fileView.content, extOf(name)), (m, text) => {
          if (text === null || text === fileView.content) return;
          saveFileText(dir, name, text, true, `Saved ${name}.`);
        });
      };
      if (a === 'panel-new') {
        if (!writable(m)) return;
        const targetDirRes = view?.type === 'file' ? splitDirAndName(view.path) : null;
        const targetDirRaw = targetDirRes?.ok ? targetDirRes.value.dir : (cur || '.');
        const dirCheck = validateWorkspacePath(targetDirRaw);
        if (!dirCheck.ok) { toast(m, dirCheck.error, 'error'); return; }
        const dir = dirCheck.value;
        form(m, 'New workspace file', [
          field('name', 'File name', '', { placeholder: 'notes.md', hint: `in ${dir} · no / or ..` }),
          field('content', 'Content', '', { multiline: true, hint: 'optional · ^o opens $EDITOR' }),
        ], (vals) => {
          const top = m.overlays[m.overlays.length - 1];
          const nameCheck = validateFileName(vals.name);
          if (!nameCheck.ok) { if (top?.kind === 'form') top.error = nameCheck.error; return; }
          const textCheck = isSafeTextContent(vals.content);
          if (!textCheck.ok) { if (top?.kind === 'form') top.error = textCheck.reason; return; }
          if (!writable(m)) return;
          m.overlays.pop();
          saveFileText(dir, nameCheck.value, vals.content, false, `Created ${nameCheck.value}.`);
        }, 'create');
        return;
      }
      if (!view) return;
      if (view.type === 'file') {
        if (a === 'panel-edit') {
          if (!writable(m)) return;
          editLoadedFile(view);
          return;
        }
        if (a === 'panel-delete') {
          if (!writable(m)) return;
          const parts = splitDirAndName(view.path);
          if (!parts.ok) { toast(m, parts.error, 'error'); return; }
          const { dir } = parts.value;
          const delPath = view.path;
          confirm(m, `Delete ${delPath}?`, 'The file is deleted from the workspace.', () => {
            if (!writable(m)) return;
            run(ctx, ctx.api.deleteFile(delPath), (m) => {
              toast(m, 'Deleted.', 'ok');
              m.panels.filesPath = dir;
              m.panels.idx = 0; m.panels.scroll = 0;
              loadPanel(m, ctx);
            });
          }, true);
        }
        return;
      }
      if (!sel) return;
      const entry = view.entries.find((e) => e.name === sel.key);
      if (!entry) return;
      const p = cur === '.' ? sel.key : `${cur}/${sel.key}`;
      if (a === 'open') { m.panels.filesPath = p; m.panels.idx = 0; m.panels.scroll = 0; loadPanel(m, ctx); return; }
      if (a === 'panel-edit') {
        if (!writable(m)) return;
        if (entry.dir) { toast(m, 'Folders cannot be edited. Press enter to open.', 'info'); return; }
        const parts = splitDirAndName(p);
        if (!parts.ok) { toast(m, parts.error, 'error'); return; }
        run(ctx, ctx.api.workspace(p), (m, loaded) => {
          if (loaded.type !== 'file') { toast(m, 'Not a regular file.', 'error'); return; }
          editLoadedFile(loaded);
        });
        return;
      }
      if (a === 'panel-delete' && writable(m)) {
        const parts = splitDirAndName(p);
        if (!parts.ok) { toast(m, parts.error, 'error'); return; }
        confirm(m, `Delete ${p}${entry.dir ? '/' : ''}?`, entry.dir ? 'Only empty folders can be deleted from the workspace.' : 'The file is deleted from the workspace.', () => {
          if (!writable(m)) return;
          run(ctx, ctx.api.deleteFile(p), (m) => { toast(m, 'Deleted.', 'ok'); loadPanel(m, ctx); });
        }, true);
      }
      return;
    }
    case 'settings': {
      if (sel?.key.startsWith(':bot-')) {
        const bot = openOrToast(m);
        if (!bot) return;
        if (sel.key === ':bot-model' && (a === 'open' || a === 'panel-model' || a === 'panel-provider')) { pickModel(m, bot, ctx); return; }
        if (sel.key === ':bot-context' && a === 'open') { pickContext(m, bot, ctx); return; }
        if (sel.key === ':bot-effort' && a === 'open') { pickEffort(m, bot, ctx); return; }
        if (sel.key === ':bot-scope' && a === 'open') {
          const r = m.runSettings[bot.id];
          if (r?.layered) {
            r.scope = r.scope === 'chat' ? 'agent' : 'chat';
            refreshRunOverlays(m);
            toast(m, `Applies to: ${r.scope === 'chat' ? 'this chat only' : `${bot.name} (all chats)`}`, 'info');
          }
          return;
        }
        return;
      }
      if (sel?.key === ':mem-embeddings') {
        if (a === 'open') pickMemoryEmbeddings(m, ctx, () => loadPanel(m, ctx));
        return;
      }
      if (sel?.key === ':mem-helper') {
        if (a === 'open') editUpkeepHelperModel(m, ctx, {
          currentProvider: m.panels.memSettings?.helperModel?.provider ?? '',
          currentModel: m.panels.memSettings?.helperModel?.model ?? '',
          onSaved: () => loadPanel(m, ctx),
        });
        return;
      }
      if (sel?.key === ':upd-auto') {
        if (a === 'open') act(m, 'update-auto', ctx);
        return;
      }
      if (sel?.key === ':upd-channel') {
        if (a === 'open') act(m, 'update-channel', ctx);
        return;
      }
      if (sel?.key.startsWith(':open-')) {
        if (a === 'open') {
          const sc = SETTINGS_SCREENS.find((x) => x.key === sel.key);
          if (sc) act(m, sc.cmd, ctx);
        }
        return;
      }
      const prov = m.panels.providers?.providers.find((x) => x.id === sel?.key);
      if (!prov) return;
      if (!writable(m)) return;
      if (a === 'panel-provider' || a === 'open') run(ctx, ctx.api.putSettings({ provider: prov.id }), (m) => { toast(m, `Default provider: ${prov.label}`, 'ok'); loadPanel(m, ctx); run(ctx, ctx.api.health(), (m, h) => { m.conn.health = h; }, () => {}); });
      if (a === 'panel-model') {
        const models = (prov.models as string[] | undefined) ?? [];
        const setModel = (model: string) => run(ctx, ctx.api.putSettings({ model }), (m) => { toast(m, `Default model: ${model || 'provider default'}`, 'ok'); loadPanel(m, ctx); run(ctx, ctx.api.health(), (m, h) => { m.conn.health = h; }, () => {}); });
        run(ctx, ctx.api.providerModels(prov.id), (m, r) => {
          const list = Array.isArray(r) ? r : r.models ?? models;
          if (list.length) m.overlays.push({ kind: 'picker', title: `${prov.label} models`, items: [...list.slice(0, 200).map((x) => ({ label: x, value: x })), { label: 'Type a model name…', value: '\u0000custom' }], idx: 0, pick: (v) => {
            if (v === '\u0000custom') form(m, 'Model', [field('model', 'Model name', m.panels.settings?.model ?? '')], (vals) => { m.overlays.pop(); setModel(vals.model.trim()); });
            else setModel(v);
          } });
          else form(m, 'Model', [field('model', 'Model name', m.panels.settings?.model ?? '')], (vals) => { m.overlays.pop(); setModel(vals.model.trim()); });
        }, () => form(m, 'Model', [field('model', 'Model name', m.panels.settings?.model ?? '')], (vals) => { m.overlays.pop(); setModel(vals.model.trim()); }));
      }
      if (a === 'panel-key') {
        if (!prov.needsKey) { toast(m, `${prov.label} does not use an API key.`, 'info'); return; }
        form(m, `${prov.label} API key`, [field('key', 'API key', '', { mask: true, placeholder: prov.keySet ? 'Enter new key (blank clears)' : 'Paste API key', hint: 'write-only · stored on server, never shown again' })], (vals) => {
          const top = m.overlays[m.overlays.length - 1];
          if (top?.kind === 'form') for (const fl of top.fields) fl.value = ed('');
          if (!writable(m)) return;
          m.overlays.pop();
          const rawKey = vals.key;
          const patch = providerKeyPatch(rawKey);
          const prevProviders = m.panels.providers ? structuredClone(m.panels.providers) : undefined;
          run(
            ctx,
            ctx.api.putProvider(prov.id, patch),
            (m) => { toast(m, 'apiKey' in patch ? `${prov.label} key saved.` : `${prov.label} key cleared.`, 'ok'); loadPanel(m, ctx); },
            (m, e) => { if (prevProviders) m.panels.providers = prevProviders; toast(m, redactSecret(errText(e), rawKey), 'error'); },
          );
        }, 'save');
      }
      if (a === 'panel-delete') {
        const check = canClearProviderKey(prov);
        if (!check.ok) { toast(m, check.reason, 'info'); return; }
        confirm(m, `Clear ${prov.label} API key?`, 'The stored API key will be removed from the server.', () => {
          if (!writable(m)) return;
          const prevProviders = m.panels.providers ? structuredClone(m.panels.providers) : undefined;
          run(
            ctx,
            ctx.api.putProvider(prov.id, { clearApiKey: true }),
            (m) => { toast(m, `${prov.label} key cleared.`, 'ok'); loadPanel(m, ctx); },
            (m, e) => { if (prevProviders) m.panels.providers = prevProviders; toast(m, errText(e), 'error'); },
          );
        }, true);
      }
      return;
    }
  }
}

function overlayKey(m: Model, k: Key, ctx: Ctx) {
  const o = m.overlays[m.overlays.length - 1];
  const close = () => { m.overlays.pop(); };
  // forms handle esc themselves; the chain tree, an open room, and task detail step back to their list first
  if (k.id === 'escape' && o.kind !== 'form' && !(o.kind === 'chains' && o.chain) && !(o.kind === 'rooms' && o.room) && !(o.kind === 'chat-tasks' && o.detail)) return close();
  switch (o.kind) {
    case 'chains': chainsKey(m, o, k, ctx, close); return;
    case 'rooms': roomsKey(m, o, k, ctx, close); return;
    case 'chats': chatsOverlayKey(m, o, k, ctx, close); return;
    case 'chat-tasks': chatTasksOverlayKey(m, o, k, ctx, close); return;
    case 'admin': adminKey(m, o.a, k, ctx, close); return;
    case 'usage': usageKey(m, o, k, ctx, close); return;
    case 'qr': if (k.id === 'q' || k.id === 'enter') close(); else if (k.id === 'y') { ctx.copy(o.url); toast(m, 'Copied the link.', 'ok'); } return;
    case 'help': case 'detail': {
      const page = m.rows - 6;
      if (k.id === 'down' || k.id === 'j') o.scroll++;
      else if (k.id === 'up' || k.id === 'k') o.scroll = Math.max(0, o.scroll - 1);
      else if (k.id === 'pagedown' || k.id === 'space') o.scroll += page;
      else if (k.id === 'pageup') o.scroll = Math.max(0, o.scroll - page);
      else if (k.id === 'g' || k.id === 'home') o.scroll = 0;
      else if (k.id === 'G' || k.id === 'end') o.scroll = 1e6;
      else if (k.id === 'y' && o.kind === 'detail') { ctx.copy(o.text); toast(m, 'Copied.', 'ok'); }
      else if (k.id === 'q' || k.id === '?' || k.id === 'enter') close();
      return;
    }
    case 'palette': {
      const cmds = filteredCommands(m, o.query.text);
      if (k.id === 'up' || k.id === 'ctrl+p') { o.idx = Math.max(0, o.idx - 1); return; }
      if (k.id === 'down' || k.id === 'ctrl+n' || k.id === 'tab') { o.idx = Math.min(cmds.length - 1, o.idx + 1); return; }
      if (k.id === 'enter') {
        const c = cmds[Math.min(o.idx, cmds.length - 1)];
        if (!c || !KEEP_PALETTE_OPEN.has(c.id)) close();
        if (c) act(m, c.id, ctx);
        return;
      }
      const e = editKey(o.query, k.id, k.text);
      if (e) { o.query = e; o.idx = 0; }
      return;
    }
    case 'approvals': {
      const list = m.approvals;
      const total = list.length + (m.features.takeover ? m.takeovers.length : 0);
      if (o.idx >= list.length && m.features.takeover) {
        const tk = m.takeovers[o.idx - list.length];
        if (k.id === 'up' || k.id === 'k') o.idx = Math.max(0, o.idx - 1);
        else if (k.id === 'down' || k.id === 'j') o.idx = Math.min(total - 1, o.idx + 1);
        else if (k.id === 'q') close();
        else if (tk && k.id === 'enter') { close(); m.dismissedTakeovers.delete(tk.id); openAgent(m, tk.agentId, ctx); }
        else if (tk && CARD_KEYS[k.id] && k.id !== 'escape') {
          const act = CARD_KEYS[k.id];
          if (act === 'view' || act === 'done' || act === 'cancel') close();
          takeoverAction(m, tk, act, ctx);
          const left = m.approvals.length + m.takeovers.length;
          const top = m.overlays[m.overlays.length - 1];
          if (top?.kind === 'approvals') { if (!left) m.overlays.pop(); else top.idx = Math.min(top.idx, left - 1); }
        }
        return;
      }
      const a = list[Math.min(o.idx, list.length - 1)];
      if (k.id === 'up' || k.id === 'k') o.idx = Math.max(0, o.idx - 1);
      else if (k.id === 'down' || k.id === 'j') o.idx = Math.min(total - 1, o.idx + 1);
      else if (m.features.approvalPolicy && (k.id === 'B' || k.id === 'D')) { decideAll(m, k.id === 'B', ctx); if (!m.approvals.length && !(m.features.takeover && m.takeovers.length)) close(); else o.idx = 0; }
      else if (a && ['y', 'a', 'n', 'd', 'A', 'g', 'Y', 'N'].includes(k.id)) {
        if (k.id === 'Y' || k.id === 'N') decideLike(m, a, k.id === 'Y', ctx);
        else decideApproval(m, a, k.id === 'y' || k.id === 'a' || k.id === 'A' || k.id === 'g', ctx, k.id === 'A' ? 'agent' : k.id === 'g' ? 'global' : undefined);
        const left = m.approvals.length + (m.features.takeover ? m.takeovers.length : 0); if (!left) close(); else o.idx = Math.min(o.idx, left - 1);
      }
      else if (a && k.id === 'enter') {
        close();
        m.dismissedApprovals.delete(a.id);
        const targetChatId = chatIdForApprovalOrSecret(a);
        if (m.features.multipleChats) switchChat(m, a.agentId, targetChatId, ctx, true);
        else openAgent(m, a.agentId, ctx);
        if (a.taskId && a.taskNumber == null) { m.view = 'tasks'; m.focus = 'chat'; loadPanel(m, ctx); }
      }
      else if (k.id === 'q') close();
      return;
    }
    case 'confirm':
      if (k.id === 'y' || (k.id === 'enter' && !o.danger)) { close(); o.yes(); }
      else if (k.id === 'n' || k.id === 'q') close();
      return;
    case 'picker':
      if (k.id === 'up' || k.id === 'k') o.idx = Math.max(0, o.idx - 1);
      else if (k.id === 'down' || k.id === 'j') o.idx = Math.min(o.items.length - 1, o.idx + 1);
      else if (k.id === 'home' || k.id === 'g') o.idx = 0;
      else if (k.id === 'end' || k.id === 'G') o.idx = o.items.length - 1;
      else if (k.id === 'enter') { const it = o.items[o.idx]; if (it?.disabled) { toast(m, `${it.label.split(/\s{2,}/)[0].trim()}: ${it.disabled}`, 'info'); return; } if (!o.sticky) close(); if (it) o.pick(it.value); }
      return;
    case 'form': {
      const f = o.fields[o.idx];
      if (k.id === 'escape') return close();
      if (k.id === 'tab' || (k.id === 'down' && !f.multiline)) { o.idx = (o.idx + 1) % o.fields.length; return; }
      if (k.id === 'shift+tab' || (k.id === 'up' && !f.multiline)) { o.idx = (o.idx - 1 + o.fields.length) % o.fields.length; return; }
      if (k.id === 'enter') {
        o.error = undefined;
        o.submit(Object.fromEntries(o.fields.map((x) => [x.key, x.value.text])));
        return;
      }
      if (k.id === 'ctrl+o' && f.multiline && !f.mask) { run(ctx, ctx.edit(f.value.text, 'md'), (_m, text) => { if (text !== null) f.value = ed(text.replace(/\n$/, '')); }); return; }
      if (f.multiline && (k.id === 'up' || k.id === 'down')) { const v = vertical(f.value, k.id === 'up' ? -1 : 1); if (v) f.value = v; return; }
      const e = editKey(f.value, k.id, k.text, !!f.multiline);
      if (e) { f.value = e; o.error = undefined; }
      return;
    }
  }
}

export function tick(m: Model, now: number) {
  m.now = now;
  m.frame++;
  if (m.toast && now - m.toast.at > 4000) m.toast = null;
}

export type { Editor, Overlay };
export { pinnedAgents, TILE_H };
