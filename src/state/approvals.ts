/**
 * Approvals client (Maestro docs/APPROVALS.md): the level in effect per bot, remembered decisions ("always allow for
 * this bot / all bots"), bulk decisions on the digest, and the digest event. Off unless the server advertises it
 * (`approval-policy` in /api/health or /api/capabilities) or answers GET /api/approvals/policy; without it decisions use
 * the old POST /api/approvals/:id.
 */
import { ApiError } from '../api/client.js';
import type { Approval } from '../api/types.js';
import type { Model } from './model.js';
import { activeThread, thread } from './model.js';
import { agentById, errText, run, toast, type Ctx } from './update.js';

export const APPROVAL_FLAGS = ['approval-policy'];

export function advertisesApprovals(x: unknown): boolean {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, any>;
  if (Array.isArray(o.features) && o.features.some((f: string) => APPROVAL_FLAGS.includes(f))) return true;
  const c = o.capabilities && typeof o.capabilities === 'object' ? o.capabilities : o;
  return c.approvalPolicy === true || APPROVAL_FLAGS.some((f) => c[f] === true) || (Array.isArray(c.features) && c.features.some((f: string) => APPROVAL_FLAGS.includes(f)));
}
export function approvalsOverride(env: NodeJS.ProcessEnv = process.env): boolean | null {
  const v = env.TERMBOT_APPROVALS;
  return v === '1' || v === 'true' ? true : v === '0' || v === 'false' ? false : null;
}

export function detectApprovals(m: Model, ctx: Ctx, env: NodeJS.ProcessEnv = process.env) {
  const forced = approvalsOverride(env);
  const enable = (m: Model) => { m.features.approvalPolicy = true; if (m.openId) loadPolicy(m, ctx, m.openId); };
  if (forced === false) { m.features.approvalPolicy = false; return; }
  if (forced === true || advertisesApprovals(m.conn.health)) return enable(m);
  run(ctx, ctx.api.capabilities().then((c) => { if (advertisesApprovals(c)) return true; throw new Error('not advertised'); }).catch(() => ctx.api.approvalPolicy().then(() => true)),
    (m) => enable(m), (m) => { m.features.approvalPolicy = false; });
}

/** The level in effect for a bot ("Balanced (set for this bot)", "Inherited from Claude Code: …"). */
export function loadPolicy(m: Model, ctx: Ctx, agentId: string) {
  if (!m.features.approvalPolicy) return;
  const th = activeThread(m, agentId) ?? thread(agentId);
  run(ctx, ctx.api.approvalPolicy(agentId, th), (m, p) => {
    if ((activeThread(m, agentId) ?? thread(agentId)) !== th) return;
    const l = p?.effective?.label;
    if (l) m.policy[agentId] = l;
  }, () => {});
}
export const policyLine = (m: Model, agentId: string | null | undefined): string | null => (m.features.approvalPolicy && agentId ? m.policy[agentId] ?? null : null);

export function onApprovalEvent(m: Model, e: { type: string; [k: string]: any }, ctx: Ctx): boolean {
  if (e.type === 'approval_digest') {
    m.features.approvalPolicy = true;
    m.digest = { count: Number(e.count) || 0, byAgent: e.byAgent ?? {}, byTool: e.byTool ?? {} };
    // Several cards collapsed into one ping: ring once, even with notifications off.
    if (m.digest.count > 0) ctx.notify(`${m.digest.count} approval${m.digest.count > 1 ? 's' : ''} waiting`, digestText(m), true);
    return true;
  }
  return false;
}
export function digestText(m: Model): string {
  const d = m.digest; if (!d) return '';
  return Object.entries(d.byAgent).map(([id, n]) => `${agentById(m, id)?.name ?? 'a bot'} ×${n}`).join(', ');
}

/** "Ana ×8, Bo ×4" per bot from the pending list (the server digest may be older than the list). */
export function digestOf(m: Model): string {
  const by = new Map<string, number>();
  for (const a of m.approvals) by.set(a.agentId, (by.get(a.agentId) ?? 0) + 1);
  return [...by].map(([id, n]) => `${agentById(m, id)?.name ?? 'a bot'} ×${n}`).join(', ');
}

/** What an "Always allow" would be about: always-ask kinds can't be remembered as allow. */
export const alwaysAsks = (a: Approval) => !!a.kinds?.length;
export const KIND_NAMES: Record<string, string> = { message_people: 'messages people', payment: 'payment', push: 'push / deploy', delete_outside: 'deletes outside the workspace', new_domain_login: 'login on a new site', identity: 'changes its soul', secrets: 'reads secrets' };
export const kindsText = (a: Approval) => (a.kinds ?? []).map((k) => KIND_NAMES[k] ?? k).join(', ');

/** Pending approvals of the same bot and tool as `a` (the digest group "Allow all like this"). */
export const likeThis = (m: Model, a: Approval): Approval[] => m.approvals.filter((x) => x.agentId === a.agentId && x.tool === a.tool && !alwaysAsks(x));

export type Remember = 'agent' | 'global';
export function decideApproval(m: Model, a: Approval, approved: boolean, ctx: Ctx, remember?: Remember) {
  if (m.conn.state === 'offline') return;
  if (remember && !m.features.approvalPolicy) { toast(m, 'This server can\'t remember decisions. Update Maestro.', 'info'); return; }
  if (remember && approved && alwaysAsks(a)) { toast(m, `"${kindsText(a)}" always asks. Allow it once, or change it in Settings → Approvals on the web.`, 'info'); return; }
  m.approvals = m.approvals.filter((x) => x.id !== a.id);
  const call = m.features.approvalPolicy ? ctx.api.decideWith(a.id, approved, remember) : ctx.api.decide(a.id, approved);
  const what = remember ? (approved ? `Allowed${remember === 'agent' ? ` for ${agentById(m, a.agentId)?.name ?? 'this bot'}` : ' for every bot'} from now on` : 'Denied for good') : approved ? 'Approved' : 'Denied';
  run(ctx, call, (m) => toast(m, `${what}.`, approved ? 'ok' : 'info'), (m, e) => {
    if (e instanceof ApiError && e.status === 404) toast(m, 'That approval was already answered, expired or interrupted.', 'info');
    else if (e instanceof ApiError && e.status === 400) { toast(m, errText(e), 'error'); run(ctx, ctx.api.approvals(), (m, l) => { m.approvals = l; }); }
    else { toast(m, `Couldn't send the decision: ${errText(e)}`, 'error'); run(ctx, ctx.api.approvals(), (m, l) => { m.approvals = l; }); }
  });
}

/** "Allow all like this" / "Deny all like this": one bulk call for the group. */
export function decideLike(m: Model, a: Approval, approved: boolean, ctx: Ctx) {
  const group = approved ? likeThis(m, a) : m.approvals.filter((x) => x.agentId === a.agentId && x.tool === a.tool);
  if (!m.features.approvalPolicy) { for (const x of group) decideApproval(m, x, approved, ctx); return; }
  if (!group.length) { toast(m, alwaysAsks(a) ? `"${kindsText(a)}" always asks one at a time.` : 'Nothing like that is pending.', 'info'); return; }
  const ids = group.map((x) => x.id);
  m.approvals = m.approvals.filter((x) => !ids.includes(x.id));
  run(ctx, ctx.api.decideBulk(ids, approved), (m, r) => toast(m, `${approved ? 'Approved' : 'Denied'} ${r?.resolved?.length ?? ids.length} × ${a.tool}.`, approved ? 'ok' : 'info'), (m, e) => { toast(m, `Couldn't send the decisions: ${errText(e)}`, 'error'); run(ctx, ctx.api.approvals(), (m, l) => { m.approvals = l; }); });
}

/** B / D in the approvals list: every pending approval at once (always-ask kinds are never bulk-allowed). */
export function decideAll(m: Model, approved: boolean, ctx: Ctx) {
  const group = approved ? m.approvals.filter((x) => !alwaysAsks(x)) : [...m.approvals];
  if (!group.length) { toast(m, approved ? 'Everything pending always asks. Allow those one at a time.' : 'Nothing is pending.', 'info'); return; }
  if (!m.features.approvalPolicy) { for (const x of group) decideApproval(m, x, approved, ctx); return; }
  const ids = group.map((x) => x.id);
  const skipped = m.approvals.length - ids.length;
  m.approvals = m.approvals.filter((x) => !ids.includes(x.id));
  run(ctx, ctx.api.decideBulk(ids, approved), (m, r) => toast(m, `${approved ? 'Approved' : 'Denied'} ${r?.resolved?.length ?? ids.length}${skipped ? `; ${skipped} always-ask left for you` : ''}.`, approved ? 'ok' : 'info'), (m, e) => { toast(m, `Couldn't send the decisions: ${errText(e)}`, 'error'); run(ctx, ctx.api.approvals(), (m, l) => { m.approvals = l; }); });
}
