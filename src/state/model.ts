import type { Agent, AgentMessage, Approval, Chain, ChatSummary, ChatTask, ChatTaskDetail, CliStatus, ContextUsageSnapshot, Health, IdentityView, McpServerView, Memory, MemoryBudget, MemorySettings, MemoryType, Message, Providers, RouteSummary, Routine, RoutineTrigger, Settings, Skill, Task, Template, WorkspaceView, SecretRequest, Room, RoomView, Usage, Pause, Takeover } from '../api/types.js';
import type { Gfx, Pixels } from '../browser/render.js';
import type { Channel } from '../update/core.js';
import type { RunInfo } from './runsettings.js';
import type { CompactionState } from './compaction.js';
import type { RunProgressState, RunProgressWatermark } from './progress.js';
import type { TriggerKind } from './composer.js';
import type { LocalDrafts } from './local-drafts.js';
import type { Config } from '../config.js';
import type { ServerLocal } from '../localstate.js';
import type { Caps } from '../term/caps.js';
import type { Theme } from '../ui/theme.js';
import type { Editor } from './editor.js';
import type { Ctx } from './update.js';

export type Focus = 'bots' | 'chat' | 'input';
export const VIEWS = ['chat', 'side-chats', 'tasks', 'routines', 'memory', 'skills', 'files', 'settings', 'identity'] as const;
export type View = (typeof VIEWS)[number];

export interface Thread { messages: Message[]; hasMore: boolean; oldestId: string | null; loaded: boolean; loading: boolean; loadingOlder: boolean; error?: string }
export interface MousePoint { line: number; col: number }
export interface MouseSel { anchor: MousePoint; head: MousePoint }
export interface ChatState {
  /** Lines scrolled up from the bottom; 0 = following new output. */
  scroll: number;
  /** Index into the transcript's selectable blocks, or null. */
  sel: number | null;
  /** Mouse drag selection over transcript cells, or null. */
  mouseSel: MouseSel | null;
  expanded: Record<string, boolean>;
  /** Total transcript lines at the last layout (keeps the view still while scrolled up). */
  lastTotal: number;
}
export interface Preview { id?: string; text: string; at: number; role: string }

export interface RequestRef { kind: 'approval' | 'takeover' | 'secret'; id: string }
export interface FormField { key: string; label: string; value: Editor; mask?: boolean; multiline?: boolean; hint?: string; placeholder?: string }
export type Overlay =
  | { kind: 'help'; scroll: number }
  | { kind: 'palette'; query: Editor; idx: number }
  | { kind: 'approvals'; idx: number; selected: RequestRef | null }
  | { kind: 'form'; title: string; fields: FormField[]; idx: number; submit: (values: Record<string, string>) => void; error?: string; saving?: boolean; submitLabel?: string; /** lets an event close this exact form (e.g. a secret request answered elsewhere) */ tag?: string }
  | { kind: 'confirm'; title: string; body: string; yes: () => void; danger?: boolean; inspect?: () => void; quitWithDraft?: boolean }
  | { kind: 'picker'; id?: string; title: string; items: { label: string; hint?: string; value: string; disabled?: string }[]; idx: number; pick: (v: string) => void; note?: string; sticky?: boolean; refresh?: () => void; cancel?: () => void }
  | { kind: 'detail'; title: string; text: string; markdown?: boolean; scroll: number }
  /** A link as text plus a QR code (for a phone, e.g. over SSH). */
  | { kind: 'qr'; title: string; url: string; note?: string }
  /** Bot chains (docs/BOT-MESSAGING.md): the list, then one chain as a tree. */
  | { kind: 'admin'; a: AdminState }
  | { kind: 'rooms'; idx: number; rooms: Room[] | null; loadingId?: string; room: { view: RoomView; tasks?: ChatTask[]; input: Editor; scroll: number; popup?: { idx: number; dismissed: { start: number; kind: TriggerKind } | null } } | null; error?: string }
  | { kind: 'usage'; data: Usage | null; error?: string; idx: number; selectedId?: string; metric?: 'usd' | 'tokens'; days?: number }
  | { kind: 'chains'; idx: number; chains: Chain[] | null; chain: { id: string; messages: AgentMessage[] } | null; nodeIdx: number; error?: string }
  | { kind: 'chats'; agentId: string; idx: number; showArchived: boolean; items: ChatSummary[] | null; loading: boolean; error?: string; reqId?: number }
  | { kind: 'chat-tasks'; agentId: string; threadId: string; chatId: string; idx: number; detail: ChatTaskDetail | null; detailLoading: boolean; detailScroll: number; error?: string; detailReqId?: number; activeDetailTaskId?: string | null };

/** The in-terminal live browser (watch, or control during a takeover). See src/browser/. */
export interface BrowserView {
  agentId: string;
  takeoverId: string | null;
  /** watch: read-only; control: you have the page (takeover). */
  mode: 'watch' | 'control';
  /** Where keys go: the page (control mode) or termBot (after ^]). */
  input: 'page' | 'termbot';
  url: string;
  title: string;
  secure: boolean | null;
  state: 'connecting' | 'live' | 'closed';
  error?: string;
  urlBar: Editor | null;
  gfx: Gfx;
  /** Page viewport in CSS pixels (from frame metadata, else the frame size). */
  page: { width: number; height: number } | null;
  frame: Pixels | null;
  frameSeq: number;
  /** Mouse reports are in pixels (SGR-pixel 1016). */
  pixelMouse: boolean;
  /** Last mouse press, for double clicks and drags. */
  press: { at: number; x: number; y: number; count: number; button: number } | null;
}

/** What the terminal told us about itself (replies to queries sent at start). */
export interface TermInfo { cell: { w: number; h: number } | null; pixelMouse: boolean; da1: number[] | null }

export type ConnState = 'discovering' | 'starting' | 'connecting' | 'online' | 'retrying' | 'offline' | 'incompatible';
export interface Conn { state: ConnState; attempt: number; error?: string; health?: Health; everOnline: boolean; nextRetryAt?: number; url: string }

export interface Panels {
  snapshot?: { readonly view: View; readonly agentId: string | null; readonly path: string; readonly url: string; readonly visit: symbol };
  idx: number;
  loading: boolean;
  error?: string;
  tasks?: Task[]; routines?: Routine[]; routineTriggers?: Record<string, RoutineTrigger[]>; memory?: Memory[]; skills?: Skill[];
  /** Bot identity files of the open bot (servers with identity only). */
  identity?: IdentityView;
  /** Memory filters: by type, and by who sees it (this bot / shared / everything). */
  memType: MemoryType | 'all'; memScope: 'all' | 'bot' | 'shared';
  /** Live MEMORY.md & prompt budget gauge (null when unavailable). */
  memBudget: MemoryBudget | null;
  /** Hybrid embedding & helper-model settings displayed in 8 Settings. */
  memSettings?: MemorySettings | null;
  files?: WorkspaceView; filesPath: string;
  settings?: Settings; providers?: Providers; clis?: CliStatus[];
  scroll: number;
}

export interface Toast { text: string; kind: 'info' | 'ok' | 'error'; at: number }
export interface Draft { text: string; attachments: { name: string; dataUrl: string; size: number }[] }
export interface SendOperation extends Draft { id: number; uncertain: boolean }

export interface Model {
  /** Per-bot model / context window / effort, loaded when a chat opens (see runsettings.ts). */
  runSettings: Record<string, RunInfo>;
  /** Live per-thread context usage & compaction status from GET /api/context and SSE. */
  contextUsage: Record<string, ContextUsageSnapshot>;
  /** Per-thread explicit compaction state machine. */
  compaction: Record<string, CompactionState>;
  cfg: Config;
  caps: Caps;
  theme: Theme;
  cols: number;
  rows: number;
  now: number;
  frame: number; // animation tick
  conn: Conn;
  agents: Agent[];
  agentsStale?: boolean;
  running: Set<string>;
  runProgress: Record<string, RunProgressState>;
  runProgressAt: Record<string, RunProgressWatermark>;
  approvals: Approval[];
  /** Explicitly selected card only. The presence or order of requests never assigns focus. */
  requestFocus: (RequestRef & { threadId: string }) | null;
  dismissedApprovals: Set<string>;
  /** Browser takeovers waiting for you (feature-detected: features.takeover). */
  takeovers: Takeover[];
  dismissedTakeovers: Set<string>;
  /** Bots with an open browser (watchable with b), when the server lists them. */
  browserSessions: Record<string, { url?: string; title?: string }>;
  browser: BrowserView | null;
  termInfo: TermInfo;
  previews: Record<string, Preview>;
  unread: Record<string, number>;
  counted: Set<string>;
  local: ServerLocal;
  focus: Focus;
  botCursor: string | null;
  botScroll: number;
  /** A wheel gesture may leave this cursor offscreen until focus or selection moves. */
  scrolledPastBot?: string | null;
  filter: { active: boolean; text: Editor };
  /** One-shot startup preview or exact composer to resume after a server restart. */
  initialChat?: 'lastOpen' | { agentId: string; chatId: string; agentReady: boolean };
  openId: string | null;
  view: View;
  threads: Record<string, Thread>;
  chat: Record<string, ChatState>;
  input: Editor;
  localDrafts?: LocalDrafts;
  drafts: Record<string, string>;
  draftAttachments: Record<string, Draft['attachments']>;
  sending: Map<string, Set<SendOperation>>;
  failedSends: Record<string, SendOperation[]>;
  clearing: Set<string>;
  mutations: Set<string>;
  histIdx: number | null;
  histDraft: string;
  attachments: Draft['attachments'];
  panels: Panels;
  attachPane: boolean;
  /** First visible tab when the tab bar overflows. Cleared when the view changes. */
  tabShift?: number;
  /** First visible side-chat tab when the chat tab bar overflows. Cleared when the active chat changes. */
  chatTabShift?: number;
  overlays: Overlay[];
  toast: Toast | null;
  lastClick?: { at: number; id: string };
  /** Active chat-body drag, if the left button is down on the transcript. */
  mouseDrag?: { threadId: string; moved: boolean } | null;
  quitArmedAt: number;
  termFocused: boolean;
  /** Server features detected at connect. */
  features: { agentMessaging: boolean; /** per-bot identity, typed memory, scoped skills and templates (docs/IDENTITY.md) */ identity: boolean; /** browser takeover + live view (docs/BROWSER-CLIENT.md) */ takeover: boolean; /** bot messaging v2: chains, cancel, intents, peer status (docs/BOT-MESSAGING.md) */ messagingV2: boolean; /** approval levels, remembered decisions, digests (docs/APPROVALS.md) */ approvalPolicy: boolean; /** secret requests (docs/SECRETS.md) */ secrets: boolean; /** group chats (docs/GROUP-CHATS.md) */ rooms: boolean; /** usage, caps and pause (docs/USAGE.md) */ usage: boolean; /** multiple chats per bot (#11) */ multipleChats: boolean; /** smart parallel chat tasks (Phase 1) */ parallelTasks: boolean; /** scheduled on-disk backups & rotation (Phase 2) */ scheduledBackups: boolean; /** server-synced sidebar pins & sections (Phase 4 Wave 2) */ sidebarSync: boolean; /** hybrid semantic memory search + budget gauge + undo journal (Phase 5 Wave 1A) */ hybridMemory: boolean; /** unified orchestration for rooms & tasks (Phase 5 Wave 1B) */ unifiedOrchestration: boolean; /** shared structured SQLite tables (Phase 5 Wave 1B) */ sharedTables: boolean; /** scan Claude/Cursor/Codex MCP and skills on the Maestro host */ installedImport: boolean; /** git worktree mode for repository tasks */ repositoryWorktree: boolean; /** register local repo folders for repository tasks */ repositoryWorkspaces: boolean; /** proactive check-ins, off by default */ proactiveCheckins: boolean; /** separate worker model and effort */ workerModel: boolean };
  /** Last synced server sidebar revision (0 = never synced / empty). */
  sidebarRevision: number;
  /** Per-bot skills for composer autocomplete (MT-27). */
  composerSkills: Record<string, Skill[]>;
  /** Per-bot MCP servers & tools for composer autocomplete (MT-27). */
  composerMcp: Record<string, McpServerView[]>;
  /** Inline composer autocomplete popup state (MT-28 / MT-27). */
  composerPopup: { idx: number; dismissed: { start: number; kind: TriggerKind } | null };
  /** Per-bot chat summaries (agentId → ChatSummary[], main chat first). */
  chats: Record<string, ChatSummary[]>;
  /** Parallel chat tasks keyed by parentThreadId (`agent:<id>` or `chat:<chatId>`). */
  chatTasks: Record<string, ChatTask[]>;
  /** Route chips keyed by user messageId for immediate `→ #N` display. */
  routes: Record<string, RouteSummary>;
  /** Last seen server bootId for restart resync detection. */
  lastBootId: string | null;
  templates: Template[];
  identityPending?: boolean;
  identityError?: string;
  agentMessages: AgentMessage[];
  /** Peer status per bot (GET /api/agents/:id/mailbox). */
  peers: Record<string, { status: string; queued: number }>;
  /** The approval level in effect per bot, from /api/approvals/policy. */
  policy: Record<string, string>;
  /** The last approval digest the server sent. */
  secrets: SecretRequest[]; dismissedSecrets: Set<string>; rooms: Room[]; /** roomId → replies you have not seen (client-side; the server keeps no read marks for rooms) */ roomUnread: Record<string, number>; roomSeeded: Set<string>; pause: Pause; onboardingAsked: boolean;
  digest: { count: number; byAgent: Record<string, number>; byTool: Record<string, number> } | null;
  /** Server-side unread pings from bot-to-bot messages (incoming + unseen async replies). */
  agentUnread: Record<string, number>;
  update: { latest?: string; status?: 'available' | 'staged' | 'rolled-back'; channel?: Channel; failedVersion?: string; reason?: string } | null;
  /** True when this is the first run (no config file): show onboarding on connection failure. */
  firstRun: boolean;
  /** Upfront welcome modals queued behind an active welcome modal. */
  welcomeQueue: (() => void)[];
  /** True once the user navigates outside a welcome modal, preventing delayed welcome modals from interrupting. */
  welcomeBlocked: boolean;
  /** True once the first-run provider picker has been shown in this session. */
  providerAsked: boolean;
}

export const DEFAULT_CHAT = (): ChatState => ({ scroll: 0, sel: null, mouseSel: null, expanded: {}, lastTotal: 0 });
export const MAIN_CHAT_ID = 'main';
export const thread = (id: string) => `agent:${id}`;
export const threadForChat = (agentId: string, chatId?: string | null) => (!chatId || chatId === MAIN_CHAT_ID ? `agent:${agentId}` : `chat:${chatId}`);
export const chatIdFromThread = (threadId: string) => (threadId.startsWith('chat:') ? threadId.slice(5) : MAIN_CHAT_ID);
export const focusedBotId = (m: Model) => m.focus === 'bots' ? m.botCursor : m.openId;
export const pendingComposer = (m: Model) => m.initialChat === 'lastOpen' ? undefined : m.initialChat;
export const selectedChatId = (m: Model, agentId: string) => (m.features.multipleChats ? m.local.selectedChat[agentId] || MAIN_CHAT_ID : MAIN_CHAT_ID);
export const activeThread = (m: Model, agentId: string | null = m.openId): string | null => (agentId ? threadForChat(agentId, selectedChatId(m, agentId)) : null);

/** A list screen with actions: the shape every management screen (policy, rules, MCP, triggers, secrets, pickers) uses. */
export interface AdminRow { id: string; label: string; detail?: string; right?: string; tone?: 'ok' | 'warn' | 'err' | 'dim'; checked?: boolean; data?: any }
export interface AdminKey { keys: string[]; label: string; run: (m: Model, ctx: Ctx, row: AdminRow | undefined, a: AdminState) => void; needsRow?: boolean }
export interface AdminState {
  screen: string; title: string; rows: AdminRow[]; idx: number; loading: boolean; error?: string;
  /** Lines above the list (a chart, a summary). */
  head?: string[]; keys: AdminKey[]; empty?: string;
  /** Re-reads the rows; called on `r` and when a matching event arrives. */
  reload?: (m: Model, ctx: Ctx, a: AdminState) => void;
  /** Event types that should trigger `reload`. */
  on?: string[];
}
