/**
 * Bot messaging v2 on the client (Maestro docs/BOT-MESSAGING.md): feature detection, the chain list and tree,
 * cancel, work threads, clarifying questions, peer status. Everything is off unless the server advertises it
 * (`features` in /api/health or /api/capabilities) or answers the chains endpoint; older servers look as before.
 */
import { ApiError } from '../api/client.js';
import type { AgentMessage, Message } from '../api/types.js';
import { ed } from './editor.js';
import type { Model } from './model.js';
import type { Key } from '../term/input.js';
import { agentById, errText, openAgent, run, toast, type Ctx } from './update.js';

export const MESSAGING_FLAGS = ['bot-messaging-v2', 'agent-messaging-v2', 'bot-messaging'];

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
  const forced = messagingOverride(env);
  const enable = (m: Model) => { m.features.messagingV2 = true; loadPeers(m, ctx); };
  if (forced === false) { m.features.messagingV2 = false; return; }
  if (forced === true || advertisesMessaging(m.conn.health)) return enable(m);
  run(ctx, ctx.api.capabilities().then((c) => { if (advertisesMessaging(c)) return true; throw new Error('not advertised'); }).catch(() => ctx.api.chains({ limit: 1 }).then(() => true)),
    (m) => enable(m), (m) => { m.features.messagingV2 = false; });
}

// ---- peers ------------------------------------------------------------------------------------------------
export function loadPeers(m: Model, ctx: Ctx) {
  for (const a of m.agents.slice(0, 40)) refreshPeer(m, ctx, a.id);
}
const inflight = new Set<string>();
export function refreshPeer(m: Model, ctx: Ctx, agentId: string) {
  if (!m.features.messagingV2 || inflight.has(agentId)) return;
  inflight.add(agentId);
  run(ctx, ctx.api.mailbox(agentId).finally(() => inflight.delete(agentId)), (m, b) => { m.peers[agentId] = { status: String(b?.status ?? 'available'), queued: Array.isArray(b?.messages) ? b.messages.filter((x) => x.status === 'queued').length : 0 }; }, () => {});
}

/** Called for every SSE event before the generic handler; never swallows. */
export function onBotMsgEvent(m: Model, e: { type: string; [k: string]: any }, ctx: Ctx): void {
  if (e.type === 'agent_message.created' || e.type === 'agent_message.updated') {
    const r = e.agentMessage as AgentMessage | undefined;
    if (!r) return;
    if (!m.features.messagingV2 && (r.intent || r.priority || r.parentId !== undefined)) { m.features.messagingV2 = true; loadPeers(m, ctx); }
    if (m.features.messagingV2) { refreshPeer(m, ctx, r.toAgentId); refreshPeer(m, ctx, r.fromAgentId); }
    const o = chainsOverlay(m);
    if (o) {
      if (o.chain && o.chain.id === r.chainId) { const i = o.chain.messages.findIndex((x) => x.id === r.id); if (i >= 0) o.chain.messages[i] = r; else o.chain.messages.push(r); }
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
  const p: Promise<any> = o.chain ? ctx.api.chain(o.chain.id).then((r) => ({ chain: r })) : ctx.api.chains({ limit: 30 }).then((r) => ({ list: r }));
  run(ctx, p, (m, r: any) => {
    const o = chainsOverlay(m); if (!o) return;
    if (r.chain && o.chain) { o.chain.messages = r.chain.messages; o.nodeIdx = Math.min(o.nodeIdx, Math.max(0, r.chain.messages.length - 1)); }
    if (r.list) { o.chains = r.list.chains ?? []; o.idx = Math.min(o.idx, Math.max(0, o.chains!.length - 1)); }
    o.error = undefined;
  }, (m, e) => { const o = chainsOverlay(m); if (o) o.error = errText(e); });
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

/**
 * A clarifying question for a bot: the bot that is asking (`fromAgentId`) needs the sender's answer, and the question
 * lands in the sender's main chat. The sender answers as a normal turn; open that chat with a lead-in so you can steer it.
 */
export function answerQuestion(m: Model, r: AgentMessage, ctx: Ctx) {
  const asker = agentById(m, r.fromAgentId)?.name ?? 'the other bot';
  openAgent(m, r.toAgentId, ctx);
  m.input = ed(`Answer for ${asker}: `);
  m.focus = 'input';
  toast(m, `Type the answer: ${agentById(m, r.toAgentId)?.name ?? 'the bot'} passes it to ${asker}.`, 'info');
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
    if (c && k.id === 'enter') run(ctx, ctx.api.chain(c.chainId), (m, r) => { const o = chainsOverlay(m); if (o) { o.chain = { id: r.chainId ?? c.chainId, messages: r.messages ?? [] }; o.nodeIdx = 0; } }, (m, e) => toast(m, `Couldn't open it: ${errText(e)}`, 'error'));
    return;
  }
  const node = nodes[sel()]?.r;
  if (!node) return;
  if (k.id === 'x' || k.id === 'c') return cancelMessage(m, node.id, ctx);
  if (k.id === 't' || k.id === 'enter') return openWorkThread(m, node, ctx);
  if (k.id === 'a' && node.intent === 'question' && isLive(node)) { close(); return answerQuestion(m, node, ctx); }
  if (k.id === 'g') { close(); openAgent(m, node.toAgentId, ctx); }
}
