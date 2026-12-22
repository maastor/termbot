import type { Api } from './client.js';

export interface OperatorItem {
  key: string;
  kind: 'approval' | 'secret' | 'takeover' | 'question' | 'task' | 'peer' | 'message' | 'turn';
  id: string;
  lane: 'needs' | 'active' | 'waiting' | 'stopped' | 'review' | 'recent' | 'matches';
  status: string;
  agentId: string;
  agentName: string;
  threadId: string;
  context: string;
  chatId?: string;
  archived?: boolean;
  roomId?: string;
  task?: { id: string; number: number; title: string };
  messageId?: string;
  title: string;
  text: string;
  at: number;
  expiresAt?: number;
}

export interface OperatorPage { items: OperatorItem[]; before?: string }
export interface OperatorDetail {
  item: OperatorItem;
  receipt: string;
  message?: string;
  actions?: {
    active: boolean;
    sideBlocked?: string;
    nextBlocked?: string;
    retryBlocked?: string;
    retryKey?: string;
    target?: string;
  };
}

export type TaskAction =
  | { kind: 'steer' | 'next' | 'side'; content: string }
  | { kind: 'retry'; confirmTaskId: string };
export interface ActionReceipt { kind: TaskAction['kind']; duplicate: boolean; status: string; key: string }

export async function submitSideQuestion(api: Api, agentId: string, chatId: string, threadId: string, content: string) {
  const receipt = await api.post<ActionReceipt & { agentId: string; threadId: string }>(
    `/api/agents/${encodeURIComponent(agentId)}/chats/${encodeURIComponent(chatId)}/side-questions`, { content },
  );
  if (receipt?.kind !== 'side' || receipt.agentId !== agentId || receipt.threadId !== threadId
    || !/^turn:[A-Za-z0-9_-]+$/.test(receipt.key)) throw new Error('Missing side question receipt.');
  return receipt.key;
}

export async function submitTaskAction(api: Api, item: OperatorItem, action: TaskAction) {
  if (!item.chatId || item.kind !== 'task' || item.id !== item.task?.id) throw new Error('Task source missing.');
  const enc = encodeURIComponent;
  const result = await api.post<ActionReceipt>(
    `/api/agents/${enc(item.agentId)}/chats/${enc(item.chatId)}/tasks/${enc(item.id)}/actions`, action,
  );
  if (result?.kind !== action.kind || !result.key || !result.status) throw new Error('Missing receipt');
  return result;
}

export const listOperator = (api: Api, q: string, before?: string) => q
  ? api.post<OperatorPage>('/api/operator/search', { q, before })
  : api.get<OperatorPage>('/api/operator');
export const inspectOperator = (api: Api, key: string) => api.get<OperatorDetail>(`/api/operator/${encodeURIComponent(key)}`);
