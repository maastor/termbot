import { ApiError } from '../api/client.js';
import { sanitizeInline } from '../term/width.js';
import { sideCommand } from './composer.js';
import { ed } from './editor.js';
import { activeThread, type Draft, type Model, type SendOperation } from './model.js';

let nextSendId = 0;
export const attachmentsReading = new WeakMap<Draft['attachments'], number>();

export function sameDraft(a: Draft, b: Draft) {
  return a.text === b.text && a.attachments.length === b.attachments.length
    && a.attachments.every((file, i) => file.name === b.attachments[i].name && file.dataUrl === b.attachments[i].dataUrl);
}

export function failedSend(m: Model, threadId: string, draft: Draft) {
  return m.failedSends[threadId]?.find(sent => sameDraft(sent, draft));
}

export const draftLabel = (draft: Draft) => sanitizeInline([draft.text, ...draft.attachments.map(file => file.name)].filter(Boolean).join(' · '));

export function chooseFailed(m: Model, threadId: string, retry: (draft: SendOperation) => void) {
  const failed = m.failedSends[threadId];
  if (!failed?.length) return;
  if (failed.length === 1) return retry(failed[0]);
  m.overlays.push({
    kind: 'picker', title: 'Retry failed message', idx: 0,
    items: failed.map(f => ({
      value: String(f.id), label: draftLabel(f),
      hint: f.uncertain ? 'delivery uncertain' : 'not sent',
    })),
    pick(id) {
      const chosen = m.failedSends[threadId]?.find(f => String(f.id) === id);
      if (chosen) retry(chosen);
    },
  });
}

export function beginSend(m: Model, threadId: string, draft: Draft) {
  const pending = m.sending.get(threadId) ?? new Set<SendOperation>();
  if ([...pending].some((sent) => sameDraft(sent, draft))) return null;
  const previous = failedSend(m, threadId, draft);
  const operation = { ...draft, id: ++nextSendId, uncertain: !!previous?.uncertain };
  pending.add(operation);
  m.sending.set(threadId, pending);
  return {
    operation,
    current: () => m.sending.get(threadId) === pending && pending.has(operation),
    finish() {
      pending.delete(operation);
      if (!pending.size) m.sending.delete(threadId);
      if (previous) m.failedSends[threadId] = m.failedSends[threadId].filter(f => f !== previous);
    },
  };
}

export function deliveryUncertain(e: unknown) {
  return !(e instanceof ApiError) || e.offline || e.status === 408 || e.status >= 500;
}

export function switchDraft(m: Model, next: string | null, previous = activeThread(m)) {
  if (next === null) {
    const room = m.overlays.find(o => o.kind === 'rooms')?.room;
    if (room) m.drafts[`room:${room.view.room.id}`] = room.input.text;
  }
  if (previous === next) return;
  if (previous) {
    m.localDrafts?.sync(m);
    m.drafts[previous] = m.input.text;
    m.draftAttachments[previous] = m.attachments;
  }
  m.input = ed(next ? m.drafts[next] : '');
  m.attachments = next ? m.draftAttachments[next] ?? [] : [];
  m.histIdx = null;
  m.histDraft = '';
  m.composerPopup = { idx: 0, dismissed: null };
  m.requestFocus = null;
}

export function forgetDraft(m: Model, threadId: string) {
  m.localDrafts?.forget(m, threadId);
  delete m.drafts[threadId];
  delete m.draftAttachments[threadId];
  delete m.failedSends[threadId];
  m.sending.delete(threadId);
  m.clearing.delete(threadId);
  m.local.threadHistory = m.local.threadHistory?.filter((entry) => entry.threadId !== threadId);
}

export function recoverSend(m: Model, th: string, draft: SendOperation, uncertain: boolean) {
  // The same-server restart path also transfers in-flight /btw questions. They are never chat retries.
  if (!sideCommand.test(draft.text)) {
    const failed = (m.failedSends[th] ?? []).filter(f => !sameDraft(f, draft));
    failed.push({ ...draft, uncertain: uncertain || draft.uncertain });
    m.failedSends[th] = failed.sort((a, b) => a.id - b.id);
  }
  if (th.startsWith('room:')) {
    const room = m.overlays.find(o => o.kind === 'rooms')?.room;
    if (room && th === `room:${room.view.room.id}`) {
      if (!room.input.text) room.input = ed(draft.text);
    } else if (!m.drafts[th]) m.drafts[th] = draft.text;
    return;
  }
  if (th === activeThread(m)) {
    if (m.input.text || m.attachments.length || attachmentsReading.get(m.attachments)) return;
    m.input = ed(draft.text);
    m.attachments = [...draft.attachments];
  } else if (!m.drafts[th] && !m.draftAttachments[th]?.length && !attachmentsReading.get(m.draftAttachments[th])) {
    m.drafts[th] = draft.text;
    m.draftAttachments[th] = [...draft.attachments];
  }
}
