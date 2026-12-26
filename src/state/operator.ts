import { ApiError } from '../api/client.js';
import { inspectOperator, listOperator, submitSideQuestion, submitTaskAction, type ActionReceipt, type OperatorDetail, type OperatorItem, type TaskAction } from '../api/operator.js';
import { sanitize, sanitizeInline, truncate, width } from '../term/width.js';
import { dur } from '../ui/format.js';
import { adminOverlay, openAdmin } from './admin.js';
import { advertisesFeature, loadAgentChats, openChatTasksOverlay, switchChat } from './chats.js';
import { beginSend } from './drafts.js';
import { ed } from './editor.js';
import { activeThread, threadForChat, type AdminRow, type AdminState, type Model } from './model.js';
import { claim, invalidate, whileCurrent } from './ownership.js';
import { syncRequests } from './pending.js';
import { openRooms, readRoom } from './rooms.js';
import { answerSecret } from './secrets.js';
import { agentById, confirm, errText, field, form, run, submitForm, toast, type Ctx } from './update.js';

const screen = 'operator';
const unavailable = 'Update Maestro for Operator. Approvals and Tasks still work.';
const changes = [
  'approval_request', 'approval_resolved', 'takeover_request', 'takeover_resolved', 'secret_request', 'secret_request_resolved',
  'chat_task.created', 'chat_task.updated', 'chat_task.steered', 'chat_task.completed', 'chat_task.failed',
  'chat_task.cancelled', 'chat_task.interrupted', 'agent_message.created', 'agent_message.updated',
  'run_state', 'message', 'message_deleted', 'chat_route', 'chats_changed', 'agents_changed', 'resync',
];

export function operatorAvailable(m: Model) {
  return advertisesFeature(m.conn.health, 'operator-workspace');
}

function padRight(s: string, w: number): string {
  const t = truncate(s, w);
  return t + ' '.repeat(Math.max(0, w - width(t)));
}

function rowFor(item: OperatorItem, now: number): AdminRow {
  const { lane, task, status } = item;
  const age = dur(Math.max(0, Math.floor((now - item.at) / 1000)));
  const state = item.kind === 'turn' ? status : lane === 'needs' ? `!${item.kind}` : lane === 'waiting' ? 'wait' : lane === 'review' ? 'review' : status;
  const stateCol = width(state) >= 9 ? state : ' '.repeat(9 - width(state)) + state;
  const chat = item.chatId === 'main' ? 'Main' : truncate(item.context || 'Chat', task ? 7 : 10);
  const where = `${truncate(item.agentName, 9)}/${chat}${task ? ` #${task.number}` : ''}`;
  const label = `${stateCol} ${padRight(where, 20)}`;
  const summary = item.kind === 'message'
    ? item.text
    : [item.title, item.text].map((s) => s?.trim()).filter(Boolean).join(' · ');
  return {
    id: item.key,
    label: sanitizeInline(label),
    detail: sanitizeInline(`${item.archived ? '[archived] ' : ''}${summary}`),
    right: sanitizeInline(`${age} · ${item.id.slice(-5)}`),
    data: item,
    tone: lane === 'needs' || lane === 'waiting' ? 'warn' : lane === 'review' ? 'ok' : lane === 'stopped' ? 'err' : undefined,
  };
}

function selected(m: Model, a: AdminState, key: string) {
  const top = m.overlays.at(-1);
  return top?.kind === 'admin' && top.a === a && a.rows[a.idx]?.id === key;
}

function receipt(m: Model, d: OperatorDetail) {
  const url = new URL(m.conn.url);
  return sanitize(`${d.receipt}\n${url.origin}/#operator=${d.item.key}`);
}

export function askOnSide(m: Model, ctx: Ctx, agentId: string, chatId: string, content: string) {
  if (!operatorAvailable(m)) return toast(m, 'Update Maestro for /btw.');
  if (!content) return toast(m, 'Use /btw [#N] <question>.');
  const threadId = threadForChat(agentId, chatId);
  if (m.sending.has(threadId)) return toast(m, 'Wait for the pending send before asking /btw.');
  const { input, attachments } = m;
  const pending = beginSend(m, threadId, { text: input.text, attachments })!;
  run(whileCurrent(ctx, pending.current), submitSideQuestion(ctx.api, agentId, chatId, threadId, content), (m, key) => {
    pending.finish();
    if (activeThread(m) !== threadId) {
      if (m.drafts[threadId] === input.text && m.draftAttachments[threadId] === attachments) delete m.drafts[threadId];
      return;
    }
    if (m.input !== input || m.attachments !== attachments || attachments.length) return;
    m.input = ed(); m.histIdx = null; delete m.drafts[threadId];
    if (m.overlays.length || m.focus !== 'input' || m.view !== 'chat') return;
    const panel = { kind: 'detail' as const, title: 'Side question · Operator', text: `Waiting for ${key}…`, scroll: 0 };
    m.overlays.push(panel);
    const current = () => ctx.current?.() !== false && m.overlays.at(-1) === panel && activeThread(m) === threadId;
    const unavailable = () => { panel.text = `Answer unavailable. Check /operator for ${key}.`; };
    const refresh = () => {
      if (!current()) return;
      run(whileCurrent(ctx, current), inspectOperator(ctx.api, key), (m, d) => {
        if (d.item?.key !== key || d.item.kind !== 'turn' || d.item.agentId !== agentId || d.item.threadId !== threadId) return unavailable();
        panel.text = receipt(m, d) + (d.message ? `\n\n${sanitize(d.message)}` : '');
        if (d.item.status === 'running') setTimeout(refresh, 1000);
      }, unavailable);
    };
    refresh();
  }, (m, e) => {
    pending.finish();
    if (activeThread(m) !== threadId || m.input !== input) return;
    const error = e instanceof ApiError && e.status === 404 && e.code !== 'inactive_task' ? 'Update Maestro for /btw.'
      : e instanceof ApiError && e.status >= 400 && e.status < 500 ? sanitizeInline(e.message)
      : 'Delivery uncertain. Check /operator before asking again.';
    toast(m, error, 'error');
  });
}

function inspect(m: Model, d: OperatorDetail) {
  m.overlays.push({
    kind: 'detail', title: sanitizeInline(`${d.item.agentName} / ${d.item.context} · ${d.item.key}`),
    text: (d.item.archived ? 'Archived · read only\n' : '') + receipt(m, d) + (d.message ? `\n\n${sanitize(d.message)}` : ''), scroll: 0,
  });
}

function navigate(m: Model, ctx: Ctx, d: OperatorDetail) {
  const { item } = d;
  const { kind, agentId, chatId, id } = item;
  if (kind === 'turn' && !item.messageId) return inspect(m, d);
  if (!agentById(m, agentId)) return toast(m, 'Bot is no longer available.');
  if (kind === 'approval' || kind === 'secret' || kind === 'takeover') {
    const list = kind === 'approval' ? m.approvals : kind === 'secret' ? m.secrets : m.takeovers;
    const dismissals = kind === 'approval' ? m.dismissedApprovals : kind === 'secret' ? m.dismissedSecrets : m.dismissedTakeovers;
    const request = list.find((r) => r.id === id && r.agentId === agentId && r.threadId === item.threadId);
    if (!request || (item.expiresAt && item.expiresAt <= m.now)) return toast(m, 'Request not pending here. Refresh before acting.');
    if (chatId && chatId !== 'main' && !m.features.multipleChats) return toast(m, unavailable);
    m.overlays.pop();
    dismissals.delete(id);
    if (!chatId) {
      if (kind === 'secret') {
        const secret = m.secrets.find((s) => s.id === id);
        if (secret) answerSecret(m, secret, ctx);
      } else {
        m.overlays.push({ kind: 'approvals', idx: -1, selected: { kind, id } });
        syncRequests(m);
      }
      return;
    }
    switchChat(m, agentId, chatId, ctx);
    m.requestFocus = { kind, id, threadId: activeThread(m)! };
    m.toast = null;
    return;
  }
  if (item.roomId && m.features.rooms) {
    m.overlays.pop();
    openRooms(m, ctx);
    readRoom(m, item.roomId, ctx);
    return inspect(m, d);
  }
  if (!chatId || item.archived || (chatId !== 'main' && !m.features.multipleChats)) return inspect(m, d);
  if ((!item.task || kind === 'turn') && threadForChat(agentId, chatId) !== item.threadId) return toast(m, 'Chat changed. Refresh before opening.');
  m.overlays.pop();
  switchChat(m, agentId, chatId, ctx);
  if (kind === 'task' && item.task) return openChatTasksOverlay(m, ctx, item.task.id);
  // A result can predate the loaded pages. Keep the exact message visible over its owning chat.
  if (kind === 'message' || kind === 'peer' || kind === 'turn') inspect(m, d);
  else if (kind === 'question') toast(m, 'Answer the task question in this chat.');
}

export function openOperatorSearch(m: Model, ctx: Ctx, query = '') {
  if (!operatorAvailable(m)) return toast(m, unavailable);
  form(m, 'Search all chat transcripts', [
    field('q', 'Text', query, { hint: 'Includes archived chats · leave blank for the queue' }),
  ], ({ q }) => {
    const top = m.overlays.at(-1);
    if (top?.kind !== 'form') return;
    if (q.trim().length > 200) { top.error = 'Use up to 200 characters.'; return; }
    m.overlays.pop();
    openOperator(m, ctx, q.trim());
  }, 'search');
}

/** Queue and transcript search share stable, source-owned record keys. */
export function openOperator(m: Model, ctx: Ctx, query = '') {
  if (!operatorAvailable(m)) return toast(m, unavailable);
  const q = query.trim();
  let before: string | undefined;
  let next: string | undefined;
  let bot = '';
  let follow: { from: string; to: string } | undefined;
  m.requestFocus = null;
  const load = (m: Model, ctx: Ctx, a: AdminState) => {
    const current = claim(a, 'list');
    a.loading = true;
    run(ctx, listOperator(ctx.api, q, before), (m, page) => {
      if (!current() || adminOverlay(m, screen) !== a) return;
      const source = a.rows[a.idx]?.id;
      const keep = follow && source === follow.from ? follow.to : source;
      follow = undefined;
      const items = page.items.filter((i) => (!bot || i.agentId === bot) && (!i.expiresAt || i.expiresAt > m.now));
      next = page.before;
      a.rows = items.map((item) => rowFor(item, m.now));
      a.idx = keep ? a.rows.findIndex((row) => row.id === keep) : a.idx < 0 ? -1 : 0;
      a.loading = false;
      a.error = a.idx < 0 && a.rows.length ? 'Selection gone. Use ↑↓ to choose a record.' : undefined;
      const count = (lane: OperatorItem['lane']) => items.filter((i) => i.lane === lane).length;
      a.head = q
        ? [`${items.length} matches · ${next ? 'n older · ' : ''}${before ? 'g newest · ' : ''}b queue`, `Search: ${sanitizeInline(q)}`]
        : [`Needs you: ${count('needs')} · ${count('active')} active · ${count('waiting')} waiting · ${count('stopped')} stopped · ${count('review')} review`,
          `${bot ? 'b all bots' : 'b selected bot'} · s new side chat for task`,
          'Task: t steer · n queue next · a side question · f retry'];
    }, (m, e) => {
      if (!current() || adminOverlay(m, screen) !== a) return;
      a.loading = false;
      a.rows = [];
      a.error = e instanceof ApiError && e.status === 404 && !before ? unavailable : errText(e);
    });
  };
  const reset = (m: Model, ctx: Ctx, a: AdminState, cursor?: string) => {
    follow = undefined;
    before = cursor; next = undefined;
    a.idx = 0; a.rows = []; a.head = []; a.error = undefined;
    invalidate(a, 'record');
    load(m, ctx, a);
  };
  const action = (keys: string[], label: string, handle: (m: Model, ctx: Ctx, d: OperatorDetail) => void) => ({
    keys, label, needsRow: true,
    run(m: Model, ctx: Ctx, row: AdminRow | undefined, a: AdminState) {
      if (!row) return;
      const current = claim(a, 'record');
      run(ctx, inspectOperator(ctx.api, row.id), (m, d) => {
        if (!current() || !selected(m, a, row.id) || d.item.key !== row.id) return;
        handle(m, ctx, d);
      }, (m, e) => {
        if (!current() || !selected(m, a, row.id)) return;
        if (e instanceof ApiError && e.status === 404) {
          a.idx = -1;
          toast(m, 'That record was resolved, expired or removed.');
          load(m, ctx, a);
        } else a.error = errText(e);
      });
    },
  });
  const taskAction = (key: string, kind: TaskAction['kind']) => action([key], '', (m, ctx, { item, actions }) => {
    const a = adminOverlay(m, screen);
    if (!a || item.kind !== 'task' || !item.chatId || item.id !== item.task?.id || item.archived) {
      return toast(m, 'Choose a task in an open chat.');
    }
    if (!actions) return toast(m, 'Update Maestro for task actions.');
    const owns = () => {
      const row: OperatorItem | undefined = a.rows[a.idx]?.data;
      return adminOverlay(m, screen) === a && ctx.current?.() !== false && row?.key === item.key
        && row.agentId === item.agentId && row.chatId === item.chatId && m.conn.state === 'online';
    };
    const accepted = (m: Model, result: ActionReceipt) => {
      if (!owns() || !selected(m, a, item.key)) return;
      follow = { from: item.key, to: result.key };
      load(m, ctx, a);
      toast(m, sanitizeInline(`${result.duplicate ? 'Already submitted' : 'Accepted'} · ${result.status} · ${result.key}`));
    };
    const failure = (e: unknown) => e instanceof ApiError && e.status >= 400 && e.status < 500
      ? sanitizeInline(errText(e)) : 'Delivery unknown. Check Operator before sending again.';
    const title = sanitizeInline(`${item.agentName} / ${item.context} #${item.task.number}`);
    if (kind === 'retry') {
      if (actions.retryKey) {
        const current = claim(a, 'record');
        return run(ctx, inspectOperator(ctx.api, actions.retryKey), (m, result) => {
          if (current() && owns() && selected(m, a, item.key) && result.item.key === actions.retryKey
            && result.item.agentId === item.agentId && result.item.chatId === item.chatId) inspect(m, result);
        });
      }
      if (actions.retryBlocked || !actions.target || !['error', 'interrupted'].includes(item.status)) {
        return toast(m, sanitizeInline(actions.retryBlocked || 'Only failed or interrupted tasks can be retried.'));
      }
      confirm(m, 'Retry just this task?', sanitize(`${title} · ${item.id}\n${item.title}\n${actions.target}\nFresh attempt with the original request. Normal approvals apply. Other tasks stay unchanged.`), () => {
        if (!owns() || !selected(m, a, item.key)) return toast(m, 'Task changed. Refresh and confirm again.');
        run(ctx, submitTaskAction(ctx.api, item, { kind, confirmTaskId: item.id }), accepted, (m, e) => {
          if (owns() && selected(m, a, item.key)) toast(m, failure(e), 'error');
        });
      }, true);
      return;
    }
    const blocked = kind === 'side' ? actions.sideBlocked : !actions.active ? 'Choose an active task.' : kind === 'next' ? actions.nextBlocked : undefined;
    if (blocked) return toast(m, sanitizeInline(blocked));
    const [label, hint] = kind === 'next' ? ['Queue next', 'Parent chat after success only']
      : kind === 'side' ? ['Side question', 'Operator only · no history, memory or tools']
      : ['Steer task', 'Update this task at its next step'];
    form(m, `${label} · ${title}`, [field('text', kind === 'side' ? 'Question' : 'Instruction', '', { hint })], ({ text }) => {
      const dialog = m.overlays.at(-1);
      if (dialog?.kind !== 'form') return;
      if (!owns()) { dialog.error = 'Task or connection changed. Refresh before acting.'; return; }
      if (!text.trim() || text.trim().length > 10000) { dialog.error = 'Enter 1 to 10,000 characters.'; return; }
      submitForm(m, ctx, () => submitTaskAction(ctx.api, item, { kind, content: text.trim() }), accepted,
        (_m, e) => { dialog.error = failure(e); });
    }, label);
  });
  const old = adminOverlay(m, screen);
  if (old) invalidate(old);
  openAdmin(m, ctx, {
    screen, title: q ? 'Operator · Transcript search' : 'Operator workspace',
    empty: q ? 'No matches. / search again · b queue' : 'No requests or recent work.',
    idx: 0, rows: [], head: [], error: undefined, reload: load,
    on: q ? ['message_deleted', 'chats_changed', 'agents_changed', 'resync'] : changes,
    keys: [
      action(['enter'], 'enter open', navigate),
      action(['i'], 'i inspect', (m, _ctx, d) => inspect(m, d)),
      { keys: ['/'], label: '/ search', run: (m, ctx) => openOperatorSearch(m, ctx, q) },
      action(['y'], 'y handoff', (m, ctx, d) => { ctx.copy(receipt(m, d)); toast(m, 'Copied handoff and link.', 'ok'); }),
      ...(q ? [] : [taskAction('t', 'steer'), taskAction('n', 'next'), taskAction('a', 'side'), taskAction('f', 'retry')]),
      { keys: ['b'], label: '', run(m, ctx, row, a) {
        if (q) return openOperator(m, ctx);
        bot = bot ? '' : row?.data?.agentId ?? '';
        reset(m, ctx, a);
      } },
      { keys: ['n'], label: '', run(m, ctx, _row, a) { if (next) reset(m, ctx, a, next); } },
      { keys: ['g'], label: '', run(m, ctx, _row, a) { if (before) reset(m, ctx, a); } },
      { keys: ['s'], label: '', needsRow: true, run(m, ctx, row, a) {
        const item: OperatorItem = row?.data;
        if (item.kind !== 'task' || !item.chatId || !m.features.multipleChats) return;
        confirm(m, `New side chat with ${sanitizeInline(item.agentName)}?`, 'Start a separate conversation. Nothing will be sent to the task.', () => {
          if (!selected(m, a, item.key) || ctx.current?.() === false) return;
          const origin = activeThread(m);
          m.overlays.pop();
          run(ctx, ctx.api.createChat(item.agentId), (m, chat) => {
            loadAgentChats(m, item.agentId, ctx);
            if (m.overlays.length || activeThread(m) !== origin) return;
            switchChat(m, item.agentId, chat.id, ctx);
          }, (m) => toast(m, 'Chat creation not confirmed. Check Chats before trying again.', 'error'));
        });
      } },
    ],
  });
}
