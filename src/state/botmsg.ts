/**
 * Bot messaging v2 on the client (Maestro docs/BOT-MESSAGING.md): feature detection, the chain list and tree,
 * cancel, work threads, clarifying questions, peer status. Everything is off unless the server advertises it
 * (`features` in /api/health or /api/capabilities) or answers the chains endpoint; older servers look as before.
 */
import { ApiError } from '../api/client.js';
import type { AgentMessage, Message } from '../api/types.js';
import { ed } from './editor.js';
import { claim, invalidate, whileCurrent } from './ownership.js';
import { switchChat } from './chats.js';
import { attachmentsReading } from './drafts.js';
import { activeThread, MAIN_CHAT_ID, pendingComposer, thread, type Model } from './model.js';
import type { Key } from '../term/input.js';
import { agentById, errText, openAgent, run, toast, type Ctx } from './update.js';

export const MESSAGING_FLAGS = ['bot-messaging-v2'];

export function advertisesMessaging(x: unknown): boolean {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, any>;
  if (Array.isArray(o.features) && o.features.some((f: string) => MESSAGING_FLAGS.includes(f))) return true;
  const c = o.capabilities && typeof o.capabilities === 'object' ? o.capabilities : o;
  return c.botMessaging === true || c.agentMessagingV2 === true || MESSAGING_FLAGS.some((f) => c[f] === true) || (Array.isArray(c.features) && c.features.some((f: string) => MESSAGING_FLAGS.includes(f)));
}

/** TERMBOT_MESSAGING=1 forces it on, =0 off. */
export function messagingOverride(env: NodeJS.ProcessEnv = process.env): boolean | null {
  const v = env.TERMBOT_MESSAGING;
  return v === '1' || v === 'true' ? true : v === '0' || v === 'false' ? false : null;
}

/** After connecting: flag in /api/health, else in /api/capabilities, else ask the chains endpoint (404 = no). */
export function detectMessaging(m: Model, ctx: Ctx, env: NodeJS.ProcessEnv = process.env) {
  ctx = whileCurrent(ctx, claim(m, 'messaging'));
  const forced = messagingOverride(env);
  const enable = (m: Model) => { m.features.messagingV2 = true; loadPeers(m, ctx); };
  if (forced === false) { m.features.messagingV2 = false; return; }
  if (forced === true || advertisesMessaging(m.conn.health)) return enable(m);
  const probe = () => run(ctx, ctx.api.chains({ limit: 1 }), (m, r) => {
    if (Array.isArray(r?.chains)) enable(m);
    else m.features.messagingV2 = false;
  }, (m) => { m.features.messagingV2 = false; });
  run(ctx, ctx.api.capabilities(), (m, c) => advertisesMessaging(c) ? enable(m) : probe(), probe);
}

// ---- peers ------------------------------------------------------------------------------------------------
export function loadPeers(m: Model, ctx: Ctx) {
  for (const a of m.agents.slice(0, 40)) refreshPeer(m, ctx, a.id);
}
export function refreshPeer(m: Model, ctx: Ctx, agentId: string) {
  if (!m.features.messagingV2) return;
  run(whileCurrent(ctx, claim(m.peers, agentId)), ctx.api.mailbox(agentId), (m, b) => { m.peers[agentId] = { status: String(b?.status ?? 'available'), queued: Array.isArray(b?.messages) ? b.messages.filter((x) => x.status === 'queued').length : 0 }; }, () => {});
}

/** Called for every SSE event before the generic handler; never swallows. */
export function onBotMsgEvent(m: Model, e: { type: string; [k: string]: any }, ctx: Ctx): void {
  if (e.type === 'agent_message.created' || e.type === 'agent_message.updated') {
    const r = e.agentMessage as AgentMessage | undefined;
    if (!r) return;
    if (!m.features.messagingV2 && messagingOverride() !== false && (r.intent || r.priority || r.parentId !== undefined)) {
      invalidate(m, 'messaging');
      m.features.messagingV2 = true;
      loadPeers(m, ctx);
    }
    if (m.features.messagingV2) { refreshPeer(m, ctx, r.toAgentId); refreshPeer(m, ctx, r.fromAgentId); }
    const o = chainsOverlay(m);
    if (o) {
      if (o.chain && o.chain.id === r.chainId) {
        invalidate(o, 'chain');
        const i = o.chain.messages.findIndex(x => x.id === r.id);
        if (i >= 0) o.chain.messages[i] = r;
        else o.chain.messages.push(r);
      }
      else if (!o.chain) refreshChains(m, ctx);
    }
  } else if (e.type === 'agents_changed' && m.features.messagingV2) loadPeers(m, ctx);
}

// ---- display helpers ------------------------------------------------------------------------------------
export const LIVE = new Set(['queued', 'running']);
export const isLive = (r: { status: string }) => LIVE.has(r.status);

export { statusGlyph, badges, peerLabel } from '../ui/badges.js';

export interface Node { r: AgentMessage; depth: number }
/** The chain as an indented tree (parentId edges; records whose parent is missing become roots). */
export function buildTree(messages: AgentMessage[]): Node[] {
  const ids = new Set(messages.map((x) => x.id));
  const kids = new Map<string | null, AgentMessage[]>();
  for (const r of messages) {
    const p = r.parentId && ids.has(r.parentId) ? r.parentId : null;
    (kids.get(p) ?? kids.set(p, []).get(p)!).push(r);
  }
  const out: Node[] = [];
  const walk = (p: string | null, depth: number, seen: Set<string>) => {
    for (const r of (kids.get(p) ?? []).sort((a, b) => a.createdAt - b.createdAt)) {
      if (seen.has(r.id)) continue;
      seen.add(r.id); out.push({ r, depth }); walk(r.id, depth + 1, seen);
    }
  };
  walk(null, 0, new Set());
  return out;
}

// ---- overlay --------------------------------------------------------------------------------------------
type ChainsOverlay = Extract<Model['overlays'][number], { kind: 'chains' }>;
export const chainsOverlay = (m: Model): ChainsOverlay | null => (m.overlays.find((o) => o.kind === 'chains') as ChainsOverlay | undefined) ?? null;

export function openChains(m: Model, ctx: Ctx) {
  if (!m.features.messagingV2) { toast(m, 'This server has no bot chains. Update Maestro.', 'info'); return; }
  if (!chainsOverlay(m)) m.overlays.push({ kind: 'chains', idx: 0, chains: null, chain: null, nodeIdx: 0 });
  refreshChains(m, ctx);
}
export function refreshChains(m: Model, ctx: Ctx) {
  const o = chainsOverlay(m);
  if (!o) return;
  if (o.chain) return loadChain(m, ctx, o, o.chain.id);
  const current = claim(o, 'list');
  run(whileCurrent(ctx, () => current() && chainsOverlay(m) === o && !o.chain), ctx.api.chains({ limit: 30 }), (_m, r) => {
    o.chains = Array.isArray(r?.chains) ? r.chains : [];
    o.idx = Math.min(o.idx, Math.max(0, o.chains.length - 1));
    o.error = undefined;
  }, (_m, e) => { o.error = errText(e); });
}

function loadChain(m: Model, ctx: Ctx, o: ChainsOverlay, id: string) {
  const previous = o.chain;
  const current = claim(o, 'chain');
  const owned = whileCurrent(ctx, () => current() && chainsOverlay(m) === o && o.chain === previous);
  run(owned, ctx.api.chain(id), (_m, r) => {
    if (r?.chainId !== id || !Array.isArray(r.messages) || r.messages.some(row => row?.chainId !== id)) {
      o.error = 'Maestro did not return the selected chain.';
      return;
    }
    o.chain = { id, messages: r.messages.slice() };
    o.nodeIdx = previous ? Math.min(o.nodeIdx, Math.max(0, r.messages.length - 1)) : 0;
    o.error = undefined;
  }, (_m, e) => { o.error = errText(e); });
}

export function cancelMessage(m: Model, id: string, ctx: Ctx) {
  const rec = m.agentMessages.find((x) => x.id === id) ?? chainsOverlay(m)?.chain?.messages.find((x) => x.id === id);
  if (rec && !isLive(rec)) { toast(m, `Already ${rec.status}.`, 'info'); return; }
  run(ctx, ctx.api.cancelAgentMessage(id), (m, r) => {
    toast(m, 'Cancelled (and everything it caused).', 'ok');
    if (r && typeof r === 'object' && (r as AgentMessage).id) { const i = m.agentMessages.findIndex((x) => x.id === r.id); if (i >= 0) m.agentMessages[i] = r; }
    refreshChains(m, ctx);
  }, (m, e) => toast(m, e instanceof ApiError && e.status === 404 ? 'That message is gone.' : `Couldn't cancel: ${errText(e)}`, 'error'));
}

/** The text of a thread's message for the work-thread viewer (raw text for bot messages, never the framed content). */
function threadText(m: Message): string {
  const meta = m.meta ?? {};
  if (m.role === 'user' && meta.kind === 'agent_message') return `${meta.fromAgentName ?? 'A bot'} asks: ${meta.text ?? m.content}`;
  if (m.role === 'tool') return `[${m.name ?? 'tool'}] ${String(m.content ?? '').slice(0, 600)}`;
  return String(m.content ?? '');
}
export function openWorkThread(m: Model, r: AgentMessage, ctx: Ctx) {
  const id = r.workThreadId;
  if (!id) { toast(m, 'This message has no work thread.', 'info'); return; }
  const name = (x: string) => agentById(m, x)?.name ?? 'a bot';
  const title = `${name(r.toAgentId)}'s work on ${name(r.fromAgentId)}'s message`;
  m.overlays.push({ kind: 'detail', title, text: 'Loading…', scroll: 0 });
  run(ctx, ctx.api.threadMessages(id), (m, res) => {
    const list = Array.isArray(res) ? res : res?.messages ?? [];
    const text = list.filter((x) => x.role !== 'system').map((x) => `${x.role === 'assistant' ? name(r.toAgentId) : x.role === 'user' ? 'incoming' : x.role}: ${threadText(x)}`).join('\n\n') || '(nothing yet)';
    const o = m.overlays.find((x) => x.kind === 'detail' && x.title === title) as Extract<Model['overlays'][number], { kind: 'detail' }> | undefined;
    if (o) o.text = text;
  }, (m, e) => { const o = m.overlays.find((x) => x.kind === 'detail' && x.title === title) as any; if (o) o.text = `Couldn't read it: ${errText(e)}`; });
}

/** Group sends and answer_agent are model tools, not HTTP actions. Prepare a normal, editable chat turn. */
export function peerDraft(m: Model, prefix: string, hint: string) {
  const id = activeThread(m);
  if (!id || pendingComposer(m)) return toast(m, 'Open the destination chat first.');
  if (m.input.text || m.attachments.length || attachmentsReading.get(m.attachments) || m.localDrafts?.requiredImages.get(id)) {
    return toast(m, 'Finish your existing draft first. Nothing was sent.');
  }
  m.input = ed(prefix);
  m.requestFocus = null;
  m.view = 'chat';
  m.focus = 'input';
  toast(m, hint, 'info');
}

function answerQuestion(m: Model, r: AgentMessage, ctx: Ctx) {
  const latest = m.agentMessages.find(x => x.id === r.id);
  if (!m.features.messagingV2 || !isLive(r) || (latest && !isLive(latest)) || r.intent !== 'question' || !r.replyTo || !/^[\w-]+$/.test(r.id)) {
    return toast(m, 'This is not a live clarifying question.');
  }
  const bot = agentById(m, r.toAgentId);
  const asker = agentById(m, r.fromAgentId);
  if (!bot || !asker || pendingComposer(m)) return toast(m, 'Cannot verify the bots. Refresh and try again.');
  // ask_sender stores the original sender's thread here. fromThreadId is the asking bot's work thread.
  const chat = r.workThreadId === thread(bot.id) ? MAIN_CHAT_ID : m.features.multipleChats && m.chats[bot.id]?.find(c =>
    !c.archived && c.agentId === bot.id && c.id !== MAIN_CHAT_ID && c.threadId === `chat:${c.id}` && c.threadId === r.workThreadId)?.id;
  if (!chat) return toast(m, 'No verified chat for this question. Check Chats or the work thread.');
  if (m.openId !== bot.id || activeThread(m) !== r.workThreadId) switchChat(m, bot.id, chat, ctx);
  peerDraft(m, `answer ${r.id}: `, `Draft to ${bot.name} for ${asker.name}. Add your answer before sending.`);
}

export function answerInChat(m: Model, ctx: Ctx, messageId?: string) {
  const botId = m.openId;
  const questions = m.agentMessages.filter(r => r.toAgentId === botId && r.intent === 'question' && r.replyTo && isLive(r)
    && (!messageId || r.targetMessageId === messageId || r.replyMessageId === messageId || r.senderMessageId === messageId));
  if (!m.features.messagingV2 || !questions.length) return toast(m, 'No bot is waiting on an answer here.', 'info');
  if (questions.length === 1) return answerQuestion(m, questions[0], ctx);
  m.overlays.push({
    kind: 'picker', title: 'Which question?', idx: 0,
    items: questions.map(r => ({ label: `${agentById(m, r.fromAgentId)?.name ?? r.fromAgentId}: ${r.message}`, hint: r.id, value: r.id })),
    pick: id => {
      const r = m.agentMessages.find(q => q.id === id && q.toAgentId === botId);
      if (!r || m.openId !== botId) return toast(m, 'Question unavailable. Try again.');
      answerQuestion(m, r, ctx);
    },
  });
}

export function chainsKey(m: Model, o: ChainsOverlay, k: Key, ctx: Ctx, close: () => void) {
  const nodes = o.chain ? buildTree(o.chain.messages) : [];
  const n = o.chain ? nodes.length : o.chains?.length ?? 0;
  const sel = (): number => (o.chain ? o.nodeIdx : o.idx);
  const move = (d: number) => { if (o.chain) o.nodeIdx = Math.max(0, Math.min(n - 1, o.nodeIdx + d)); else o.idx = Math.max(0, Math.min(n - 1, o.idx + d)); };
  if (k.id === 'up' || k.id === 'k') return move(-1);
  if (k.id === 'down' || k.id === 'j') return move(1);
  if (k.id === 'r') return refreshChains(m, ctx);
  if (k.id === 'escape' || k.id === 'q') { if (o.chain) { o.chain = null; refreshChains(m, ctx); } else close(); return; }
  if (!o.chain) {
    const c = o.chains?.[sel()];
    if (c && k.id === 'enter') loadChain(m, ctx, o, c.chainId);
    return;
  }
  const node = nodes[sel()]?.r;
  if (!node) return;
  if (k.id === 'x' || k.id === 'c') return cancelMessage(m, node.id, ctx);
  if (k.id === 't' || k.id === 'enter') return openWorkThread(m, node, ctx);
  if (k.id === 'a') {
    if (node.intent !== 'question' || !node.replyTo || !isLive(node)) return toast(m, 'Select a live clarifying question.');
    close();
    return answerQuestion(m, node, ctx);
  }
  if (k.id === 'g') { close(); openAgent(m, node.toAgentId, ctx); }
}
