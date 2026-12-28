import type { Api } from '../api/client.js';
import type { ClientMsg } from '../browser/protocol.js';
import { CONTEXT_CHOICES, displayModel, emptyRun, fetchRun, layerOf, modelSourceLabel, sourceLabel, threadLlmPath, tokens, type RunInfo } from './runsettings.js';
import { formatCompactedHeadline } from './compaction.js';
import { ApiError } from '../api/client.js';
import { negotiateCapabilities } from '../api/capabilities.js';
import { VERSION } from '../version.js';
import type { StreamStatus } from '../api/events.js';
import { MEMORY_TYPES, type Agent, type AgentMessage, type AppEvent, type CliStatus, type Hello, type IdentityFile, type McpServerView, type MemoryType, type Message, type Routine, type SidebarInput, type SidebarState, type Task } from '../api/types.js';
import { applyComposerCompletion, buildComposerPopupItems, detectComposerTrigger, sideCommand, termbotSlashCommands, type ComposerPopupItem, type ComposerTrigger } from './composer.js';
import type { Config, ThemeName } from '../config.js';
import { updateSettings } from '../update/policy.js';
import { DEFAULT_SECTION, type ServerLocal } from '../localstate.js';
import { key as mkKey, printable, type InputEvent, type Key } from '../term/input.js';
import type { Caps } from '../term/caps.js';
import { isMaestroHealth } from '../discover.js';
import { BOTS_PAD, botsLayout, effectiveBotScroll, layout, MIN_ATTACH_WIDTH, pinnedAgents, sectionNames, TILE_H } from '../ui/layout.js';
import { overlayScrollMax } from '../ui/overlays.js';
import { clampPanelIdx, panelItems, stepPanelIdx } from '../ui/panels.js';
import { previewOf } from '../ui/format.js';
import { themeByName, THEMES } from '../ui/theme.js';
import { visible } from '../ui/transcript.js';
import { chatGeom, computeChatTabWindow, fileScrollMax, keyCtx, transcriptOf, view } from '../ui/view.js';
import { filteredCommands } from './commands.js';
import { detect, isOpen, onTakeoverEvent, openViewer, viewerKey, viewerMouse, viewerPaste } from './takeover.js';
import { detectMessaging, onBotMsgEvent, refreshPeer, openChains, cancelMessage, answerInChat, chainsKey } from './botmsg.js';
import { openMessaging } from './messaging-controls.js';
import { adminKey, onAdminEvent } from './admin.js';
import { askOnSide, openOperator, openOperatorSearch, operatorAvailable } from './operator.js';
import { openRepositoryWorkspaces, openRepoTasks } from './repo-task.js';
import { openPolicy, pickLevel, openSecretsList, openMcp } from './manage.js';
import { openInstalledImport } from './installed-import.js';
import { onCheckinEvent, openCheckins } from './checkins.js';
import { openWorkerDefaults } from './worker-defaults.js';
import { onServerUpdateEvent, openServerUpdates } from './server-update.js';
import { openTraces } from './traces.js';
import { openVaults } from './vaults.js';
import { openEvals } from './evals.js';
import { openGoalCheckins, openGoals } from './goals.js';
import { openTracking, TRACKING_DUE_FILTERS, TRACKING_KINDS, TRACKING_STATUSES } from './tracking.js';
import { openEvidence, openEvidenceShow, parseEvidenceArgs } from './evidence.js';
import { openStateSummaries, openStateSummaryCompact, openStateSummaryShow, parseStateSummaryArgs } from './state-summaries.js';
import { onTelemetryEvent, openTelemetry } from './telemetry.js';
import { openConnectors } from './connectors.js';
import { openTriggers } from './triggers.js';
import { exportBot, importBot } from './portable.js';
import { addMemory, editUpkeepHelperModel, exportMemoryMd, importMemoryMd, isMemoryBudget, openMemoryUpkeep, pickMemoryEmbeddings, toggleMemoryRecall } from './memory-ops.js';
import { editSharedUser, openIdentityHistory, pickIdentityApproval, saveWithConflict } from './identity-extras.js';
import { openBackups } from './backups.js';
import { assignComputerToOpenBot, openComputers } from './computers.js';
import { openChannels } from './channels.js';
import { canClearProviderKey, cliNotInstalledMessage, cliStatusText, formatFailoverTarget, isCliSignedOut, providerKeyPatch, redactSecret, SETTINGS_SCREENS } from './apikeys.js';
import { canEditWorkspaceFile, extOf, splitDirAndName } from './files.js';
import { newTextFile, saveLocal, saveTextEdit, uploadLocal, workspaceDirectory } from './file-transfer.js';
import { receivedImage } from './received-images.js';
import { leaveRoom, loadRooms, onRoomEvent, openRooms, readRoom, roomsKey, roomsOverlay } from './rooms.js';
import { openSharedTables } from './tables.js';
import { loadPause, onUsageEvent, openUsage, openPrices, usageKey, togglePauseBot, togglePauseAll } from './usage.js';
import { checkOnboarding, runSetupAgain } from './onboarding.js';
import { loadSecrets, onSecretEvent, answerFirstSecret, declineSecret, pendingSecretsForThread } from './secrets.js';
import { detectApprovals, onApprovalEvent, loadApprovals, replaceApprovals, loadPolicy, openApprovalAudit } from './approvals.js';
import { cardAction, focusedCard, focusSecret, openRequests, requestsKey, selectRequest, syncRequests } from './pending.js';
import { claim, invalidate, LiveList, whileCurrent } from './ownership.js';
import { attachmentsReading, beginSend, chooseFailed, deliveryUncertain, draftLabel, failedSend, recoverSend, sameDraft, switchDraft } from './drafts.js';
import { ed, editKey, insert, vertical, type Editor } from './editor.js';
import { recordThreadHistory } from './thread-history.js';
import { isBound, lookup, lookupNotTyping, type Action } from './keymap.js';
import { DEFAULT_CHAT, activeThread, focusedBotId, MAIN_CHAT_ID, pendingComposer, selectedChatId, thread, threadForChat, VIEWS, type ChatState, type Draft, type FormField, type Model, type Overlay, type View } from './model.js';
import { activeTasksForThread, advertisesFeature, chatsForAgent, chatsOverlayKey, chatTasksOverlayKey, closeActiveChatTab, closeChatTab, createSideChat, cycleChat, detectChatsAndTasks, forgetThread, goMainChat, hydrateActiveTasks, isHiddenMessage, loadAgentChats, loadThreadTasks, MULTIPLE_CHATS_FLAG, onChatTaskEvent, onTaskThreadStreamEvent, openChatsOverlay, openChatTabsForAgent, openChatTasksOverlay, PARALLEL_TASKS_FLAG, pruneRoutesForThread, resolveAgentIdForThread, resolveRoutineChatInput, routineChatLabel, sortedTasksForThread, switchChat } from './chats.js';
import { clearAllRunProgress, clearRunProgress, clearRunProgressForAgent, ingestRunProgress, pruneRunProgressOnHello, pruneStaleRunProgress } from './progress.js';
import { chatBodyContains, chatPointAt, chatState, clearMouseSel, mouseSelectionText, samePoint } from './mouse-select.js';

/** Side effects the update function may request. The runtime implements them; tests fake them. */
export interface Ctx {
  /** Read a text file (UTF-8). Tests fake it. */
  readText(path: string, maxBytes?: number): Promise<string>;
  /** Binary file I/O for bot export/import (`~` is expanded; writes never overwrite). */
  readBytes(path: string, maxBytes?: number): Promise<Buffer>;
  writeBytes(path: string, data: Uint8Array): Promise<string>;
  readonly api: Api;
  current?(): boolean;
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
  browser: { open(o: { agentId: string; takeoverId: string | null; mode: 'watch' | 'control'; url: string }): void; send(msg: ClientMsg): void; close(): void };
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
    agents: [], running: new Set(), runProgress: {}, runProgressAt: {}, approvals: [], requestFocus: null, dismissedApprovals: new Set(), previews: {}, unread: {}, counted: new Set(),
    local: o.local, initialChat: 'lastOpen', focus: 'bots', botCursor: null, botScroll: 0, filter: { active: false, text: ed() },
    openId: null, view: 'chat', threads: {}, chat: {}, input: ed(), drafts: {}, draftAttachments: {}, sending: new Map(), failedSends: {}, clearing: new Set(), mutations: new Set(), histIdx: null, histDraft: '', attachments: [],
    panels: { idx: 0, loading: false, filesPath: '.', scroll: 0, memType: 'all', memScope: 'all', memBudget: null, memSettings: null }, attachPane: false, overlays: [], toast: null, quitArmedAt: 0, termFocused: true,
    takeovers: [], dismissedTakeovers: new Set(), browserSessions: {}, browser: null, termInfo: { cell: null, pixelMouse: false, da1: null },
    features: { agentMessaging: false, identity: false, takeover: false, messagingV2: false, approvalPolicy: false, secrets: false, rooms: false, usage: false, multipleChats: false, parallelTasks: false, scheduledBackups: false, sidebarSync: false, hybridMemory: false, unifiedOrchestration: false, sharedTables: false, installedImport: false, repositoryWorktree: false, repositoryWorkspaces: false, proactiveCheckins: false, workerModel: false }, sidebarRevision: 0, composerSkills: {}, composerMcp: {}, composerPopup: { idx: 0, dismissed: null }, chats: {}, chatTasks: {}, routes: {}, lastBootId: null, templates: [], runSettings: {}, contextUsage: {}, compaction: {}, agentMessages: [], peers: {}, policy: {}, secrets: [], dismissedSecrets: new Set(), rooms: [], roomUnread: {}, roomSeeded: new Set(), pause: { all: false, bots: [] }, onboardingAsked: false, digest: null, agentUnread: {}, update: null, firstRun: o.firstRun, welcomeQueue: [], welcomeBlocked: false, providerAsked: false,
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

export function mutate<T>(m: Model, ctx: Ctx, key: string, request: () => Promise<T>, ok: (m: Model, value: T) => void, fail?: (m: Model, e: unknown) => void) {
  if (!writable(m) || m.mutations.has(key)) return;
  m.mutations.add(key);
  run(ctx, request().finally(() => m.mutations.delete(key)), ok, fail);
}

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
  m.features.installedImport = advertisesFeature(h, 'installed-import');
  m.features.repositoryWorktree = advertisesFeature(h, 'repository-worktree');
  m.features.repositoryWorkspaces = advertisesFeature(h, 'repository-workspaces');
  m.features.proactiveCheckins = advertisesFeature(h, 'proactive-checkins');
  m.features.workerModel = advertisesFeature(h, 'worker-model');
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
  if (s.revision < m.sidebarRevision) return;
  m.local.pins = [...s.pins];
  m.local.primary = s.primary;
  m.local.sections = { ...s.sections };
  m.local.sectionOrder = [...s.sectionOrder];
  m.sidebarRevision = s.revision;
  ctx.persist();
}

export function syncSidebarOnConnect(m: Model, ctx: Ctx) {
  if (!m.features.sidebarSync || typeof ctx.api.sidebar !== 'function') return;
  const current = claim(m, 'sidebar-read');
  run(ctx, ctx.api.sidebar(), (m, serverState) => {
    if (!current() || !isValidSidebarState(serverState) || serverState.revision < m.sidebarRevision) return;
    if (serverState.revision === 0 && !m.local.sidebarMigrated && hasLocalSidebarPrefs(m.local)) {
      const payload = snapshotSidebarLocal(m.local);
      run(ctx, ctx.api.migrateSidebar(payload), (m, res) => {
        if (current() && isValidSidebarState(res?.sidebar)) {
          m.local.sidebarMigrated = true;
          applySidebarState(m, res.sidebar, ctx);
        }
      }, () => { /* leave sidebarMigrated unset to retry on next connect */ });
      return;
    }
    m.local.sidebarMigrated = true;
    applySidebarState(m, serverState, ctx);
  }, (m, e) => {
    if (current() && e instanceof ApiError && (e.status === 404 || e.status === 405)) {
      m.features.sidebarSync = false;
    }
  });
}

export function persistSidebarChange(m: Model, next: SidebarInput, ctx: Ctx) {
  invalidate(m, 'sidebar-read');
  const current = claim(m, 'sidebar-write');
  const prev = snapshotSidebarLocal(m.local);
  const prevRev = m.sidebarRevision;
  m.local.pins = [...next.pins];
  m.local.primary = next.primary;
  m.local.sections = { ...next.sections };
  m.local.sectionOrder = [...next.sectionOrder];
  ctx.persist();
  if (!m.features.sidebarSync || typeof ctx.api.putSidebar !== 'function') return;
  run(ctx, ctx.api.putSidebar({ ...next, baseRevision: prevRev }), (m, saved) => {
    if (current() && isValidSidebarState(saved)) applySidebarState(m, saved, ctx);
  }, (m, e) => {
    if (!current() || m.sidebarRevision > prevRev) return;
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

function loadComposerSkills(m: Model, id: string, ctx: Ctx) {
  ctx = whileCurrent(ctx, claim(m.composerSkills, id));
  if (typeof ctx.api.botSkills === 'function') {
    run(ctx, ctx.api.botSkills(id), (m, list) => {
      m.composerSkills[id] = asList(list);
    }, (_, e) => {
      if (!(e instanceof ApiError && (e.status === 404 || e.status === 405)) || typeof ctx.api.skills !== 'function') return;
      run(ctx, ctx.api.skills(), (m, list) => { m.composerSkills[id] = asList(list); }, () => {});
    });
    return;
  }
  if (typeof ctx.api.skills !== 'function') return;
  run(ctx, ctx.api.skills(), (m, list) => {
    m.composerSkills[id] = asList(list);
  }, () => {});
}

function loadComposerMcp(m: Model, id: string, ctx: Ctx) {
  if (typeof ctx.api.mcpServers !== 'function') return;
  run(whileCurrent(ctx, claim(m.composerMcp, id)), ctx.api.mcpServers(id), (m, list) => {
    m.composerMcp[id] = Array.isArray(list) ? (list as McpServerView[]) : [];
  }, () => {});
}

export function activeComposerPopup(
  m: Model,
): { trigger: ComposerTrigger; items: ComposerPopupItem[]; idx: number } | null {
  if (!m.openId || m.view !== 'chat' || m.focus !== 'input') return null;
  if (focusedCard(m)) return null;
  if (/^\s*\/(?:search|btw)\s/i.test(m.input.text)) return null; // @names and $words are literal here.
  const trigger = detectComposerTrigger(m.input.text, m.input.cursor, m.agents);
  if (!trigger) return null;
  const dis = m.composerPopup.dismissed;
  if (dis && dis.start === trigger.start && dis.kind === trigger.kind) return null;
  const items = buildComposerPopupItems(trigger, {
    agents: m.agents,
    skills: m.composerSkills[m.openId] ?? [],
    mcpServers: m.composerMcp[m.openId] ?? [],
    commands: termbotSlashCommands({ multipleChats: m.features.multipleChats, parallelTasks: m.features.parallelTasks, operator: operatorAvailable(m) }),
    maxItems: 50,
  });
  if (!items.length) return null;
  return {
    trigger,
    items,
    idx: Math.max(0, Math.min(m.composerPopup.idx, items.length - 1)),
  };
}

const tasks = new LiveList<Task>();
const mail = new LiveList<AgentMessage>();
const pages = new LiveList<Message>();
const olderPages = new LiveList<Message>();

function loadTasks(m: Model, ctx: Ctx, done?: (m: Model) => void, fail?: (m: Model, e: unknown) => void) {
  const read = tasks.begin(m);
  run(ctx, ctx.api.tasks(), (m, list) => {
    const rows = read.merge(asList(list));
    if (!rows) return;
    m.panels.tasks = rows;
    done?.(m);
  }, (m, e) => { if (read.finish()) fail?.(m, e); });
}

function loadAgents(m: Model, ctx: Ctx) {
  const target = pendingComposer(m);
  if (target) target.agentReady = false;
  m.agentsStale = true;
  const current = claim(m, 'agents');
  run(whileCurrent(ctx, current), ctx.api.agents(), (m, agents) => {
    if (!Array.isArray(agents)) return toast(m, 'Bot list unavailable. Reconnect to refresh.', 'error');
    setAgents(m, agents, ctx);
    loadPreviews(m, ctx);
  });
}

function resyncControls(m: Model, ctx: Ctx) {
  invalidate(m, 'computer-choice');
  invalidate(m, 'memory-add');
  loadPause(m, ctx);
  onUsageEvent(m, { type: 'resync' }, ctx);
  onAdminEvent(m, { type: 'resync' }, ctx);
}

export function loadAll(m: Model, ctx: Ctx) {
  loadAgents(m, ctx);
  loadApprovals(m, ctx);
  if (m.view !== 'tasks') loadTasks(m, ctx);
  loadAgentMessages(m, ctx);
  loadSecrets(m, whileCurrent(ctx, claim(m, 'secrets')));
  loadRooms(m, ctx);
  const room = roomsOverlay(m)?.room;
  if (room) readRoom(m, room.view.room.id, ctx, false);
  resyncControls(m, ctx);
  if (m.firstRun && !m.local.onboarded) onboard(m, ctx);
  else checkOnboarding(m, ctx);
  const templates = whileCurrent(ctx, claim(m, 'templates'));
  m.identityPending = true;
  const loaded = (m: Model, list: Model['templates']) => {
    m.identityPending = false;
    m.identityError = undefined;
    m.templates = list;
    m.features.identity = list.length > 0;
    if (m.view === 'skills') loadPanel(m, ctx);
  };
  run(templates, ctx.api.templates(), (m, t) => loaded(m, asList(t)), (m, e) => {
    if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return loaded(m, []);
    m.identityPending = false;
    m.identityError = errText(e);
    if (m.view === 'skills') loadPanel(m, ctx);
  });
  detect(m, whileCurrent(ctx, claim(m, 'takeovers')));
  detectMessaging(m, ctx);
  detectApprovals(m, ctx);
  detectChatsAndTasks(m, ctx);
  if (m.features.sidebarSync) syncSidebarOnConnect(m, ctx);
  if (m.openId) {
    loadThread(m, m.openId, ctx);
    loadRun(m, m.openId, ctx);
    loadComposerSkills(m, m.openId, ctx);
    loadComposerMcp(m, m.openId, ctx);
  }
  if (m.view !== 'chat') loadPanel(m, ctx);
}

function loadAgentMessages(m: Model, ctx: Ctx) {
  const read = mail.begin(m);
  const unread = claim(m, 'agent-unread');
  run(ctx, ctx.api.agentMessages({ limit: 500 }), (m, r) => {
    const rows = read.merge(Array.isArray(r?.messages) ? r.messages : []);
    if (!rows) return;
    m.features.agentMessaging = !!r;
    m.agentMessages = rows;
    if (!unread()) return;
    m.agentUnread = r?.unread ?? {};
    if (r && m.openId && (r.unread?.[m.openId] ?? 0) > 0) markAgentRead(m, m.openId, ctx);
  }, () => { read.finish(); });
}

function markAgentRead(m: Model, agentId: string, ctx: Ctx) {
  if (!m.features.agentMessaging) return;
  m.agentUnread[agentId] = 0;
  run(whileCurrent(ctx, claim(m, 'agent-unread')), ctx.api.markAgentRead(agentId), (m, r) => { m.agentUnread = { ...r.unread }; if (m.openId) m.agentUnread[m.openId] = 0; }, () => {});
}

function setAgents(m: Model, agents: Agent[], ctx: Ctx) {
  const previous = new Set([...m.agents.map((a) => a.id), ...Object.keys(m.chats)]);
  m.agents = agents;
  m.agentsStale = false;
  const ids = new Set(agents.map((a) => a.id));
  // forget local prefs of deleted agents
  const l = m.local;
  l.pins = l.pins.filter((id) => ids.has(id));
  if (l.primary && !ids.has(l.primary)) l.primary = null;
  for (const k of Object.keys(l.sections)) if (!ids.has(k)) delete l.sections[k];
  for (const k of Object.keys(l.lastRead)) if (!k.startsWith('room:') && !ids.has(k)) delete l.lastRead[k];
  for (const id of previous) {
    if (ids.has(id)) continue;
    forgetThread(m, thread(id));
    if (l.selectedChat[id]) forgetThread(m, threadForChat(id, l.selectedChat[id]));
    for (const c of m.chats[id] ?? []) forgetThread(m, c.threadId);
    for (const store of [m.chats, m.previews, m.policy, m.runSettings, m.composerSkills, m.composerMcp, m.peers, m.unread]) {
      invalidate(store, id);
      delete store[id];
    }
  }
  for (const k of Object.keys(l.selectedChat)) if (!ids.has(k)) delete l.selectedChat[k];
  for (const k of Object.keys(l.openChatTabs)) if (!ids.has(k)) delete l.openChatTabs[k];
  for (const [th, usage] of Object.entries(m.contextUsage)) if (usage.agentId && !ids.has(usage.agentId)) delete m.contextUsage[th];
  for (const [th, st] of Object.entries(m.compaction)) {
    if (st.phase === 'queued' && !ids.has(st.agentId)) delete m.compaction[th];
    else if (th.startsWith('agent:') && !ids.has(th.slice(6))) delete m.compaction[th];
  }
  for (const [th, list] of Object.entries(m.chatTasks)) {
    if (th.startsWith('room:')) continue;
    const owner = th.startsWith('agent:') ? th.slice(6) : list[0]?.agentId;
    if (owner && !ids.has(owner)) forgetThread(m, th);
  }
  if (m.openId && !ids.has(m.openId)) { m.input = ed(); m.attachments = []; m.openId = null; m.focus = 'bots'; m.view = 'chat'; }
  if (!m.botCursor || !ids.has(m.botCursor)) m.botCursor = (l.lastOpen && ids.has(l.lastOpen) ? l.lastOpen : null) ?? firstVisible(m) ?? null;
  if (m.initialChat === 'lastOpen') {
    m.initialChat = undefined;
    if (!m.openId && l.lastOpen && ids.has(l.lastOpen) && m.cols >= 100) openAgent(m, l.lastOpen, ctx, false);
  } else if (m.initialChat) {
    m.initialChat.agentReady = ids.has(m.initialChat.agentId);
    if (m.initialChat.agentReady) resumeComposer(m, ctx);
    else m.initialChat = undefined;
  }
  ctx.persist();
}

function firstVisible(m: Model): string | null {
  const bl = botsLayout(m, 40);
  return bl.entries[0]?.id ?? null;
}

const PREVIEW_PAGE = 30;
function loadPreviews(m: Model, ctx: Ctx) {
  const queue = m.agents.map((a) => a.id);
  const current = claim(m, 'previews');
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      if (!current() || ctx.current?.() === false) return;
      const agentId = id;
      const valid = claim(m.previews, id);
      try {
        const p = await ctx.api.page(agentId, { limit: PREVIEW_PAGE });
        ctx.dispatch((m) => { if (current() && valid()) applyPreview(m, agentId, p.messages); });
      } catch { /* deleted meanwhile, or offline: no preview */ }
    }
  };
  for (let i = 0; i < 6; i++) void worker();
}

function applyPreview(m: Model, agentId: string, msgs: Message[]) {
  const last = [...msgs].reverse().find((x) => (x.role === 'user' || x.role === 'assistant') && !isHiddenMessage(x) && (x.content || x.meta?.text) && !x.meta?.streaming);
  if (last && last.createdAt >= (m.previews[agentId]?.at ?? 0)) m.previews[agentId] = { id: last.id, text: previewOf(String(last.meta?.text ?? last.content)), at: last.createdAt, role: last.role };
  // First time we see this agent: everything so far counts as read.
  if (m.local.lastRead[agentId] === undefined) { m.local.lastRead[agentId] = last?.createdAt ?? 0; return; }
  if (agentId === m.openId) { m.unread[agentId] = 0; return; }
  const since = m.local.lastRead[agentId];
  let n = 0;
  for (const x of msgs) if (isReply(x) && x.createdAt > since) { n++; m.counted.add(x.id); }
  m.unread[agentId] = n;
}

const isReply = (x: Message) => x.role === 'assistant' && !isHiddenMessage(x) && !x.meta?.streaming && !!x.content && x.meta?.kind !== 'summary' && x.meta?.kind !== 'failover';

export function loadThread(m: Model, id: string, ctx: Ctx, chatId?: string) {
  const cid = chatId ?? selectedChatId(m, id);
  const thId = threadForChat(id, cid);
  const th = (m.threads[thId] ??= { messages: [], hasMore: false, oldestId: null, loaded: false, loading: false, loadingOlder: false });
  const read = pages.begin(th);
  olderPages.invalidate(th);
  th.loadingOlder = false;
  th.loading = true;
  const pageReq = cid === MAIN_CHAT_ID ? ctx.api.page(id, { limit: 200 }) : ctx.api.page(id, { limit: 200 }, cid);
  run(ctx, pageReq, (m, p) => {
    const t = m.threads[thId];
    if (t !== th) return;
    const msgs = read.merge(Array.isArray(p?.messages) ? p.messages : []);
    if (!msgs) return;
    t.messages = msgs.sort(byTime);
    for (const msg of t.messages) {
      if (m.routes[msg.id]) msg.meta = { ...(msg.meta ?? {}), route: m.routes[msg.id] };
      else if (msg.meta?.route) m.routes[msg.id] = msg.meta.route;
    }
    t.hasMore = p.hasMore; t.oldestId = p.oldestId; t.loaded = true; t.loading = false; t.error = undefined;
    if (cid === MAIN_CHAT_ID) { invalidate(m.previews, id); applyPreview(m, id, t.messages); }
  }, (m, e) => { if (m.threads[thId] === th && read.finish()) { th.loading = false; th.error = errText(e); } });
}

function loadOlder(m: Model, id: string, ctx: Ctx, chatId?: string) {
  const cid = chatId ?? selectedChatId(m, id);
  const thId = threadForChat(id, cid);
  const th = m.threads[thId];
  if (!th?.hasMore || !th.oldestId || th.loading || th.loadingOlder) return;
  const read = olderPages.begin(th);
  th.loadingOlder = true;
  const pageReq = cid === MAIN_CHAT_ID ? ctx.api.page(id, { before: th.oldestId, limit: 200 }) : ctx.api.page(id, { before: th.oldestId, limit: 200 }, cid);
  run(ctx, pageReq, (m, p) => {
    const t = m.threads[thId];
    if (t !== th) return;
    const messages = read.merge(p.messages);
    if (!messages) return;
    const have = new Set(t.messages.map((x) => x.id));
    t.messages = [...messages.filter((x) => !have.has(x.id)), ...t.messages];
    t.hasMore = p.hasMore; t.oldestId = p.oldestId ?? t.oldestId; t.loadingOlder = false;
  }, (m, e) => { if (m.threads[thId] !== th || !read.finish()) return; th.loadingOlder = false; toast(m, `Couldn't load older messages: ${errText(e)}`, 'error'); });
}

const byTime = (a: Message, b: Message) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);

export function loadPanel(m: Model, ctx: Ctx, reason: 'load' | 'live' = 'load') {
  const v = m.view;
  const id = m.openId;
  // Live updates replace the rows, but pending writes still belong to this visit.
  const previous = m.panels.snapshot;
  if (v === 'files' && previous && (previous.view !== 'files' || previous.agentId !== id || previous.url !== m.conn.url)) {
    m.panels.filesPath = '.'; m.panels.idx = 0; m.panels.scroll = 0;
  }
  const path = m.panels.filesPath;
  const visit = reason === 'live' && previous && panelCurrent(m, previous) ? previous.visit : Symbol(v);
  const snapshot = { view: v, agentId: id, path, url: m.conn.url, visit };
  m.panels.snapshot = snapshot;
  const panel = whileCurrent(ctx, () => panelCurrent(m, snapshot));
  m.panels.loading = true; m.panels.error = undefined;
  const done = (m: Model) => { m.panels.loading = false; clampPanel(m); };
  const fail = (m: Model, e: unknown) => { m.panels.loading = false; m.panels.error = errText(e); };
  switch (v) {
    case 'side-chats': {
      if (!id || !m.features.multipleChats) { m.panels.loading = false; return; }
      return loadAgentChats(m, id, panel, { onDone: done, onError: fail });
    }
    case 'tasks': return loadTasks(m, panel, done, fail);
    case 'routines': return run(panel, ctx.api.routines(), (m, x) => {
      const list = asList(x);
      m.panels.routines = list;
      const inline: Record<string, NonNullable<Routine['triggers']>> = {};
      for (const r of list) if (Array.isArray(r.triggers)) inline[r.id] = r.triggers;
      m.panels.routineTriggers = inline;
      done(m);
      if (typeof ctx.api.triggers === 'function') {
        for (const r of list) {
          if ((m.openId && r.agentId !== m.openId) || Array.isArray(r.triggers)) continue;
          run(panel, ctx.api.triggers(r.id), (m, tr) => {
            m.panels.routineTriggers = { ...(m.panels.routineTriggers ?? {}), [r.id]: asList(tr) };
          }, () => {});
        }
      }
    }, fail);
    case 'memory': {
      m.panels.memory = undefined;
      m.panels.memBudget = null;
      if (typeof ctx.api.memoryBudget === 'function') {
        run(panel, ctx.api.memoryBudget(id ?? undefined), (m, b) => { m.panels.memBudget = isMemoryBudget(b) && (!id || b.agentId === id) ? b : null; }, () => {});
      }
      return run(panel, ctx.api.memory(), (m, x) => { m.panels.memory = asList(x); done(m); }, fail);
    }
    case 'skills': {
      m.panels.skills = undefined;
      if (m.identityPending) return;
      if (m.identityError) return fail(m, m.identityError);
      return run(panel, id && m.features.identity ? ctx.api.botSkills(id) : ctx.api.skills(), (m, x) => { m.panels.skills = asList(x); done(m); }, fail);
    }
    case 'identity': {
      m.panels.identity = undefined;
      if (!id) { m.panels.loading = false; return; }
      return run(panel, ctx.api.identity(id), (m, x) => { m.panels.identity = x; done(m); }, fail);
    }
    case 'files':
      m.panels.files = undefined;
      if (!id) return fail(m, 'Open a bot to browse its files.');
      return run(panel, ctx.api.workspace(path, id), (m, x) => {
        if (!x || (x.path || '.') !== (path || '.')) return fail(m, 'Workspace path changed. Refresh files.');
        m.panels.files = x; done(m);
      }, fail);
    case 'settings': {
      if (id && !m.runSettings[id]?.loaded) loadRun(m, id, ctx);
      m.panels.memSettings = null;
      if (typeof ctx.api.memorySettings === 'function') {
        run(panel, ctx.api.memorySettings(), (m, ms) => { if (typeof ms?.recall === 'boolean') m.panels.memSettings = ms; }, () => {});
      }
      const clis = ctx.api.get<{ clis?: CliStatus[] }>('/api/cli').catch(() => ({ clis: undefined }));
      return run(panel, Promise.all([ctx.api.providers(), ctx.api.settings(), clis]), (m, [providers, settings, cliRes]) => {
        m.panels.providers = providers;
        m.panels.settings = settings;
        m.panels.clis = Array.isArray(cliRes?.clis) ? cliRes.clis : undefined;
        done(m);
      }, fail);
    }
    case 'chat': m.panels.loading = false; return;
    default: { const unknown: never = v; return unknown; }
  }
}

function panelCurrent(m: Model, snapshot: Model['panels']['snapshot']) {
  return m.panels.snapshot === snapshot && (!snapshot || (snapshot.view === m.view
    && snapshot.agentId === m.openId && snapshot.path === m.panels.filesPath && snapshot.url === m.conn.url));
}

function clampPanel(m: Model) { m.panels.idx = clampPanelIdx(panelItems(m), m.panels.idx, 1); }

// ---- connection events ------------------------------------------------------------------------------------
export function onStreamStatus(m: Model, s: StreamStatus) {
  if (s.state === 'open') { m.conn = { ...m.conn, state: 'online', attempt: 0, error: undefined, nextRetryAt: undefined }; return; }
  if (s.state === 'retrying') { clearAllRunProgress(m); m.conn = { ...m.conn, state: m.conn.everOnline ? 'retrying' : 'offline', attempt: s.attempt, error: s.error ? humanNetError(s.error, m.conn.url) : m.conn.error, nextRetryAt: s.nextRetryMs ? m.now + s.nextRetryMs : undefined }; }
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
  const resync = reconnect && (h.replay !== 'exact' || bootChanged);
  if (resync) discardHistories(m);
  m.conn = { ...m.conn, state: 'online', everOnline: true, attempt: 0, error: undefined };
  m.running = new Set(h.running);
  pruneRunProgressOnHello(m);
  if (Array.isArray(h.approvals)) replaceApprovals(m, h.approvals);
  if (Array.isArray(h.takeovers)) { m.takeovers = h.takeovers.filter((t) => t && typeof t.id === 'string' && isOpen({ ...t, status: t.status ?? 'pending' })); if (m.takeovers.length) m.features.takeover = true; }
  if (Array.isArray(h.activeTasks)) { hydrateActiveTasks(m, h.activeTasks); if (h.activeTasks.length) m.features.parallelTasks = true; }
  if (first) loadAll(m, ctx);
  else if (resync) { loadAll(m, ctx); toast(m, 'Reconnected. Refreshing…', 'info'); }
  else if (reconnect) {
    resyncControls(m, ctx);
    if (m.view === 'memory') loadPanel(m, ctx);
    if (m.features.parallelTasks && m.openId) loadThreadTasks(m, m.openId, selectedChatId(m, m.openId), ctx);
    toast(m, 'Reconnected.', 'ok');
  }
  ctx.log.info('hello', { replay: h.replay, reconnect, bootChanged });
}

const WELCOME_OVERLAY_IDS = new Set(['welcome-provider', 'welcome-setup', 'welcome-setup-retry']);
export function isWelcomeOverlay(o: Overlay | undefined): boolean {
  return o?.kind === 'picker' && !!o.id && WELCOME_OVERLAY_IDS.has(o.id);
}

/** Show a welcome modal upfront or queue it behind another welcome modal; never interrupt user navigation. */
export function enqueueWelcome(m: Model, show: () => void) {
  if (m.welcomeBlocked) return;
  if (!m.overlays.length) { show(); return; }
  if (isWelcomeOverlay(m.overlays.at(-1))) m.welcomeQueue.push(show);
}

/**
 * First run: if the server has no working provider yet, offer the coding-agent CLIs it detected
 * (GET /api/cli: claude, cursor-agent, gemini, codex, grok, agy) with mock as the fallback.
 * Servers without /api/cli skip this silently.
 */
export function onboard(m: Model, ctx: Ctx) {
  if (m.local.onboarded || m.providerAsked || m.onboardingAsked || m.welcomeBlocked || m.overlays.some((o) => o.kind === 'picker' && o.id === 'welcome-provider')) return;
  const current = claim(m, 'welcome-provider');
  const personalize = () => checkOnboarding(m, ctx);
  run(whileCurrent(ctx, current), Promise.all([ctx.api.providers(), ctx.api.get<{ clis?: CliStatus[] }>('/api/cli')]), (m, [pv, cl]) => {
    if (m.welcomeBlocked || m.providerAsked) return;
    if (!Array.isArray(cl?.clis) || !Array.isArray(pv?.providers)) return personalize();
    const def = pv.default?.provider;
    const cur = pv.providers.find((p) => p.id === def);
    const cli = cl.clis.find((c) => c.id === def);
    const ready = cur && def !== 'mock' && (cur.kind === 'cli' ? !cli || (cli.installed && !isCliSignedOut(cli)) : !cur.needsKey || cur.keySet);
    const done = () => { m.local.onboarded = true; ctx.persist(); personalize(); };
    if (ready) return done();
    const items: { label: string; value: string; hint?: string; disabled?: string }[] = [];
    // installed and signed in first, then installed but signed out, then the missing ones (disabled)
    const rank = (c: CliStatus) => (c.installed ? (isCliSignedOut(c) ? 1 : 0) : 2);
    const sorted = [...cl.clis].sort((a, b) => rank(a) - rank(b));
    for (const c of sorted) {
      items.push({ label: c.label ?? c.id, value: c.id, hint: c.installed ? cliStatusText(c) : undefined, disabled: c.installed ? undefined : 'not installed' });
    }
    items.push({ label: 'Mock (offline demo, no AI)', value: 'mock', hint: def === 'mock' ? 'current' : '' });
    items.push({ label: 'Decide later', value: '' });
    const found = cl.clis.filter((c) => c.installed).length;
    let saving = false;
    const picker: Extract<Overlay, { kind: 'picker' }> = {
      kind: 'picker', id: 'welcome-provider', title: 'Welcome to termBot: pick a brain for your bots', idx: 0, sticky: true,
      note: found ? `Found ${found} coding-agent CLI${found > 1 ? 's' : ''} on the server. Check sign-in before use. Change providers in 8 Settings.` : 'No coding-agent CLIs found on the server. Mock is a demo. Add an API key or install a CLI later in 8 Settings.',
      cancel: () => { if (saving) m.overlays.push(picker); else personalize(); },
      items, pick: (v) => {
        if (saving || !current() || m.overlays.at(-1) !== picker) return;
        if (!v) { m.overlays.pop(); return done(); }
        if (!writable(m)) return;
        saving = true;
        const model = (pv.providers.find((p) => p.id === v) as { staticModels?: string[] } | undefined)?.staticModels?.[0] ?? '';
        const cli = (cl.clis ?? []).find((c) => c.id === v);
        run(whileCurrent(ctx, current), ctx.api.putSettings({ provider: v, model }), (m, saved) => {
          if (saved?.provider !== v) {
            saving = false;
            return toast(m, 'Maestro did not confirm the provider. Retry or decide later.', 'error');
          }
          if (m.conn.health && saved?.provider) m.conn.health = { ...m.conn.health, provider: saved.provider, model: saved.model ?? '' };
          if (m.overlays.at(-1) === picker) m.overlays.pop();
          done();
          const label = items.find((i) => i.value === v)?.label ?? v;
          toast(m, v === 'mock' ? 'Using the mock provider.' : cli && isCliSignedOut(cli) ? `Selected ${label}. Sign in first: ${cli.login ?? 'see 8 Settings'}` : `Default provider set to ${label}.`, 'ok');
          for (const id of Object.keys(m.runSettings)) loadRun(m, id, ctx);
        }, (m, e) => { saving = false; toast(m, `Couldn't save provider: ${errText(e)}`, 'error'); });
      },
    };
    m.providerAsked = true;
    enqueueWelcome(m, () => { if (current() && !m.welcomeBlocked) m.overlays.push(picker); });
  }, personalize);
}

function discardHistories(m: Model) {
  clearAllRunProgress(m);
  invalidate(m, 'previews');
  invalidate(m.chatTasks);
  invalidate(m.contextUsage);
  m.threads = {}; m.chat = {}; m.chats = {}; m.routes = {};
  m.previews = {}; m.unread = {}; m.counted.clear();
  m.contextUsage = {}; m.compaction = {}; m.agentMessages = []; m.agentUnread = {};
  m.chatTasks = {};
  invalidate(m.roomSeeded);
  m.roomSeeded.clear(); m.roomUnread = {};
  m.overlays = m.overlays.filter((o) => o.kind !== 'chat-tasks' && o.kind !== 'chats' && o.kind !== 'chains');
}

export function onReset(m: Model, ctx: Ctx) {
  discardHistories(m);
  loadAll(m, ctx);
}

export function onEvent(m: Model, e: AppEvent, ctx: Ctx) {
  if (e.type === 'checkin') onCheckinEvent(m, e as { type: string; agentId?: string; text?: string });
  if (e.type === 'computer' || e.type === 'computers_changed') invalidate(m, 'computer-choice');
  onServerUpdateEvent(m, e);
  onTelemetryEvent(m, e, ctx);
  onAdminEvent(m, e, ctx);
  if (onTakeoverEvent(m, e, ctx)) { invalidate(m, 'takeovers'); return syncRequests(m); }
  const isChatTaskEvt = e.type.startsWith('chat_task.');
  const handledChatTask = onChatTaskEvent(m, e, ctx);
  if (isChatTaskEvt && m.view === 'tasks') {
    loadPanel(m, ctx);
  }
  if (handledChatTask && !isChatTaskEvt) return;
  onTaskThreadStreamEvent(m, e);
  onBotMsgEvent(m, e, ctx);
  if (onSecretEvent(m, e, ctx)) { invalidate(m, 'secrets'); return syncRequests(m); }
  onRoomEvent(m, e, ctx);
  onUsageEvent(m, e, ctx);
  if (e.type === 'approval_policy_changed' && m.openId) loadPolicy(m, ctx, m.openId);
  if (onApprovalEvent(m, e, ctx)) return syncRequests(m);
  switch (e.type) {
    case 'message': case 'message_updated': upsertMessage(m, e.message, ctx); break;
    case 'message_deleted': {
      // DELETE /api/messages/:id sends an empty threadId. Its tombstone still applies to pending reads.
      for (const [th, t] of Object.entries(m.threads)) {
        if (e.threadId && th !== e.threadId) continue;
        pages.remove(t, e.id);
        olderPages.remove(t, e.id);
        t.messages = t.messages.filter((x) => x.id !== e.id);
      }
      delete m.routes[e.id];
      const id = e.threadId && resolveAgentIdForThread(m, e.threadId);
      invalidate(m.previews, id || undefined);
      for (const [agentId, preview] of Object.entries(m.previews)) {
        if (preview.id !== e.id) continue;
        delete m.previews[agentId];
        applyPreview(m, agentId, m.threads[thread(agentId)]?.messages ?? []);
      }
      break;
    }
    case 'delta': {
      const t = m.threads[e.threadId];
      const msg = t?.messages.find((x) => x.id === e.messageId);
      if (msg) { msg.content += e.text; pages.upsert(t, msg); }
      break;
    }
    case 'run.progress':
      ingestRunProgress(m, e);
      break;
    case 'run_stop': {
      const th = typeof e.threadId === 'string' ? e.threadId.trim() : '';
      const ag = typeof e.agentId === 'string' ? e.agentId.trim() : '';
      if (th) clearRunProgress(m, th);
      else if (ag) clearRunProgressForAgent(m, ag);
      break;
    }
    case 'run_state': {
      const was = m.running.has(e.threadId);
      invalidate(m.running, e.threadId);
      if (e.running) m.running.add(e.threadId); else m.running.delete(e.threadId);
      const id = resolveAgentIdForThread(m, e.threadId) ?? e.agentId;
      if (was && !e.running && id && (e.threadId.startsWith('agent:') || e.threadId.startsWith('chat:'))) {
        const a = agentById(m, id);
        if (a && (!m.termFocused || m.openId !== id || activeThread(m) !== e.threadId)) ctx.notify(`${a.name} ${e.error ? 'stopped with an error' : 'replied'}`, m.previews[id]?.text ?? '');
        if (e.error && m.openId === id && activeThread(m) === e.threadId) toast(m, e.error, 'error');
      }
      if (!e.running) {
        clearRunProgress(m, e.threadId);
        const pendingCompact = m.compaction[e.threadId];
        if (pendingCompact?.phase === 'queued') {
          executeCompaction(m, pendingCompact.agentId, pendingCompact.chatId, e.threadId, ctx);
        }
      }
      break;
    }
    case 'context.usage': {
      const u = e.usage;
      if (u && typeof u.threadId === 'string') {
        invalidate(m.contextUsage, u.threadId);
        m.contextUsage[u.threadId] = u;
        if (typeof u.resolvedModel === 'string' && u.resolvedModel.trim() && u.agentId && m.runSettings[u.agentId]) {
          m.runSettings[u.agentId].resolvedModel = u.resolvedModel.trim();
          refreshRunOverlays(m);
        }
      }
      break;
    }
    case 'compaction.status': {
      if (typeof e.threadId === 'string') {
        invalidate(m.contextUsage, e.threadId);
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
    case 'task': {
      tasks.upsert(m, e.task);
      const list = m.panels.tasks ?? [];
      const i = list.findIndex((x) => x.id === e.task.id);
      if (i >= 0) list[i] = e.task; else list.unshift(e.task);
      m.panels.tasks = list;
      break;
    }
    case 'routine': case 'routine_run': case 'routine_event': if (m.view === 'routines') loadPanel(m, ctx, 'live'); break;
    case 'memory_changed': if (m.view === 'memory') loadPanel(m, ctx, 'live'); break;
    case 'identity_changed':
      if (m.view === 'identity' && (!e.agentId || e.agentId === m.openId)) loadPanel(m, ctx);
      if (m.view === 'files' && e.agentId === m.openId && e.file === 'agent.json') {
        m.panels.filesPath = '.'; m.panels.idx = 0; m.panels.scroll = 0;
        loadPanel(m, ctx);
      }
      break;
    case 'skills_changed':
      if (m.view === 'skills' && (!e.agentId || e.agentId === m.openId)) loadPanel(m, ctx, 'live');
      if (m.openId && (!e.agentId || e.agentId === m.openId)) loadComposerSkills(m, m.openId, ctx);
      break;
    case 'mcp_changed': case 'mcp_server':
      if (m.openId) loadComposerMcp(m, m.openId, ctx);
      break;
    case 'sidebar_changed':
      if (isValidSidebarState((e as { sidebar?: unknown }).sidebar)) {
        if (e.sidebar.revision <= m.sidebarRevision) break;
        invalidate(m, 'sidebar-read');
        applySidebarState(m, (e as { sidebar: SidebarState }).sidebar, ctx);
      } else if (m.features.sidebarSync) {
        syncSidebarOnConnect(m, ctx);
      }
      break;
    case 'agents_changed':
      loadAgents(m, ctx);
      if (m.features.sidebarSync) syncSidebarOnConnect(m, ctx);
      break;
    case 'agent_message.created': case 'agent_message.updated': {
      const r = e.agentMessage;
      if (!r) break;
      mail.upsert(m, r);
      m.features.agentMessaging = true;
      const i = m.agentMessages.findIndex((x) => x.id === r.id);
      if (i >= 0) m.agentMessages[i] = r; else m.agentMessages.push(r);
      if (m.agentMessages.length > 2000) m.agentMessages.splice(0, m.agentMessages.length - 2000);
      // Pings: incoming message for a bot that isn't open; a reply that arrived for the sender.
      const ping = (id: string) => { if (id === m.openId && m.termFocused) markAgentRead(m, id, ctx); else { m.agentUnread[id] = (m.agentUnread[id] ?? 0) + 1; run(whileCurrent(ctx, claim(m, 'agent-unread')), ctx.api.agentUnread(), (m, u) => { m.agentUnread = u; }, () => {}); } };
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
    pages.upsert(t, msg);
    const i = t.messages.findIndex((x) => x.id === msg.id);
    if (i >= 0) t.messages[i] = msg;
    else {
      const last = t.messages[t.messages.length - 1];
      if (!last || byTime(last, msg) <= 0) t.messages.push(msg); else { t.messages.push(msg); t.messages.sort(byTime); }
    }
  }
  const id = resolveAgentIdForThread(m, msg.threadId) ?? msg.agentId;
  if (!id) return;
  invalidate(m.previews, id);
  if (msg.createdAt >= (m.previews[id]?.at ?? 0) && (msg.role === 'user' || msg.role === 'assistant') && !isHiddenMessage(msg) && (msg.content || msg.meta?.text) && !msg.meta?.streaming) {
    m.previews[id] = { id: msg.id, text: previewOf(String(msg.meta?.text ?? msg.content)), at: msg.createdAt, role: msg.role };
  }
  if (isReply(msg) && !m.counted.has(msg.id)) {
    m.counted.add(msg.id);
    if (id === m.openId && activeThread(m) === msg.threadId && m.termFocused) m.local.lastRead[id] = Math.max(m.local.lastRead[id] ?? 0, msg.createdAt);
    else if (msg.createdAt > (m.local.lastRead[id] ?? 0)) m.unread[id] = (m.unread[id] ?? 0) + 1;
    ctx.persist();
  }
}

// ---- navigation ------------------------------------------------------------------------------------------
/** Agents and chat summaries arrive independently. A synthetic Main row is not proof of ownership. */
export function resumeComposer(m: Model, ctx: Ctx) {
  const target = pendingComposer(m);
  if (!target?.agentReady) return;
  const { agentId, chatId } = target;
  const chats = m.chats[agentId];
  if (m.features.multipleChats && !chats) return;
  m.initialChat = undefined;
  if (m.openId || m.botCursor !== agentId || m.focus !== 'bots' || m.view !== 'chat'
    || m.filter.active || m.overlays.length || m.browser || m.requestFocus) return;
  if (selectedChatId(m, agentId) !== chatId) return;
  if (m.features.multipleChats && !chats.some(c => c.id === chatId && c.agentId === agentId
    && c.threadId === threadForChat(agentId, chatId) && c.archived === false)) return;
  openAgent(m, agentId, ctx);
}

export function openAgent(m: Model, id: string, ctx: Ctx, focusInput = true) {
  if (pendingComposer(m)?.agentId === id) {
    return toast(m, 'Waiting for chat details. Press c to choose a chat.');
  }
  m.initialChat = undefined;
  m.requestFocus = null;
  const cid = selectedChatId(m, id);
  const nextTh = threadForChat(id, cid);
  switchDraft(m, nextTh);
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
  if (m.botCursor !== list[i].id) m.initialChat = undefined;
  m.botCursor = list[i].id;
  ensureBotVisible(m);
}

export function ensureBotVisible(m: Model) {
  m.scrolledPastBot = undefined;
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
  m.requestFocus = null;
  const order: ('bots' | 'chat' | 'input')[] = m.view !== 'chat' ? ['bots', 'chat'] : m.openId ? ['bots', 'chat', 'input'] : ['bots'];
  const i = order.indexOf(m.focus);
  m.focus = order[(i + dir + order.length) % order.length];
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
  if (!m.overlays.length && !m.welcomeBlocked && m.welcomeQueue.length) {
    const show = m.welcomeQueue.shift()!;
    show();
  }
  syncRequests(m);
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
  if (m.focus === 'bots' || m.scrolledPastBot !== m.botCursor) ensureBotVisible(m);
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
function retryMessage(m: Model, ctx: Ctx) {
  const th = activeThread(m), bot = m.openId;
  if (!th || !bot) { toast(m, 'Open a bot first.', 'info'); return; }
  if (m.failedSends[th]?.length) return chooseFailed(m, th, draft => {
    if (m.openId === bot && activeThread(m) === th) send(m, ctx, draft);
  });
  if (m.sending.has(th)) return toast(m, 'Wait for the pending send before retrying.');
  const history = m.threads[th];
  if (history?.loading || history?.error) return toast(m, 'Wait for current chat history before retrying.');
  const u = history?.messages.findLast(x => x.role === 'user');
  if (!u) return toast(m, 'Nothing to retry.');
  const route = m.routes[u.id] ?? u.meta?.route;
  if (u.threadId !== th || u.agentId !== bot || Object.keys(u.meta ?? {}).some(key => key !== 'route')
    || (route && route.action !== 'quick_answer') || m.chatTasks[th]?.some(t => t.originMessageId === u.id)) {
    return toast(m, 'Cannot retry this as chat. Review the original task in Operator.');
  }
  const attachments = [];
  for (const file of u.attachments ?? []) {
    if (!file.dataUrl || !/^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/]+=*$/.test(file.dataUrl)) {
      return toast(m, 'Reattach the original images before sending this message again.');
    }
    attachments.push({ name: file.name ?? 'image', dataUrl: file.dataUrl, size: file.size ?? 0 });
  }
  send(m, ctx, { text: u.content, attachments });
}

// ---- sending -------------------------------------------------------------------------------------------
function send(m: Model, ctx: Ctx, retry?: Draft, confirmed = false) {
  const id = m.openId;
  if (!id) return;
  const cid = selectedChatId(m, id);
  const thId = threadForChat(id, cid);
  const composer = { text: m.input.text.trimEnd(), attachments: [...m.attachments] };
  const draft = retry ?? composer;
  const content = draft.text;
  const required = m.localDrafts?.requiredImages.get(thId) ?? 0;
  if (!retry && required > draft.attachments.length) {
    const input = m.input;
    return confirm(m, 'Discard missing images?', 'Reattach with ^x. Confirm to remove the reminder without sending. Review the draft before pressing Enter again.', () => {
      if (activeThread(m) === thId && m.input === input) m.localDrafts?.requiredImages.delete(thId);
    }, true);
  }
  if (!content.trim() && !draft.attachments.length && !attachmentsReading.get(m.attachments)) return;
  if (m.clearing.has(thId)) return toast(m, 'Wait for this chat to finish clearing.');
  if (retry && KNOWN_SLASH_CMDS.has(content.trimStart().split(/\s+/, 1)[0].toLowerCase())) {
    return toast(m, 'Cannot retry a command as chat. Review and enter it in the composer.');
  }
  if (sideCommand.test(content)) {
    if (!writable(m)) return;
    if (attachmentsReading.get(m.attachments) || draft.attachments.length) return toast(m, 'Finish and remove images before asking /btw.');
    return askOnSide(m, ctx, id, cid, content.replace(sideCommand, '').trim());
  }
  const trimmed = content.trim();
  if (!retry && trimmed.startsWith('/') && slash(m, trimmed, ctx)) return;
  if (!writable(m)) return;
  if (attachmentsReading.get(m.attachments)) return toast(m, 'Still reading images. Wait, then send again.');
  const failed = failedSend(m, thId, draft);
  if (!confirmed && failed?.uncertain) {
    return confirm(m, 'Send again?', `Delivery is uncertain. Check the chat first. Sending again may duplicate this message.\n${draftLabel(draft).slice(0, 200)}`, () => {
      if (m.openId === id && activeThread(m) === thId && failedSend(m, thId, draft) === failed) send(m, ctx, draft, true);
    }, true);
  }
  if (!m.features.parallelTasks && m.running.has(thId)) { toast(m, `${agentById(m, id)?.name ?? 'The bot'} is still working — ^c stops it.`, 'info'); return; }
  const pending = beginSend(m, thId, draft);
  if (!pending) return toast(m, 'Waiting for the server to acknowledge this message.');
  m.local.threadHistory = recordThreadHistory(m.local.threadHistory, thId, content);
  ctx.persist();
  const atts = draft.attachments.map((a) => ({ type: 'image' as const, name: a.name, dataUrl: a.dataUrl }));
  if (!retry || (failed && sameDraft(draft, composer))) {
    m.input = ed(); m.drafts[thId] = ''; m.histIdx = null; m.attachments = []; delete m.draftAttachments[thId];
    m.localDrafts?.clear(m, thId);
  }
  chatOf(m, thId).scroll = 0;
  chatOf(m, thId).sel = null;
  chatOf(m, thId).mouseSel = null;
  m.mouseDrag = null;
  const running = m.running;
  const optimistic = !m.features.parallelTasks && claim(running, thId);
  if (optimistic) running.add(thId);
  const sendReq = cid === MAIN_CHAT_ID ? ctx.api.send(id, content, atts) : ctx.api.send(id, content, atts, cid);
  run(whileCurrent(ctx, pending.current), sendReq.then(res => {
    if (res?.threadId != null && res.threadId !== thId) throw new Error('The server did not confirm this chat.');
    return res;
  }), (m, res) => {
    pending.finish();
    if (res?.messageId && res?.route) {
      m.routes[res.messageId] = res.route;
      const msg = m.threads[thId]?.messages.find((x) => x.id === res.messageId);
      if (msg) msg.meta = { ...(msg.meta ?? {}), route: res.route };
    }
  }, (m, e) => {
    pending.finish();
    if (optimistic && optimistic()) running.delete(thId);
    const uncertain = pending.operation.uncertain || deliveryUncertain(e);
    recoverSend(m, thId, pending.operation, uncertain);
    const where = activeThread(m) === thId ? '' : ` in ${agentById(m, id)?.name ?? id} (${cid})`;
    toast(m, `${uncertain ? 'Delivery uncertain' : 'Not sent'}${where}: ${errText(e)}`, 'error');
  });
}

const WORKSPACE_CMDS = ['/operator', '/search', '/repo', '/workspaces', '/btw'];
const KNOWN_SLASH_CMDS = new Set(['/compact', '/audit', '/approval-audit', '/clear', '/retry', '/copy', '/chat', '/chats', '/side', '/main', '/tasks', '/traces', '/runs', '/vaults', '/vault', '/evals', '/eval', '/goals', '/goal', '/tracking', '/track', '/evidence', '/state', '/telemetry', '/connectors', '/connector', '/channels', '/channel', '/stop', '/cancel', '/steer', '/task', '/help', '/theme', '/attach', ...WORKSPACE_CMDS]);
const SINGLE_SLASH_WORD_RE = /^\/[a-zA-Z][a-zA-Z0-9_-]*$/;

function slash(m: Model, s: string, ctx: Ctx): boolean {
  const [name] = s.split(/\s+/, 1);
  const lower = name.toLowerCase();
  const cmd = WORKSPACE_CMDS.includes(lower) || lower === '/side' || lower === '/main' || lower === '/compact' || lower === '/audit' || lower === '/approval-audit' || lower === '/traces' || lower === '/runs' || lower === '/vaults' || lower === '/vault' || lower === '/evals' || lower === '/eval' || lower === '/goals' || lower === '/goal' || lower === '/tracking' || lower === '/track' || lower === '/evidence' || lower === '/state' || lower === '/telemetry' || lower === '/connectors' || lower === '/connector' || lower === '/channels' || lower === '/channel' ? lower : name;
  const arg = s.slice(cmd.length).trim();
  const clear = () => {
    m.input = ed();
    const thId = activeThread(m);
    if (thId) m.drafts[thId] = '';
    m.histIdx = null;
    m.composerPopup = { idx: 0, dismissed: null };
  };
  switch (cmd) {
    case '/compact': clear(); act(m, 'compact-context', ctx); return true;
    case '/audit': case '/approval-audit': clear(); openApprovalAudit(m, ctx); return true;
    case '/traces': case '/runs': clear(); openTraces(m, ctx); return true;
    case '/vaults': case '/vault': clear(); openVaults(m, ctx, arg ? { vault: arg } : {}); return true;
    case '/evals': case '/eval': clear(); openEvals(m, ctx, arg.toLowerCase() === 'cases' ? { tab: 'cases' } : {}); return true;
    case '/goals': case '/goal': {
      clear();
      const a = arg.toLowerCase();
      if (a === 'checkins' || a === 'checkin') {
        openGoals(m, ctx);
        openGoalCheckins(m, ctx);
        return true;
      }
      const status = a === 'active' || a === 'paused' || a === 'done' ? a : undefined;
      openGoals(m, ctx, status ? { status } : {});
      return true;
    }
    case '/tracking': case '/track': {
      clear();
      const opts: Parameters<typeof openTracking>[2] = {};
      for (const tok of arg.toLowerCase().split(/\s+/).filter(Boolean)) {
        if ((TRACKING_STATUSES as readonly string[]).includes(tok)) opts.status = tok as (typeof TRACKING_STATUSES)[number];
        else if ((TRACKING_KINDS as readonly string[]).includes(tok)) opts.kind = tok as (typeof TRACKING_KINDS)[number];
        else if ((TRACKING_DUE_FILTERS as readonly string[]).includes(tok)) opts.due = tok as (typeof TRACKING_DUE_FILTERS)[number];
      }
      openTracking(m, ctx, opts);
      return true;
    }
    case '/evidence': {
      clear();
      const parsed = parseEvidenceArgs(arg);
      if (parsed.mode === 'invalid') {
        toast(m, parsed.error, 'info');
      } else if (parsed.mode === 'show') {
        openEvidenceShow(m, ctx, parsed.id);
      } else {
        openEvidence(m, ctx, { kind: parsed.kind ?? null, ticket: parsed.ticket ?? null });
      }
      return true;
    }
    case '/state': {
      clear();
      const parsed = parseStateSummaryArgs(arg);
      if (parsed.mode === 'invalid') {
        toast(m, parsed.error, 'info');
      } else if (parsed.mode === 'show') {
        openStateSummaryShow(m, ctx, parsed.id);
      } else if (parsed.mode === 'compact') {
        openStateSummaryCompact(m, ctx, parsed.id);
      } else {
        openStateSummaries(m, ctx, {
          status: parsed.status ?? null,
          ticket: parsed.ticket ?? null,
          preset: parsed.preset ?? null,
        });
      }
      return true;
    }
    case '/telemetry': clear(); openTelemetry(m, ctx); return true;
    case '/connectors': case '/connector': {
      clear();
      const a = arg.toLowerCase();
      const transport = a === 'stdio' || a === 'http' ? a : undefined;
      const risk = a === 'read' || a === 'read-write' ? a : undefined;
      openConnectors(m, ctx, { ...(transport ? { transport } : {}), ...(risk ? { risk } : {}) });
      return true;
    }
    case '/channels': case '/channel': clear(); openChannels(m, ctx); return true;
    case '/operator': clear(); openOperator(m, ctx); return true;
    case '/search':
      if (operatorAvailable(m) && arg.length > 200) { toast(m, 'Use up to 200 characters.', 'error'); return true; }
      clear();
      if (arg) openOperator(m, ctx, arg);
      else openOperatorSearch(m, ctx);
      return true;
    case '/repo': clear(); openRepoTasks(m, ctx, m.openId); return true;
    case '/workspaces': clear(); openRepositoryWorkspaces(m, ctx); return true;
    case '/clear': clear(); act(m, 'clear-chat', ctx); return true;
    case '/retry': clear(); act(m, 'retry', ctx); return true;
    case '/copy': clear(); act(m, 'copy-last', ctx); return true;
    case '/chat': case '/chats': clear(); openChatsOverlay(m, ctx); return true;
    case '/side': clear(); createSideChat(m, ctx, arg); return true;
    case '/main': clear(); goMainChat(m, ctx); return true;
    case '/tasks': clear(); openChatTasksOverlay(m, ctx); return true;
    case '/stop': {
      const id = m.openId;
      const thId = activeThread(m);
      const blockedSecrets = id && thId ? pendingSecretsForThread(m, id, thId) : [];
      if (!arg) {
        if (thId && (m.running.has(thId) || blockedSecrets.length > 0)) { clear(); stop(m, ctx); return true; }
        if (m.features.parallelTasks && thId && activeTasksForThread(m, thId).length > 0) return false;
        clear(); toast(m, 'Nothing is running in this chat.', 'info'); return true;
      }
      if (!m.features.parallelTasks) { clear(); toast(m, 'Parallel tasks need a newer Maestro.', 'info'); return true; }
      if (id && thId && blockedSecrets.length > 0 && cancelBlockedSecretsByArg(m, id, thId, blockedSecrets, arg, ctx, 'Stopped.')) {
        clear(); return true;
      }
      return false; // let Maestro Stage 1 router handle `/stop #N` and `/stop all`
    }
    case '/cancel': {
      const id = m.openId;
      const thId = activeThread(m);
      const blockedSecrets = id && thId ? pendingSecretsForThread(m, id, thId) : [];
      if (!arg && blockedSecrets.length > 0) { clear(); stop(m, ctx); return true; }
      if (!m.features.parallelTasks) { clear(); toast(m, 'Parallel tasks need a newer Maestro.', 'info'); return true; }
      if (arg && id && thId && blockedSecrets.length > 0 && cancelBlockedSecretsByArg(m, id, thId, blockedSecrets, arg, ctx, 'Cancelled.')) {
        clear(); return true;
      }
      return false; // let Maestro Stage 1 router handle `/cancel` and `/cancel #N`
    }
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
  if (SINGLE_SLASH_WORD_RE.test(s) && !KNOWN_SLASH_CMDS.has(lower)) {
    const skillName = lower.slice(1);
    const knownSkill = (m.openId ? (m.composerSkills[m.openId] ?? []) : [])
      .some((sk) => sk.enabled !== false && !sk.overridden && sk.name.toLowerCase() === skillName);
    if (!knownSkill) {
      clear();
      toast(m, `Unknown command: ${name}. Type /help for commands.`, 'error');
      return true;
    }
  }
  return false; // not a command: send as text ("/usr/bin is…")
}

const nextTheme = (m: Model): ThemeName => (m.cfg.theme === 'navy' ? 'light' : m.cfg.theme === 'light' ? 'contrast' : 'navy');

function cancelBlockedSecretsByArg(
  m: Model,
  id: string,
  thId: string,
  blockedSecrets: Model['secrets'],
  arg: string,
  ctx: Ctx,
  label: string,
): boolean {
  const cid = selectedChatId(m, id);
  const active = activeTasksForThread(m, thId);
  if (arg.toLowerCase() === 'all') {
    for (const r of blockedSecrets) declineSecret(m, r, ctx, { silent: true });
    if (m.running.has(thId)) {
      const req = cid === MAIN_CHAT_ID ? ctx.api.stop(id) : ctx.api.stop(id, cid);
      run(ctx, req, (m) => { clearRunProgress(m, thId); });
    }
    for (const tk of active) run(ctx, ctx.api.cancelChatTask(id, cid, tk.id), () => {});
    syncRequests(m);
    toast(m, label, 'info');
    return true;
  }
  const match = /^#?(\d+)$/.exec(arg.trim());
  if (!match) return false;
  const num = Number(match[1]);
  const task = active.find((tk) => tk.taskNumber === num);
  const matching = blockedSecrets.filter((r) => r.taskNumber === num || (task && r.taskId === task.id) || (!r.taskId && r.taskNumber == null));
  if (!matching.length) return false;
  for (const r of matching) declineSecret(m, r, ctx, { silent: true });
  if (task) run(ctx, ctx.api.cancelChatTask(id, cid, task.id), () => {});
  syncRequests(m);
  toast(m, label, 'info');
  return true;
}

function stop(m: Model, ctx: Ctx): boolean {
  const id = m.openId;
  if (!id) return false;
  const cid = selectedChatId(m, id);
  const thId = threadForChat(id, cid);
  const blockedSecrets = pendingSecretsForThread(m, id, thId);
  const isRunning = m.running.has(thId);
  if (!isRunning && !blockedSecrets.length) return false;
  for (const r of blockedSecrets) declineSecret(m, r, ctx, { silent: true });
  if (blockedSecrets.length && m.features.parallelTasks) {
    const taskIds = new Set(blockedSecrets.map((r) => r.taskId).filter((x): x is string => !!x));
    const taskNums = new Set(blockedSecrets.map((r) => r.taskNumber).filter((x): x is number => typeof x === 'number'));
    for (const tk of activeTasksForThread(m, thId)) {
      if (taskIds.has(tk.id) || taskNums.has(tk.taskNumber) || tk.awaitingHuman === 'secret') {
        run(ctx, ctx.api.cancelChatTask(id, cid, tk.id), () => {});
      }
    }
  }
  if (isRunning) {
    const req = cid === MAIN_CHAT_ID ? ctx.api.stop(id) : ctx.api.stop(id, cid);
    run(ctx, req, (m, r) => {
      if (r?.stopped === true || r?.stopped === false) clearRunProgress(m, thId);
      toast(m, r?.stopped === true ? 'Stopped.' : r?.stopped === false ? 'Nothing was running.' : 'Stop not confirmed.', 'info');
    });
  } else {
    toast(m, blockedSecrets.length > 1 ? `Cancelled ${blockedSecrets.length} pending secret requests.` : 'Cancelled pending secret request.', 'info');
  }
  syncRequests(m);
  return true;
}

function attachPath(m: Model, p: string, ctx: Ctx) {
  const threadId = activeThread(m), attachments = m.attachments;
  if (!threadId) return;
  const owns = () => (activeThread(m) === threadId ? m.attachments : m.draftAttachments[threadId]) === attachments;
  attachmentsReading.set(attachments, (attachmentsReading.get(attachments) ?? 0) + 1);
  const image = ctx.readImage(p.replace(/^['"]|['"]$/g, '').replace(/\\ /g, ' ')).finally(() => {
    attachmentsReading.set(attachments, attachmentsReading.get(attachments)! - 1);
  });
  run(whileCurrent(ctx, owns), image, (m, img) => {
    const active = activeThread(m) === threadId;
    if (attachments.length >= 4) { toast(m, 'At most 4 images per message.', 'error'); return; }
    attachments.push(img);
    if (active) toast(m, `Attached ${img.name}`, 'ok');
  });
}

// ---- dialogs -------------------------------------------------------------------------------------------
export function field(key: string, label: string, value = '', more: Partial<FormField> = {}): FormField { return { key, label, value: ed(value), ...more }; }

export function form(m: Model, title: string, fields: FormField[], submit: (v: Record<string, string>) => void, submitLabel?: string) {
  const dialog: Extract<Overlay, { kind: 'form' }> = { kind: 'form', title, fields, idx: 0, submitLabel,
    submit: (values) => { if (!dialog.saving && m.overlays.at(-1) === dialog) submit(values); },
  };
  m.overlays.push(dialog);
}

export function submitForm<T>(m: Model, ctx: Ctx, request: () => Promise<T>, saved: (m: Model, value: T) => void, failed?: (m: Model, e: unknown) => void) {
  const dialog = m.overlays.at(-1);
  if (dialog?.kind !== 'form' || dialog.saving || !writable(m)) return;
  dialog.saving = true;
  run(whileCurrent(ctx, () => m.overlays.at(-1) === dialog), request(), (m, value) => {
    m.overlays.pop();
    saved(m, value);
  }, (m, e) => {
    dialog.saving = false;
    if (failed) failed(m, e);
    else dialog.error = errText(e);
  });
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
function targetAgent(m: Model): Agent | undefined { return agentById(m, focusedBotId(m)); }

/** Server lists are checked at the boundary: anything that isn't an array (or { items: [] }) is empty. */
function asList<T>(x: T): T { const v = x as unknown as { items?: unknown }; return (Array.isArray(x) ? x : Array.isArray(v?.items) ? v.items : []) as T; }

function refreshRunOverlays(m: Model) {
  for (const o of m.overlays) if (o.kind === 'picker' && o.refresh) o.refresh();
}

export function loadContextUsage(m: Model, id: string, thId: string, ctx: Ctx) {
  if (typeof ctx.api.context !== 'function') return;
  run(whileCurrent(ctx, claim(m.contextUsage, thId)), ctx.api.context(id, thId), (m, view) => {
    if (view?.usage?.threadId === thId) {
      m.contextUsage[view.usage.threadId] = view.usage;
    }
    const resolved = view?.resolvedModel || view?.usage?.resolvedModel;
    if (typeof resolved === 'string' && resolved.trim() && m.runSettings[id]) {
      m.runSettings[id].resolvedModel = resolved.trim();
      refreshRunOverlays(m);
    }
  }, () => { /* optional on older Maestro servers */ });
}

function triggerCompaction(m: Model, ctx: Ctx) {
  if (!m.openId) { toast(m, 'Open a chat first.', 'info'); return; }
  if (!writable(m)) return;
  const id = m.openId;
  const cid = selectedChatId(m, id);
  const thId = threadForChat(id, cid);
  const curState = m.compaction[thId];
  if (curState?.phase === 'running' || m.contextUsage[thId]?.compacting) {
    toast(m, 'Compaction already in progress.', 'info');
    return;
  }
  if (curState?.phase === 'queued') {
    toast(m, 'Compaction already queued for after the current turn.', 'info');
    return;
  }
  if (m.running.has(thId)) {
    m.compaction[thId] = { phase: 'queued', agentId: id, chatId: cid, queuedAt: m.now };
    toast(m, 'Turn running — compaction queued until turn finishes.', 'info');
    return;
  }
  executeCompaction(m, id, cid, thId, ctx);
}

function executeCompaction(m: Model, id: string, cid: string, thId: string, ctx: Ctx) {
  const prevUsage = m.contextUsage[thId];
  m.compaction[thId] = { phase: 'running', startedAt: m.now };
  if (prevUsage) {
    m.contextUsage[thId] = { ...prevUsage, compacting: true, updatedAt: m.now };
  } else {
    m.contextUsage[thId] = {
      threadId: thId,
      agentId: id,
      usedTokens: 0,
      maxTokens: 0,
      budgetTokens: 0,
      percent: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      compacting: true,
      compactionCount: 0,
      lastCompactedAt: null,
      toolLevel: 0,
      overBudget: false,
      updatedAt: m.now,
    };
  }
  run(ctx, ctx.api.compact(id, cid), (m, res) => {
    if (res?.queued === true || res?.status === 'queued') {
      m.compaction[thId] = { phase: 'queued', agentId: id, chatId: cid, queuedAt: m.now };
      if (m.contextUsage[thId]) {
        m.contextUsage[thId] = { ...m.contextUsage[thId], compacting: false, updatedAt: m.now };
      }
      toast(m, 'Compaction queued until the current turn finishes.', 'info');
      return;
    }
    const beforeTokens = typeof res?.beforeTokens === 'number' && Number.isFinite(res.beforeTokens)
      ? res.beforeTokens
      : (prevUsage?.usedTokens ?? 0);
    const afterTokens = typeof res?.afterTokens === 'number' && Number.isFinite(res.afterTokens)
      ? res.afterTokens
      : beforeTokens;
    const summary = typeof res?.summary === 'string' ? res.summary.trim() : '';
    const coveredMessages = typeof res?.coveredMessages === 'number' ? res.coveredMessages : undefined;
    m.compaction[thId] = {
      phase: 'done',
      beforeTokens,
      afterTokens,
      summary,
      coveredMessages,
      completedAt: m.now,
    };
    invalidate(m.contextUsage, thId);
    if (res?.usage) {
      m.contextUsage[thId] = { ...res.usage, threadId: thId, compacting: false };
    } else {
      const cur = m.contextUsage[thId];
      const maxTokens = cur?.maxTokens ?? prevUsage?.maxTokens ?? 0;
      const percent = maxTokens > 0 ? Math.min(100, Math.max(0, Math.round((afterTokens / maxTokens) * 100))) : (cur?.percent ?? 0);
      m.contextUsage[thId] = {
        threadId: thId,
        agentId: cur?.agentId || id,
        usedTokens: afterTokens,
        maxTokens,
        budgetTokens: cur?.budgetTokens ?? prevUsage?.budgetTokens ?? 0,
        percent,
        cacheReadTokens: cur?.cacheReadTokens ?? 0,
        cacheWriteTokens: cur?.cacheWriteTokens ?? 0,
        compacting: false,
        compactionCount: (cur?.compactionCount ?? prevUsage?.compactionCount ?? 0) + 1,
        lastCompactedAt: m.now,
        toolLevel: cur?.toolLevel ?? 0,
        overBudget: maxTokens > 0 ? afterTokens > (cur?.budgetTokens || maxTokens) : false,
        updatedAt: m.now,
      };
    }
    const t = m.threads[thId];
    if (res?.message) {
      const enriched: Message = {
        ...res.message,
        threadId: res.message.threadId || thId,
        agentId: res.message.agentId || id,
        meta: {
          ...(res.message.meta ?? {}),
          kind: res.message.meta?.kind ?? 'summary',
          beforeTokens: res.message.meta?.beforeTokens ?? beforeTokens,
          afterTokens: res.message.meta?.afterTokens ?? afterTokens,
          summary: res.message.meta?.summary ?? summary,
          ...(coveredMessages !== undefined && res.message.meta?.coveredMessages === undefined ? { coveredMessages } : {}),
        },
      };
      upsertMessage(m, enriched, ctx);
    } else if (t && res?.compacted !== false && res?.status !== 'noop' && res?.status !== 'already_compact') {
      const msgId = (typeof res?.summaryId === 'string' && res.summaryId) ? res.summaryId : `compact:${thId}:${m.now}`;
      if (!t.messages.some((existing) => existing.id === msgId)) {
        const localMsg: Message = {
          id: msgId,
          threadId: thId,
          agentId: id,
          role: 'assistant',
          content: summary,
          meta: {
            kind: 'summary',
            manual: true,
            beforeTokens,
            afterTokens,
            summary,
            ...(coveredMessages !== undefined ? { coveredMessages } : {}),
          },
          createdAt: m.now,
        };
        upsertMessage(m, localMsg, ctx);
      }
    }
    loadContextUsage(m, id, thId, ctx);
    toast(m, formatCompactedHeadline(beforeTokens, afterTokens), 'ok');
  }, (m, e) => {
    if (m.contextUsage[thId]) {
      m.contextUsage[thId] = { ...m.contextUsage[thId], compacting: false, updatedAt: m.now };
    }
    if (e instanceof ApiError && (e.status === 409 || e.code === 'turn_running' || e.code === 'busy')) {
      const raw = errText(e);
      const message = /turn.*running|running.*turn/i.test(raw) ? raw : `Cannot compact while a turn is running: ${raw}`;
      m.compaction[thId] = { phase: 'error', message, at: m.now };
      toast(m, message, 'error');
    } else {
      const raw = errText(e);
      m.compaction[thId] = { phase: 'error', message: raw, at: m.now };
      toast(m, `Compact failed: ${raw}`, 'error');
    }
  });
}

export function loadRun(m: Model, id: string, ctx: Ctx) {
  const thId = activeThread(m, id) ?? thread(id);
  loadContextUsage(m, id, thId, ctx);
  const scope = m.runSettings[id]?.scope ?? 'agent';
  const current = claim(m.runSettings, id);
  m.runSettings[id] = { ...emptyRun(), scope, threadId: thId };
  run(whileCurrent(ctx, () => current() && activeThread(m, id) === thId), fetchRun(ctx.api, id, scope, thId), (m, r) => {
    m.runSettings[id] = r;
    refreshRunOverlays(m);
  }, (m, e) => {
    m.runSettings[id] = { ...emptyRun(), scope, threadId: thId, loaded: true, error: errText(e) };
    refreshRunOverlays(m);
  });
}

function openOrToast(m: Model): Agent | null {
  const a = m.agents.find((x) => x.id === m.openId);
  if (!a) toast(m, 'Open a bot first.', 'info');
  return a ?? null;
}

function targetOrToast(m: Model): Agent | null {
  const a = targetAgent(m);
  if (!a) toast(m, 'Select a bot first.', 'info');
  return a ?? null;
}

const unsupported = 'needs a newer Maestro';

function runMenuContent(m: Model, a: Agent) {
  const r = m.runSettings[a.id];
  const modSrc = modelSourceLabel(r);
  const shownModel = displayModel(r);
  const ctxSrc = sourceLabel(r.windowSource);
  const effSrc = r.layered ? sourceLabel(r.sources.effort, r.cliConfigSource) : '';
  const items = [
    { label: `Model      ${r.provider && r.layered && r.provider !== shownModel ? `${r.provider} · ` : ''}${shownModel || '—'}${modSrc ? `  (${modSrc})` : ''}`, value: 'model', disabled: r.modelSupported ? undefined : unsupported },
    { label: `Context    ${r.window ? tokens(r.window) : (r.windowSource === 'unknown' || r.windowSource === 'unreported' ? 'unknown' : '—')}${ctxSrc ? `  (${ctxSrc})` : ''}`, value: 'context', disabled: r.contextSupported || r.contextPerBot ? undefined : unsupported },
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
  if (r.error) { toast(m, r.error, 'error'); loadRun(m, a.id, ctx); return; }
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
      if (!cur?.loaded || cur.saving || cur.threadId !== activeThread(m) || m.openId !== a.id) return;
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
  if (!r?.loaded || r.threadId !== activeThread(m)) { loadRun(m, a.id, ctx); toast(m, 'Loading model settings…', 'info'); return null; }
  if (r.saving) { toast(m, 'Saving model settings…'); return null; }
  if (r.error) { toast(m, r.error, 'error'); return null; }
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

function ownsRun(m: Model, a: Agent, r: RunInfo) {
  return m.runSettings[a.id] === r && m.openId === a.id && activeThread(m) === r.threadId;
}

function putLlm(m: Model, a: Agent, r: RunInfo, body: Record<string, unknown>, ctx: Ctx, what: string) {
  if (!writable(m) || !ownsRun(m, a, r) || !r.loaded || r.saving) return;
  const where = r?.layered && r.scope === 'chat' ? 'this chat' : a.name;
  const savedMsg = `Saved for ${where}: ${what}`;
  const snap = cloneRun(r);
  r.saving = true;
  const onErr = (m: Model, e: unknown) => rollbackRun(m, a.id, r, snap, e);
  const request = whileCurrent(ctx, () => m.runSettings[a.id] === r);
  if (r.layered) {
    // PUT replaces the layer's whole override: start from that layer, drop cleared fields.
    const full: Record<string, unknown> = { ...layerOf(r), ...body };
    for (const k of Object.keys(full)) if (full[k] === undefined || full[k] === null || full[k] === '') delete full[k];
    applyOptimisticLlm(r, body, full);
    refreshRunOverlays(m);
    const path = r.scope === 'chat' ? threadLlmPath(a.id, r.threadId) : `/api/agents/${encodeURIComponent(a.id)}/llm`;
    run(request, ctx.api.put(path, full), (m) => { toast(m, savedMsg, 'ok'); loadRun(m, a.id, ctx); }, onErr);
    return;
  }
  // PUT replaces the whole override, so carry the other fields along.
  const full: Record<string, unknown> = { provider: r?.overrideProvider || undefined, model: r?.overrideModel || undefined, ...(r?.effortSupported && r.effort ? { effort: r.effort } : {}), ...(r?.contextPerBot && r.contextOverride ? { contextWindow: r.contextOverride } : {}), ...body };
  if (r) { applyOptimisticLlm(r, body, full); refreshRunOverlays(m); }
  run(request, ctx.api.put(`/api/agents/${encodeURIComponent(a.id)}/llm`, full), (m) => { toast(m, savedMsg, 'ok'); loadRun(m, a.id, ctx); }, onErr);
}

function pickModel(m: Model, a: Agent, ctx: Ctx) {
  const r = needRun(m, a, ctx, (r) => r.modelSupported, 'The model');
  if (!r) return;
  const clis = r.layered ? ctx.api.get<{ clis?: { id: string; installed?: boolean; install?: string; auth?: { state?: string } }[] }>('/api/cli').catch(() => ({ clis: [] })) : Promise.resolve({ clis: [] });
  const parent = m.overlays.at(-1), scope = r.scope, view = m.view;
  const current = claim(r, 'model-picker');
  const valid = () => current() && m.overlays.at(-1) === parent && m.view === view && ownsRun(m, a, r) && r.scope === scope;
  run(whileCurrent(ctx, valid), Promise.all([ctx.api.providers(), clis]), (m, [pv, cl]) => {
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
      for (const mod of models) items.push({ label: (p.kind === 'mock' || p.id === 'mock') && mod === p.id ? name : `${name} · ${mod}`, value: `${p.id}\u0001${mod}`, hint: mod === r.model && p.id === r.provider ? 'current' : '', disabled: usable ? undefined : why });
    }
    items.push({ label: 'Type a model name…', value: '\u0000custom' });
    const missing = ordered.filter((p) => p.kind === 'cli' && cliById.get(p.id)?.installed === false).map((p) => cliById.get(p.id)?.install).filter(Boolean);
    const note = r.layered ? `API keys and CLI sign-in live in 8 Settings.${missing.length ? ` Install a CLI with e.g. ${missing[0]}` : ''}` : undefined;
    m.overlays.push({ kind: 'picker', title: `Model for ${a.name}`, note, idx: Math.max(0, items.findIndex((i) => i.hint === 'current')), items, pick: (v) => {
      if (!valid()) return;
      if (v === '\u0000default') return putLlm(m, a, r, { provider: undefined, model: undefined }, ctx, r.layered && r.scope === 'chat' ? 'bot default model' : 'server default model');
      if (v === '\u0000custom') return form(m, `Model for ${a.name}`, [field('model', 'Model id', r.model, { placeholder: 'e.g. grok-4' })], (res) => { m.overlays.pop(); const mod = res.model.trim(); putLlm(m, a, r, { provider: r.provider || undefined, model: mod || undefined }, ctx, mod ? (r.provider && r.provider !== mod ? `${r.provider} · ${mod}` : mod) : 'default model'); });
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
      putLlm(m, a, r, { provider, model: model || undefined, ...(cur.layered && !sameProvider ? { effort: undefined, contextWindow: undefined } : {}) }, ctx, `${label}${clearedNote}`);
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
    if (!writable(m) || !ownsRun(m, a, r) || r.saving) return;
    const label = n ? `${tokens(n)} tokens` : 'automatic';
    if (r.contextPerBot) return putLlm(m, a, r, { contextWindow: n ?? undefined }, ctx, `context ${n ? tokens(n) : 'auto'}`);
    const snap = cloneRun(r);
    r.saving = true;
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
  m.overlays.push({ kind: 'picker', title: `Reasoning effort for ${a.name}`, idx: Math.max(0, items.findIndex((i) => i.hint === 'current')), items, pick: (v) => putLlm(m, a, r, { effort: v || undefined }, ctx, `effort ${v || 'default'}`) });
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
    case 'approvals': openRequests(m); return;
    case 'operator': openOperator(m, ctx); return;
    case 'operator-search': openOperatorSearch(m, ctx); return;
    case 'repo-tasks': openRepoTasks(m, ctx); return;
    case 'repo-workspaces': openRepositoryWorkspaces(m, ctx); return;
    case 'focus-secret': focusSecret(m); return;
    case 'rooms': openRooms(m, ctx); return;
    case 'tables': openSharedTables(m, ctx); return;
    case 'usage': openUsage(m, ctx); return;
    case 'traces': openTraces(m, ctx); return;
    case 'vaults': openVaults(m, ctx); return;
    case 'evals': openEvals(m, ctx); return;
    case 'goals': openGoals(m, ctx); return;
    case 'tracking': openTracking(m, ctx); return;
    case 'evidence': openEvidence(m, ctx); return;
    case 'state': openStateSummaries(m, ctx); return;
    case 'telemetry': openTelemetry(m, ctx); return;
    case 'connectors': openConnectors(m, ctx); return;
    case 'policy': openPolicy(m, ctx); return;
    case 'policy-bot': pickLevel(m, ctx, 'agent'); return;
    case 'policy-chat': pickLevel(m, ctx, 'chat'); return;
    case 'approval-audit': openApprovalAudit(m, ctx); return;
    case 'stored-secrets': openSecretsList(m, ctx); return;
    case 'mcp': openMcp(m, ctx); return;
    case 'installed-import': openInstalledImport(m, ctx); return;
    case 'checkins': openCheckins(m, ctx); return;
    case 'worker-defaults': openWorkerDefaults(m, ctx); return;
    case 'server-updates': openServerUpdates(m, ctx); return;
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
    case 'peer-groups': case 'bot-connections': case 'bot-messaging': case 'messaging-limits': openMessaging(m, ctx, a); return;
    case 'run-setup': runSetupAgain(m, ctx); return;
    case 'chats': openChatsOverlay(m, ctx); return;
    case 'new-side-chat': createSideChat(m, ctx); return;
    case 'main-chat': goMainChat(m, ctx); return;
    case 'close-chat-tab': closeActiveChatTab(m, ctx); return;
    case 'prev-chat': cycleChat(m, -1, ctx); return;
    case 'next-chat': cycleChat(m, 1, ctx); return;
    case 'chat-tasks': openChatTasksOverlay(m, ctx); return;
    case 'cancel-message': {
      const b = selectedBlock(m);
      const rec = b && m.features.messagingV2 ? m.agentMessages.find((r) => r.senderMessageId === b.msgId) : undefined;
      if (!rec) { toast(m, 'Select a bot message card first ([ ]).', 'info'); return; }
      cancelMessage(m, rec.id, ctx); return;
    }
    case 'answer-question': answerInChat(m, ctx, selectedBlock(m)?.msgId); return;
    case 'browser-view': {
      const id = agent?.id;
      if (!id) { toast(m, 'Pick a bot first.', 'info'); return; }
      openViewer(m, ctx, id);
      return;
    }
    case 'attach-pane': {
      m.attachPane = !m.attachPane;
      if (!m.attachPane) return;
      const L = layout(m);
      if (!L.attach) toast(m, !m.openId || !L.right || m.view !== 'chat'
        ? 'Open a chat to see the attach pane.'
        : `Attach needs ${MIN_ATTACH_WIDTH} chat columns. Widen the terminal.`);
      if (m.view !== 'tasks') loadTasks(m, ctx);
      return;
    }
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
      const { nextMode, modeLock } = updateSettings(m.cfg);
      if (modeLock) return toast(m, `Auto-update controlled by ${modeLock}.`);
      m.cfg = { ...m.cfg, autoUpdate: nextMode };
      ctx.saveConfig(m.cfg);
      if (nextMode === 'off' && m.update?.status !== 'rolled-back') m.update = null;
      else if (nextMode === 'notify' && m.update?.status === 'staged') m.update = { ...m.update, status: 'available' };
      toast(m, `Auto-update: ${nextMode} on next start`, 'ok');
      return;
    }
    case 'update-channel': {
      const { nextChannel, channelLock } = updateSettings(m.cfg);
      if (channelLock) return toast(m, `Update channel controlled by ${channelLock}.`);
      m.cfg = { ...m.cfg, updateChannel: nextChannel };
      ctx.saveConfig(m.cfg);
      if (m.update?.status !== 'rolled-back') m.update = null;
      toast(m, `Update channel: ${nextChannel} on next start`, 'ok');
      return;
    }
    case 'stop': if (!stop(m, ctx)) toast(m, 'Nothing is running.', 'info'); return;
  }
  if (a.startsWith('view-')) {
    const v = a.slice(5) as View;
    if (!VIEWS.includes(v)) return;
    if (v === 'identity' && !m.features.identity) { toast(m, 'This server has no bot identity files. Update Maestro to use 9 Identity.', 'info'); return; }
    if (v === 'files' && m.focus === 'bots') {
      if (!agent) return toast(m, 'Select a bot to browse its files.');
      if (agent.id !== m.openId) openAgent(m, agent.id, ctx, false);
      if (m.openId !== agent.id) return;
    }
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
    case 'edit-agent': { const t = targetOrToast(m); if (t) agentForm(m, ctx, t); return; }
    case 'rename-agent': { const t = targetOrToast(m); if (t) form(m, `Rename ${t.name}`, [field('name', 'Name', t.name)], (v) => {
      const name = v.name.trim(); if (!name) return; if (!writable(m)) return; m.overlays.pop();
      run(ctx, ctx.api.updateAgent(t.id, { name }), (m, s) => { const i = m.agents.findIndex((x) => x.id === s.id); if (i >= 0) m.agents[i] = { ...m.agents[i], ...s }; toast(m, 'Renamed.', 'ok'); });
    }, 'rename'); return; }
    case 'delete-agent': { const t = targetOrToast(m); if (t) confirm(m, `Delete ${t.name}?`, `This deletes ${t.name}'s chat history, tasks and routines on the server. It can't be undone.`, () => {
      if (!writable(m)) return;
      run(ctx, ctx.api.deleteAgent(t.id), (m) => {
        invalidate(m, 'agents');
        setAgents(m, m.agents.filter((x) => x.id !== t.id), ctx);
        toast(m, `Deleted ${t.name}.`, 'ok');
      });
    }, true); return; }
    case 'pin': { const t = targetOrToast(m); if (t) {
      const next = snapshotSidebarLocal(m.local);
      if (next.pins.includes(t.id)) {
        next.pins = next.pins.filter((x) => x !== t.id);
        if (next.primary === t.id) next.primary = null;
        toast(m, `Unpinned ${t.name}`, 'info');
      } else {
        next.pins.push(t.id);
        toast(m, `Pinned ${t.name}`, 'ok');
      }
      persistSidebarChange(m, next, ctx);
      ensureBotVisible(m);
    } return; }
    case 'primary': { const t = targetOrToast(m); if (t) {
      const next = snapshotSidebarLocal(m.local);
      next.primary = next.primary === t.id ? null : t.id;
      if (next.primary) next.pins = [t.id, ...next.pins.filter((x) => x !== t.id)];
      persistSidebarChange(m, next, ctx);
      toast(m, next.primary ? `${t.name} is your primary bot ★` : 'No primary bot.', 'ok');
    } return; }
    case 'section': { const t = targetOrToast(m); if (t) pickSection(m, t, ctx); return; }
    case 'retry': return retryMessage(m, ctx);
    case 'copy-last': {
      const r = lastReply(m);
      if (!r) { toast(m, 'No reply to copy yet.', 'info'); return; }
      ctx.copy(r.content); toast(m, 'Copied the last reply.', 'ok'); return;
    }
    case 'compact-context': return triggerCompaction(m, ctx);
    case 'clear-chat': { const openBot = openOrToast(m); if (openBot) { const id = openBot.id; const cid = selectedChatId(m, id); const thId = threadForChat(id, cid); const name = openBot.name ?? 'this bot'; confirm(m, 'Clear chat history?', `Deletes every message in this chat with ${name} on the server.`, () => {
      if (!writable(m) || activeThread(m) !== thId || m.clearing.has(thId)) return;
      m.clearing.add(thId);
      const req = cid === MAIN_CHAT_ID ? ctx.api.clear(id) : ctx.api.clear(id, cid);
      run(ctx, req, (m) => {
        if (!m.clearing.delete(thId)) return;
        pruneRoutesForThread(m, thId);
        m.threads[thId] = { messages: [], hasMore: false, oldestId: null, loaded: true, loading: false, loadingOlder: false };
        delete m.chatTasks[thId]; delete m.contextUsage[thId]; delete m.compaction[thId]; delete m.failedSends[thId]; m.sending.delete(thId);
        m.local.threadHistory = m.local.threadHistory?.filter((entry) => entry.threadId !== thId);
        if (activeThread(m) === thId) m.histIdx = null;
        ctx.persist();
        m.overlays = m.overlays.filter((o) => o.kind !== 'chat-tasks' || o.threadId !== thId);
        if (cid === MAIN_CHAT_ID) { invalidate(m.previews, id); delete m.previews[id]; }
        loadContextUsage(m, id, thId, ctx);
        toast(m, 'Chat cleared.', 'ok');
      }, (m, e) => { if (m.clearing.delete(thId)) toast(m, errText(e), 'error'); });
    }, true); } return; }
    case 'attach-file': {
      const th = activeThread(m), owner = m.openId, generation = m.attachments;
      if (!th) return toast(m, 'Open a chat first.');
      form(m, 'Attach an image', [field('path', 'File path', '', { placeholder: '~/Pictures/screenshot.png', hint: 'png, jpg, gif or webp · up to 8 MB' })], (v) => {
        m.overlays.pop();
        if (m.openId !== owner || activeThread(m) !== th || m.attachments !== generation) return toast(m, 'Draft changed. Reopen Attach in the intended chat.');
        if (v.path.trim()) attachPath(m, v.path.trim(), ctx);
      }, 'attach');
      return;
    }
    case 'editor': {
      const th = activeThread(m), input = m.input;
      if (!th) { toast(m, 'Open a bot first.', 'info'); return; }
      run(ctx, ctx.edit(input.text, 'md'), (m, text) => { if (text !== null && activeThread(m) === th && m.input === input) { m.input = ed(text.replace(/\n$/, '')); m.focus = 'input'; } });
      return;
    }
    case 'new-task': if (openOrToast(m)) newTask(m, ctx); return;
    case 'new-routine': if (openOrToast(m)) newRoutine(m, ctx); return;
    case 'add-memory': return addMemory(m, ctx);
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
    submitForm(m, ctx, () => ctx.api.createRoutine({ agentId: id, name: v.name.trim(), cron: v.cron.trim(), prompt: v.prompt, ...(chatId !== undefined ? { chatId } : {}) }), (m) => { toast(m, 'Routine saved.', 'ok'); m.view = 'routines'; loadPanel(m, ctx); });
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
  syncRequests(m);
  if (layout(m).tooSmall) {
    if (ev.type === 'key' && ev.key.id === 'ctrl+c') ctx.quit();
    else if (!m.browser && !m.overlays.length && m.focus === 'input' && m.view === 'chat') {
      if (ev.type === 'paste') paste(m, ev.text);
      else if (ev.type === 'key' && ev.key.text) m.input = insert(m.input, ev.key.text);
    }
    return;
  }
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
  m.quitArmedAt = 0;
  if (o?.kind === 'rooms' && o.room) {
    o.room.input = insert(o.room.input, text);
    o.room.popup = { idx: 0, dismissed: null };
    return;
  }
  if (o?.kind === 'form' && o.saving) return;
  if (o?.kind === 'form') { const f = o.fields[o.idx]; f.value = insert(f.value, f.multiline ? text : text.replace(/\n/g, ' ')); return; }
  if (o?.kind === 'palette') { o.query = insert(o.query, text.replace(/\n/g, ' ')); o.idx = 0; return; }
  if (o) return;
  if (m.filter.active) { m.filter.text = insert(m.filter.text, text.replace(/\n/g, ' ')); return; }
  if (!m.openId) return;
  m.requestFocus = null;
  m.focus = 'input';
  m.view = 'chat';
  m.input = insert(m.input, text);
  m.composerPopup = { idx: 0, dismissed: null };
}

const DOUBLE_CLICK_MS = 400;
const KEEP_PALETTE_OPEN = new Set(['run-settings', 'pick-model', 'pick-context', 'pick-effort', 'theme']);
const NO_MOUSE_FOOTER_ACTIONS = new Set<Action>(['approve', 'panel-cancel']);

function dispatchContextAction(m: Model, ctxName: ReturnType<typeof keyCtx>, a: Action, ctx: Ctx, keyId?: string) {
  if (ctxName === 'input') {
    if (a === 'escape') { m.focus = 'bots'; return; }
    if (a === 'send') { send(m, ctx); return; }
    if (a === 'newline') { m.input = insert(m.input, '\n'); return; }
    if (a === 'page-up' || a === 'page-down') { chatAction(m, a, ctx); return; }
    if (a === 'run-code') { runCode(m, ctx); return; }
    act(m, a, ctx);
    return;
  }
  if (ctxName === 'takeover' || ctxName === 'secret' || ctxName === 'approval') {
    if (a === 'palette' || a === 'help' || a === 'attach-pane') return act(m, a, ctx);
    return cardAction(m, a, ctx);
  }
  if (ctxName === 'bots') return botsAction(m, a, ctx);
  if (ctxName === 'chat') return chatAction(m, a, ctx, keyId);
  if (ctxName === 'panel') {
    if (a === 'palette' || a === 'help' || a === 'approvals' || a === 'attach-pane' || a === 'theme' || a === 'focus-next' || a === 'focus-prev' || a === 'run-settings' || a === 'new-side-chat') return act(m, a, ctx);
    return panelAction(m, a, ctx);
  }
}

function scrollBy(offset: number, delta: number, max: number) {
  const start = Math.max(0, Math.min(offset, max));
  return Math.max(0, Math.min(start + delta, max));
}

function finishMouseDrag(m: Model, ev: Extract<InputEvent, { type: 'mouse' }>, ctx: Ctx) {
  const drag = m.mouseDrag;
  m.mouseDrag = null;
  if (!drag) return;
  const cs = m.chat[drag.threadId];
  if (!cs?.mouseSel) return;
  const pt = chatPointAt(m, ev.x, ev.y, true);
  if (pt) cs.mouseSel = { ...cs.mouseSel, head: pt };
  if (!drag.moved && samePoint(cs.mouseSel.anchor, cs.mouseSel.head)) {
    cs.mouseSel = null;
    return;
  }
  const text = mouseSelectionText(m);
  if (!text) { cs.mouseSel = null; return; }
  ctx.copy(text);
  toast(m, 'Copied selection.', 'ok');
}

function mouse(m: Model, ev: Extract<InputEvent, { type: 'mouse' }>, ctx: Ctx) {
  if (ev.pixels) return;
  if ((m.conn.everOnline || m.conn.state === 'online') && (ev.action === 'down' || ev.action === 'wheelup' || ev.action === 'wheeldown') && !isWelcomeOverlay(m.overlays.at(-1))) {
    m.welcomeBlocked = true;
    m.welcomeQueue.length = 0;
  }
  if (m.overlays.length && m.mouseDrag) m.mouseDrag = null;
  if (m.mouseDrag && (ev.action === 'drag' || ev.action === 'up')) {
    if (ev.action === 'drag' && ev.button !== 0) return;
    const cs = m.chat[m.mouseDrag.threadId];
    if (ev.action === 'drag' && cs?.mouseSel) {
      const pt = chatPointAt(m, ev.x, ev.y, true);
      if (pt) {
        if (!samePoint(pt, cs.mouseSel.anchor)) m.mouseDrag.moved = true;
        cs.mouseSel = { ...cs.mouseSel, head: pt };
      }
      return;
    }
    if (ev.action === 'up') { finishMouseDrag(m, ev, ctx); return; }
  }
  if (ev.action === 'wheelup' || ev.action === 'wheeldown') {
    if (m.overlays.length) {
      const o = m.overlays[m.overlays.length - 1];
      const d = ev.action === 'wheelup' ? -3 : 3;
      if (o.kind === 'help' || o.kind === 'detail') o.scroll = scrollBy(o.scroll, d, overlayScrollMax(m, o));
      else if (o.kind === 'chat-tasks' && o.detail) o.detailScroll = Math.max(0, o.detailScroll + d);
      else if (o.kind === 'approvals') selectRequest(m, o, o.idx + Math.sign(d));
      else if (o.kind === 'admin') overlayKey(m, mkKey(d > 0 ? 'down' : 'up'), ctx);
      else if (o.kind === 'palette' || o.kind === 'picker' || o.kind === 'chats' || o.kind === 'chat-tasks') {
        const listLen = o.kind === 'palette' ? filteredCommands(m, o.query.text).length
          : o.kind === 'picker' ? o.items.length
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
      const start = effectiveBotScroll(bl, m.botScroll, h);
      let next = start + d * 3;
      if (d < 0 && start > 0 && start <= bl.pinnedHeight) next = start - TILE_H;
      else if (d > 0 && start < bl.pinnedHeight) next = start + TILE_H;
      m.botScroll = effectiveBotScroll(bl, next, h);
      if (m.focus === 'bots') {
        const visible = bl.entries.filter(e => e.y >= m.botScroll && e.y + e.h <= m.botScroll + h);
        if (visible.length && !visible.some(e => e.id === m.botCursor)) m.botCursor = visible.at(d > 0 ? 0 : -1)!.id;
      } else if (m.botScroll !== start) m.scrolledPastBot = m.botCursor;
    }
    else if (inside(L.right)) {
      if (m.view === 'chat') chatScroll(m, -d * 3, ctx);
      else if (m.view === 'files' && m.panels.files?.type === 'file') m.panels.scroll = scrollBy(m.panels.scroll, d * 3, fileScrollMax(m));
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
      if (o.kind === 'approvals') {
        const wasSelected = o.idx === h.idx;
        selectRequest(m, o, h.idx);
        if (wasSelected) overlayKey(m, mkKey('enter'), ctx);
        return;
      }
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
    case 'tab': m.tabShift = undefined; act(m, `view-${h.view}`, ctx); return;
    case 'tab-shift': m.tabShift = Math.max(0, (m.tabShift ?? 0) + h.dir); return;
    case 'chat-tab': if (m.openId) switchChat(m, m.openId, h.chatId, ctx, m.focus === 'input'); return;
    case 'chat-tab-close': if (m.openId) closeChatTab(m, m.openId, h.chatId, ctx); return;
    case 'chat-tab-shift': {
      if (!m.openId) return;
      const sideCount = Math.max(0, openChatTabsForAgent(m, m.openId).length - 1);
      if (sideCount <= 0) { m.chatTabShift = undefined; return; }
      const r = layout(m).right;
      const curStart = r ? (computeChatTabWindow(m, r)?.start ?? (m.chatTabShift ?? 0)) : (m.chatTabShift ?? 0);
      m.chatTabShift = Math.max(0, Math.min(curStart + h.dir, sideCount - 1));
      return;
    }
    case 'bot': m.botCursor = h.agentId; openAgent(m, h.agentId, ctx, true); return;
    case 'bots-area': m.focus = 'bots'; return;
    case 'header-model': act(m, 'run-settings', ctx); return;
    case 'header-compact': act(m, 'compact-context', ctx); return;
    case 'header-chats': openChatsOverlay(m, ctx, m.openId); return;
    case 'header-new-chat': createSideChat(m, ctx); return;
    case 'header-main-chat': goMainChat(m, ctx); return;
    case 'header-tasks': case 'task-strip': openChatTasksOverlay(m, ctx, undefined, m.openId); return;
    case 'header-approvals': act(m, 'approvals', ctx); return;
    case 'chat-input': if (m.openId) { m.requestFocus = null; m.focus = 'input'; } return;
    case 'chat-body': {
      if (!m.openId) return;
      m.focus = 'chat';
      const pt = chatPointAt(m, ev.x, ev.y);
      const cs = chatState(m);
      if (pt && cs && chatBodyContains(m, ev.x, ev.y)) {
        cs.mouseSel = { anchor: pt, head: pt };
        m.mouseDrag = { threadId: activeThread(m)!, moved: false };
      } else clearMouseSel(m);
      return;
    }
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
  if (!isWelcomeOverlay(m.overlays.at(-1))) {
    m.welcomeBlocked = true;
    m.welcomeQueue.length = 0;
  }
  if (k.id === 'ctrl+c') return ctrlC(m, ctx);
  // A single read can combine Esc with a printable key or Tab. Explicit CSI Alt+Tab is unambiguous.
  const alt = /^alt\+(.)$/u.exec(k.id);
  if ((alt || (k.escPrefixed && k.id === 'alt+tab')) && !isBound(k.id)) {
    key(m, mkKey('escape'), ctx);
    return key(m, alt ? printable(alt[1]) : mkKey('tab'), ctx);
  }
  m.quitArmedAt = 0;
  if (m.overlays.length) return overlayKey(m, k, ctx);
  if (m.filter.active) return filterKey(m, k, ctx);
  const ctxName = keyCtx(m);
  if (k.id === 'ctrl+p' && (m.approvals.length || m.takeovers.length)) return openRequests(m);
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
  if (globalA) return act(m, globalA, ctx);
  if (ctxName === 'panel') {
    const pa = lookup('panel', k.id, m.view);
    if (pa) return panelAction(m, pa, ctx);
  }
  if (!typing) { const na = lookupNotTyping(k.id); if (na) return act(m, na, ctx); }
  const a = lookup(ctxName, k.id, m.view);
  if (ctxName === 'input') return inputKey(m, k, a, ctx);
  if (a) dispatchContextAction(m, ctxName, a, ctx, k.id);
}

function ctrlC(m: Model, ctx: Ctx) {
  if (m.overlays.length) {
    const closed = m.overlays.pop();
    if (closed?.kind === 'confirm' && closed.quitWithDraft && m.quitArmedAt && m.now - m.quitArmedAt < 1500) return ctx.quit(0);
    if (closed?.kind === 'picker') closed.cancel?.();
    if (closed?.kind === 'rooms') leaveRoom(m, closed);
    m.quitArmedAt = m.now;
    return;
  }
  if (m.requestFocus) { m.requestFocus = null; return; }
  if (m.filter.active || m.filter.text.text) { m.filter = { active: false, text: ed() }; m.quitArmedAt = m.now; return; }
  if (m.quitArmedAt && m.now - m.quitArmedAt < 1500) { ctx.quit(0); return; }
  m.quitArmedAt = m.now;
  if (m.focus !== 'bots' && m.view === 'chat' && stop(m, ctx)) return;
  const th = activeThread(m);
  if (m.focus === 'input' && (m.input.text || m.attachments.length || attachmentsReading.get(m.attachments) || (th && m.localDrafts?.requiredImages.has(th)))) {
    const input = m.input;
    const clear = () => {
      if (activeThread(m) !== th || m.input !== input) return;
      m.input = ed(); m.attachments = []; m.histIdx = null;
      if (th) m.localDrafts?.clear(m, th);
      toast(m, m.localDrafts?.enabled ? 'Draft cleared.' : 'Cleared. ^c again to quit.', 'info');
    };
    if (m.localDrafts?.enabled) {
      m.overlays.push({ kind: 'confirm', title: 'Discard this draft?', danger: true, quitWithDraft: true, yes: clear,
        body: 'Press ^c again to quit without clearing. Only unsent text can be recovered. Press y to clear text and images instead.' });
      return;
    }
    return clear();
  }
  toast(m, 'Press ^c again to quit.', 'info');
}

function focusComposerSlash(m: Model, ctx: Ctx, initial = '/') {
  const target = m.openId ?? m.botCursor;
  if (!target) { toast(m, 'Open a bot first to run slash commands.', 'info'); return; }
  if (!m.openId) openAgent(m, target, ctx, true);
  else { m.view = 'chat'; m.focus = 'input'; m.requestFocus = null; }
  if (!m.input.text) {
    m.input = ed(initial);
    m.histIdx = null;
    m.composerPopup = { idx: 0, dismissed: null };
  } else {
    toast(m, 'Composer focused — clear or edit draft to run a /command.', 'info');
  }
}

function botsAction(m: Model, a: Action, ctx: Ctx) {
  switch (a) {
    case 'up': case 'down': case 'left': case 'right': case 'top': case 'bottom': moveBot(m, a); return;
    case 'open':
      if (m.botCursor && m.botCursor === m.openId && m.view === 'chat') { m.focus = 'input'; m.requestFocus = null; }
      else if (m.botCursor) openAgent(m, m.botCursor, ctx);
      else if (m.openId) { m.view = 'chat'; m.focus = 'input'; m.requestFocus = null; }
      return;
    case 'focus-input':
      if (m.openId) { m.view = 'chat'; m.focus = 'input'; m.requestFocus = null; }
      else if (m.botCursor) openAgent(m, m.botCursor, ctx, true);
      return;
    case 'filter': m.filter = { active: true, text: m.filter.text }; return;
    default: act(m, a, ctx);
  }
}

function filterKey(m: Model, k: Key, ctx: Ctx) {
  const visibleIds = () => botsLayout(m, botsListWidth(m)).entries.map((e) => e.id);
  if (k.id === 'escape') { m.filter = { active: false, text: ed() }; ensureBotVisible(m); return; }
  if (k.id === 'enter') {
    const raw = m.filter.text.text.trim();
    m.filter.active = false;
    const ids = visibleIds();
    const id = ids.includes(m.botCursor ?? '') ? m.botCursor : ids[0];
    m.filter.text = ed();
    if (id) { openAgent(m, id, ctx); return; }
    if (raw) {
      const firstToken = raw.split(/\s+/)[0].toLowerCase();
      const cmd = firstToken.startsWith('/') ? firstToken : `/${firstToken}`;
      if (KNOWN_SLASH_CMDS.has(cmd) && (m.openId || m.botCursor)) {
        const full = raw.startsWith('/') ? raw : `/${raw}`;
        const hadDraft = !!m.input.text;
        focusComposerSlash(m, ctx, full);
        if (!hadDraft) toast(m, `Composer focused with ${full} — press Enter to run.`, 'info');
        return;
      }
      toast(m, `No bot matches "${raw}". Press Enter or i to focus composer for /commands.`, 'info');
    }
    return;
  }
  if (k.id === 'up' || k.id === 'down' || k.id === 'ctrl+n' || k.id === 'ctrl+p') { moveBot(m, k.id === 'up' || k.id === 'ctrl+p' ? 'up' : 'down'); return; }
  const e = editKey(m.filter.text, k.id, k.text);
  if (e) { m.filter.text = e; const ids = visibleIds(); if (!ids.includes(m.botCursor ?? '')) m.botCursor = ids[0] ?? m.botCursor; m.botScroll = 0; ensureBotVisible(m); }
}

function chatAction(m: Model, a: Action, ctx: Ctx, keyId?: string) {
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
    case 'inspect-image': case 'save-image':
      return receivedImage(m, ctx, a, () => selectedBlock(m)?.msgId, id => {
        const body = currentChatGeom(m)?.body;
        if (!body || !m.openId) return;
        const chat = chatOf(m, activeThread(m)!);
        const tr = transcriptOf(m, m.openId, body.w);
        const block = tr.blocks.find(b => b.msgId === id);
        if (block) { chat.lastTotal = tr.lines.length; chat.scroll = tr.lines.length - block.end; }
      });
    case 'toggle-block': {
      const b = selectedBlock(m);
      if (!b || !m.openId) {
        if (keyId === 'enter' && m.openId) { m.focus = 'input'; m.requestFocus = null; return; }
        selectBlock(m, -1);
        return;
      }
      if (b.kind === 'tool' || b.kind === 'agent' || b.hasRecalled) { const cs = chatOf(m, activeThread(m)!); cs.expanded = { ...cs.expanded, [b.msgId]: !cs.expanded[b.msgId] }; }
      else m.overlays.push({ kind: 'detail', title: b.kind === 'code' ? `Code (${b.code?.lang || 'text'})` : 'Message', text: b.kind === 'code' ? b.text : b.text, markdown: b.kind === 'message', scroll: 0 });
      return;
    }
    case 'copy-block': {
      const mouseText = mouseSelectionText(m);
      if (mouseText) { ctx.copy(mouseText); toast(m, 'Copied selection.', 'ok'); return; }
      const b = selectedBlock(m); if (!b) return act(m, 'copy-last', ctx); ctx.copy(b.text); toast(m, `Copied ${b.kind === 'code' ? 'code' : b.kind === 'tool' ? 'tool output' : 'message'}.`, 'ok'); return;
    }
    case 'pager': { const b = selectedBlock(m) ?? (() => { const r = lastReply(m); return r ? { text: r.content } : null; })(); if (b) run(ctx, ctx.page(b.text)); return; }
    case 'run-code': return runCode(m, ctx);
    case 'focus-input': m.focus = 'input'; m.requestFocus = null; return;
    case 'focus-slash': focusComposerSlash(m, ctx); return;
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
    case 'editor': case 'attach-file': case 'focus-secret': case 'help': case 'close-chat-tab': case 'prev-chat': case 'next-chat': return act(m, a, ctx);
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
  const th = activeThread(m);
  const h = (m.local.threadHistory ?? []).filter((entry) => entry.threadId === th);
  if (!h.length) return;
  if (m.histIdx === null) { if (dir > 0) return; m.histDraft = m.input.text; m.histIdx = h.length; }
  const n = m.histIdx + dir;
  if (n < 0) return;
  if (n >= h.length) { m.histIdx = null; m.input = ed(m.histDraft); return; }
  m.histIdx = n;
  m.input = ed(h[n].text);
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
  m.overlays.push({ kind: 'picker', title: 'New bot: start from a template', note: 'A template gives the bot its soul, rules and skills. Edit them any time in 9 Identity.', idx: 0, items, pick: (id) => {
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
  const snapshot = m.panels.snapshot;
  const valid = () => panelCurrent(m, snapshot) && m.view === v && !m.panels.loading && !m.panels.error;
  const sameVisit = () => m.view === v && m.panels.snapshot?.visit === snapshot?.visit && panelCurrent(m, m.panels.snapshot);
  const saved = (what: string) => (m: Model) => { toast(m, what, 'ok'); loadPanel(m, ctx, 'live'); };
  switch (a) {
    case 'escape':
      if (v === 'files' && m.panels.files?.type === 'file') return panelAction(m, 'panel-up-dir', ctx);
      m.view = 'chat'; m.focus = m.openId ? 'input' : 'bots'; return;
    case 'up': case 'down': {
      const delta = a === 'up' ? -1 : 1;
      if (v === 'files' && m.panels.files?.type === 'file') m.panels.scroll = scrollBy(m.panels.scroll, delta, fileScrollMax(m));
      else m.panels.idx = stepPanelIdx(items, curIdx, delta);
      return;
    }
    case 'focus-slash':
      focusComposerSlash(m, ctx); return;
    case 'panel-refresh':
      if (v === 'skills' && m.identityError) return loadAll(m, ctx);
      if (v === 'settings' && m.openId && m.runSettings[m.openId]?.loaded) loadRun(m, m.openId, ctx);
      loadPanel(m, ctx); return;
  }
  if (v === 'settings' && sel?.key === ':local-drafts' && m.localDrafts && a === 'open') {
    const drafts = m.localDrafts, enabled = drafts.enabled;
    return confirm(m, enabled ? 'Turn off and erase saved drafts?' : 'Recover text drafts on this terminal?',
      enabled ? 'Erase local copies for this server. Open editors keep their text.'
        : 'Save unsent chat and group text in plain text on this device for this server. No images, commands, failed sends or automatic delivery.',
      () => drafts.setEnabled(m, !enabled), true);
  }
  if ((v === 'skills' || v === 'files' || v === 'identity' || v === 'settings') && !valid() && a !== 'panel-up-dir') {
    return toast(m, m.panels.error ?? 'Wait for the current view to load.');
  }
  if (a === 'memory-type' || a === 'memory-scope') {
    if (v !== 'memory') return;
    if (a === 'memory-type') { const order = ['all', ...MEMORY_TYPES] as const; m.panels.memType = order[(order.indexOf(m.panels.memType) + 1) % order.length]; }
    else { const order = ['all', 'bot', 'shared'] as const; m.panels.memScope = order[(order.indexOf(m.panels.memScope) + 1) % order.length]; }
    m.panels.idx = 0; m.panels.scroll = 0;
    return;
  }
  if (!sel && a !== 'panel-new' && a !== 'panel-upload' && a !== 'panel-up-dir' && a !== 'memory-upkeep' && a !== 'memory-export' && a !== 'memory-import' && a !== 'memory-recall') return;
  switch (v) {
    case 'side-chats':
      if (a === 'panel-new') return createSideChat(m, ctx);
      if (a === 'open' && m.openId && sel) { switchChat(m, m.openId, sel.key, ctx, true); return; }
      return;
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
          submitForm(m, ctx, () => ctx.api.updateRoutine(r.id, { name: vals.name.trim(), cron: vals.cron.trim(), prompt: vals.prompt, ...(chatId !== undefined ? { chatId } : {}) }), (m) => { toast(m, 'Saved.', 'ok'); loadPanel(m, ctx); });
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
      if (!mem || !valid()) return;
      if (a === 'open') { m.overlays.push({ kind: 'detail', title: `Memory${mem.type ? ` · ${mem.type}` : ''}`, text: mem.content, scroll: 0 }); return; }
      if (!writable(m)) return;
      const typed = m.features.identity;
      const { memType, memScope } = m.panels;
      const current = () => sameVisit() && typed === m.features.identity && memType === m.panels.memType && memScope === m.panels.memScope;
      const change = (request: () => Promise<unknown>, what: string) => {
        if (!valid() || !current() || m.agentsStale || m.identityPending || m.identityError
          || m.panels.idx !== curIdx || panelItems(m)[curIdx]?.key !== mem.id
          || (mem.agentId && !agentById(m, mem.agentId)) || !m.panels.memory?.includes(mem)) {
          return toast(m, 'Memory changed. Refresh and select the note again.');
        }
        mutate(m, whileCurrent(ctx, current), `memory:${mem.id}`, request, saved(what));
      };
      if (a === 'panel-delete') confirm(m, 'Forget this?', mem.content.slice(0, 200), () => change(() => ctx.api.deleteMemory(mem.id), 'Forgotten.'), true);
      if (a === 'panel-edit') run(ctx, ctx.edit(mem.content, 'md'), (m, text) => { if (text?.trim()) change(() => ctx.api.editMemory(mem.id, text.trim()), 'Saved.'); });
      if (a === 'memory-set-type') {
        if (!m.features.identity) return void toast(m, 'This server has untyped memory. Update Maestro for fact / preference / workstream / journal.', 'info');
        const items = MEMORY_TYPES.map((t) => ({ label: t, value: t, hint: t === mem.type ? 'current' : TYPE_HINT[t] }));
        m.overlays.push({ kind: 'picker', title: 'Memory type', idx: Math.max(0, items.findIndex((i) => i.hint === 'current')), items, pick: (t) => change(() => ctx.api.patchMemory(mem.id, { type: t as MemoryType }), `Now a ${t}.`) });
      }
      if (a === 'memory-move') {
        if (!m.features.identity) return void toast(m, 'This server has no per-bot memory scope. Update Maestro.', 'info');
        const to: string | null = mem.agentId ? null : m.openId; // null = shared with every bot
        if (!mem.agentId && !agentById(m, to)) return void toast(m, 'Open a bot first: it becomes the owner of this memory.', 'info');
        change(() => ctx.api.patchMemory(mem.id, { agentId: to }), to ? `Only ${agentById(m, to)?.name ?? 'this bot'} sees it now.` : 'Shared with every bot.');
      }
      return;
    }
    case 'skills': {
      if (a === 'installed-import') { openInstalledImport(m, ctx); return; }
      const id = m.openId, scoped = m.features.identity && !!id;
      if (!m.panels.skills || m.identityPending || m.identityError) return;
      const sameScope = () => sameVisit() && m.openId === id && scoped === (m.features.identity && !!id);
      const owns = () => valid() && sameScope();
      const feedback = whileCurrent(ctx, sameScope);
      if (a === 'panel-new') return form(m, 'New skill', [field('name', 'Name', '', { hint: 'letters, digits, - and _' }), field('description', 'Description'), ...(scoped ? [field('own', 'Only for this bot? (y/n)', 'y', { hint: 'n = shared with every bot' })] : [])], (vals) => {
        if (!owns() || !writable(m)) return;
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(vals.name.trim())) { const o = m.overlays[m.overlays.length - 1]; if (o?.kind === 'form') o.error = 'Use letters, digits, - and _ (max 64).'; return; }
        const own = scoped && !/^n/i.test(vals.own ?? 'y');
        m.overlays.pop();
        run(ctx, ctx.edit(`# ${vals.name.trim()}\n\nSteps the bot should follow…\n`, 'md'), (m, body) => {
          if (body === null || !owns() || !writable(m)) return;
          const text = body;
          run(feedback, own ? ctx.api.saveBotSkill(id!, vals.name.trim(), vals.description.trim(), text) : ctx.api.saveSkill(vals.name.trim(), vals.description.trim(), text), saved(own ? 'Skill saved for this bot.' : 'Skill saved.'));
        });
      }, 'next');
      const s = m.panels.skills[curIdx];
      if (!s) return;
      if (a === 'open') { m.overlays.push({ kind: 'detail', title: `${s.name}${s.scope ? ` · ${s.scope === 'bot' ? 'this bot' : 'shared'}` : ''}`, text: s.body, markdown: true, scroll: 0 }); return; }
      if (!writable(m)) return;
      const own = scoped && s.scope === 'bot';
      if (a === 'panel-toggle') {
        if (!scoped) return;
        if (own) return void toast(m, 'This is the bot\'s own skill: it is always on. x deletes it.', 'info');
        const enabled = s.enabled === false;
        const latest = claim(m, 'skill-toggle');
        const current = () => {
          const selected = m.panels.skills?.[curIdx];
          return latest() && sameScope() && m.panels.idx === curIdx
            && (m.panels.loading || (selected?.name === s.name && selected.scope === s.scope));
        };
        run(whileCurrent(ctx, current), ctx.api.setSharedSkill(id!, s.name, enabled), (m) => {
          toast(m, `${s.name} is ${enabled ? 'on' : 'off'} for this bot.`, 'ok');
          if (m.panels.snapshot === snapshot) loadPanel(m, ctx, 'live');
        });
        return;
      }
      if (a === 'panel-delete') confirm(m, `Delete skill ${s.name}?`, own ? 'Only this bot loses it.' : 'Bots can no longer load it.' + (scoped ? ' It is shared: every bot loses it. To only switch it off for this bot, press space.' : ''), () => {
        if (!owns() || !writable(m)) return;
        run(feedback, own ? ctx.api.deleteBotSkill(id!, s.name) : ctx.api.deleteSkill(s.name), saved('Deleted.'));
      }, true);
      if (a === 'panel-edit') run(ctx, ctx.edit(s.body, 'md'), (m, body) => {
        if (body === null || body === s.body || !owns() || !writable(m)) return;
        run(feedback, own ? ctx.api.saveBotSkill(id!, s.name, s.description, body) : ctx.api.saveSkill(s.name, s.description, body), saved(own || !scoped ? 'Saved.' : 'Saved (shared: every bot gets the change).'));
      });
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
      const agentId = m.openId, url = m.conn.url;
      if (!agentId || !agentById(m, agentId)) return toast(m, 'Open a bot to browse its files.');
      if (a === 'panel-up-dir') {
        if (cur === '.' || cur === '') return;
        m.panels.filesPath = cur.includes('/') ? cur.slice(0, cur.lastIndexOf('/')) || '.' : '.';
        m.panels.idx = 0; m.panels.scroll = 0; loadPanel(m, ctx); return;
      }
      if (!view || (view.path || '.') !== (cur || '.')) return;
      const dir = workspaceDirectory(view);
      if (!dir.ok) return toast(m, dir.error, 'error');
      const entry = view.type === 'dir' ? view.entries[curIdx] : undefined;
      const owns = () => valid() && ctx.current?.() !== false && m.focus === 'chat' && m.conn.url === url && m.openId === agentId && !!agentById(m, agentId)
        && view === m.panels.files && cur === m.panels.filesPath && view.path === cur
        && m.panels.idx === curIdx && (view.type === 'file' || (view.entries[curIdx] === entry && entry?.name === sel?.key));
      const scope = { agentId, dir: dir.value, owns, refresh: () => loadPanel(m, ctx) };
      if (a === 'panel-new' || a === 'panel-upload') {
        if (!writable(m)) return;
        return a === 'panel-upload' ? uploadLocal(m, ctx, scope) : newTextFile(m, ctx, scope);
      }
      if (!sel) return;
      const folder = entry?.dir;
      const p = view.type === 'file' || cur === '.' ? sel.key : `${cur}/${sel.key}`;
      const parts = splitDirAndName(p);
      if (!parts.ok) return toast(m, parts.error, 'error');
      if (a === 'open' && view.type === 'dir') {
        m.panels.filesPath = p; m.panels.idx = 0; m.panels.scroll = 0; loadPanel(m, ctx); return;
      }
      if (!writable(m)) return;
      if (a === 'panel-download') {
        if (folder) return toast(m, 'Select a file to download. Enter opens this folder.');
        return saveLocal(m, ctx, `Download ${p}`, owns, () => ctx.api.downloadFile(p, agentId));
      }
      const editLoadedFile = (fileView: Extract<NonNullable<Model['panels']['files']>, { type: 'file' }>) => {
        const editable = canEditWorkspaceFile(fileView);
        if (!editable.ok) { toast(m, editable.reason, 'error'); return; }
        const { name } = parts.value;
        run(whileCurrent(ctx, owns), ctx.edit(fileView.content, extOf(name)), (m, text) => {
          if (text === null || text === fileView.content) return;
          saveTextEdit(m, ctx, scope, name, fileView.content, text);
        });
      };
      if (a === 'panel-edit') {
        if (folder) return toast(m, 'Folders cannot be edited. Press enter to open.');
        if (view.type === 'file') return editLoadedFile(view);
        run(whileCurrent(ctx, owns), ctx.api.workspace(p, agentId), (m, loaded) => {
          if (loaded.type !== 'file' || loaded.path !== p) { toast(m, 'Not the requested file.', 'error'); return; }
          editLoadedFile(loaded);
        });
        return;
      }
      if (a === 'panel-delete') {
        confirm(m, `Delete ${p}${folder ? '/' : ''}?`, folder ? 'Only empty folders can be deleted from the workspace.' : 'The file is deleted from the workspace.', () => {
          if (!owns() || !writable(m)) return;
          run(whileCurrent(ctx, owns), ctx.api.deleteFile(p, agentId), (m) => {
            toast(m, 'Deleted.', 'ok');
            if (view.type === 'file') { m.panels.filesPath = dir.value; m.panels.idx = 0; m.panels.scroll = 0; }
            loadPanel(m, ctx);
          });
        }, true);
      }
      return;
    }
    case 'settings': {
      const needProviderRowToast = () => {
        if (a === 'panel-provider') toast(m, 'Select a provider row below to set default provider (p).', 'info');
        else if (a === 'panel-model') toast(m, 'Select a provider row below to set default model (m).', 'info');
      };
      if (sel?.key.startsWith(':bot-')) {
        const bot = openOrToast(m);
        if (!bot) return;
        if (sel.key === ':bot-model' && (a === 'open' || a === 'panel-model' || a === 'panel-provider')) { pickModel(m, bot, ctx); return; }
        if (sel.key === ':bot-context' && a === 'open') { pickContext(m, bot, ctx); return; }
        if (sel.key === ':bot-effort' && a === 'open') { pickEffort(m, bot, ctx); return; }
        if (sel.key === ':bot-scope' && a === 'open') {
          const r = m.runSettings[bot.id];
          if (r?.loaded && r.layered && !r.saving && r.threadId === activeThread(m)) {
            r.scope = r.scope === 'chat' ? 'agent' : 'chat';
            refreshRunOverlays(m);
            toast(m, `Applies to: ${r.scope === 'chat' ? 'this chat only' : `${bot.name} (all chats)`}`, 'info');
          }
          return;
        }
        needProviderRowToast();
        return;
      }
      if (sel?.key === ':failover') {
        if (a === 'open') {
          if (!writable(m)) return;
          const curProv = typeof m.panels.settings?.failoverProvider === 'string' ? m.panels.settings.failoverProvider : '';
          const curMod = typeof m.panels.settings?.failoverModel === 'string' ? m.panels.settings.failoverModel : '';
          const settingsRef = m.panels.settings;
          let f!: Overlay;
          form(m, 'Rate-limit failover', [
            field('failoverProvider', 'Failover provider', curProv, {
              placeholder: 'e.g. openai, claude-code (blank = off)',
              hint: 'API or CLI provider id; used once on rate limit. CLI primary only fails over before any output/tool activity.',
            }),
            field('failoverModel', 'Failover model', curMod, { placeholder: 'e.g. gpt-4o (blank = provider default)', hint: 'Leave both blank to turn failover off' }),
          ], (v) => {
            const failoverProvider = v.failoverProvider.trim();
            const failoverModel = v.failoverModel.trim();
            if (settingsRef !== m.panels.settings) {
              if (f.kind === 'form') f.error = 'Settings changed. Reopen this form.';
              return;
            }
            submitForm(m, ctx, () => ctx.api.putSettings({ failoverProvider, failoverModel }), (m, saved) => {
              const savedProv = typeof saved?.failoverProvider === 'string' ? saved.failoverProvider : failoverProvider;
              const savedMod = typeof saved?.failoverModel === 'string' ? saved.failoverModel : failoverModel;
              if (m.panels.settings) {
                m.panels.settings = { ...m.panels.settings, failoverProvider: savedProv, failoverModel: savedMod };
              }
              const label = formatFailoverTarget(savedProv, savedMod);
              toast(m, label === 'off' ? 'Failover turned off.' : `Failover saved: ${label}.`, 'ok');
              if (panelCurrent(m, snapshot)) loadPanel(m, ctx);
            });
          }, 'save');
          f = m.overlays[m.overlays.length - 1];
          return;
        }
        needProviderRowToast();
        return;
      }
      if (sel?.key === ':mem-embeddings') {
        if (a === 'open') {
          if (!m.features.hybridMemory || !m.panels.memSettings?.embeddings) return toast(m, 'Memory embeddings unavailable on this server.');
          pickMemoryEmbeddings(m, ctx, () => loadPanel(m, ctx));
          return;
        }
        needProviderRowToast();
        return;
      }
      if (sel?.key === ':mem-helper') {
        if (a === 'open') {
          if (!m.features.hybridMemory || !m.panels.memSettings?.helperModel) return toast(m, 'Memory helper settings unavailable on this server.');
          editUpkeepHelperModel(m, ctx, {
            currentProvider: m.panels.memSettings?.helperModel?.provider ?? '',
            currentModel: m.panels.memSettings?.helperModel?.model ?? '',
            onSaved: () => loadPanel(m, ctx),
          });
          return;
        }
        needProviderRowToast();
        return;
      }
      if (sel?.key === ':upd-auto') {
        if (a === 'open') act(m, 'update-auto', ctx);
        else needProviderRowToast();
        return;
      }
      if (sel?.key === ':upd-channel') {
        if (a === 'open') act(m, 'update-channel', ctx);
        else needProviderRowToast();
        return;
      }
      if (sel?.key.startsWith(':open-')) {
        if (a === 'open') {
          const sc = SETTINGS_SCREENS.find((x) => x.key === sel.key);
          if (sc) act(m, sc.cmd, ctx);
        } else needProviderRowToast();
        return;
      }
      const prov = m.panels.providers?.providers.find((x) => x.id === sel?.key);
      if (!prov) { needProviderRowToast(); return; }
      if (!writable(m)) return;
      const cli = m.panels.clis?.find((c) => c.id === prov.id);
      const saveDefault = (model?: string) => {
        if (!valid() || !writable(m)) return;
        m.panels.loading = true;
        toast(m, model === undefined ? `Setting default provider: ${prov.label}…` : `Setting default model: ${model || 'provider default'}…`, 'info');
        const current = claim(m, 'global-default');
        const result = whileCurrent(ctx, current);
        run(result, ctx.api.putSettings({ provider: prov.id, ...(model !== undefined ? { model } : {}) }), (m, saved) => {
          if (m.conn.health && saved?.provider) m.conn.health = { ...m.conn.health, provider: saved.provider, model: saved.model };
          if (panelCurrent(m, snapshot)) {
            const msg = model === undefined
              ? (cli && isCliSignedOut(cli)
                ? `Default provider: ${prov.label}. Sign in first${cli.login ? `: ${cli.login}` : '.'}`
                : `Default provider: ${prov.label}`)
              : `Default model: ${model || 'provider default'}`;
            toast(m, msg, 'ok');
            loadPanel(m, ctx);
          }
          for (const id of Object.keys(m.runSettings)) loadRun(m, id, ctx);
        }, (m, e) => {
          if (!panelCurrent(m, snapshot)) return;
          m.panels.loading = false;
          toast(m, errText(e), 'error');
        });
      };
      if (a === 'panel-provider' || a === 'open') {
        if (cli && !cli.installed) {
          const hint = cli.install ? `Install: ${cli.install}\n\n` : '';
          confirm(
            m,
            `${prov.label} is not installed`,
            `${hint}This CLI is not installed on the server. Bots using it will fail until it is installed. Set as default anyway?`,
            () => saveDefault(),
            true,
          );
          return;
        }
        return saveDefault();
      }
      if (a === 'panel-model') {
        if (cli && !cli.installed) {
          toast(m, cliNotInstalledMessage(prov.label, cli), 'error');
          return;
        }
        const isCli = prov.kind === 'cli' || !!cli;
        const fallbackModels = ((prov.models?.length ? prov.models : prov.staticModels) ?? []) as string[];
        const currentModel = prov.id === m.panels.providers?.default.provider ? (m.panels.settings?.model ?? '') : '';
        const signInNote = cli && isCliSignedOut(cli)
          ? (cli.login ? `Sign in first: ${cli.login}` : 'Sign in first before sending messages.')
          : undefined;
        const current = claim(m.panels, 'provider-models');
        const owns = () => current() && valid() && m.panels.idx === curIdx && !m.overlays.length;
        const custom = () => form(
          m,
          `Default model for ${prov.label}`,
          [field('model', 'Model name', currentModel, { placeholder: isCli ? 'blank uses CLI default' : 'e.g. model-id', ...(signInNote ? { hint: signInNote } : {}) })],
          (vals) => {
            m.overlays.pop();
            if (owns()) saveDefault(vals.model.trim());
          },
        );
        const showModels = (list: string[]) => {
          if (list.length) m.overlays.push({
            kind: 'picker',
            title: `${prov.label} models`,
            ...(signInNote ? { note: signInNote } : {}),
            items: [...list.slice(0, 200).map((x) => ({ label: x, value: x })), { label: 'Type a model name…', value: '\u0000custom' }],
            idx: 0,
            pick: (v) => {
              if (!owns()) return;
              if (v === '\u0000custom') custom();
              else saveDefault(v);
            },
          });
          else custom();
        };
        toast(m, `Loading ${prov.label} models…`, 'info');
        run(whileCurrent(ctx, owns), ctx.api.providerModels(prov.id), (m, r) => {
          const fetched = Array.isArray(r) ? r : Array.isArray(r?.models) ? r.models : [];
          showModels(fetched.length ? fetched : fallbackModels);
        }, () => showModels(fallbackModels));
      }
      if (a === 'panel-key') {
        if (!prov.needsKey) { toast(m, `${prov.label} does not use an API key.`, 'info'); return; }
        form(m, `${prov.label} API key`, [field('key', 'API key', '', { mask: true, placeholder: prov.keySet ? 'Enter new key (blank clears)' : 'Paste API key', hint: 'write-only · stored on server, never shown again' })], (vals) => {
          const top = m.overlays[m.overlays.length - 1];
          if (top?.kind === 'form') for (const fl of top.fields) fl.value = ed('');
          if (!valid() || !writable(m)) return;
          m.overlays.pop();
          const rawKey = vals.key;
          const patch = providerKeyPatch(rawKey);
          run(
            whileCurrent(ctx, valid),
            ctx.api.putProvider(prov.id, patch),
            (m) => { toast(m, 'apiKey' in patch ? `${prov.label} key saved.` : `${prov.label} key cleared.`, 'ok'); loadPanel(m, ctx); },
            (m, e) => toast(m, redactSecret(errText(e), rawKey), 'error'),
          );
        }, 'save');
      }
      if (a === 'panel-delete') {
        const check = canClearProviderKey(prov);
        if (!check.ok) { toast(m, check.reason, 'info'); return; }
        confirm(m, `Clear ${prov.label} API key?`, 'The stored API key will be removed from the server.', () => {
          if (!valid() || !writable(m)) return;
          run(
            whileCurrent(ctx, valid),
            ctx.api.putProvider(prov.id, { clearApiKey: true }),
            (m) => { toast(m, `${prov.label} key cleared.`, 'ok'); loadPanel(m, ctx); },
            (m, e) => toast(m, errText(e), 'error'),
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
  if (k.id === 'escape' && o.kind !== 'form' && !(o.kind === 'chains' && o.chain) && !(o.kind === 'rooms' && o.room) && !(o.kind === 'chat-tasks' && o.detail)) {
    close();
    if (o.kind === 'picker') o.cancel?.();
    return;
  }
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
      const scroll = (delta: number) => { o.scroll = scrollBy(o.scroll, delta, overlayScrollMax(m, o)); };
      if (k.id === 'down' || k.id === 'j') scroll(1);
      else if (k.id === 'up' || k.id === 'k') scroll(-1);
      else if (k.id === 'pagedown' || k.id === 'space') scroll(page);
      else if (k.id === 'pageup') scroll(-page);
      else if (k.id === 'g' || k.id === 'home') o.scroll = 0;
      else if (k.id === 'G' || k.id === 'end') o.scroll = overlayScrollMax(m, o);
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
    case 'approvals': return requestsKey(m, o, k, ctx, close);
    case 'confirm':
      if (k.id === 'y' || (k.id === 'enter' && !o.danger)) { close(); o.yes(); }
      else if (k.id === 'i') {
        if (o.inspect) o.inspect();
        else m.overlays.push({ kind: 'detail', title: o.title, text: o.body, scroll: 0 });
      }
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
      if (o.saving) return;
      if (k.id === 'tab' || (k.id === 'down' && !f.multiline)) { o.idx = (o.idx + 1) % o.fields.length; return; }
      if (k.id === 'shift+tab' || (k.id === 'up' && !f.multiline)) { o.idx = (o.idx - 1 + o.fields.length) % o.fields.length; return; }
      if (k.id === 'enter') {
        o.error = undefined;
        o.submit(Object.fromEntries(o.fields.map((x) => [x.key, x.value.text])));
        return;
      }
      if (k.id === 'ctrl+o' && f.multiline && !f.mask) {
        const value = f.value;
        run(ctx, ctx.edit(value.text, 'md'), (m, text) => {
          if (text !== null && m.overlays.at(-1) === o && !o.saving && f.value === value) f.value = ed(text.replace(/\n$/, ''));
        });
        return;
      }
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
  pruneStaleRunProgress(m, now);
  if (m.toast && now - m.toast.at > 4000) m.toast = null;
}

export type { Editor, Overlay };
export { pinnedAgents, TILE_H };
