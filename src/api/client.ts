import type { SecretRequest, Room, RoomMessage, RoomView, Usage, CapSet, Pause, OnboardingState, OnboardingBody, Agent, AgentMessage, Approval, ApprovalAuditEntry, ApprovalPolicy, BulkDenyFilter, BulkDenyResult, Chain, Mailbox, Message, Health, Takeover, IdentityFile, IdentityView, IdentityHistoryEntry, IdentityHistoryVersion, SharedUserFile, IdentityEditApproval, Memory, MemoryType, MemoryBudget, MemorySettings, MemorySettingsPatch, MemoryUpkeepView, MemoryUpkeepRunResult, MemoryProposal, MemoryImportResult, UpkeepJournalEntry, ComputerView, ComputersResponse, BackupSchedule, BackupScheduleView, BackupEntry, BackupsList, RestoreResult, ChannelAccount, ChannelsResponse, ChannelChat, ChannelRoute, ChannelRouteInput, ChannelRoutePatch, Page, Providers, Routine, Settings, Skill, Task, Template, WorkspaceView, ChatSummary, ArchivedFilter, ChatTask, ChatTaskDetail, RepositoryOptions, RepositoryReview, TaskSteer, SteerMode, OrchestratorLimits, SendMessageResponse, ContextView, CompactResult, SidebarInput, SidebarState, McpServerView, SharedTableColumn, SharedTableSummary, SharedTableRow, SharedTableRowsPage } from './types.js';
import type { AgentConnection, MessagingPolicy, OnboardingResult, PeerGroups, RunTrace, RunsResponse, ServerUpdateStatus, VaultSummary, VaultCredentialView, VaultGrantView, VaultAuditEntry, VaultScopeKind, VaultAuditAction, EvalCaseView, EvalRunSummary, EvalRunDetail, Goal, GoalActivity, GoalStatus, GoalsListResponse, GoalDetailResponse, GoalActivityListResponse, CreateGoalInput, UpdateGoalInput, CreateGoalActivityInput, GoalCheckinSlot, GoalCheckinsView, UpdateGoalCheckinsInput, GoalCheckinPreviewInput, GoalCheckinRunInput, GoalCheckinRunResult, TrackingKind, TrackingStatus, TrackingDueFilter, TrackedItem, TrackedActivity, TrackingListResponse, TrackedItemDetailResponse, TrackedActivityListResponse, CreateTrackedItemInput, UpdateTrackedItemInput, CreateTrackedActivityInput, TrackingReminderCheckResult, TelemetryStatus, TelemetryQueueSnapshot, TelemetryClearResult, TelemetrySnapshotResult, TelemetryFlushResult, ConnectorCatalogResponse, ConnectorPreset, ConnectorPresetResponse, ConnectorRisk, ConnectorTransport, Evidence, CreateEvidenceInput, ListEvidenceQuery, EvidenceResponse, EvidenceListResponse, StateSummary, CreateStateSummaryInput, PatchStateSummaryInput, ListStateSummariesQuery, StateSummaryResponse, StateSummaryListResponse } from './types.js';
import { redactEvidence } from './evidence.js';
import { normalizeStateSummary, redactStateSummary } from './state-summaries.js';
import type { RepositoryDelivery } from './repository-delivery.js';

/**
 * The server's CSRF marker. Maestro reads `x-maestro`; servers from before the rename only know `x-grokbot`, so both
 * are sent (the server needs just one).
 */
export const OWNER_HEADERS: Record<string, string> = { 'x-maestro': '1', 'x-grokbot': '1' };

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly body?: unknown) { super(message); this.name = 'ApiError'; }
  get offline() { return this.status === 0; }
}

export interface ClientOpts { baseUrl: string; timeoutMs?: number; fetchImpl?: typeof fetch; userAgent?: string }
export type NumericMessagingLimitKey = 'maxHops' | 'ratePerMin' | 'waitSeconds' | 'ttlHours' | 'queueCap' | 'chainBudget';
export type MessagingLimits = Record<NumericMessagingLimitKey, number> & { autoApproveAgentRuns?: boolean };
export type SetupView = OnboardingState & { status: 'done' | 'skipped' | null; userMd: string };

/** Minimum server version this client understands (the /api/health handshake checks it). */
export const MIN_SERVER = '0.1.0';

export function cmpVersion(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0), pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/**
 * Typed client for Maestro. Every call sends `x-maestro: 1` (the server's CSRF marker; `x-grokbot: 1` too, for servers from before the rename) and JSON
 * bodies; errors become ApiError with the server's `code` and message, or status 0 when unreachable.
 */
export class Api {
  readonly base: string;
  private f: typeof fetch;
  constructor(private o: ClientOpts) {
    this.base = o.baseUrl.replace(/\/+$/, '');
    this.f = o.fetchImpl ?? fetch;
  }

  async req<T>(method: string, path: string, body?: unknown, opts: { timeoutMs?: number; raw?: boolean } = {}): Promise<T> {
    const headers: Record<string, string> = { ...OWNER_HEADERS, accept: 'application/json' };
    if (this.o.userAgent) headers['user-agent'] = this.o.userAgent;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await this.f(this.base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(opts.timeoutMs ?? this.o.timeoutMs ?? 15_000) });
    } catch (e: any) {
      const reason = e?.name === 'TimeoutError' ? 'timed out' : e?.cause?.code === 'ECONNREFUSED' ? 'connection refused' : e?.cause?.code ?? e?.message ?? 'network error';
      throw new ApiError(0, 'offline', `Can't reach ${this.base} (${reason})`);
    }
    const text = await res.text();
    let data: any = undefined;
    try { data = text ? JSON.parse(text) : undefined; } catch { /* non-JSON */ }
    if (!res.ok) {
      const msg = data?.error ?? data?.message ?? (text.slice(0, 200) || res.statusText);
      throw new ApiError(res.status, data?.code ?? `http_${res.status}`, String(msg), data);
    }
    return (data ?? (text as unknown)) as T;
  }
  get = <T>(p: string, o?: { timeoutMs?: number }) => this.req<T>('GET', p, undefined, o);
  post = <T>(p: string, b: unknown = {}) => this.req<T>('POST', p, b);
  put = <T>(p: string, b: unknown = {}) => this.req<T>('PUT', p, b);
  patch = <T>(p: string, b: unknown = {}) => this.req<T>('PATCH', p, b);
  del = <T>(p: string) => this.req<T>('DELETE', p);

  health = (timeoutMs = 4000) => this.get<Health>('/api/health', { timeoutMs });
  context = (agentId: string, threadId?: string) => {
    const qs = new URLSearchParams({ agentId, ...(threadId ? { threadId } : {}) });
    return this.get<ContextView>(`/api/context?${qs}`);
  };
  agents = () => this.get<Agent[]>('/api/agents');
  sidebar = () => this.get<SidebarState>('/api/sidebar');
  putSidebar = (b: SidebarInput & { baseRevision?: number }) => this.put<SidebarState>('/api/sidebar', b);
  migrateSidebar = (b: SidebarInput) => this.post<{ migrated: boolean; sidebar: SidebarState }>('/api/sidebar/migrate', b);
  createAgent = (a: Partial<Agent> & { name: string }) => this.post<Agent>('/api/agents', a);
  updateAgent = (id: string, a: Partial<Agent>) => this.patch<Agent>(`/api/agents/${enc(id)}`, a);
  deleteAgent = (id: string) => this.del<{ ok: true }>(`/api/agents/${enc(id)}`);
  page = (id: string, o: { before?: string; limit?: number } = {}, chatId?: string) => {
    const qs = new URLSearchParams({ ...(o.before ? { before: o.before } : {}), ...(o.limit ? { limit: String(o.limit) } : {}) });
    const p = chatId && chatId !== 'main' ? `/api/agents/${enc(id)}/chats/${enc(chatId)}/messages/page` : `/api/agents/${enc(id)}/messages/page`;
    return this.get<Page>(`${p}?${qs}`);
  };
  send = (id: string, content: string, attachments?: { type: 'image'; name?: string; dataUrl: string }[], chatId?: string) => {
    const p = chatId && chatId !== 'main' ? `/api/agents/${enc(id)}/chats/${enc(chatId)}/messages` : `/api/agents/${enc(id)}/messages`;
    return this.post<SendMessageResponse>(p, { content, ...(attachments?.length ? { attachments } : {}) });
  };
  stop = (id: string, chatId?: string) => {
    const p = chatId && chatId !== 'main' ? `/api/agents/${enc(id)}/chats/${enc(chatId)}/stop` : `/api/agents/${enc(id)}/stop`;
    return this.post<{ stopped: boolean }>(p);
  };
  clear = (id: string, chatId?: string) => {
    const p = chatId && chatId !== 'main' ? `/api/agents/${enc(id)}/chats/${enc(chatId)}/messages` : `/api/agents/${enc(id)}/messages`;
    return this.del<{ ok: true }>(p);
  };
  async compact(agentId: string, chatId?: string): Promise<CompactResult> {
    const threadId = chatId && chatId !== 'main' ? `chat:${chatId}` : `agent:${agentId}`;
    try {
      return await this.req<CompactResult>('POST', `/api/chats/${enc(threadId)}/compact`, {}, { timeoutMs: 60_000 });
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) {
        const fallback = chatId && chatId !== 'main'
          ? `/api/agents/${enc(agentId)}/chats/${enc(chatId)}/compact`
          : `/api/agents/${enc(agentId)}/compact`;
        return this.req<CompactResult>('POST', fallback, {}, { timeoutMs: 60_000 });
      }
      throw e;
    }
  }

  // ---- multiple chats (#11) & parallel chat tasks (Phase 1) ----
  allChats = (archived: ArchivedFilter = 'no') => this.get<Record<string, ChatSummary[]>>(`/api/chats?archived=${archived}`);
  agentChats = (agentId: string, archived: ArchivedFilter = 'no') => this.get<ChatSummary[]>(`/api/agents/${enc(agentId)}/chats?archived=${archived}`);
  createChat = (agentId: string, title?: string) => this.post<ChatSummary>(`/api/agents/${enc(agentId)}/chats`, title ? { title } : {});
  updateChat = (agentId: string, chatId: string, patch: { title?: string; archived?: boolean }) => this.patch<ChatSummary>(`/api/agents/${enc(agentId)}/chats/${enc(chatId)}`, patch);
  deleteChat = (agentId: string, chatId: string) => this.del<{ ok: boolean }>(`/api/agents/${enc(agentId)}/chats/${enc(chatId)}`);

  chatTasks = (agentId: string, chatId = 'main') => this.get<ChatTask[]>(`/api/agents/${enc(agentId)}/chats/${enc(chatId || 'main')}/tasks`);
  repositoryOptions = (agentId: string, chatId: string) =>
    this.get<RepositoryOptions>(`/api/agents/${enc(agentId)}/chats/${enc(chatId || 'main')}/repositories`);
  startRepositoryTask = (agentId: string, chatId: string, repositoryId: string, prompt: string, mode?: 'clone' | 'worktree') =>
    this.req<{ task: ChatTask }>('POST', `/api/agents/${enc(agentId)}/chats/${enc(chatId || 'main')}/repository-tasks`, { repositoryId, prompt, ...(mode ? { mode } : {}) }, { timeoutMs: 120_000 });
  repositoryWorkspaces = () => this.get<{ workspaces: import('./types.js').RepositoryWorkspace[] }>('/api/repository-workspaces');
  registerRepositoryWorkspace = (path: string) => this.post<{ workspace: import('./types.js').RepositoryWorkspace }>('/api/repository-workspaces', { path });
  removeRepositoryWorkspace = (id: string) => this.del<{ ok: boolean }>(`/api/repository-workspaces/${enc(id)}`);
  cleanupRepositoryTask = (agentId: string, chatId: string, taskId: string) =>
    this.post<{ ok: boolean; removed: boolean }>(`/api/agents/${enc(agentId)}/chats/${enc(chatId || 'main')}/tasks/${enc(taskId)}/repository-cleanup`, {});
  checkins = () => this.get<import('./types.js').CheckinView>('/api/checkins');
  putCheckins = (body: { enabled?: boolean; intervalMin?: number; bots?: Record<string, { enabled?: boolean; intervalMin?: number }> }) =>
    this.put<import('./types.js').CheckinView>('/api/checkins', body);
  runCheckin = (agentId: string, force = true) => this.post<{ ran: boolean; text: string | null; quiet: boolean }>('/api/checkins/run', { agentId, force });
  workerDefaults = () => this.get<import('./types.js').WorkerDefaultsView>('/api/worker-defaults');
  putWorkerDefaults = (body: { model?: string; effort?: string; bots?: Record<string, { model?: string; effort?: string }> }) =>
    this.put<import('./types.js').WorkerDefaultsView>('/api/worker-defaults', body);
  repositoryReview = (agentId: string, chatId: string, taskId: string) =>
    this.get<RepositoryReview>(`/api/agents/${enc(agentId)}/chats/${enc(chatId || 'main')}/tasks/${enc(taskId)}/review`, { timeoutMs: 60_000 });
  repositoryDelivery = (agentId: string, chatId: string, taskId: string) =>
    this.get<RepositoryDelivery>(`/api/agents/${enc(agentId)}/chats/${enc(chatId || 'main')}/tasks/${enc(taskId)}/pull-request`);
  refreshRepositoryPR = (agentId: string, chatId: string, taskId: string, number: number) =>
    this.post<RepositoryDelivery>(`/api/agents/${enc(agentId)}/chats/${enc(chatId || 'main')}/tasks/${enc(taskId)}/pull-request`, { number });
  saveRepositoryNote = (agentId: string, chatId: string, taskId: string, content: string) =>
    this.post<{ ok: boolean }>(`/api/agents/${enc(agentId)}/chats/${enc(chatId || 'main')}/tasks/${enc(taskId)}/review`, { content });
  agentChatTasks = (agentId: string, all = false) => this.get<ChatTask[]>(`/api/agents/${enc(agentId)}/tasks?all=${all ? '1' : '0'}`);
  chatTaskDetail = (agentId: string, chatId: string, taskId: string) =>
    this.get<ChatTaskDetail>(`/api/agents/${enc(agentId)}/chats/${enc(chatId || 'main')}/tasks/${enc(taskId)}`);
  chatTaskById = (taskId: string) => this.get<ChatTaskDetail>(`/api/chat-tasks/${enc(taskId)}`);
  steerChatTask = (agentId: string, chatId: string, taskId: string, content: string, mode?: SteerMode) =>
    this.post<{ ok: boolean; task: ChatTask; steer: TaskSteer }>(
      `/api/agents/${enc(agentId)}/chats/${enc(chatId || 'main')}/tasks/${enc(taskId)}/steer`,
      { content, ...(mode ? { mode } : {}) },
    );
  cancelChatTask = (agentId: string, chatId: string, taskId: string, reason?: string) =>
    this.post<{ ok: boolean; task: ChatTask }>(
      `/api/agents/${enc(agentId)}/chats/${enc(chatId || 'main')}/tasks/${enc(taskId)}/cancel`,
      reason ? { reason } : {},
    );
  orchestratorSettings = () => this.get<OrchestratorLimits>('/api/orchestrator/settings');
  putOrchestratorSettings = (patch: Partial<OrchestratorLimits>) => this.put<OrchestratorLimits>('/api/orchestrator/settings', patch);
  approvals = () => this.get<Approval[]>('/api/approvals');
  /** Optional: newer servers list features here when /api/health doesn't. 404 on older ones. */
  capabilities = () => this.get<Record<string, unknown>>('/api/capabilities', { timeoutMs: 4000 });
  takeovers = () => this.get<Takeover[] | { takeovers: Takeover[] }>('/api/browser/takeovers');
  /** Bots with an open browser: [{agentId, url, title}]. */
  browserSessions = () => this.get<unknown>('/api/browser/sessions');
  /** A fresh single-use link for the web takeover page (servers that keep the live URL credential-free). */
  takeoverLink = (id: string) => this.post<{ url: string; path?: string; expiresAt?: number; loopbackOnly?: boolean }>(`/api/browser/takeovers/${enc(id)}/link`);
  takeoverDone = (id: string) => this.post<{ ok: true }>(`/api/browser/takeovers/${enc(id)}/done`);
  takeoverCancel = (id: string) => this.post<{ ok: true }>(`/api/browser/takeovers/${enc(id)}/cancel`);
  takeoverHeaded = (id: string) => this.post<{ ok: true }>(`/api/browser/takeovers/${enc(id)}/headed`);
  /** Preview frame (PNG asked for; null when the server has none). */
  takeoverFrame = async (id: string, width = 480): Promise<{ mime: string; data: Buffer } | null> => {
    const headers: Record<string, string> = { ...OWNER_HEADERS, accept: 'image/png' };
    const res = await this.f(`${this.base}/api/browser/takeovers/${enc(id)}/frame?format=png&width=${width}`, { headers, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const mime = (res.headers.get('content-type') ?? '').split(';')[0].trim();
    if (!mime.startsWith('image/')) return null;
    return { mime, data: Buffer.from(await res.arrayBuffer()) };
  };
  decide = (id: string, approved: boolean) => this.post<{ ok: true }>(`/api/approvals/${enc(id)}`, { approved });
  tasks = (agentId?: string) => this.get<Task[]>(`/api/tasks${agentId ? `?agentId=${enc(agentId)}` : ''}`);
  task = (id: string) => this.get<Task & { messages: unknown[] }>(`/api/tasks/${enc(id)}`);
  createTask = (agentId: string, prompt: string, title?: string) => this.post<{ id: string }>('/api/tasks', { agentId, prompt, ...(title ? { title } : {}) });
  cancelTask = (id: string) => this.post<{ ok: boolean }>(`/api/tasks/${enc(id)}/cancel`);
  routines = (agentId?: string) => this.get<Routine[]>(`/api/routines${agentId ? `?agentId=${enc(agentId)}` : ''}`);
  createRoutine = (r: { agentId: string; name: string; cron: string; prompt: string; enabled?: boolean; chatId?: string | null }) => this.post<Routine>('/api/routines', r);
  updateRoutine = (id: string, r: Partial<Pick<Routine, 'name' | 'cron' | 'prompt' | 'enabled' | 'chatId'>>) => this.patch<Routine>(`/api/routines/${enc(id)}`, r);
  deleteRoutine = (id: string) => this.del<{ ok: true }>(`/api/routines/${enc(id)}`);
  runRoutine = (id: string) => this.post<unknown>(`/api/routines/${enc(id)}/run`);
  memory = (agentId?: string) => this.get<Memory[]>(`/api/memory${agentId ? `?agentId=${enc(agentId)}` : ''}`);
  addMemory = (content: string, agentId: string | null, type?: MemoryType) => this.post<Memory>('/api/memory', { content, agentId, ...(type ? { type } : {}) });
  editMemory = (id: string, content: string) => this.patch<Memory>(`/api/memory/${enc(id)}`, { content });
  /** type and/or scope (agentId null = shared with every bot). */
  patchMemory = (id: string, b: { content?: string; type?: MemoryType; agentId?: string | null }) => this.patch<Memory>(`/api/memory/${enc(id)}`, b);
  deleteMemory = (id: string) => this.del<{ ok: true }>(`/api/memory/${enc(id)}`);
  skills = () => this.get<Skill[]>('/api/skills');
  saveSkill = (name: string, description: string, body: string) => this.put<Skill>(`/api/skills/${enc(name)}`, { description, body });
  deleteSkill = (name: string) => this.del<{ ok: true }>(`/api/skills/${enc(name)}`);
  // ---- bot identity (optional: servers without it answer 404) ----
  templates = () => this.get<Template[]>('/api/templates');
  createFromTemplate = (template: string, name?: string) => this.post<Agent>('/api/agents/from-template', { template, ...(name ? { name } : {}) });
  identity = (id: string) => this.get<IdentityView>(`/api/agents/${enc(id)}/identity`);
  /** Saves with the conflict check: a stale baseHash is a 409 whose `body.current` is the server's version. */
  putIdentity = (id: string, file: string, content: string, baseHash?: string) => this.put<IdentityFile>(`/api/agents/${enc(id)}/identity/${enc(file)}`, { content, ...(baseHash ? { baseHash } : {}) });
  deleteIdentity = (id: string, file: string) => this.del<{ ok: true; removed: boolean }>(`/api/agents/${enc(id)}/identity/${enc(file)}`);
  prompt = (id: string) => this.get<{ text: string; chars: number; truncated?: boolean }>(`/api/agents/${enc(id)}/prompt`);
  patchAgentConfig = (id: string, c: { workspace?: 'own' | 'shared'; disabledSharedSkills?: string[] }) => this.patch<unknown>(`/api/agents/${enc(id)}/config`, c);
  botSkills = (id: string) => this.get<Skill[]>(`/api/agents/${enc(id)}/skills`);
  saveBotSkill = (id: string, name: string, description: string, body: string) => this.put<Skill>(`/api/agents/${enc(id)}/skills/${enc(name)}`, { description, body });
  deleteBotSkill = (id: string, name: string) => this.del<{ ok: true }>(`/api/agents/${enc(id)}/skills/${enc(name)}`);
  setSharedSkill = (id: string, name: string, enabled: boolean) => this.put<unknown>(`/api/agents/${enc(id)}/skills/${enc(name)}/enabled`, { enabled });

  // File bodies and owner headers stay on the configured server, even on a redirect.
  private async fileResponse(path: string, method = 'GET', body?: unknown) {
    const headers = { ...OWNER_HEADERS };
    if (this.o.userAgent) headers['user-agent'] = this.o.userAgent;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await this.f(this.base + path, {
      method, headers, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(this.o.timeoutMs ?? 60_000),
    });
    if (!res.ok) {
      const error = await res.json().catch(() => null) as { code?: string; error?: string; message?: string } | null;
      throw new ApiError(res.status, error?.code ?? `http_${res.status}`, error?.error ?? error?.message ?? `File request failed (${res.status})`, error);
    }
    return res;
  }

  workspace = async (path: string, agentId: string) =>
    (await this.fileResponse(`/api/workspace?agentId=${enc(agentId)}&path=${enc(path)}`)).json() as Promise<WorkspaceView>;
  uploadFile = async (b: { dir: string; name: string; dataBase64: string; overwrite?: false; agentId: string; expectedVersion?: string }) =>
    (await this.fileResponse('/api/files/upload', 'expectedVersion' in b ? 'PUT' : 'POST', b)).json() as Promise<{ ok: true; name: string; size: number }>;
  deleteFile = async (path: string, agentId: string) =>
    (await this.fileResponse(`/api/files?agentId=${enc(agentId)}&path=${enc(path)}`, 'DELETE')).json() as Promise<{ ok: true }>;

  private async fileBytes(path: string, mime: RegExp, maxBytes: number) {
    const res = await this.fileResponse(path);
    const type = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
    const size = res.headers.get('content-length');
    const tooLarge = `Download exceeds ${maxBytes / 1048576} MB.`;
    if (res.status !== 200 || !mime.test(type) || !res.body || Number(size) > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new Error(Number(size) > maxBytes ? tooLarge : 'Unexpected file response.');
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) { await reader.cancel().catch(() => {}); throw new Error(tooLarge); }
      chunks.push(value);
    }
    if (size !== null && Number(size) !== total) throw new Error('Incomplete file download.');
    const version = res.headers.get('x-maestro-file-version');
    return { mime: type, data: Buffer.concat(chunks, total), ...(version ? { version } : {}) };
  }

  downloadFileForEdit = async (path: string, agentId: string) =>
    this.fileBytes(`/api/files/download?agentId=${enc(agentId)}&path=${enc(path)}`, /^application\/octet-stream$/, 200_000);
  downloadFile = async (path: string, agentId: string) =>
    (await this.fileBytes(`/api/files/download?agentId=${enc(agentId)}&path=${enc(path)}`, /^application\/octet-stream$/, 200 * 1024 * 1024)).data;
  attachment = async (id: string) => {
    if (!/^[A-Za-z0-9_-]{8,40}$/.test(id)) throw new Error('Invalid image ID.');
    return this.fileBytes(`/api/attachments/${id}`, /^image\/(png|jpeg|gif|webp)$/, 10 * 1024 * 1024);
  };

  settings = () => this.get<Settings>('/api/settings');
  putSettings = (s: Record<string, unknown>) => this.put<Settings>('/api/settings', s);
  providers = () => this.get<Providers>('/api/providers');
  putProvider = (id: string, b: { apiKey?: string; clearApiKey?: boolean; baseUrl?: string }) => this.put<unknown>(`/api/providers/${enc(id)}`, b);
  testProvider = (provider?: string, model?: string) => this.post<{ ok: boolean; error?: string; [k: string]: unknown }>('/api/providers/test', { ...(provider ? { provider } : {}), ...(model ? { model } : {}) });
  providerModels = (id: string) => this.get<{ models: string[] } | string[]>(`/api/providers/${enc(id)}/models`);

  /** Agent messaging is an optional server feature; `null` means this server doesn't have it. */
  async agentMessages(o: { agentId?: string; limit?: number } = {}): Promise<{ messages: AgentMessage[]; unread: Record<string, number> } | null> {
    try {
      const q = new URLSearchParams({ ...(o.agentId ? { agentId: o.agentId } : {}), limit: String(o.limit ?? 500) });
      return await this.get<{ messages: AgentMessage[]; unread: Record<string, number> }>(`/api/agent-messages?${q}`);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return null;
      throw e;
    }
  }
  /** Bot messaging v2 (docs/BOT-MESSAGING.md): chains, trees, cancel, mailbox. 404 on older servers. */
  chains = (o: { agentId?: string; limit?: number } = {}) => this.get<{ chains: Chain[] }>(`/api/agent-messages/chains?${new URLSearchParams({ ...(o.agentId ? { agentId: o.agentId } : {}), limit: String(o.limit ?? 30) })}`);
  chain = (id: string) => this.get<{ chainId: string; messages: AgentMessage[] }>(`/api/agent-messages/chains/${enc(id)}`);
  cancelAgentMessage = (id: string, reason?: string) => this.post<AgentMessage>(`/api/agent-messages/${enc(id)}/cancel`, reason ? { reason } : {});
  mailbox = (agentId: string) => this.get<Mailbox>(`/api/agents/${enc(agentId)}/mailbox`);
  threadMessages = (threadId: string) => this.get<Message[] | { messages: Message[] }>(`/api/threads/${enc(threadId)}/messages`);
  /** Approval policy (docs/APPROVALS.md): the level in effect, decisions that can be remembered, and bulk decisions. */
  approvalPolicy = (agentId?: string, threadId?: string) => this.get<ApprovalPolicy>(`/api/approvals/policy?${new URLSearchParams({ ...(agentId ? { agentId } : {}), ...(threadId ? { threadId } : {}) })}`);
  decideWith = (id: string, approved: boolean, remember?: 'agent' | 'global') => this.post<{ ok: true; rule?: unknown }>(`/api/approvals/${enc(id)}/decide`, { approved, ...(remember ? { remember } : {}) });
  decideBulk = (ids: string[], approved: boolean) => this.post<{ ok: true; resolved: string[] }>('/api/approvals/bulk', { ids, approved });
  bulkDeny = (filter: BulkDenyFilter = {}) => this.post<BulkDenyResult>('/api/approvals/bulk-deny', filter);
  approvalAudit = (limit?: number) => this.get<ApprovalAuditEntry[]>(`/api/approvals/audit${limit !== undefined ? `?limit=${enc(String(limit))}` : ''}`);
  agentUnread = () => this.get<Record<string, number>>('/api/agent-messages/unread');
  markAgentRead = (agentId: string) => this.post<{ marked: number; unread: Record<string, number> }>('/api/agent-messages/read', { agentId });
  messagingPolicy = (id: string) => this.get<MessagingPolicy>(`/api/agents/${enc(id)}/messaging`);
  putMessagingPolicy = (id: string, p: Pick<MessagingPolicy, 'accept'> & Partial<MessagingPolicy>) => this.put<MessagingPolicy>(`/api/agents/${enc(id)}/messaging`, p);
  messagingLimits = () => this.get<MessagingLimits>('/api/agent-messaging/settings');
  putMessagingLimit = <K extends keyof MessagingLimits>(key: K, value: NonNullable<MessagingLimits[K]>) =>
    this.put<MessagingLimits>('/api/agent-messaging/settings', { [key]: value });
  peerGroups = () => this.get<PeerGroups>('/api/agent-messaging/groups');
  putPeerGroups = (groups: PeerGroups) => this.put<PeerGroups>('/api/agent-messaging/groups', groups);
  agentConnections = () => this.get<{ connections: AgentConnection[] }>('/api/agent-connections');
  decideConnection = (id: string, approve: boolean) => this.post<AgentConnection>(`/api/agent-connections/${enc(id)}`, { approve });

  // ---- secret requests (docs/SECRETS.md). The value only ever goes in the POST body. ----
  secretRequests = () => this.get<SecretRequest[]>('/api/secret-requests');
  answerSecret = (id: string, a: { value: string } | { decline: true }) => this.post<{ status: string }>(`/api/secret-requests/${enc(id)}`, a);

  // ---- group chats (docs/GROUP-CHATS.md) ----
  rooms = () => this.get<Room[]>('/api/rooms');
  createRoom = (b: { name: string; memberIds: string[]; leadAgentId?: string; maxHops?: number }) => this.post<Room>('/api/rooms', b);
  updateRoom = (id: string, b: { name?: string; memberIds?: string[]; leadAgentId?: string | null; maxHops?: number }) => this.req<Room>('PATCH', `/api/rooms/${enc(id)}`, b);
  deleteRoom = (id: string) => this.del<unknown>(`/api/rooms/${enc(id)}`);
  /** No limit by default: Maestro fde81e9..912ddb9 rejects `?limit=<n>` on this route ("limit must be integer"); the server's default is 200. */
  roomMessages = (id: string, limit?: number) => this.get<RoomView>(`/api/rooms/${enc(id)}/messages${limit ? `?limit=${limit}` : ''}`);
  postRoomMessage = (id: string, content: string) => this.post<{ message: RoomMessage; woke?: string[] }>(`/api/rooms/${enc(id)}/messages`, { content });
  clearRoom = (id: string) => this.del<unknown>(`/api/rooms/${enc(id)}/messages`);
  stopRoom = (id: string) => this.post<{ stopped?: number }>(`/api/rooms/${enc(id)}/stop`, {});
  roomTasks = (id: string) => this.get<ChatTask[]>(`/api/rooms/${enc(id)}/tasks`);
  roomTaskDetail = (id: string, taskId: string) => this.get<ChatTaskDetail>(`/api/rooms/${enc(id)}/tasks/${enc(taskId)}`);
  steerRoomTask = (id: string, taskId: string, content: string, mode?: SteerMode) =>
    this.post<{ ok: boolean; task: ChatTask; steer: TaskSteer }>(`/api/rooms/${enc(id)}/tasks/${enc(taskId)}/steer`, { content, ...(mode ? { mode } : {}) });
  cancelRoomTask = (id: string, taskId: string, reason?: string) =>
    this.post<{ ok: boolean; task: ChatTask }>(`/api/rooms/${enc(id)}/tasks/${enc(taskId)}/cancel`, reason ? { reason } : {});

  // ---- shared structured tables (Phase 5 Wave 1B) ----
  tables = () => this.get<{ tables: SharedTableSummary[] } | SharedTableSummary[]>('/api/tables').then((r) => (Array.isArray(r) ? r : r.tables ?? []));
  createTable = (body: { name: string; description?: string; columns: SharedTableColumn[] }) => this.post<SharedTableSummary>('/api/tables', body);
  deleteTable = (name: string) => this.del<{ ok: boolean }>(`/api/tables/${enc(name)}`);
  tableRows = (name: string, o: { q?: string; limit?: number; offset?: number } = {}) => {
    const qs = new URLSearchParams();
    if (o.q) qs.set('q', o.q);
    if (o.limit !== undefined) qs.set('limit', String(o.limit));
    if (o.offset !== undefined) qs.set('offset', String(o.offset));
    return this.get<SharedTableRowsPage>(`/api/tables/${enc(name)}/rows${qs.size ? `?${qs}` : ''}`);
  };
  upsertTableRow = (name: string, body: { id?: string; data: Record<string, unknown> }) => this.post<SharedTableRow>(`/api/tables/${enc(name)}/rows`, body);
  deleteTableRow = (name: string, rowId: string) => this.del<{ ok: boolean }>(`/api/tables/${enc(name)}/rows/${enc(rowId)}`);

  // ---- usage, caps, pause (docs/USAGE.md) ----
  usage = (days = 30) => this.get<Usage>(`/api/usage?days=${days}`);
  setCaps = (b: { global?: CapSet | null; bots?: Record<string, CapSet | null> }) => this.put<unknown>('/api/usage/caps', b);
  pause = () => this.get<Pause>('/api/pause');
  setPause = (paused: boolean) => this.put<Pause>('/api/pause', { paused });
  setAgentPause = (id: string, paused: boolean) => this.put<Pause>(`/api/agents/${enc(id)}/pause`, { paused });

  // ---- first-run setup (docs/ONBOARDING.md) ----
  onboarding = () => this.get<SetupView>('/api/onboarding');
  resetOnboarding = () => this.post<SetupView>('/api/onboarding/reset');
  completeOnboarding = (b: OnboardingBody) => this.post<OnboardingResult>('/api/onboarding/complete', b);

  // ---- remote Maestro server updates (docs/UPDATES.md) ----
  serverUpdate = () => this.get<ServerUpdateStatus>('/api/update');
  checkServerUpdate = () => this.post<ServerUpdateStatus>('/api/update/check');
  putServerUpdateSettings = (b: { channel?: 'stable' | 'latest'; autoCheck?: boolean }) =>
    this.put<ServerUpdateStatus>('/api/update/settings', b);
  skipOnboarding = () => this.post<unknown>('/api/onboarding/skip', {});

  // ---- binary bodies (bot export/import, backup download/restore, MEMORY.md). Owner header, no JSON. ----
  async bin(method: string, path: string, body?: Uint8Array, opts: { contentType?: string; timeoutMs?: number } = {}): Promise<{ status: number; buf: Buffer; json: any }> {
    const headers: Record<string, string> = { ...OWNER_HEADERS };
    if (this.o.userAgent) headers['user-agent'] = this.o.userAgent;
    if (body) headers['content-type'] = opts.contentType ?? 'application/octet-stream';
    let res: Response;
    try { res = await this.f(this.base + path, { method, headers, body: body as any, signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000) }); }
    catch (e: any) { throw new ApiError(0, 'offline', `Can't reach ${this.base} (${e?.cause?.code ?? e?.message ?? 'network error'})`); }
    const buf = Buffer.from(await res.arrayBuffer());
    let json: any; try { json = JSON.parse(buf.toString('utf8')); } catch { /* binary */ }
    if (!res.ok) throw new ApiError(res.status, json?.code ?? `http_${res.status}`, String(json?.error ?? json?.message ?? res.statusText), json);
    return { status: res.status, buf, json };
  }
  exportAgent = async (id: string, o: { memory?: boolean; history?: boolean; workspace?: boolean } = {}) => (await this.bin('GET', `/api/agents/${enc(id)}/export?memory=${o.memory === false ? 0 : 1}&history=${o.history ? 1 : 0}&workspace=${o.workspace ? 1 : 0}`)).buf;
  importAgent = async (zip: Uint8Array, o: { dryRun?: boolean; name?: string; history?: boolean; memory?: boolean; workspace?: boolean } = {}) => {
    const q = new URLSearchParams({ ...(o.dryRun ? { dryRun: '1' } : {}), ...(o.name ? { name: o.name } : {}), ...(o.history !== undefined ? { history: o.history ? '1' : '0' } : {}), ...(o.memory !== undefined ? { memory: o.memory ? '1' : '0' } : {}), ...(o.workspace !== undefined ? { workspace: o.workspace ? '1' : '0' } : {}) });
    return (await this.bin('POST', `/api/agents/import${q.size ? `?${q}` : ''}`, zip)).json as { ok: boolean; agent?: Agent; plan: any };
  };

  // ---- approval policy editor (docs/APPROVALS.md) ----
  approvalOptions = () => this.get<any>('/api/approvals/policy');
  putApprovalPolicy = (b: Record<string, unknown>) => this.put<any>('/api/approvals/policy', b);
  approvalRules = (agentId?: string) => this.get<any[]>(`/api/approvals/rules${agentId ? `?agentId=${enc(agentId)}` : ''}`);
  addApprovalRule = (b: { effect: 'allow' | 'deny'; tool: string; target?: string; text?: string; agentId?: string | null }) => this.post<any>('/api/approvals/rules', b);
  deleteApprovalRule = (id: string) => this.del<unknown>(`/api/approvals/rules/${enc(id)}`);

  // ---- stored secrets (docs/SECRETS.md): names and origins only ----
  botSecrets = () => this.get<{ agentId: string; agentName?: string; name: string; label?: string; origin?: string; savedAt?: number }[]>('/api/bot-secrets');
  deleteBotSecret = (agentId: string, name: string) => this.del<unknown>(`/api/bot-secrets/${enc(agentId)}/${enc(name)}`);

  // ---- usage price table ----
  setPrices = (prices: Record<string, [number, number]>) => this.put<unknown>('/api/usage/prices', { prices });

  // ---- MCP servers (docs/MCP.md) ----
  mcpServers = async (agentId?: string): Promise<McpServerView[]> => {
    const qs = agentId ? `?agentId=${enc(agentId)}` : '';
    const r = await this.get<{ servers: McpServerView[] } | McpServerView[]>(`/api/mcp/servers${qs}`);
    return Array.isArray(r) ? r : r.servers ?? [];
  };
  createMcp = (b: Record<string, unknown>) => this.post<any>('/api/mcp/servers', b);
  patchMcp = (id: string, b: Record<string, unknown>) => this.patch<any>(`/api/mcp/servers/${enc(id)}`, b);
  deleteMcp = (id: string) => this.del<unknown>(`/api/mcp/servers/${enc(id)}`);
  restartMcp = (id: string) => this.post<any>(`/api/mcp/servers/${enc(id)}/restart`, {});
  mcpLogs = (id: string) => this.get<{ log: string }>(`/api/mcp/servers/${enc(id)}/logs`);
  patchMcpTools = (id: string, tools: { name: string; enabled?: boolean; policy?: string }[]) => this.patch<any>(`/api/mcp/servers/${enc(id)}/tools`, { tools });
  importMcp = (json: string | object, o: { agentId?: string; dryRun?: boolean } = {}) => this.post<{ created: any[]; skipped: { name: string; reason: string }[]; preview: any[] }>('/api/mcp/import', { json, ...o });
  scanInstalled = () => this.get<import('./types.js').InstalledScan>('/api/import/installed');
  importInstalled = (body: { confirm: true; mcp?: string[]; skills?: string[]; agentId?: string | null; skillScope?: 'shared' | 'bot' }) =>
    this.post<{ created: { name: string }[]; importedSkills: { name: string; scope: string }[]; skipped: { kind?: string; name: string; reason: string }[] }>('/api/import/installed', body);
  mcpOauthStart = (id: string) => this.post<{ authorizeUrl: string; redirectUri?: string }>(`/api/mcp/servers/${enc(id)}/oauth/start`, {});
  mcpOauthDisconnect = (id: string) => this.post<any>(`/api/mcp/servers/${enc(id)}/oauth/disconnect`, {});

  // ---- routine triggers (docs/ROUTINES.md) ----
  triggers = async (routineId: string) => { const r = await this.get<{ triggers: any[] } | any[]>(`/api/routines/${enc(routineId)}/triggers`); return Array.isArray(r) ? r : r.triggers ?? []; };
  createTrigger = (routineId: string, b: Record<string, unknown>) => this.post<{ trigger: any; secret?: string }>(`/api/routines/${enc(routineId)}/triggers`, b);
  patchTrigger = (id: string, b: Record<string, unknown>) => this.patch<any>(`/api/routine-triggers/${enc(id)}`, b);
  deleteTrigger = (id: string) => this.del<unknown>(`/api/routine-triggers/${enc(id)}`);
  triggerSecret = (id: string) => this.get<{ secret: string }>(`/api/routine-triggers/${enc(id)}/secret`);
  rotateTrigger = (id: string) => this.post<{ secret: string }>(`/api/routine-triggers/${enc(id)}/secret/rotate`, {});
  testTrigger = (id: string, payload?: unknown) => this.post<{ ok: boolean; event?: any }>(`/api/routine-triggers/${enc(id)}/test`, payload === undefined ? {} : { payload });
  pollTrigger = (id: string) => this.post<any>(`/api/routine-triggers/${enc(id)}/poll`, {});
  routineEvents = async (routineId: string, limit = 100) => { const r = await this.get<{ events: any[] } | any[]>(`/api/routines/${enc(routineId)}/events?limit=${limit}`); return Array.isArray(r) ? r : r.events ?? []; };
  triggerSettings = () => this.get<{ watchRoots: string[] }>('/api/routine-triggers/settings');
  putTriggerSettings = (watchRoots: string[]) => this.put<{ watchRoots: string[] }>('/api/routine-triggers/settings', { watchRoots });

  // ---- memory recall, hybrid embeddings, budget, upkeep, undo journal, MEMORY.md export/import (docs/MEMORY.md) ----
  memoryBudget = (agentId?: string) => this.get<MemoryBudget>(`/api/memory/budget${agentId ? `?agentId=${enc(agentId)}` : ''}`);
  memorySettings = () => this.get<MemorySettings>('/api/memory/settings');
  putMemorySettings = (patch: boolean | MemorySettingsPatch) => this.put<MemorySettings>('/api/memory/settings', typeof patch === 'boolean' ? { recall: patch } : patch);
  memoryUpkeep = (agentId: string) => this.get<MemoryUpkeepView>(`/api/agents/${enc(agentId)}/memory-upkeep`);
  putMemoryUpkeep = (agentId: string, patch: { enabled?: boolean; time?: string; includeShared?: boolean; helperProvider?: string | null; helperModel?: string | null }) => this.put<MemoryUpkeepView>(`/api/agents/${enc(agentId)}/memory-upkeep`, patch);
  runMemoryUpkeep = (agentId: string) => this.req<MemoryUpkeepRunResult>('POST', `/api/agents/${enc(agentId)}/memory-upkeep/run`, {}, { timeoutMs: 60_000 });
  applyMemoryProposal = (id: string, ops?: number[]) => this.post<MemoryProposal>(`/api/memory/proposals/${enc(id)}/apply`, ops ? { ops } : {});
  dismissMemoryProposal = (id: string) => this.post<MemoryProposal>(`/api/memory/proposals/${enc(id)}/dismiss`, {});
  upkeepJournal = (agentId?: string, limit = 10) => this.get<{ entries: UpkeepJournalEntry[] }>(`/api/memory/upkeep/journal?${new URLSearchParams({ ...(agentId ? { agentId } : {}), limit: String(limit) })}`);
  undoUpkeepJournal = (id: string) => this.post<{ entry: UpkeepJournalEntry; restored: number; removed: number }>(`/api/memory/upkeep/undo/${enc(id)}`, {});
  exportMemoryMd = async (o: { agentId?: string; scope?: 'agent' | 'shared' } = {}) => {
    const q = new URLSearchParams({ ...(o.agentId ? { agentId: o.agentId } : {}), ...(o.scope ? { scope: o.scope } : {}) });
    return (await this.bin('GET', `/api/memory/export${q.size ? `?${q}` : ''}`)).buf;
  };
  importMemoryMd = (b: { markdown: string; agentId?: string | null; mode?: 'merge' | 'replace'; dryRun?: boolean }) => this.post<MemoryImportResult>('/api/memory/import', b);

  // ---- identity extras: history, shared USER.md, self-edit approval policy ----
  identityHistory = (agentId: string, file: string) => this.get<IdentityHistoryEntry[]>(`/api/agents/${enc(agentId)}/identity/${enc(file)}/history`);
  identityHistoryVersion = (agentId: string, file: string, version: string) => this.get<IdentityHistoryVersion>(`/api/agents/${enc(agentId)}/identity/${enc(file)}/history/${enc(version)}`);
  sharedUser = () => this.get<SharedUserFile>('/api/identity/user');
  putSharedUser = (content: string, baseHash?: string) => this.put<SharedUserFile>('/api/identity/user', { content, ...(baseHash ? { baseHash } : {}) });
  sharedUserHistory = () => this.get<IdentityHistoryEntry[]>('/api/identity/user/history');
  sharedUserHistoryVersion = (version: string) => this.get<IdentityHistoryVersion>(`/api/identity/user/history/${enc(version)}`);
  identitySettings = () => this.get<{ identityEditApproval: IdentityEditApproval }>('/api/identity/settings');
  putIdentitySettings = (identityEditApproval: IdentityEditApproval) => this.put<{ identityEditApproval: IdentityEditApproval }>('/api/identity/settings', { identityEditApproval });

  // ---- backups & restore (never passes secrets=1 from termBot) ----
  downloadBackup = async (o: { workspace?: boolean } = {}) =>
    (await this.bin('GET', `/api/backup?workspace=${o.workspace === false ? '0' : '1'}`, undefined, { timeoutMs: 120_000 })).buf;
  restoreBackup = async (buf: Uint8Array, dryRun = true) =>
    (await this.bin('POST', `/api/restore${dryRun ? '?dryRun=1' : ''}`, buf, { contentType: 'application/gzip', timeoutMs: 120_000 })).json as RestoreResult;
  backupSchedule = () => this.get<BackupScheduleView>('/api/backup/schedule');
  putBackupSchedule = (patch: Partial<BackupSchedule>) => this.put<BackupScheduleView>('/api/backup/schedule', patch);
  backups = () => this.get<BackupsList>('/api/backups');
  runBackupNow = (includeWorkspace?: boolean) =>
    this.req<{ ok: true; backup: BackupEntry; pruned: string[] }>('POST', '/api/backup/run', includeWorkspace === undefined ? {} : { includeWorkspace }, { timeoutMs: 120_000 });
  deleteBackupFile = (name: string) => this.del<{ ok: true; deleted: string }>(`/api/backups/${enc(name)}`);

  // ---- computers (text-only in Phase 2) ----
  computers = (refresh = false) => this.get<ComputersResponse>(`/api/computers${refresh ? '?refresh=1' : ''}`);
  putComputersSettings = (enabled: boolean) => this.put<{ enabled: boolean }>('/api/computers/settings', { enabled });
  createComputer = (body: Record<string, unknown>) => this.post<ComputerView>('/api/computers', body);
  patchComputer = (id: string, body: Record<string, unknown>) => this.patch<ComputerView>(`/api/computers/${enc(id)}`, body);
  deleteComputer = (id: string) => this.del<{ ok: true }>(`/api/computers/${enc(id)}`);
  computerAction = (id: string, action: 'start' | 'stop' | 'reset' | 'refresh') =>
    this.req<{ status: { state: string; detail?: string }; computer: ComputerView }>('POST', `/api/computers/${enc(id)}/${action}`, {}, { timeoutMs: 60_000 });
  testComputer = (id: string) =>
    this.req<{ ok?: boolean; steps?: { name: string; ok: boolean; detail: string }[]; detail?: string; error?: string; computer?: ComputerView; [k: string]: unknown }>('POST', `/api/computers/${enc(id)}/test`, {}, { timeoutMs: 60_000 });
  agentsComputers = () => this.get<Record<string, string>>('/api/agents-computers');
  assignComputer = (agentId: string, computerId: string | null, expectedComputerId?: string | null, expectedUpdatedAt?: number) =>
    this.req<{ agentId: string; computerId: string | null }>('PUT', `/api/agents/${enc(agentId)}/computer`, { computerId, expectedComputerId, expectedUpdatedAt }, { timeoutMs: 30_000 });

  // ---- channels (Telegram) ----
  channels = () => this.get<ChannelsResponse>('/api/channels');
  createChannel = (body: Record<string, unknown>) => this.post<ChannelAccount>('/api/channels', body);
  patchChannel = (id: string, body: Record<string, unknown>) => this.patch<ChannelAccount>(`/api/channels/${enc(id)}`, body);
  deleteChannel = (id: string) => this.del<{ ok: true }>(`/api/channels/${enc(id)}`);
  testChannel = (id: string) => this.req<{ ok?: boolean; detail?: string; error?: string; username?: string; channel?: ChannelAccount; [k: string]: unknown }>('POST', `/api/channels/${enc(id)}/test`, {}, { timeoutMs: 30_000 });
  restartChannel = (id: string) => this.post<ChannelAccount>(`/api/channels/${enc(id)}/restart`, {});
  channelChats = (id: string) => this.get<ChannelChat[]>(`/api/channels/${enc(id)}/chats`);
  addChannelChat = (id: string, body: { chatId: string; trust?: 'owner' | 'guest'; title?: string }) => this.post<ChannelChat>(`/api/channels/${enc(id)}/chats`, body);
  patchChannelChat = (id: string, chatId: string, patch: { trust?: 'owner' | 'guest'; status?: 'allowed' | 'blocked' }) => this.patch<ChannelChat>(`/api/channels/${enc(id)}/chats/${enc(chatId)}`, patch);
  deleteChannelChat = (id: string, chatId: string) => this.del<{ ok: true }>(`/api/channels/${enc(id)}/chats/${enc(chatId)}`);
  pairChannel = (id: string, code: string, trust?: 'owner' | 'guest') => this.post<ChannelChat>(`/api/channels/${enc(id)}/pair`, { code, ...(trust ? { trust } : {}) });
  async channelRoutes(id: string): Promise<ChannelRoute[] | null> {
    try {
      const raw = await this.get<ChannelRoute[] | { routes?: ChannelRoute[] }>(`/api/channels/${enc(id)}/routes`);
      return Array.isArray(raw) ? raw : Array.isArray(raw?.routes) ? raw.routes : [];
    } catch (e) {
      if (isAbsentEndpoint(e, false)) return null;
      throw e;
    }
  }
  createChannelRoute(id: string, input: ChannelRouteInput): Promise<ChannelRoute> {
    const body: ChannelRouteInput = { chatId: input.chatId };
    if (input.topicId !== undefined) body.topicId = input.topicId;
    if (input.agentId !== undefined) body.agentId = input.agentId;
    if (input.trigger !== undefined) body.trigger = input.trigger;
    if (input.label !== undefined) body.label = input.label;
    return this.post<ChannelRoute>(`/api/channels/${enc(id)}/routes`, body);
  }
  patchChannelRoute(id: string, chatId: string, patch: ChannelRoutePatch, topicId?: string | null): Promise<ChannelRoute> {
    const qs = topicId ? `?topicId=${enc(topicId)}` : '';
    const body: ChannelRoutePatch = {};
    if (patch.agentId !== undefined) body.agentId = patch.agentId;
    if (patch.trigger !== undefined) body.trigger = patch.trigger;
    if (patch.label !== undefined) body.label = patch.label;
    return this.patch<ChannelRoute>(`/api/channels/${enc(id)}/routes/${enc(chatId)}${qs}`, body);
  }
  deleteChannelRoute(id: string, chatId: string, topicId?: string | null): Promise<{ ok: true }> {
    const qs = topicId ? `?topicId=${enc(topicId)}` : '';
    return this.del<{ ok: true }>(`/api/channels/${enc(id)}/routes/${enc(chatId)}${qs}`);
  }

  // ---- per-run traces (MT-73: GET /api/usage/traces, legacy /api/runs fallback; null when absent) ----
  async runs(o: { agentId?: string; limit?: number } = {}): Promise<RunTrace[] | null> {
    const qs = new URLSearchParams();
    if (o.agentId) qs.set('agentId', o.agentId);
    if (o.limit !== undefined) qs.set('limit', String(o.limit));
    const suffix = qs.size ? `?${qs}` : '';
    const normalize = (r: RunTrace & Record<string, any>): RunTrace => {
      const tk = (r.tokens ?? {}) as Record<string, any>;
      const bd = tk.breakdown ?? {};
      return { ...r, model: r.model ?? r.resolvedModel ?? r.requestedModel ?? null,
        tokens: { system: tk.system ?? bd.system, history: tk.history ?? bd.history,
          tools: tk.tools ?? bd.tools, output: tk.output ?? bd.output,
          total: tk.total, source: tk.source } };
    };
    const unwrap = (raw: RunsResponse | null | undefined): RunTrace[] => {
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.runs) ? raw.runs
        : Array.isArray(raw?.traces) ? raw.traces : [];
      return list.map((r) => normalize(r as RunTrace & Record<string, any>));
    };
    try {
      return unwrap(await this.get<RunsResponse>(`/api/usage/traces${suffix}`));
    } catch (e) {
      if (!(e instanceof ApiError) || (e.status !== 404 && e.status !== 405)) throw e;
    }
    try {
      return unwrap(await this.get<RunsResponse>(`/api/runs${suffix}`));
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return null;
      throw e;
    }
  }

  // ---- credential vaults (null when endpoint is absent) ----
  async vaultSummary(): Promise<VaultSummary | null> {
    try {
      return await this.get<VaultSummary>('/api/vault');
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return null;
      throw e;
    }
  }

  async vaultCredentials(o: { vault?: string } = {}): Promise<VaultCredentialView[] | null> {
    const qs = new URLSearchParams();
    if (o.vault) qs.set('vault', o.vault);
    const suffix = qs.size ? `?${qs}` : '';
    try {
      const raw = await this.get<VaultCredentialView[] | { credentials?: VaultCredentialView[] }>(`/api/vault/credentials${suffix}`);
      return Array.isArray(raw) ? raw : Array.isArray(raw?.credentials) ? raw.credentials : [];
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return null;
      throw e;
    }
  }

  async vaultGrants(o: { credentialId?: string; scopeKind?: VaultScopeKind; scopeId?: string; includeRevoked?: boolean } = {}): Promise<VaultGrantView[] | null> {
    const qs = new URLSearchParams();
    if (o.credentialId) qs.set('credentialId', o.credentialId);
    if (o.scopeKind) qs.set('scopeKind', o.scopeKind);
    if (o.scopeId) qs.set('scopeId', o.scopeId);
    if (o.includeRevoked) qs.set('includeRevoked', '1');
    const suffix = qs.size ? `?${qs}` : '';
    try {
      const raw = await this.get<VaultGrantView[] | { grants?: VaultGrantView[] }>(`/api/vault/grants${suffix}`);
      return Array.isArray(raw) ? raw : Array.isArray(raw?.grants) ? raw.grants : [];
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return null;
      throw e;
    }
  }

  async vaultAudit(o: { credentialId?: string; action?: VaultAuditAction; limit?: number } = {}): Promise<VaultAuditEntry[] | null> {
    const qs = new URLSearchParams();
    if (o.credentialId) qs.set('credentialId', o.credentialId);
    if (o.action) qs.set('action', o.action);
    if (o.limit !== undefined) qs.set('limit', String(o.limit));
    const suffix = qs.size ? `?${qs}` : '';
    try {
      const raw = await this.get<VaultAuditEntry[] | { entries?: VaultAuditEntry[]; audit?: VaultAuditEntry[] }>(`/api/vault/audit${suffix}`);
      return Array.isArray(raw) ? raw : Array.isArray(raw?.entries) ? raw.entries : Array.isArray(raw?.audit) ? raw.audit : [];
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return null;
      throw e;
    }
  }

  // ---- usage evals (null when endpoint is absent) ----
  async evalCases(o: { agentId?: string } = {}): Promise<EvalCaseView[] | null> {
    const qs = new URLSearchParams();
    if (o.agentId) qs.set('agentId', o.agentId);
    const suffix = qs.size ? `?${qs}` : '';
    try {
      const raw = await this.get<EvalCaseView[] | { cases?: EvalCaseView[] }>(`/api/usage/evals/cases${suffix}`);
      return Array.isArray(raw) ? raw : Array.isArray(raw?.cases) ? raw.cases : [];
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return null;
      throw e;
    }
  }

  async evalRuns(o: { limit?: number } = {}): Promise<EvalRunSummary[] | null> {
    const qs = new URLSearchParams();
    if (o.limit !== undefined) qs.set('limit', String(o.limit));
    const suffix = qs.size ? `?${qs}` : '';
    try {
      const raw = await this.get<EvalRunSummary[] | { runs?: EvalRunSummary[] }>(`/api/usage/evals/runs${suffix}`);
      return Array.isArray(raw) ? raw : Array.isArray(raw?.runs) ? raw.runs : [];
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return null;
      throw e;
    }
  }

  async evalRun(id: string): Promise<EvalRunDetail | null> {
    try {
      return await this.get<EvalRunDetail>(`/api/usage/evals/runs/${enc(id)}`);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return null;
      throw e;
    }
  }

  // ---- durable goals (null when endpoint is absent or unavailable) ----
  async goals(o: { status?: GoalStatus; agentId?: string; q?: string; limit?: number; offset?: number } = {}): Promise<GoalsListResponse | null> {
    const qs = new URLSearchParams();
    if (o.status !== undefined) qs.set('status', o.status);
    if (o.agentId !== undefined) qs.set('agentId', o.agentId);
    if (o.q !== undefined) qs.set('q', o.q);
    if (o.limit !== undefined) qs.set('limit', String(o.limit));
    if (o.offset !== undefined) qs.set('offset', String(o.offset));
    const suffix = qs.size ? `?${qs}` : '';
    try {
      const raw = await this.get<GoalsListResponse | Goal[]>(`/api/goals${suffix}`);
      if (Array.isArray(raw)) {
        return { goals: raw, total: raw.length, limit: o.limit ?? 50, offset: o.offset ?? 0, proactive: false };
      }
      return raw;
    } catch (e) {
      if (isAbsentEndpoint(e, true)) return null;
      throw e;
    }
  }

  async goal(id: string): Promise<GoalDetailResponse | null> {
    try {
      return await this.get<GoalDetailResponse>(`/api/goals/${enc(id)}`);
    } catch (e) {
      if (isAbsentEndpoint(e, false)) return null;
      throw e;
    }
  }

  createGoal(input: CreateGoalInput): Promise<Goal> {
    const body: CreateGoalInput = { title: input.title };
    if (input.objective !== undefined) body.objective = input.objective;
    if (input.status !== undefined) body.status = input.status;
    if (input.progressNotes !== undefined) body.progressNotes = input.progressNotes;
    if (input.nextActions !== undefined) body.nextActions = input.nextActions;
    if (input.agentId !== undefined) body.agentId = input.agentId;
    return this.post<Goal>('/api/goals', body);
  }

  updateGoal(id: string, patch: UpdateGoalInput): Promise<Goal> {
    const body: UpdateGoalInput = {};
    if (patch.title !== undefined) body.title = patch.title;
    if (patch.objective !== undefined) body.objective = patch.objective;
    if (patch.status !== undefined) body.status = patch.status;
    if (patch.progressNotes !== undefined) body.progressNotes = patch.progressNotes;
    if (patch.nextActions !== undefined) body.nextActions = patch.nextActions;
    if (patch.agentId !== undefined) body.agentId = patch.agentId;
    return this.patch<Goal>(`/api/goals/${enc(id)}`, body);
  }

  deleteGoal(id: string): Promise<{ ok: true; id: string }> {
    return this.del<{ ok: true; id: string }>(`/api/goals/${enc(id)}`);
  }

  async goalActivity(id: string, o: { limit?: number; offset?: number } = {}): Promise<GoalActivityListResponse | null> {
    const qs = new URLSearchParams();
    if (o.limit !== undefined) qs.set('limit', String(o.limit));
    if (o.offset !== undefined) qs.set('offset', String(o.offset));
    const suffix = qs.size ? `?${qs}` : '';
    try {
      return await this.get<GoalActivityListResponse>(`/api/goals/${enc(id)}/activity${suffix}`);
    } catch (e) {
      if (isAbsentEndpoint(e, false)) return null;
      throw e;
    }
  }

  addGoalActivity(id: string, input: CreateGoalActivityInput): Promise<GoalActivity> {
    const body: CreateGoalActivityInput = { summary: input.summary };
    if (input.kind !== undefined) body.kind = input.kind;
    if (input.actor !== undefined) body.actor = input.actor;
    return this.post<GoalActivity>(`/api/goals/${enc(id)}/activity`, body);
  }

  // ---- goal check-ins (null when endpoint is absent or unavailable, including Slice-1 404 not_found) ----
  async goalCheckins(): Promise<GoalCheckinsView | null> {
    try {
      const raw = await this.get<unknown>('/api/goals/checkins');
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      const obj = raw as Record<string, unknown>;
      if (!obj.slots || typeof obj.slots !== 'object' || Array.isArray(obj.slots)) return null;
      if (!obj.quietHours || typeof obj.quietHours !== 'object' || Array.isArray(obj.quietHours)) return null;
      return raw as GoalCheckinsView;
    } catch (e) {
      if (isAbsentEndpoint(e, true)) return null;
      throw e;
    }
  }

  putGoalCheckins(input: UpdateGoalCheckinsInput): Promise<GoalCheckinsView> {
    const body: UpdateGoalCheckinsInput = {};
    if (input.proactive !== undefined) body.proactive = input.proactive;
    if (input.slots !== undefined) {
      const slots: NonNullable<UpdateGoalCheckinsInput['slots']> = {};
      for (const slot of ['morning', 'afternoon', 'evening'] as GoalCheckinSlot[]) {
        const s = input.slots[slot];
        if (!s) continue;
        const entry: { enabled?: boolean; time?: string } = {};
        if (s.enabled !== undefined) entry.enabled = s.enabled;
        if (s.time !== undefined) entry.time = s.time;
        if (Object.keys(entry).length > 0) slots[slot] = entry;
      }
      if (Object.keys(slots).length > 0) body.slots = slots;
    }
    if (input.quietHours !== undefined) {
      const q: NonNullable<UpdateGoalCheckinsInput['quietHours']> = {};
      if (input.quietHours.enabled !== undefined) q.enabled = input.quietHours.enabled;
      if (input.quietHours.start !== undefined) q.start = input.quietHours.start;
      if (input.quietHours.end !== undefined) q.end = input.quietHours.end;
      if (Object.keys(q).length > 0) body.quietHours = q;
    }
    return this.put<GoalCheckinsView>('/api/goals/checkins', body);
  }

  previewGoalCheckins(input: GoalCheckinPreviewInput = {}): Promise<GoalCheckinRunResult> {
    const body: GoalCheckinPreviewInput = {};
    if (input.slot !== undefined) body.slot = input.slot;
    if (input.goalId !== undefined) body.goalId = input.goalId;
    return this.req<GoalCheckinRunResult>('POST', '/api/goals/checkins/preview', body, { timeoutMs: 60_000 });
  }

  runGoalCheckins(input: GoalCheckinRunInput = {}): Promise<GoalCheckinRunResult> {
    const body: GoalCheckinRunInput = {};
    if (input.slot !== undefined) body.slot = input.slot;
    if (input.goalId !== undefined) body.goalId = input.goalId;
    if (input.force !== undefined) body.force = input.force;
    return this.req<GoalCheckinRunResult>('POST', '/api/goals/checkins/run', body, { timeoutMs: 60_000 });
  }

  // ---- tracking (null when endpoint is absent or unavailable) ----
  async trackingItems(o: { kind?: TrackingKind; status?: TrackingStatus; goalId?: string; due?: TrackingDueFilter; q?: string; limit?: number; offset?: number } = {}): Promise<TrackingListResponse | null> {
    const qs = new URLSearchParams();
    if (o.kind !== undefined) qs.set('kind', o.kind);
    if (o.status !== undefined) qs.set('status', o.status);
    if (o.goalId !== undefined) qs.set('goalId', o.goalId);
    if (o.due !== undefined) qs.set('due', o.due);
    if (o.q !== undefined) qs.set('q', o.q);
    if (o.limit !== undefined) qs.set('limit', String(o.limit));
    if (o.offset !== undefined) qs.set('offset', String(o.offset));
    const suffix = qs.size ? `?${qs}` : '';
    try {
      const raw = await this.get<TrackingListResponse | TrackedItem[]>(`/api/tracking${suffix}`);
      if (Array.isArray(raw)) {
        return { items: raw, total: raw.length, limit: o.limit ?? 50, offset: o.offset ?? 0 };
      }
      return raw;
    } catch (e) {
      if (isAbsentEndpoint(e, true)) return null;
      throw e;
    }
  }

  async trackingItem(id: string): Promise<TrackedItemDetailResponse | null> {
    try {
      return await this.get<TrackedItemDetailResponse>(`/api/tracking/${enc(id)}`);
    } catch (e) {
      if (isAbsentEndpoint(e, false)) return null;
      throw e;
    }
  }

  createTrackingItem(input: CreateTrackedItemInput): Promise<TrackedItem> {
    const body: CreateTrackedItemInput = { kind: input.kind, title: input.title };
    if (input.status !== undefined) body.status = input.status;
    if (input.dueAt !== undefined) body.dueAt = input.dueAt;
    if (input.notes !== undefined) body.notes = input.notes;
    if (input.goalId !== undefined) body.goalId = input.goalId;
    return this.post<TrackedItem>('/api/tracking', body);
  }

  updateTrackingItem(id: string, patch: UpdateTrackedItemInput): Promise<TrackedItem> {
    const body: UpdateTrackedItemInput = {};
    if (patch.kind !== undefined) body.kind = patch.kind;
    if (patch.title !== undefined) body.title = patch.title;
    if (patch.status !== undefined) body.status = patch.status;
    if (patch.dueAt !== undefined) body.dueAt = patch.dueAt;
    if (patch.notes !== undefined) body.notes = patch.notes;
    if (patch.goalId !== undefined) body.goalId = patch.goalId;
    return this.patch<TrackedItem>(`/api/tracking/${enc(id)}`, body);
  }

  deleteTrackingItem(id: string): Promise<{ ok: true; id: string }> {
    return this.del<{ ok: true; id: string }>(`/api/tracking/${enc(id)}`);
  }

  async trackingActivity(id: string, o: { limit?: number; offset?: number } = {}): Promise<TrackedActivityListResponse | null> {
    const qs = new URLSearchParams();
    if (o.limit !== undefined) qs.set('limit', String(o.limit));
    if (o.offset !== undefined) qs.set('offset', String(o.offset));
    const suffix = qs.size ? `?${qs}` : '';
    try {
      return await this.get<TrackedActivityListResponse>(`/api/tracking/${enc(id)}/activity${suffix}`);
    } catch (e) {
      if (isAbsentEndpoint(e, false)) return null;
      throw e;
    }
  }

  addTrackingActivity(id: string, input: CreateTrackedActivityInput): Promise<TrackedActivity> {
    const body: CreateTrackedActivityInput = { summary: input.summary };
    if (input.kind !== undefined) body.kind = input.kind;
    if (input.actor !== undefined) body.actor = input.actor;
    return this.post<TrackedActivity>(`/api/tracking/${enc(id)}/activity`, body);
  }

  checkTrackingReminders(): Promise<TrackingReminderCheckResult> {
    return this.post<TrackingReminderCheckResult>('/api/tracking/reminders/check', {});
  }

  // ---- opt-in telemetry (null when endpoint is absent or unavailable) ----
  async telemetry(): Promise<TelemetryStatus | null> {
    try {
      return await this.get<TelemetryStatus>('/api/telemetry');
    } catch (e) {
      if (isAbsentEndpoint(e, true)) return null;
      throw e;
    }
  }

  putTelemetrySettings(enabled: boolean): Promise<TelemetryStatus> {
    return this.put<TelemetryStatus>('/api/telemetry/settings', { enabled });
  }

  async telemetryQueue(): Promise<TelemetryQueueSnapshot | null> {
    try {
      return await this.get<TelemetryQueueSnapshot>('/api/telemetry/queue');
    } catch (e) {
      if (isAbsentEndpoint(e, true)) return null;
      throw e;
    }
  }

  clearTelemetryQueue(): Promise<TelemetryClearResult> {
    return this.del<TelemetryClearResult>('/api/telemetry/queue');
  }

  recordTelemetrySnapshot(): Promise<TelemetrySnapshotResult> {
    return this.post<TelemetrySnapshotResult>('/api/telemetry/snapshot', {});
  }

  flushTelemetry(): Promise<TelemetryFlushResult> {
    return this.post<TelemetryFlushResult>('/api/telemetry/flush', {});
  }

  // ---- connector catalog (null when endpoint is absent or unavailable) ----
  async connectorCatalog(o: { transport?: ConnectorTransport; risk?: ConnectorRisk } = {}): Promise<ConnectorCatalogResponse | null> {
    const qs = new URLSearchParams();
    if (o.transport !== undefined) qs.set('transport', o.transport);
    if (o.risk !== undefined) qs.set('risk', o.risk);
    const suffix = qs.size ? `?${qs}` : '';
    try {
      const raw = await this.get<ConnectorCatalogResponse | ConnectorPreset[]>(`/api/connectors/catalog${suffix}`);
      if (Array.isArray(raw)) {
        return { version: 1, scopeNote: '', presets: raw };
      }
      return raw;
    } catch (e) {
      if (isAbsentEndpoint(e, true)) return null;
      throw e;
    }
  }

  async connectorPreset(id: string): Promise<ConnectorPreset | null> {
    try {
      const raw = await this.get<ConnectorPresetResponse | ConnectorPreset>(`/api/connectors/catalog/${enc(id)}`);
      return raw && typeof raw === 'object' && 'preset' in raw ? raw.preset : raw;
    } catch (e) {
      if (isAbsentEndpoint(e, false)) return null;
      throw e;
    }
  }

  // ---- evidence store (POST/GET /api/evidence, GET /api/evidence/:id) ----
  async createEvidence(input: CreateEvidenceInput): Promise<Evidence> {
    const body: CreateEvidenceInput = { kind: input.kind, title: input.title };
    if (input.body !== undefined) body.body = input.body;
    if (input.url !== undefined) body.url = input.url;
    if (input.ticket !== undefined) body.ticket = input.ticket;
    if (input.agentId !== undefined) body.agentId = input.agentId;
    if (input.threadId !== undefined) body.threadId = input.threadId;
    const redactedBody = redactEvidence(body);
    const raw = await this.post<EvidenceResponse | Evidence>('/api/evidence', redactedBody);
    const ev = raw && typeof raw === 'object' && 'evidence' in raw ? raw.evidence : raw;
    return redactEvidence(ev);
  }

  async listEvidence(q: ListEvidenceQuery = {}): Promise<Evidence[] | null> {
    const qs = new URLSearchParams();
    if (q.kind !== undefined && q.kind !== '') qs.set('kind', q.kind);
    if (q.ticket !== undefined && q.ticket !== '') qs.set('ticket', q.ticket);
    if (q.agentId !== undefined && q.agentId !== '') qs.set('agentId', q.agentId);
    if (q.limit !== undefined) qs.set('limit', String(q.limit));
    const suffix = qs.size ? `?${qs}` : '';
    try {
      const raw = await this.get<EvidenceListResponse | Evidence[]>(`/api/evidence${suffix}`);
      const items = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' && Array.isArray(raw.evidence) ? raw.evidence : []);
      return items.map((ev) => redactEvidence(ev));
    } catch (e) {
      if (isAbsentEndpoint(e, true)) return null;
      throw e;
    }
  }

  async getEvidence(id: string): Promise<Evidence | null> {
    try {
      const raw = await this.get<EvidenceResponse | Evidence>(`/api/evidence/${enc(id)}`);
      const ev = raw && typeof raw === 'object' && 'evidence' in raw ? raw.evidence : raw;
      return ev ? redactEvidence(ev) : null;
    } catch (e) {
      if (isAbsentEndpoint(e, false)) return null;
      throw e;
    }
  }

  // ---- state summaries (POST/GET /api/state-summaries, GET/PATCH /:id, POST /:id/compact) ----
  async createStateSummary(input: CreateStateSummaryInput): Promise<StateSummary> {
    const body: CreateStateSummaryInput = { preset: input.preset, summary: input.summary };
    if (input.ticket !== undefined) body.ticket = input.ticket;
    if (input.agentId !== undefined) body.agentId = input.agentId;
    if (input.chatId !== undefined) body.chatId = input.chatId;
    if (input.status !== undefined) body.status = input.status;
    if (input.next !== undefined) body.next = input.next;
    if (input.blockers !== undefined) body.blockers = [...input.blockers];
    if (input.evidenceIds !== undefined) body.evidenceIds = [...input.evidenceIds];
    const redactedBody = redactStateSummary(body);
    const raw = await this.post<StateSummaryResponse | StateSummary>('/api/state-summaries', redactedBody);
    const st = raw && typeof raw === 'object' && 'state' in raw ? raw.state : raw;
    return normalizeStateSummary(st);
  }

  async listStateSummaries(q: ListStateSummariesQuery = {}): Promise<StateSummary[] | null> {
    const qs = new URLSearchParams();
    if (q.ticket !== undefined && q.ticket !== '') qs.set('ticket', q.ticket);
    if (q.agentId !== undefined && q.agentId !== '') qs.set('agentId', q.agentId);
    if (q.chatId !== undefined && q.chatId !== '') qs.set('chatId', q.chatId);
    if (q.status !== undefined && q.status !== '') qs.set('status', q.status);
    if (q.preset !== undefined && q.preset !== '') qs.set('preset', q.preset);
    if (q.limit !== undefined) qs.set('limit', String(q.limit));
    const suffix = qs.size ? `?${qs}` : '';
    try {
      const raw = await this.get<StateSummaryListResponse | StateSummary[]>(`/api/state-summaries${suffix}`);
      const items = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' && Array.isArray(raw.states) ? raw.states : []);
      return items.map((st) => normalizeStateSummary(st));
    } catch (e) {
      if (isAbsentEndpoint(e, true)) return null;
      throw e;
    }
  }

  async getStateSummary(id: string): Promise<StateSummary | null> {
    try {
      const raw = await this.get<StateSummaryResponse | StateSummary>(`/api/state-summaries/${enc(id)}`);
      const st = raw && typeof raw === 'object' && 'state' in raw ? raw.state : raw;
      return st ? normalizeStateSummary(st) : null;
    } catch (e) {
      if (isAbsentEndpoint(e, false)) return null;
      throw e;
    }
  }

  async patchStateSummary(id: string, input: PatchStateSummaryInput): Promise<StateSummary> {
    const body: PatchStateSummaryInput = {};
    if (input.ticket !== undefined) body.ticket = input.ticket;
    if (input.agentId !== undefined) body.agentId = input.agentId;
    if (input.chatId !== undefined) body.chatId = input.chatId;
    if (input.preset !== undefined) body.preset = input.preset;
    if (input.status !== undefined) body.status = input.status;
    if (input.summary !== undefined) body.summary = input.summary;
    if (input.next !== undefined) body.next = input.next;
    if (input.blockers !== undefined) body.blockers = [...input.blockers];
    if (input.evidenceIds !== undefined) body.evidenceIds = [...input.evidenceIds];
    const redactedBody = redactStateSummary(body);
    const raw = await this.patch<StateSummaryResponse | StateSummary>(`/api/state-summaries/${enc(id)}`, redactedBody);
    const st = raw && typeof raw === 'object' && 'state' in raw ? raw.state : raw;
    return normalizeStateSummary(st);
  }

  async compactStateSummary(id: string): Promise<StateSummary | null> {
    try {
      const raw = await this.post<StateSummaryResponse | StateSummary>(`/api/state-summaries/${enc(id)}/compact`, {});
      const st = raw && typeof raw === 'object' && 'state' in raw ? raw.state : raw;
      return st ? normalizeStateSummary(st) : null;
    } catch (e) {
      if (isAbsentEndpoint(e, false)) return null;
      throw e;
    }
  }
}

function isAbsentEndpoint(e: unknown, allowNotFound = true): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 405) return true;
  if (e.status === 503 && (e.code === 'unavailable' || e.code === 'telemetry_unavailable' || e.code === 'http_503')) return true;
  if (e.status === 404) return allowNotFound ? true : e.code !== 'not_found';
  return false;
}

const enc = encodeURIComponent;
