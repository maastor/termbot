/** Wire types: the JSON shapes of local-grokbot's API (mirrors web/src/types.ts on the server). */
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
export interface Memory { id: string; agentId: string | null; content: string; createdAt: number }
export interface Routine { id: string; agentId: string; name: string; cron: string; prompt: string; enabled: boolean; lastRunAt: number | null; nextRunAt: number | null; createdAt: number; running?: boolean }
export interface Task { id: string; agentId: string; parentThreadId: string | null; title: string; prompt: string; status: string; result: string; createdAt: number; finishedAt: number | null }
export interface Skill { name: string; description: string; body: string }
export interface Approval {
  id: string; agentId: string; threadId: string; taskId?: string | null; routineRunId?: string | null;
  tool: string; args: Record<string, unknown>; reason: string; createdAt: number; expiresAt: number;
  via?: { kind: 'agent_message' | 'agent_reply'; fromAgentId: string; fromAgentName: string; agentMessageId: string };
}
export interface Health {
  ok: boolean; version: string; uptimeSec: number; schemaVersion: number; shellSandbox?: unknown;
  provider: string; model: string; checks: Record<string, string>;
}
export interface ProviderView { id: string; label: string; needsKey?: boolean; keySet?: boolean; keyHint?: string; keySource?: string | null; baseUrl?: string; models?: string[]; [k: string]: unknown }
export interface Providers { providers: ProviderView[]; default: { provider: string; model: string; [k: string]: unknown } }
export interface Settings { provider: string; model: string; shellApproval: string; timezone: string; maxSteps: string; workspaceDir: string; skillsDir: string; tools: { name: string; description: string }[]; [k: string]: unknown }
export interface DirEntry { name: string; dir: boolean; size: number; mtime: number; symlink?: boolean }
export type WorkspaceView =
  | { type: 'dir'; path: string; root: string; entries: DirEntry[] }
  | { type: 'file'; path: string; size: number; content: string; truncated: boolean; binary: boolean; notice?: string };

/** Agent-to-agent messages (server feature "agent messaging", docs/API.md). Optional: capability-checked. */
export interface AgentMessage {
  id: string; chainId: string; hop: number; path: string[];
  fromAgentId: string; toAgentId: string; fromThreadId: string;
  senderMessageId: string | null; targetMessageId: string | null; replyMessageId: string | null;
  message: string; reply: string | null; error: string | null; note: string | null;
  status: 'queued' | 'running' | 'replied' | 'failed' | 'rejected';
  delivery: 'sync' | 'async' | 'notice';
  createdAt: number; updatedAt: number; finishedAt: number | null;
  readAt: number | null; replyReadAt: number | null;
}

export type AppEvent =
  | { type: 'message'; message: Message }
  | { type: 'message_updated'; message: Message }
  | { type: 'message_deleted'; id: string; threadId: string }
  | { type: 'delta'; threadId: string; messageId: string; text: string }
  | { type: 'run_state'; threadId: string; agentId: string; running: boolean; error?: string }
  | { type: 'approval_request'; approval: Approval }
  | { type: 'approval_resolved'; id: string; approved: boolean; status?: string }
  | { type: 'task'; task: Task }
  | { type: 'routine'; routine: Routine }
  | { type: 'routine_run'; run: unknown }
  | { type: 'agents_changed' }
  | { type: 'memory_changed' }
  | { type: 'agent_message.created'; agentMessage: AgentMessage }
  | { type: 'agent_message.updated'; agentMessage: AgentMessage };

export interface Hello { bootId: string; lastEventId: string; running: string[]; approvals: Approval[]; replay: 'none' | 'exact' | 'catchup' }

export const agentThread = (id: string) => `agent:${id}`;
