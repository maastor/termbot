import type { Approval, SecretRequest, Takeover } from '../api/types.js';
import type { Key } from '../term/input.js';
import { layout } from '../ui/layout.js';
import { decideAll, decideApproval, decideLike, inspectApprovals } from './approvals.js';
import { chatIdForApprovalOrSecret, switchChat } from './chats.js';
import { lookup, type Action } from './keymap.js';
import { activeThread, type Model, type Overlay } from './model.js';
import { answerSecret, declineSecret, pendingSecretForOpen } from './secrets.js';
import { CARD_KEYS, takeoverAction, takeoverForOpen, type TakeoverAction } from './takeover.js';
import { openAgent, toast, type Ctx } from './update.js';

type Queue = Extract<Overlay, { kind: 'approvals' }>;
type Card =
  | { kind: 'approval'; request: Approval }
  | { kind: 'secret'; request: SecretRequest }
  | { kind: 'takeover'; request: Takeover };

/** Never fall through to a different request (including a different kind) when a focused one vanishes. */
export function focusedCard(m: Model): Card | null {
  const ref = m.requestFocus;
  if (!ref || m.focus !== 'input' || m.view !== 'chat' || ref.threadId !== activeThread(m) || layout(m).tooSmall) return null;
  const matches = (x: { id: string; agentId: string }) => x.id === ref.id && x.agentId === m.openId;
  switch (ref.kind) {
    case 'approval': {
      const request = m.approvals.find(matches);
      return request && !m.dismissedApprovals.has(ref.id) ? { kind: 'approval', request } : null;
    }
    case 'secret': {
      const request = m.features.secrets && m.secrets.find(matches);
      return request && !m.dismissedSecrets.has(ref.id) ? { kind: 'secret', request } : null;
    }
    case 'takeover': {
      const request = m.features.takeover && m.takeovers.find(matches);
      return request && !m.dismissedTakeovers.has(ref.id) ? { kind: 'takeover', request } : null;
    }
    default: {
      const unknown: never = ref.kind;
      return unknown;
    }
  }
}

/** An idle composer can preview a request. Previewing never changes where input goes. */
export function previewCard(m: Model): Card | null {
  if (!m.openId || m.view !== 'chat') return null;
  const th = activeThread(m);
  const approval = m.approvals.find((a) => a.agentId === m.openId && (a.parentThreadId ?? a.threadId) === th && !m.dismissedApprovals.has(a.id));
  if (approval) return { kind: 'approval', request: approval };
  const secret = pendingSecretForOpen(m);
  if (secret) return { kind: 'secret', request: secret };
  const tk = takeoverForOpen(m);
  return tk ? { kind: 'takeover', request: tk } : null;
}

export function displayedCard(m: Model) {
  return focusedCard(m) ?? (m.input.text || m.attachments.length ? null : previewCard(m));
}

export function focusSecret(m: Model) {
  const r = pendingSecretForOpen(m);
  if (!r) return toast(m, 'No secret requested in this chat. S outside the composer lists waiting requests.');
  m.requestFocus = { kind: 'secret', id: r.id, threadId: activeThread(m)! };
}

export function selectRequest(m: Model, o: Queue, idx: number) {
  const total = m.approvals.length + (m.features.takeover ? m.takeovers.length : 0);
  o.idx = Math.min(Math.max(0, idx), total - 1);
  const a = m.approvals[o.idx];
  const tk = m.takeovers[o.idx - m.approvals.length];
  o.selected = a ? { kind: 'approval', id: a.id } : tk ? { kind: 'takeover', id: tk.id } : null;
}

export function openRequests(m: Model) {
  const o: Queue = { kind: 'approvals', idx: -1, selected: null };
  const existing = m.requestFocus;
  selectRequest(m, o, 0);
  if (existing && existing.kind !== 'secret') o.selected = existing;
  m.requestFocus = null;
  m.overlays.push(o);
  syncRequests(m);
  if (o.selected?.kind === 'approval') toast(m, 'i inspect full request · enter focus in chat');
}

export function syncRequests(m: Model) {
  if (m.requestFocus && !focusedCard(m)) m.requestFocus = null;
  for (const o of m.overlays) {
    if (o.kind !== 'approvals' || !o.selected) continue;
    const { kind, id } = o.selected;
    const idx = kind === 'approval' ? m.approvals.findIndex((a) => a.id === id)
      : m.features.takeover ? m.takeovers.findIndex((t) => t.id === id) : -1;
    if (idx < 0 || layout(m).tooSmall) {
      o.idx = -1;
      o.selected = null;
      toast(m, 'Request no longer selected. Use ↑↓ to select one.');
    } else o.idx = kind === 'approval' ? idx : m.approvals.length + idx;
  }
}

function approvalAction(m: Model, p: Approval, a: Action, ctx: Ctx) {
  if (a === 'approve' || a === 'deny') decideApproval(m, p, a === 'approve', ctx);
  else if (a === 'approve-bot' || a === 'approve-all-bots') decideApproval(m, p, true, ctx, a === 'approve-bot' ? 'agent' : 'global');
  else if (a === 'approve-like' || a === 'deny-like') decideLike(m, p, a === 'approve-like', ctx);
  else if (a === 'inspect-approval') inspectApprovals(m, [p]);
  else if (a === 'later') {
    m.dismissedApprovals.add(p.id);
    toast(m, 'Left pending. ^p shows every approval.');
  }
}

export function cardAction(m: Model, a: Action, ctx: Ctx) {
  const card = focusedCard(m);
  if (!card) return;
  if (card.kind === 'approval') approvalAction(m, card.request, a, ctx);
  else if (card.kind === 'secret') {
    if (a === 'secret-answer') answerSecret(m, card.request, ctx);
    else if (a === 'secret-decline') declineSecret(m, card.request, ctx);
    else if (a === 'secret-later') {
      m.dismissedSecrets.add(card.request.id);
      toast(m, 'Left pending. S outside the composer answers it later.');
    }
  } else if (a.startsWith('takeover-')) takeoverAction(m, card.request, a.slice('takeover-'.length) as TakeoverAction, ctx);
  syncRequests(m);
}

export function requestsKey(m: Model, o: Queue, k: Key, ctx: Ctx, close: () => void) {
  syncRequests(m);
  if (k.id === 'q') return close();
  if (k.id === 'up' || k.id === 'k') return selectRequest(m, o, o.idx - 1);
  if (k.id === 'down' || k.id === 'j') return selectRequest(m, o, o.idx + 1);
  const ref = o.selected;
  if (!ref) return toast(m, 'Use ↑↓ to select a pending request.');
  if (k.id === 'enter') {
    const item = ref.kind === 'approval' ? m.approvals[o.idx] : m.takeovers[o.idx - m.approvals.length];
    if (!item || item.id !== ref.id) return;
    close();
    if (ref.kind === 'approval') m.dismissedApprovals.delete(ref.id);
    else m.dismissedTakeovers.delete(ref.id);
    if (m.features.multipleChats) switchChat(m, item.agentId, chatIdForApprovalOrSecret(item), ctx);
    else openAgent(m, item.agentId, ctx);
    m.requestFocus = { ...ref, threadId: activeThread(m)! };
    m.toast = null;
    return;
  }
  if (ref.kind === 'takeover') {
    const tk = m.takeovers[o.idx - m.approvals.length];
    const action = CARD_KEYS[k.id];
    if (!tk || !action) return;
    if (action === 'view' || action === 'done' || action === 'cancel') close();
    takeoverAction(m, tk, action, ctx);
    return;
  }
  if (m.features.approvalPolicy && (k.id === 'B' || k.id === 'D')) return decideAll(m, k.id === 'B', ctx);
  const action = lookup('approval', k.id);
  if (action) approvalAction(m, m.approvals[o.idx], action, ctx);
}
