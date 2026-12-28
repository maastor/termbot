import type { RepositoryDelivery } from './repository-delivery.js';

/** Wire types: the JSON shapes of Maestro's API (mirrors web/src/types.ts on the server). */
export interface Agent {
  id: string; name: string; title: string; description: string; systemPrompt: string;
  avatar: string; color: string; createdAt: number; running?: boolean;
}
export interface ToolCall { id: string; name: string; arguments: string }
export interface Attachment { type: 'image'; name?: string; dataUrl?: string; id?: string; mime?: string; size?: number }
export type Role = 'user' | 'assistant' | 'tool' | 'system';
export interface Message {
  id: string; threadId: string; agentId: string; role: Role;
  content: string; toolCalls?: ToolCall[]; toolCallId?: string; name?: string;
  attachments?: Attachment[]; meta?: Record<string, any>; createdAt: number;
}
export interface Page { messages: Message[]; hasMore: boolean; oldestId: string | null }
export const MEMORY_TYPES = ['fact', 'preference', 'workstream', 'journal'] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];
export type MemoryMatchKind = 'hybrid' | 'bm25' | 'semantic';
export type EmbeddingMode = 'local' | 'local-http' | 'openai' | 'gemini';
export interface MemoryEmbeddingSettings { mode: EmbeddingMode; cloudConsent: boolean; localUrl: string; model: string }
export interface MemoryHelperModelSettings { provider: string; model: string }
export interface MemorySettingsPatch { recall?: boolean; embeddings?: Partial<MemoryEmbeddingSettings>; helperModel?: Partial<MemoryHelperModelSettings> }
export interface MemoryBudget {
  agentId: string;
  entries: number;
  promptChars: number;
  promptCap: number;
  promptPercent: number;
  omittedCount: number;
  mdLines: number;
  mdLineCap: number;
  mdBytes: number;
  mdByteCap: number;
  mdPercent: number;
  status: 'ok' | 'warn' | 'overflow';
}
export interface RecalledNoteMeta { id: string; type?: string; content: string; shared?: boolean; matchKind?: MemoryMatchKind; score?: number }
/** `type` and `source` exist on servers with bot identity (docs/IDENTITY.md); older servers omit them. */
export interface Memory { id: string; agentId: string | null; content: string; createdAt: number; type?: MemoryType; source?: 'user' | 'agent' | 'import'; updatedAt?: number; score?: number; matchKind?: MemoryMatchKind }
export const INTERNAL_EVENT_TYPES = ['task_completed', 'message_received', 'approval_decided', 'routine_failed'] as const;
export type InternalEventType = (typeof INTERNAL_EVENT_TYPES)[number];
export type RoutineTriggerKind = 'webhook' | 'file' | 'git' | 'event';
export interface RoutineTrigger {
  id: string;
  routineId?: string;
  kind: RoutineTriggerKind | (string & {});
  name?: string;
  enabled: boolean;
  trusted?: boolean;
  maxPayloadChars?: number;
  config?: Record<string, unknown>;
  filters?: {
    events?: string[];
    conditions?: { path: string; op: string; value?: string; negate?: boolean }[];
    exclude?: string[];
  };
  webhookPath?: string;
  provenance?: string;
  source?: string;
  status?: { active?: boolean; lastEventAt?: number | null; lastOutcome?: string | null; detail?: string };
}
export interface Routine { id: string; agentId: string; name: string; cron: string; prompt: string; enabled: boolean; chatId?: string | null; lastRunAt: number | null; nextRunAt: number | null; createdAt: number; running?: boolean; triggers?: RoutineTrigger[] }
export interface Task { id: string; agentId: string; parentThreadId: string | null; title: string; prompt: string; status: string; result: string; createdAt: number; finishedAt: number | null }
/** `scope`/`enabled`/`overridden` come from GET /api/agents/:id/skills (bot identity); the shared list omits them. */
export interface Skill { name: string; description: string; body: string; scope?: 'bot' | 'shared'; enabled?: boolean; overridden?: boolean }
export const IDENTITY_FILES = ['SOUL.md', 'AGENTS.md', 'TOOLS.md', 'USER.md'] as const;
export interface IdentityFile {
  file: string; content: string; hash: string; exists: boolean; source: 'bot' | 'shared' | 'alias' | 'none'; overridesShared?: boolean;
  path: string; title: string; purpose: string; cap: number; required: boolean; chars: number;
}
export interface IdentityView {
  agentId: string; files: IdentityFile[];
  sharedUser?: SharedUserFile;
  config?: { workspace?: 'own' | 'shared'; disabledSharedSkills?: string[] };
  homeDir?: string; workspaceDir?: string;
  prompt?: { chars: number; truncated?: boolean };
  approval?: IdentityEditApproval;
}
export interface Template { id: string; name: string; title: string; description: string; avatar: string; color?: string; summary?: string; skills?: unknown[]; routines?: number }
export type ApprovalOriginKind = 'user' | 'routine' | 'agent_message' | 'agent_reply' | 'external_event' | 'internal_event' | (string & {});
export type ApprovalThreadKind = 'chat' | 'task' | 'routine' | 'room' | (string & {});
export interface ApprovalProvenance {
  originKind: ApprovalOriginKind;
  originKey: string;
  untrusted: boolean;
  threadKind?: ApprovalThreadKind;
  fromAgentId?: string;
  fromAgentName?: string;
  agentMessageId?: string;
  chainId?: string;
  hop?: number;
  path?: string[];
  policySource?: string;
}
export interface BulkDenyFilter {
  ids?: string[];
  agentId?: string;
  threadId?: string;
  tool?: string;
  originKind?: ApprovalOriginKind;
  originKey?: string;
  fromAgentId?: string;
  untrustedOnly?: boolean;
  reason?: string;
}
export interface BulkDenyResult {
  ok?: boolean;
  bulkId?: string;
  denied: string[];
  count?: number;
  skipped?: string[];
}
export type ApprovalAuditEvent =
  | 'requested'
  | 'approved'
  | 'denied'
  | 'expired'
  | 'interrupted'
  | 'remember_rejected'
  | 'bulk_rejected'
  | (string & {});
export interface ApprovalAuditEntry {
  id: string;
  approvalId: string;
  event: ApprovalAuditEvent;
  agentId: string;
  threadId?: string;
  tool: string;
  target?: string;
  risk?: string;
  originKind?: ApprovalOriginKind;
  originKey?: string;
  untrusted?: boolean;
  fromAgentId?: string;
  chainId?: string;
  status?: string;
  decisionSource?: string;
  reason?: string;
  ruleId?: string;
  bulkId?: string;
  provenance?: ApprovalProvenance;
  createdAt: number;
}
export interface Approval {
  id: string; agentId: string; threadId: string; taskId?: string | null; routineRunId?: string | null;
  taskNumber?: number; taskTitle?: string; parentThreadId?: string; chatId?: string; chatTitle?: string;
  tool: string; args: Record<string, unknown>; reason: string; createdAt: number; expiresAt: number;
  via?: { kind: 'agent_message' | 'agent_reply' | 'external_event' | 'internal_event' | 'event' | (string & {}); fromAgentId?: string; fromAgentName?: string; agentMessageId?: string; eventType?: string; source?: string };
  /** Structured origin and thread provenance (newer servers). */
  provenance?: ApprovalProvenance;
  /** From the policy engine (newer servers): risk class, always-ask kinds, what "Always allow" would match. */
  risk?: string; kinds?: string[]; target?: string; rememberTool?: string;
}
export interface WorkerDefaultsView {
  model: string;
  effort: string;
  bots: Record<string, { model: string; effort: string }>;
}

export interface CheckinView {
  enabled: boolean;
  intervalMin: number;
  bots: { agentId: string; name: string; enabled: boolean; intervalMin: number; lastAt: number | null; lastText: string | null }[];
}

export interface InstalledScan {
  host?: string;
  sources?: { id: string; label: string; mcpPath?: string | null; skillsPath?: string | null; mcpFound?: boolean; skillsFound?: boolean }[];
  mcp?: { id: string; name: string; source?: string; sourceLabel?: string; transport?: string; command?: string; args?: string[]; url?: string; secretEnv?: string[]; secretHeaders?: string[]; alreadyImported?: boolean; skipReason?: string | null }[];
  skills?: { id: string; name: string; description?: string; source?: string; sourceLabel?: string; alreadyImported?: boolean; skipReason?: string | null }[];
  skipped?: { kind?: string; name?: string; source?: string; reason?: string }[];
  warnings?: string[];
}

export interface Health {
  ok: boolean; version: string; uptimeSec: number; schemaVersion: number; shellSandbox?: unknown;
  apiVersion?: number; minClientVersion?: string;
  provider: string; model: string; checks: Record<string, string>;
  /** Advertised optional features, e.g. 'browser-takeover' (newer servers). */
  features?: string[];
  capabilities?: Record<string, unknown>;
}

/**
 * Browser takeover (Maestro docs/BROWSER.md, "Takeover"): a bot's browser needs a human (login, 2FA,
 * captcha). The bot waits until you finish (done) or cancel. termBot reads every field defensively.
 */
export type TakeoverStatus = 'pending' | 'active' | 'done' | 'cancelled' | 'expired';
export interface Takeover {
  id: string;
  agentId: string;
  threadId?: string | null;
  /** Why the bot needs you ("Log in to Tesco: it asks for a 2FA code"). */
  reason: string;
  /** The page the bot's browser is on now. */
  url: string;
  title?: string;
  /** The live takeover page (absolute, or relative to the server URL). */
  liveUrl: string;
  /** A link for other devices (LAN address or tunnel), when the server has one. Preferred for the QR code. */
  shareUrl?: string;
  createdAt: number;
  expiresAt?: number | null;
  status: TakeoverStatus;
  /** false when the server can't open a headed window (no display, remote browser). */
  headed?: boolean;
  /** true when GET …/frame serves a preview image. */
  frame?: boolean;
}
export interface CliAuth { state?: string; detail?: string; [k: string]: unknown }
export interface CliStatus {
  id: string; label?: string; installed?: boolean; bin?: string | null; version?: string | null;
  install?: string; login?: string; auth?: CliAuth | null; [k: string]: unknown;
}
export interface ProviderView { id: string; label: string; kind?: string; needsKey?: boolean; keySet?: boolean; keyHint?: string; keySource?: string | null; baseUrl?: string; models?: string[]; staticModels?: string[]; [k: string]: unknown }
export interface Providers { providers: ProviderView[]; default: { provider: string; model: string; [k: string]: unknown } }
export interface FailoverNoticeMeta {
  kind: 'failover';
  fromProvider?: string;
  fromModel?: string;
  toProvider?: string;
  toModel?: string;
  reason?: string;
}
export interface Settings { provider: string; model: string; shellApproval: string; timezone: string; maxSteps: string; workspaceDir: string; skillsDir: string; tools: { name: string; description: string }[]; goalsProactive?: boolean; telemetryEnabled?: boolean; failoverProvider?: string; failoverModel?: string; [k: string]: unknown }
export interface DirEntry { name: string; dir: boolean; size: number; mtime: number; symlink?: boolean }
export type WorkspaceView =
  | { type: 'dir'; path: string; root: string; entries: DirEntry[] }
  | { type: 'file'; path: string; size: number; content: string; truncated: boolean; binary: boolean; notice?: string };

/** Agent-to-agent messages (server feature "agent messaging", docs/API.md). Optional: capability-checked. */
export type AgentMessageStatus = 'queued' | 'running' | 'replied' | 'failed' | 'rejected' | 'cancelled' | 'expired';
export type AgentMessageIntent = 'request' | 'question' | 'result' | 'fyi';
export type AgentMessagePriority = 'normal' | 'high' | 'urgent';
/** docs/BOT-MESSAGING.md in Maestro. Fields only get added: older servers send fewer, unknown values render as text. */
export interface AgentMessage {
  id: string; chainId: string; hop: number; path: string[];
  parentId?: string | null; replyTo?: string | null;
  fromAgentId: string; toAgentId: string; fromThreadId: string;
  workThreadId?: string | null;
  senderMessageId: string | null; targetMessageId: string | null; replyMessageId: string | null;
  intent?: AgentMessageIntent; priority?: AgentMessagePriority; address?: string | null;
  message: string; reply: string | null; error: string | null; note: string | null;
  status: AgentMessageStatus | (string & {});
  delivery: 'sync' | 'async' | 'notice' | 'quiet' | (string & {});
  attempts?: number; expiresAt?: number | null;
  createdAt: number; updatedAt: number; finishedAt: number | null;
  readAt: number | null; replyReadAt: number | null;
}
export type PeerStatus = 'available' | 'working' | 'busy' | 'paused' | 'over_cap' | (string & {});
export interface Mailbox { agentId: string; status: PeerStatus; messages: AgentMessage[] }
export interface Chain { chainId: string; startedAt: number; updatedAt: number; messages: number; active: boolean; problems: number; agents: string[]; root: AgentMessage }
export type PeerGroups = Record<string, string[]>;
export type PeerAccess = 'all' | 'chosen' | 'none';
export interface MessagingPolicy { accept: PeerAccess; allowFrom: string[]; read: PeerAccess; readFrom: string[] }
export interface AgentConnection { id: string; fromAgentId: string; toAgentId: string; status: 'pending' | 'approved' | 'declined'; createdAt: number; decidedAt: number | null }

/** Approval policy (docs/APPROVALS.md in Maestro). */
export interface EffectivePolicy { chosen?: string; level: string; source?: string; label: string; alwaysAsk?: string[]; reviewModel?: string }
export interface ApprovalPolicy { global?: unknown; agent?: unknown; chat?: unknown; effective: EffectivePolicy | null }
export interface ApprovalDigest { count: number; byAgent: Record<string, number>; byTool: Record<string, number>; ids?: string[] }

export interface SidebarInput {
  pins: string[];
  primary: string | null;
  sections: Record<string, string>;
  sectionOrder: string[];
}
export interface SidebarState extends SidebarInput {
  revision: number;
  updatedAt: number;
}
export interface McpToolView {
  name: string;
  exposedName?: string;
  description?: string;
  enabled?: boolean;
  present?: boolean;
  effectivePolicy?: 'ask' | 'auto';
}
export interface McpServerView {
  id: string;
  name: string;
  agentId?: string | null;
  enabled?: boolean;
  defaultPolicy?: string;
  status?: { state?: string };
  tools?: McpToolView[];
}

export type RunProgressPhase = 'started' | 'tool' | 'tool_done' | 'finished' | 'failed';
export interface RunProgressEvent {
  type: 'run.progress';
  agentId: string;
  threadId: string;
  phase: RunProgressPhase;
  tool?: string;
  label?: string;
  elapsedMs: number;
  at: number;
}

export type AppEvent =
  | { type: 'message'; message: Message }
  | { type: 'message_updated'; message: Message }
  | { type: 'message_deleted'; id: string; threadId: string }
  | { type: 'delta'; threadId: string; messageId: string; text: string }
  | { type: 'run_state'; threadId: string; agentId: string; running: boolean; error?: string }
  | { type: 'run_stop'; threadId?: string; agentId?: string }
  | RunProgressEvent
  | { type: 'approval_request'; approval: Approval }
  | { type: 'approval_resolved'; id: string; approved: boolean; status?: string }
  | { type: 'task'; task: Task }
  | { type: 'routine'; routine: Routine }
  | { type: 'routine_run'; run: unknown }
  | { type: 'routine_event'; event?: unknown }
  | { type: 'agents_changed' }
  | { type: 'sidebar_changed'; sidebar: SidebarState }
  | { type: 'mcp_server'; server?: unknown }
  | { type: 'mcp_changed' }
  | { type: 'secret_request'; request: SecretRequest }
  | { type: 'secret_request_resolved'; id: string; status: string }
  | { type: 'room_message'; message: RoomMessage }
  | { type: 'rooms_changed'; roomId?: string }
  | { type: 'pause_changed'; all: boolean; bots: string[] }
  | { type: 'usage_changed'; agentId?: string }
  | { type: 'approval_policy_changed'; scope: string; id: string | null }
  | { type: 'memory_changed' }
  | { type: 'identity_changed'; agentId: string | null; file?: string }
  | { type: 'takeover_request'; takeover: Takeover }
  | { type: 'takeover_update'; takeover: Takeover }
  | { type: 'takeover_resolved'; id: string; status?: TakeoverStatus }
  | { type: 'skills_changed'; agentId?: string }
  | { type: 'agent_message.created'; agentMessage: AgentMessage }
  | { type: 'agent_message.updated'; agentMessage: AgentMessage }
  | { type: 'agents_changed' }
  | { type: 'sidebar_changed'; sidebar: SidebarState }
  | { type: 'mcp_server'; server?: unknown }
  | { type: 'mcp_changed' }
  | { type: 'chats_changed'; agentId: string; chatId?: string }
  | { type: 'chat_task.created'; task: ChatTask }
  | { type: 'chat_task.updated'; task: ChatTask }
  | { type: 'chat_task.steered'; task: ChatTask; steer?: TaskSteer }
  | { type: 'chat_task.completed'; task: ChatTask }
  | { type: 'chat_task.failed'; task: ChatTask }
  | { type: 'chat_task.cancelled'; task: ChatTask }
  | { type: 'chat_task.interrupted'; task: ChatTask }
  | { type: 'chat_route'; threadId: string; messageId: string; route: RouteSummary }
  | { type: 'approval_digest'; count: number; byAgent?: Record<string, number>; byTool?: Record<string, number>; ids?: string[] }
  | { type: 'computers_changed' }
  | { type: 'computer'; computer: ComputerView }
  | { type: 'channels_changed' }
  | { type: 'channel'; channel?: ChannelAccount }
  | { type: 'channel_pairing'; accountId: string; chat?: ChannelChat }
  | { type: 'tables_changed'; tableName?: string }
  | { type: 'context.usage'; usage: ContextUsageSnapshot }
  | { type: 'compaction.status'; threadId: string; agentId: string; compacting: boolean; compactedTurns?: number; compactionCount: number; lastCompactedAt: number | null; method?: string }
  | { type: 'repositories_changed' }
  | { type: 'checkin'; agentId: string; text: string; at: number }
  | { type: 'checkins_changed'; checkins?: CheckinView }
  | { type: 'goals_changed'; goalId?: string }
  | { type: 'tracking_changed'; itemId?: string }
  | { type: 'evidence_created'; evidenceId: string; kind: EvidenceKind; ticket?: string }
  | { type: 'state_summary_created'; stateId?: string; ticket?: string }
  | { type: 'state_summary_updated'; stateId?: string; ticket?: string }
  | { type: 'state_summary_compacted'; stateId?: string; ticket?: string }
  | { type: 'state_summaries_changed'; stateId?: string; ticket?: string }
  | { type: 'telemetry_changed'; status?: TelemetryStatus }
  | { type: 'update_status'; status: ServerUpdateStatus };

export type ServerInstallMethod = 'desktop' | 'release' | 'git' | 'docker' | 'other';
export interface ServerUpdateStatus {
  running: string;
  installed: string;
  restartRequired: boolean;
  method: ServerInstallMethod | (string & {});
  channel: 'stable' | 'latest';
  autoCheck: boolean;
  locked: { channel: boolean; autoCheck: boolean };
  latest: string | null;
  available: boolean;
  behind?: number;
  branch?: string | null;
  checking: boolean;
  checkedAt: number | null;
  error: string | null;
  notesUrl: string | null;
  howTo: string;
}

export interface ContextUsageSnapshot {
  threadId: string;
  agentId: string;
  usedTokens: number;
  maxTokens: number;
  budgetTokens: number;
  percent: number | null;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  compacting: boolean;
  compactionCount: number;
  lastCompactedAt: number | null;
  toolLevel: number;
  overBudget: boolean;
  updatedAt: number;
  reported?: boolean;
  unknown?: boolean;
  source?: string;
  windowSource?: string;
  resolvedModel?: string;
}

export interface ContextView {
  provider?: string;
  model?: string;
  resolvedModel?: string;
  window?: number | null;
  source?: string;
  budget?: number;
  usage?: ContextUsageSnapshot | null;
}

export interface CompactResult {
  ok?: boolean;
  compacted?: boolean;
  status?: 'compacted' | 'queued' | 'noop' | 'already_compact';
  queued?: boolean;
  threadId?: string;
  agentId?: string;
  beforeTokens: number;
  afterTokens: number;
  summary?: string;
  summaryId?: string | null;
  coveredMessages?: number;
  coveredTurns?: number;
  compactedTurns?: number;
  compactionCount?: number;
  lastCompactedAt?: number | null;
  message?: Message;
  usage?: ContextUsageSnapshot;
}

export interface Hello { bootId: string; lastEventId: string; running: string[]; approvals: Approval[]; replay: 'none' | 'exact' | 'catchup'; takeovers?: Takeover[]; activeTasks?: ChatTask[] }

export const agentThread = (id: string) => `agent:${id}`;

/** Secret requests (Maestro docs/SECRETS.md): a bot is blocked until the value (or a decline) arrives. Values are never returned. */
export interface SecretRequest {
  id: string; agentId: string; agentName: string; threadId?: string; toolMessageId?: string;
  parentThreadId?: string; chatId?: string; chatTitle?: string;
  taskId?: string; taskNumber?: number; taskTitle?: string;
  via?: Approval['via'];
  name: string; label: string; origin: string; reason?: string; createdAt: number; expiresAt: number;
}

/** Multiple Chats (#11) & Smart Parallel Requests (Phase 1). */
export interface ChatSummary {
  id: string;
  agentId: string;
  threadId: string;
  title: string;
  main: boolean;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  lastMessageAt: number | null;
  preview: string;
  messageCount: number;
  running: boolean;
}
export type ArchivedFilter = 'no' | 'yes' | 'only';

export type ChatTaskStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled' | 'interrupted';
export type AwaitingHumanState = 'none' | 'approval' | 'secret';
export type SteerMode = 'steer' | 'redirect';

export interface RepositoryOptions {
  repositories: string[];
  blocked: string | null;
  modes?: Record<string, { worktree: boolean; default: 'clone' | 'worktree' }>;
}

export interface RepositoryWorkspace {
  id: string;
  path: string;
  kind: 'repo' | 'folder';
  repositories: { id: string; name: string }[];
}

export type RepositoryReview = RepositoryDelivery & {
  changes?: { status: string; path: string }[];
  diff?: string;
  truncated?: boolean;
  error?: string;
  commands: { command: string; exitCode: number | null; status: string; output: string; createdAt: number }[];
};

export interface ChatTask {
  id: string;
  agentId: string;
  parentThreadId: string;
  roomId?: string;
  taskNumber: number;
  threadId: string;
  originMessageId: string;
  title: string;
  prompt: string;
  status: ChatTaskStatus;
  workspaceDir: string;
  repository?: { id: string; baseCommit: string; branch: string; mode?: 'clone' | 'worktree' };
  worker?: { model: string; effort: string; source: 'task' | 'bot' | 'global' | 'parent' };
  summary: string;
  result: string;
  error: string | null;
  depth: number;
  resumeAttempts: number;
  maxResumes: number;
  hadExternalSideEffect: boolean;
  awaitingHuman: AwaitingHumanState;
  wakeStatus: 'none' | 'pending' | 'sending' | 'sent';
  wakeMessageId: string | null;
  createdAt: number;
  startedAt: number | null;
  updatedAt: number;
  finishedAt: number | null;
}

export interface TaskSteer {
  id: string;
  taskId: string;
  userMessageId: string;
  mode: SteerMode;
  content: string;
  appliedAt: number | null;
  createdAt: number;
}

export interface TaskFileEntry {
  name: string;
  size: number;
  dir: boolean;
}

export interface ChatTaskDetail {
  task: ChatTask;
  messages: Message[];
  steers: TaskSteer[];
  files: TaskFileEntry[];
}

export interface OrchestratorLimits {
  maxGlobal: number;
  maxPerBot: number;
  maxResumes: number;
  parallelRouterModel?: string;
}

export interface RouteSummary {
  action: 'quick_answer' | 'new_task' | 'steer' | 'cancel' | 'clarify' | (string & {});
  stage: string;
  reason: string;
  taskId?: string;
  taskNumber?: number;
  taskNumbers?: number[];
  mode?: SteerMode;
  title?: string;
  prompt?: string;
}

export interface ReplyToMeta {
  messageId: string;
  preview?: string;
  taskId?: string;
  taskNumber?: number;
  taskTitle?: string;
  status?: ChatTaskStatus | (string & {});
}

export interface SendMessageResponse {
  ok: true;
  threadId: string;
  messageId?: string;
  route?: RouteSummary;
}

/** Group chats (docs/GROUP-CHATS.md). */
export interface Room { id: string; name: string; leadAgentId: string | null; maxHops: number; memberIds: string[]; createdAt: number; updatedAt: number }
export interface RoomMessage { id: string; roomId: string; author: 'user' | 'bot' | 'system' | (string & {}); agentId: string | null; authorName: string | null; content: string; meta?: { hop?: number; byAgentId?: string; kind?: string } | null; createdAt: number }
export interface RoomView { room: Room; messages: RoomMessage[]; running?: boolean; typing: string[] }

/** Usage, caps and pause (docs/USAGE.md). */
export interface UsageTotals { tokens: number; usd: number; calls: number }
export type BotTotals = Omit<UsageTotals, 'calls'> & { calls?: number };
type BotUsage = { agentId: string; name?: string } & (BotTotals | { today: BotTotals; month: BotTotals });
export interface CapSet { dailyTokens?: number | null; monthlyTokens?: number | null; dailyUsd?: number | null; monthlyUsd?: number | null }
export interface Usage { today: UsageTotals; month: UsageTotals; byBot: Record<string, UsageTotals & { name?: string }> | BotUsage[]; byDay?: { date: string; tokens: number; usd: number; calls?: number }[]; caps: { global?: CapSet | null; bots?: Record<string, CapSet | null> }; prices?: Record<string, [number, number]>; pause?: { all: boolean; bots: string[] }; timezone?: string; cliTokenNote?: string; note?: string }
export interface Pause { all: boolean; bots: string[]; stopped?: number }

/** First-run setup (docs/ONBOARDING.md). */
export interface OnboardingState {
  needed: boolean; timezone?: string;
  templates?: { id: string; name: string; title?: string }[];
  agents?: { id: string; name: string }[];
}
export interface OnboardingBody { name?: string; timezone?: string; style?: 'concise' | 'balanced' | 'detailed'; about?: string; template?: string; botName?: string; brief?: { time: string; prompt?: string; agentId?: string } }
export interface OnboardingResult { status?: string; ok?: boolean; agentId?: string; agent?: { id?: string }; routineId?: string }

/** Memory recall, hybrid embeddings, multi-thread helper-model upkeep, undo journal, and MEMORY.md export/import (docs/MEMORY.md). */
export interface MemorySettings { recall: boolean; embeddings?: MemoryEmbeddingSettings; helperModel?: MemoryHelperModelSettings }
export interface MemoryUpkeepConfig {
  agentId: string; enabled: boolean; time: string;
  includeShared?: boolean; helperProvider?: string | null; helperModel?: string | null;
  lastRunAt: number | null; lastStatus: string | null; lastError: string | null;
}
export interface MemoryProposalOp { op: 'merge' | 'rewrite' | 'archive' | 'add'; id?: string; ids?: string[]; content?: string; type?: MemoryType; reason?: string; before: { id: string; content: string; type: string; shared?: boolean }[] }
export interface MemoryProposal { id: string; agentId: string; status: 'pending' | 'applied' | 'dismissed' | 'superseded'; ops: MemoryProposalOp[]; note: string; createdAt: number; resolvedAt: number | null; results?: string[]; journalId?: string }
export interface UpkeepJournalEntry {
  id: string;
  agentId: string;
  proposalId: string | null;
  appliedAt: number;
  undoneAt: number | null;
  summary: string;
  snapshotBefore: { op: string; memories: { id: string; content: string; type: string }[] }[];
  snapshotAfter: { op: string; createdIds: string[]; touchedIds: string[] }[];
}
export interface MemoryUpkeepView { config: MemoryUpkeepConfig; nextRunAt: number | null; running: boolean; pending: MemoryProposal | null; recent: MemoryProposal[] }
export interface MemoryUpkeepRunResult { proposal: MemoryProposal | null; note: string; dropped?: number }
export interface MemoryImportResult { ok: boolean; dryRun: boolean; parsed: number; added?: number; skipped?: number; removed?: number; [k: string]: unknown }

/** Identity extras: revision history, shared USER.md, self-edit approval policy. */
export interface IdentityHistoryEntry { version: string; at: number; bytes: number; mtime?: number; size?: number }
export interface IdentityHistoryVersion { version: string; content: string }
export interface SharedUserFile { content: string; hash: string; exists: boolean; chars?: number; path?: string }
export type IdentityEditApproval = 'soul' | 'all' | 'none';

/** Computers (text-only in Phase 2; docs/API.md). */
export type ComputerBackendKind = 'docker' | 'apple-container' | 'cua' | 'ssh';
export interface ComputerView {
  id: string; name: string; backend: ComputerBackendKind;
  status: { state: string; detail?: string };
  config: Record<string, unknown>;
  autoStart: boolean; idleStopMinutes: number; shared: boolean; relaxApprovals: boolean;
  updatedAt?: number; busy?: number; network?: boolean; managesLifecycle?: boolean; relaxEffective?: boolean;
  agents?: string[];
  secrets?: { sshKey: boolean; cuaApiKey: boolean };
  secretsSet?: { sshKey?: boolean; cuaApiKey?: boolean };
  [k: string]: unknown;
}
export interface ComputersResponse {
  enabled: boolean;
  computers: ComputerView[];
  assignments?: Record<string, string>;
  backends: Record<string, { available: boolean; installed?: boolean; detail: string }>;
  defaults?: Record<string, unknown>;
}

/** Backups & scheduled rotation (Phase 2). */
export interface BackupSchedule { enabled: boolean; cadence: 'daily' | 'weekly'; time: string; weekday: number; keep: number; includeWorkspace: boolean }
export interface BackupScheduleStatus { lastRunAt: number | null; lastStatus: 'ok' | 'error' | null; lastFile: string | null; lastError: string | null }
export interface BackupScheduleView { schedule: BackupSchedule; status: BackupScheduleStatus; nextRunAt: number | null; running: boolean }
export interface BackupEntry { name: string; size: number; mtime: number; kind: 'scheduled' | 'safety' | 'manual' }
export interface BackupsList { dir: string; backups: BackupEntry[] }
export interface RestoreResult {
  ok: boolean; dryRun?: boolean;
  manifest: { appVersion: string; schemaVersion: number; createdAt: string; includes: Record<string, boolean>; counts: Record<string, number> };
  files: number; bytes: number; secrets: number; safetyBackup?: string; reloadRequired?: boolean;
}

/** Channels — Telegram (docs/CHANNELS.md). */
export interface ChannelAccount {
  id: string; kind: 'telegram'; agentId: string; name?: string; enabled: boolean;
  mode: 'polling' | 'webhook'; webhookUrl?: string; unknownChats: 'pairing' | 'ignore';
  bot?: { id?: number; username?: string; name?: string; firstName?: string } | null;
  tokenSet?: boolean; tokenHint?: string;
  status?: { state: string; detail?: string };
  counts?: { allowed: number; pending: number; blocked: number };
  routeCount?: number;
  webhookPath?: string;
  lastMessageAt?: number | null;
  createdAt?: number;
  updatedAt?: number;
  [k: string]: unknown;
}
export interface ChannelsResponse {
  accounts: ChannelAccount[];
  kinds?: { kind: string; label: string }[];
  webhook?: { host?: string; port?: number; listening?: boolean };
  [k: string]: unknown;
}
export interface ChannelChat {
  chatId: string; status: 'allowed' | 'blocked' | 'pending'; trust: 'owner' | 'guest';
  title?: string; username?: string; code?: string | null; updatedAt?: number; lastMessageAt?: number | null;
}
export type ChannelGroupTrigger = 'mention' | 'always' | 'off';
export interface ChannelRoute {
  accountId: string;
  chatId: string;
  topicId: string | null;
  agentId: string | null;
  effectiveAgentId: string;
  trigger: ChannelGroupTrigger;
  label: string;
  threadId: string;
  createdAt: number;
  updatedAt: number;
}
export interface ChannelRouteInput {
  chatId: string;
  topicId?: string | null;
  agentId?: string | null;
  trigger?: ChannelGroupTrigger;
  label?: string;
}
export interface ChannelRoutePatch {
  agentId?: string | null;
  trigger?: ChannelGroupTrigger;
  label?: string;
}

/** Shared structured tables (Phase 5 Wave 1B). */
export type SharedColumnType = 'text' | 'number' | 'boolean' | 'json';
export interface SharedTableColumn { name: string; type: SharedColumnType; required?: boolean }
export interface SharedTableSummary {
  name: string; description: string; columns: SharedTableColumn[]; rowCount: number; createdAt: number; updatedAt: number;
}
export interface SharedTableRow {
  id: string; tableName: string; data: Record<string, unknown>; createdBy: string; createdAt: number; updatedAt: number;
}
export interface SharedTableRowsPage { table: SharedTableSummary; rows: SharedTableRow[]; total: number }

/** Per-run observability traces (MT-73: GET /api/runs or /api/traces). */
export interface RunTraceTokens {
  system?: number;
  history?: number;
  tools?: number;
  output?: number;
  total?: number;
  source?: string;
}
export interface RunTraceToolCall {
  id?: string;
  name?: string;
  tool?: string;
  latencyMs?: number;
  status?: string;
  error?: string | null;
}
export interface RunTrace {
  id: string;
  agentId?: string | null;
  agentName?: string | null;
  threadId?: string | null;
  provider?: string | null;
  model?: string | null;
  tokens?: RunTraceTokens | null;
  latencyMs?: number | null;
  toolCalls?: number | (string | RunTraceToolCall)[] | null;
  failureClass?: string | null;
  error?: string | null;
  startedAt?: number | string | null;
  finishedAt?: number | string | null;
  routineId?: string | null;
  routineName?: string | null;
  triggerKind?: string | null;
  eventType?: string | null;
  triggerEvent?: string | null;
  provenance?: string | null;
  triggerProvenance?: string | null;
  triggerName?: string | null;
  trigger?: { kind?: string; eventType?: string; provenance?: string; name?: string } | null;
  via?: { kind: string; fromAgentName?: string; eventType?: string; source?: string } | null;
}
export type RunsResponse = RunTrace[] | { runs?: RunTrace[]; traces?: RunTrace[] };

/** Credential vaults (GET /api/vault, /api/vault/credentials, /api/vault/grants, /api/vault/audit). */
export type VaultScopeKind = 'bot' | 'routine';
export type VaultCredentialStatus = 'active' | 'expired';
export type VaultGrantStatus = 'active' | 'expired' | 'revoked';
export type VaultAuditAction =
  | 'credential_created'
  | 'credential_updated'
  | 'credential_deleted'
  | 'grant_created'
  | 'grant_revoked'
  | 'access_allowed'
  | 'access_denied';
export type VaultActorKind = 'user' | 'bot' | 'routine' | 'system';

export interface VaultSummary {
  backend: string;
  vaults: string[];
}

export interface VaultCredentialView {
  id: string;
  vault: string;
  name: string;
  label: string;
  origin: string;
  description: string;
  expiresAt: number | null;
  status: VaultCredentialStatus;
  createdAt: number;
  updatedAt: number;
  grantCount: number;
}

export interface VaultGrantView {
  id: string;
  credentialId: string;
  credentialName: string;
  vault: string;
  scopeKind: VaultScopeKind;
  scopeId: string;
  scopeName: string;
  grantedBy: string;
  createdAt: number;
  expiresAt: number | null;
  revokedAt: number | null;
  status: VaultGrantStatus;
}

export interface VaultAuditEntry {
  id: string;
  ts: number;
  action: VaultAuditAction;
  credentialId: string | null;
  credentialName: string;
  vault: string;
  grantId: string | null;
  actorKind: VaultActorKind;
  actorId: string | null;
  targetOrigin: string | null;
  reason: string | null;
  meta: Record<string, unknown> | null;
}

/** Usage evals (GET /api/usage/evals/cases, /api/usage/evals/runs, /api/usage/evals/runs/:id). */
export type RubricCriterionKind =
  | 'status'
  | 'mustInclude'
  | 'mustNotInclude'
  | 'expectedTools'
  | 'maxLatencyMs'
  | 'maxTokens';

export interface EvalRubric {
  expectedStatus: string;
  mustInclude: string[];
  mustNotInclude: string[];
  expectedTools: string[];
  maxLatencyMs: number | null;
  maxTokens: number | null;
  passThreshold: number;
  weights: Partial<Record<RubricCriterionKind, number>>;
}

export interface EvalCriterionScore {
  kind: RubricCriterionKind;
  label: string;
  weight: number;
  passed: boolean;
  score: number;
  detail: string;
}

export interface EvalCaseView {
  id: string;
  name: string;
  description: string;
  sourceTraceId: string | null;
  agentId: string;
  agentName: string;
  prompt: string;
  rubric: EvalRubric;
  createdAt: number;
  updatedAt: number;
}

export interface EvalRunResultView {
  id: string;
  runId: string;
  caseId: string;
  caseName: string;
  agentId: string;
  agentName: string;
  traceId: string | null;
  status: 'pass' | 'fail' | 'error';
  score: number;
  passThreshold: number;
  passed: boolean;
  outputPreview: string;
  latencyMs: number;
  totalTokens: number;
  toolCalls: RunTraceToolCall[];
  criteria: EvalCriterionScore[];
  error: string | null;
  createdAt: number;
}

export interface EvalRunSummary {
  id: string;
  provider: string;
  model: string;
  status: 'completed' | 'failed';
  totalCases: number;
  passedCases: number;
  failedCases: number;
  avgScore: number;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
}

export interface EvalRunDetail extends EvalRunSummary {
  results: EvalRunResultView[];
}

/** Durable goals and activity log (GET/POST /api/goals, /api/goals/:id, /api/goals/:id/activity). */
export type GoalStatus = 'active' | 'paused' | 'done';
export type GoalActivityKind = 'note' | 'progress' | 'status' | 'action';

export interface Goal {
  id: string;
  title: string;
  objective: string;
  status: GoalStatus;
  progressNotes: string;
  nextActions: string[];
  agentId: string | null;
  activityCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface GoalActivity {
  id: string;
  goalId: string;
  kind: GoalActivityKind;
  summary: string;
  actor: string;
  createdAt: number;
}

export interface GoalsListResponse {
  goals: Goal[];
  total: number;
  limit: number;
  offset: number;
  proactive: boolean;
}

export interface GoalDetailResponse extends Goal {
  activity: GoalActivity[];
  proactive: boolean;
}

export interface GoalActivityListResponse {
  goalId: string;
  activity: GoalActivity[];
  total: number;
  limit: number;
  offset: number;
}

export interface CreateGoalInput {
  title: string;
  objective?: string;
  status?: GoalStatus;
  progressNotes?: string;
  nextActions?: string[];
  agentId?: string | null;
}

export interface UpdateGoalInput {
  title?: string;
  objective?: string;
  status?: GoalStatus;
  progressNotes?: string;
  nextActions?: string[];
  agentId?: string | null;
}

/** Goal check-in settings and run results (GET/PUT /api/goals/checkins, preview/run). */
export type GoalCheckinSlot = 'morning' | 'afternoon' | 'evening';

export interface GoalCheckinSlotConfig {
  enabled: boolean;
  time: string;
}

export interface GoalQuietHoursConfig {
  enabled: boolean;
  start: string;
  end: string;
}

export interface GoalCheckinSlotView extends GoalCheckinSlotConfig {
  nextRunAt: number | null;
  lastSlotAt: number | null;
  lastRunAt: number | null;
  lastStatus: 'ok' | 'quiet' | 'skipped' | 'error' | null;
  lastReason: string | null;
  lastEntriesCount: number;
}

export interface GoalCheckinsView {
  proactive: boolean;
  timezone: string;
  inQuietHours: boolean;
  activeGoalsCount: number;
  slots: Record<GoalCheckinSlot, GoalCheckinSlotView>;
  quietHours: GoalQuietHoursConfig;
}

export interface UpdateGoalCheckinsInput {
  proactive?: boolean;
  slots?: Partial<Record<GoalCheckinSlot, { enabled?: boolean; time?: string }>>;
  quietHours?: { enabled?: boolean; start?: string; end?: string };
}

export interface GoalCheckinItemResult {
  goalId: string;
  goalTitle: string;
  briefing: string;
  suggestedNextActions: string[];
  addedNextActions: string[];
  activityId?: string;
}

export interface GoalCheckinRunResult {
  preview: boolean;
  ran: boolean;
  slot: GoalCheckinSlot;
  proactive: boolean;
  inQuietHours: boolean;
  quiet: boolean;
  skippedReason: string | null;
  evaluatedGoals: number;
  suppressedCount: number;
  items: GoalCheckinItemResult[];
  entriesCreated: GoalActivity[];
  at: number;
}

export interface GoalCheckinPreviewInput {
  slot?: GoalCheckinSlot;
  goalId?: string;
}

export interface GoalCheckinRunInput {
  slot?: GoalCheckinSlot;
  goalId?: string;
  force?: boolean;
}

/** Tracked commitments and activity log (GET/POST /api/tracking, /api/tracking/:id, /api/tracking/:id/activity). */
export type TrackingKind = 'reservation' | 'delivery' | 'reminder' | 'project';
export type TrackingStatus = 'open' | 'done' | 'cancelled';
export type TrackingDueFilter = 'due' | 'upcoming' | 'none';
export type TrackingActivityKind = 'note' | 'status' | 'reminder';

export interface TrackedItem {
  id: string;
  kind: TrackingKind;
  title: string;
  status: TrackingStatus;
  dueAt: number | null;
  notes: string;
  goalId: string | null;
  remindedDueAt: number | null;
  remindedAt: number | null;
  isDue: boolean;
  activityCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface TrackedActivity {
  id: string;
  itemId: string;
  kind: TrackingActivityKind;
  summary: string;
  actor: string;
  createdAt: number;
}

export interface TrackingListResponse {
  items: TrackedItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface TrackedItemDetailResponse extends TrackedItem {
  activity: TrackedActivity[];
}

export interface TrackedActivityListResponse {
  itemId: string;
  activity: TrackedActivity[];
  total: number;
  limit: number;
  offset: number;
}

export interface CreateTrackedItemInput {
  kind: TrackingKind;
  title: string;
  status?: TrackingStatus;
  dueAt?: number | null;
  notes?: string;
  goalId?: string | null;
}

export interface UpdateTrackedItemInput {
  kind?: TrackingKind;
  title?: string;
  status?: TrackingStatus;
  dueAt?: number | null;
  notes?: string;
  goalId?: string | null;
}

export interface CreateTrackedActivityInput {
  summary: string;
  kind?: TrackingActivityKind;
  actor?: string;
}

export interface TrackingReminderCheckResult {
  at: number;
  createdCount: number;
  entries: TrackedActivity[];
  goalActivityIds: string[];
}

/** Opt-in anonymous telemetry (GET/PUT /api/telemetry*, docs/PRIVACY.md). */
export type TelemetryPlatform = 'linux' | 'darwin' | 'win32' | 'other';
export type TelemetryArch = 'x64' | 'arm64' | 'ia32' | 'other';

export interface TelemetryOsInfo {
  platform: TelemetryPlatform;
  arch: TelemetryArch;
}

export type TelemetryEvent =
  | {
      schemaVersion: 1;
      kind: 'feature_usage';
      bucketHour: string;
      version: string;
      os: TelemetryOsInfo;
      featureCounts: Partial<Record<string, number>>;
    }
  | {
      schemaVersion: 1;
      kind: 'crash';
      bucketHour: string;
      version: string;
      os: TelemetryOsInfo;
      crashClass: string;
    };

export interface TelemetryStatus {
  enabled: boolean;
  doNotTrack: boolean;
  effectiveEnabled: boolean;
  endpointConfigured: boolean;
  endpoint: string | null;
  queuedCount: number;
  maxQueueSize: number;
  lastSentAt: number | null;
  lastError: string | null;
  version: string;
  os: TelemetryOsInfo;
  schemaVersion: 1;
}

export interface TelemetryQueueSnapshot {
  events: TelemetryEvent[];
  count: number;
  maxQueueSize: number;
}

export type TelemetrySkipReason = 'do_not_track' | 'disabled' | 'no_endpoint' | 'empty';

export interface TelemetrySnapshotResult {
  queued: boolean;
  reason?: 'do_not_track' | 'disabled';
  event?: TelemetryEvent;
  status: TelemetryStatus;
}

export interface TelemetryFlushResult {
  ok: boolean;
  sent: number;
  remaining: number;
  skippedReason?: TelemetrySkipReason;
  error?: string;
  status: TelemetryStatus;
}

export interface TelemetryClearResult {
  cleared: number;
  status: TelemetryStatus;
}

export interface CreateGoalActivityInput {
  summary: string;
  kind?: GoalActivityKind;
  actor?: string;
}

/** Curated MCP connector preset catalog (GET /api/connectors/catalog, GET /api/connectors/catalog/:id). */
export type ConnectorTransport = 'stdio' | 'http';
export type ConnectorAuthMode = 'none' | 'bearer' | 'oauth';
export type ConnectorRisk = 'read' | 'read-write';
export type ConnectorDefaultPolicy = 'ask' | 'auto' | 'auto_readonly';

export interface ConnectorPreset {
  id: string;
  name: string;
  defaultServerName: string;
  description: string;
  transport: ConnectorTransport;
  command?: string;
  args?: string[];
  url?: string;
  auth: ConnectorAuthMode;
  requiredEnvKeys: string[];
  scopes: string[];
  risk: ConnectorRisk;
  riskSummary: string;
  defaultPolicy: ConnectorDefaultPolicy;
  docsUrl: string;
  scopeNote: string;
  authNote?: string;
  toolPolicy?: {
    readTools: string[];
    writeTools: string[];
  };
}

export interface ConnectorCatalogResponse {
  version: number;
  scopeNote: string;
  presets: ConnectorPreset[];
}

export interface ConnectorPresetResponse {
  preset: ConnectorPreset;
}

/** Evidence store (POST/GET /api/evidence, GET /api/evidence/:id). */
export const EVIDENCE_KINDS = ['diff', 'log', 'test', 'screenshot', 'verdict', 'link'] as const;
export type EvidenceKindPreset = (typeof EVIDENCE_KINDS)[number];
export type EvidenceKind = EvidenceKindPreset | (string & {});

export interface Evidence {
  id: string;
  kind: EvidenceKind;
  title: string;
  body?: string | null;
  url?: string | null;
  ticket?: string | null;
  agentId?: string | null;
  threadId?: string | null;
  createdAt: number;
}

export interface CreateEvidenceInput {
  kind: EvidenceKind;
  title: string;
  body?: string;
  url?: string;
  ticket?: string;
  agentId?: string;
  threadId?: string;
}

export interface ListEvidenceQuery {
  kind?: string;
  ticket?: string;
  agentId?: string;
  limit?: number;
}

export interface EvidenceResponse {
  evidence: Evidence;
}

export interface EvidenceListResponse {
  evidence: Evidence[];
}

/** State summaries (POST/GET /api/state-summaries, GET/PATCH /api/state-summaries/:id, POST /api/state-summaries/:id/compact). */
export const STATE_SUMMARY_STATUSES = ['active', 'in_progress', 'blocked', 'paused', 'done', 'failed', 'archived'] as const;
export type StateSummaryStatusPreset = (typeof STATE_SUMMARY_STATUSES)[number];
export type StateSummaryStatus = StateSummaryStatusPreset | (string & {});

export const STATE_COMPACTION_TRIGGERS = ['none', 'manual', 'auto'] as const;
export type StateCompactionTrigger = (typeof STATE_COMPACTION_TRIGGERS)[number];

export interface StateSummaryCompaction {
  trigger: StateCompactionTrigger;
  beforeTokens?: number | null;
  afterTokens?: number | null;
  compactedAt?: number | null;
}

export interface StateSummary {
  id: string;
  ticket?: string | null;
  agentId?: string | null;
  chatId?: string | null;
  preset: string;
  status: StateSummaryStatus;
  summary: string;
  next?: string | null;
  blockers: string[];
  evidenceIds: string[];
  compaction: StateSummaryCompaction;
  createdAt: number;
  updatedAt: number;
}

export interface CreateStateSummaryInput {
  ticket?: string;
  agentId?: string;
  chatId?: string;
  preset: string;
  status?: StateSummaryStatus;
  summary: string;
  next?: string;
  blockers?: string[];
  evidenceIds?: string[];
}

export interface PatchStateSummaryInput {
  ticket?: string | null;
  agentId?: string | null;
  chatId?: string | null;
  preset?: string;
  status?: StateSummaryStatus;
  summary?: string;
  next?: string | null;
  blockers?: string[];
  evidenceIds?: string[];
}

export interface ListStateSummariesQuery {
  ticket?: string;
  agentId?: string;
  chatId?: string;
  status?: string;
  preset?: string;
  limit?: number;
}

export interface StateSummaryResponse {
  state: StateSummary;
}

export interface StateSummaryListResponse {
  states: StateSummary[];
}
