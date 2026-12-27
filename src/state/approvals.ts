/**
 * Approvals client (Maestro docs/APPROVALS.md): the level in effect per bot, remembered decisions ("always allow for
 * this bot / all bots"), bulk decisions on the digest, and the digest event. Off unless the server advertises it
 * (`approval-policy` in /api/health or /api/capabilities) or answers GET /api/approvals/policy; without it decisions use
 * the old POST /api/approvals/:id.
 */
import { ApiError } from '../api/client.js';
import type { Approval, ApprovalAuditEntry, ApprovalProvenance } from '../api/types.js';
import { sanitizeInline, truncate } from '../term/width.js';
import { ago } from '../ui/format.js';
import { layout } from '../ui/layout.js';
import { loadRows, openAdmin } from './admin.js';
import { activeThread, thread, type AdminRow, type Model } from './model.js';
import { claim, LiveList } from './ownership.js';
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
  const probe = () => run(ctx, ctx.api.approvalPolicy(), enable, (m) => { m.features.approvalPolicy = false; });
  run(ctx, ctx.api.capabilities(), (m, c) => advertisesApprovals(c) ? enable(m) : probe(), probe);
}

/** The level in effect for a bot ("Balanced (set for this bot)", "Inherited from Claude Code: …"). */
export function loadPolicy(m: Model, ctx: Ctx, agentId: string) {
  if (!m.features.approvalPolicy) return;
  const th = activeThread(m, agentId) ?? thread(agentId);
  const current = claim(m.policy, agentId);
  delete m.policy[agentId];
  run(ctx, ctx.api.approvalPolicy(agentId, th), (m, p) => {
    if (!current() || activeThread(m, agentId) !== th) return;
    const l = p?.effective?.label;
    if (l) m.policy[agentId] = l;
  }, () => {});
}
export const policyLine = (m: Model, agentId: string | null | undefined): string | null => (m.features.approvalPolicy && agentId ? m.policy[agentId] ?? null : null);

const pending = new LiveList<Approval>();

export function replaceApprovals(m: Model, list: Approval[]) {
  pending.invalidate(m);
  m.approvals = list;
  const ids = new Set(list.map((a) => a.id));
  for (const id of m.dismissedApprovals) if (!ids.has(id)) m.dismissedApprovals.delete(id);
}

export function loadApprovals(m: Model, ctx: Ctx) {
  const read = pending.begin(m);
  run(ctx, ctx.api.approvals(), (m, list) => {
    const rows = read.merge(Array.isArray(list) ? list : []);
    if (rows) replaceApprovals(m, rows);
  }, (m, e) => { if (read.finish()) toast(m, `Couldn't load approvals: ${errText(e)}`, 'error'); });
}

function removeRequests(m: Model, ids: Set<string>) {
  for (const id of ids) {
    pending.remove(m, id);
    m.dismissedApprovals.delete(id);
  }
  m.approvals = m.approvals.filter((a) => !ids.has(a.id));
  if (m.requestFocus?.kind === 'approval' && ids.has(m.requestFocus.id)) m.requestFocus = null;
}

export function onApprovalEvent(m: Model, e: { type: string; [k: string]: any }, ctx: Ctx): boolean {
  if (e.type === 'approval_request') {
    const request: Approval = e.approval;
    pending.upsert(m, request);
    if (m.approvals.some((x) => x.id === request.id)) return true;
    m.approvals.push(request);
    const target = request.parentThreadId ?? request.threadId;
    if (!m.termFocused || m.openId !== request.agentId || activeThread(m) !== target) {
      ctx.notify(`${agentById(m, request.agentId)?.name ?? 'A bot'} needs approval`, `${request.tool}: ${request.reason ?? ''}`);
    }
    return true;
  }
  if (e.type === 'approval_resolved') {
    removeRequests(m, new Set([e.id]));
    return true;
  }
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

/** Origin key for trust and bulk-allow grouping; older servers without provenance default to `'user'`. */
export const originKeyOf = (a: Approval): string => a.provenance?.originKey || 'user';
export const isUntrusted = (a: Approval): boolean => Boolean(a.provenance?.untrusted);

function formatProvenance(p: ApprovalProvenance, untrustedOverride?: boolean): string {
  let who: string;
  switch (p.originKind) {
    case 'user':
      who = p.threadKind && p.threadKind !== 'chat' ? `user (${p.threadKind})` : 'user';
      break;
    case 'routine':
      who = 'routine';
      break;
    case 'agent_message':
      who = p.fromAgentName ? `bot ${p.fromAgentName}` : p.fromAgentId ? `bot ${p.fromAgentId}` : 'agent message';
      break;
    case 'agent_reply':
      who = p.fromAgentName ? `reply from ${p.fromAgentName}` : p.fromAgentId ? `reply from ${p.fromAgentId}` : 'agent reply';
      break;
    case 'external_event':
      who = p.fromAgentName ? `external: ${p.fromAgentName}` : 'external event';
      break;
    case 'internal_event':
      who = p.fromAgentName ? `internal: ${p.fromAgentName}` : 'internal event';
      break;
    default:
      who = p.originKind.replace(/_/g, ' ');
      break;
  }
  const hop = p.hop !== undefined && p.hop > 0 ? ` hop ${p.hop}` : '';
  const untrusted = Boolean(untrustedOverride || p.untrusted);
  return untrusted ? `[untrusted] ${who}${hop}` : `origin: ${who}${hop}`;
}

/** Short human-readable provenance line for UI display. Empty when provenance is absent (older servers). */
export function provenanceText(a: Approval): string {
  return a.provenance ? formatProvenance(a.provenance) : '';
}

export const APPROVAL_AUDIT_LIMIT = 50;

export function auditEntryUntrusted(e: ApprovalAuditEntry): boolean {
  return Boolean(e.untrusted || e.provenance?.untrusted);
}

export function auditProvenanceText(e: ApprovalAuditEntry, m?: Model): string {
  const untrusted = auditEntryUntrusted(e);
  if (e.provenance) return formatProvenance(e.provenance, untrusted);
  if (e.originKind) {
    const fromName = e.fromAgentId && m ? agentById(m, e.fromAgentId)?.name : undefined;
    return formatProvenance({
      originKind: e.originKind,
      originKey: e.originKey ?? '',
      untrusted,
      fromAgentId: e.fromAgentId,
      fromAgentName: fromName,
    }, untrusted);
  }
  if (e.originKey) {
    const key = sanitizeInline(e.originKey);
    return untrusted ? `[untrusted] ${key}` : `origin: ${key}`;
  }
  return untrusted ? '[untrusted]' : '';
}

function auditTone(e: ApprovalAuditEntry): AdminRow['tone'] {
  if (e.event === 'denied' || e.event === 'remember_rejected' || e.event === 'bulk_rejected') return 'err';
  if (auditEntryUntrusted(e) || e.event === 'expired' || e.event === 'interrupted') return 'warn';
  if (e.event === 'approved') return 'ok';
  return 'dim';
}

export function auditRow(m: Model, e: ApprovalAuditEntry): AdminRow {
  const tool = truncate(sanitizeInline(e.tool || 'unknown'), 24);
  const target = e.target ? truncate(sanitizeInline(e.target), 28) : '';
  const event = sanitizeInline(e.event || 'event');
  const label = `${event} · ${tool}${target ? ` ${target}` : ''}`;

  const botName = truncate(sanitizeInline(agentById(m, e.agentId)?.name ?? e.agentId ?? 'bot'), 20);
  const prov = truncate(sanitizeInline(auditProvenanceText(e, m)), 36);
  const statusPart = e.status && e.status !== e.event ? sanitizeInline(e.status) : '';
  const sourcePart = e.decisionSource ? sanitizeInline(e.decisionSource) : '';
  const decision = [statusPart, sourcePart].filter(Boolean).join('/');
  const reason = e.reason ? truncate(sanitizeInline(e.reason), 48) : '';
  const detail = [botName, prov, decision, reason].filter(Boolean).join(' · ');

  return {
    id: e.id || `${e.approvalId}:${e.event}:${e.createdAt}`,
    label,
    detail,
    right: Number.isFinite(e.createdAt) ? ago(e.createdAt, m.now) : '',
    tone: auditTone(e),
    data: e,
  };
}

/** Explicit allowlist of ApprovalAuditEntry metadata fields (never renders raw args or secrets). */
export function auditDetailText(m: Model, e: ApprovalAuditEntry): string {
  const botName = sanitizeInline(agentById(m, e.agentId)?.name ?? e.agentId ?? 'unknown');
  const when = Number.isFinite(e.createdAt)
    ? `${new Date(e.createdAt).toISOString()} (${ago(e.createdAt, m.now)})`
    : 'unknown';
  const origin = auditProvenanceText(e, m) || 'unknown';
  const originKey = e.originKey ?? e.provenance?.originKey;
  const lines: string[] = [
    `Time:            ${when}`,
    `Event:           ${sanitizeInline(e.event || 'unknown')}`,
    `Agent:           ${botName}${e.agentId && botName !== e.agentId ? ` (${sanitizeInline(e.agentId)})` : ''}`,
    `Tool:            ${truncate(sanitizeInline(e.tool || 'unknown'), 120)}`,
  ];
  if (e.target) lines.push(`Target:          ${truncate(sanitizeInline(e.target), 200)}`);
  if (e.risk) lines.push(`Risk:            ${sanitizeInline(e.risk)}`);
  lines.push(`Origin:          ${truncate(sanitizeInline(origin), 120)}`);
  if (originKey) lines.push(`Origin key:      ${truncate(sanitizeInline(originKey), 120)}`);
  lines.push(`Untrusted:       ${auditEntryUntrusted(e) ? 'yes' : 'no'}`);
  if (e.status) lines.push(`Status:          ${sanitizeInline(e.status)}`);
  if (e.decisionSource) lines.push(`Decision source: ${sanitizeInline(e.decisionSource)}`);
  if (e.reason) lines.push(`Reason:          ${truncate(sanitizeInline(e.reason), 240)}`);
  if (e.ruleId) lines.push(`Rule ID:         ${truncate(sanitizeInline(e.ruleId), 80)}`);
  if (e.bulkId) lines.push(`Bulk ID:         ${truncate(sanitizeInline(e.bulkId), 80)}`);
  if (e.approvalId) lines.push(`Approval ID:     ${truncate(sanitizeInline(e.approvalId), 80)}`);
  return lines.join('\n');
}

export function openApprovalAudit(m: Model, ctx: Ctx, limit = APPROVAL_AUDIT_LIMIT) {
  openAdmin(m, ctx, {
    screen: 'approval-audit',
    title: 'Approval audit',
    empty: 'No approval audit entries yet.',
    on: ['approval_request', 'approval_resolved'],
    keys: [
      {
        keys: ['enter', 'space'],
        label: 'enter details',
        needsRow: true,
        run: (m, _ctx, row) => {
          const entry = row?.data as ApprovalAuditEntry | undefined;
          if (!entry) return;
          m.overlays.push({
            kind: 'detail',
            title: `Audit · ${sanitizeInline(entry.event)} · ${truncate(sanitizeInline(entry.tool), 32)}`,
            text: auditDetailText(m, entry),
            scroll: 0,
          });
        },
      },
    ],
    reload: (m, ctx, a) => loadRows(m, ctx, a, ctx.api.approvalAudit(limit), (res) => {
      const entries: ApprovalAuditEntry[] = Array.isArray(res)
        ? res
        : Array.isArray((res as unknown as { entries?: ApprovalAuditEntry[] })?.entries)
          ? (res as unknown as { entries: ApprovalAuditEntry[] }).entries
          : [];
      const rows = entries.map((e) => auditRow(m, e));
      return {
        rows,
        head: rows.length ? [`${rows.length} recent approval event${rows.length === 1 ? '' : 's'} · enter inspects metadata.`] : [],
      };
    }),
  });
}

/** Pending approvals of the same bot, tool, and origin as `a` (excludes untrusted and always-ask). */
export const likeThis = (m: Model, a: Approval): Approval[] => {
  const origin = originKeyOf(a);
  return m.approvals.filter((x) =>
    x.agentId === a.agentId && x.tool === a.tool && originKeyOf(x) === origin && !isUntrusted(x) && !alwaysAsks(x),
  );
};

export type Remember = 'agent' | 'global';

export function inspectApprovals(m: Model, group: Approval[]) {
  const text = group.map((a) => `${agentById(m, a.agentId)?.name ?? a.agentId} · ${a.tool}\n${JSON.stringify(a, null, 2)}`).join('\n\n');
  m.overlays.push({ kind: 'detail', title: group.length === 1 ? 'Full approval request' : `Full requests (${group.length})`, text, scroll: 0 });
}

function ready(m: Model, group: Approval[]) {
  if (m.conn.state !== 'online' || layout(m).tooSmall) {
    toast(m, 'Reconnect and review the request before deciding.', 'error');
    return false;
  }
  const current = new Set(m.approvals);
  if (group.some((a) => !current.has(a) || a.expiresAt <= m.now)) {
    toast(m, 'The requests changed or expired. Review them again.', 'info');
    return false;
  }
  return true;
}

function consume(m: Model, ids: string[]) {
  removeRequests(m, new Set(ids));
  // A second keypress must not decide the next row.
  if (m.overlays.at(-1)?.kind === 'approvals') m.overlays.pop();
}

function confirmScope(m: Model, group: Approval[], title: string, body: string, send: () => void) {
  if (!ready(m, group)) return;
  m.overlays.push({
    kind: 'confirm', title, danger: true, body: `i inspect full details · ${body}`,
    inspect: () => inspectApprovals(m, group),
    yes: () => { if (ready(m, group)) send(); },
  });
}

export function decideApproval(m: Model, a: Approval, approved: boolean, ctx: Ctx, remember?: Remember) {
  if (!ready(m, [a])) return;
  if (remember && !m.features.approvalPolicy) { toast(m, 'This server can\'t remember decisions. Update Maestro.', 'info'); return; }
  if (remember && approved && isUntrusted(a)) {
    toast(m, 'Untrusted requests cannot be remembered as Always allow. Allow once or deny instead.', 'info');
    return;
  }
  if (remember && approved && alwaysAsks(a)) { toast(m, `"${kindsText(a)}" always asks. Allow it once, or change it in Settings → Approvals on the web.`, 'info'); return; }
  if (remember) {
    const who = remember === 'global' ? 'every bot' : `${agentById(m, a.agentId)?.name ?? 'this bot'} (${a.agentId})`;
    const match = `${a.rememberTool || a.tool} · ${a.target || 'no target specified'}`;
    return confirmScope(m, [a], `${approved ? 'Always allow' : 'Always deny'} for ${who}?`,
      `Applies to ${who}, now and for future matching requests. ${match}.`, () => sendOne(m, a, approved, ctx, remember));
  }
  sendOne(m, a, approved, ctx);
}

function sendOne(m: Model, a: Approval, approved: boolean, ctx: Ctx, remember?: Remember) {
  consume(m, [a.id]);
  const call = m.features.approvalPolicy ? ctx.api.decideWith(a.id, approved, remember) : ctx.api.decide(a.id, approved);
  const what = remember ? (approved ? `Allowed${remember === 'agent' ? ` for ${agentById(m, a.agentId)?.name ?? 'this bot'}` : ' for every bot'} from now on` : 'Denied for good') : approved ? 'Approved' : 'Denied';
  run(ctx, call, (m) => toast(m, `${what}.`, approved ? 'ok' : 'info'), (m, e) => {
    if (e instanceof ApiError && (e.status === 404 || e.status === 410)) toast(m, 'That approval was already answered, expired or interrupted.', 'info');
    else {
      toast(m, e instanceof ApiError && e.status === 400 ? errText(e) : `Couldn't send the decision: ${errText(e)}`, 'error');
      loadApprovals(m, ctx);
    }
  });
}

function sendBulk(m: Model, group: Approval[], approved: boolean, ctx: Ctx) {
  const ids = group.map((x) => x.id);
  run(ctx, ctx.api.decideBulk(ids, approved), (m, r) => {
    toast(m, `${approved ? 'Approved' : 'Denied'} ${r?.resolved?.length ?? ids.length}.`, approved ? 'ok' : 'info');
    if (r?.resolved && r.resolved.length !== ids.length) loadApprovals(m, ctx);
  }, (m, e) => {
    if (e instanceof ApiError && (e.status === 404 || e.status === 410)) {
      toast(m, 'Those approvals were already answered, expired or interrupted.', 'info');
    } else {
      toast(m, e instanceof ApiError && e.status === 400 ? errText(e) : `Couldn't send the decisions: ${errText(e)}`, 'error');
    }
    loadApprovals(m, ctx);
  });
}

function decideGroup(m: Model, group: Approval[], approved: boolean, scope: string, ctx: Ctx, useBulkDeny = false) {
  const ids = group.map((x) => x.id);
  const count = `${ids.length} request${ids.length === 1 ? '' : 's'}`;
  const title = `${approved ? 'Allow' : 'Deny'} ${count}?`;
  confirmScope(m, group, title, `${count} · ${scope}. Only the listed requests, not future ones.`, () => {
    if (!m.features.approvalPolicy) {
      for (const a of group) sendOne(m, a, approved, ctx);
      return;
    }
    consume(m, ids);
    if (useBulkDeny && !approved) {
      run(ctx, ctx.api.bulkDeny({ ids }), (m, r) => {
        const deniedCount = r?.denied?.length ?? r?.count ?? ids.length;
        toast(m, `Denied ${deniedCount}.`, 'info');
        if (r?.denied && r.denied.length !== ids.length) loadApprovals(m, ctx);
      }, (m, e) => {
        if (e instanceof ApiError && (e.status === 404 || e.status === 405)) {
          sendBulk(m, group, false, ctx);
          return;
        }
        if (e instanceof ApiError && e.status === 410) {
          toast(m, 'Those approvals were already answered, expired or interrupted.', 'info');
        } else {
          toast(m, e instanceof ApiError && e.status === 400 ? errText(e) : `Couldn't send the decisions: ${errText(e)}`, 'error');
        }
        loadApprovals(m, ctx);
      });
      return;
    }
    sendBulk(m, group, approved, ctx);
  });
}

/** "Allow all like this" / "Deny all like this": one bulk call for the group. */
export function decideLike(m: Model, a: Approval, approved: boolean, ctx: Ctx) {
  if (approved && isUntrusted(a)) {
    toast(m, 'Untrusted requests cannot be bulk-allowed. Allow them one at a time.', 'info');
    return;
  }
  if (approved && alwaysAsks(a)) return toast(m, `"${kindsText(a)}" always asks one at a time.`);
  const group = approved ? likeThis(m, a) : m.approvals.filter((x) => x.agentId === a.agentId && x.tool === a.tool);
  if (!group.length) { toast(m, alwaysAsks(a) ? `"${kindsText(a)}" always asks one at a time.` : 'Nothing like that is pending.', 'info'); return; }
  const originSuffix = approved ? ` · origin ${originKeyOf(a)}` : '';
  decideGroup(m, group, approved, `${agentById(m, a.agentId)?.name ?? a.agentId} · ${a.tool}${originSuffix}, all chats and targets`, ctx);
}

/** B / D in the approvals list: every pending approval at once (always-ask and untrusted are never bulk-allowed). */
export function decideAll(m: Model, approved: boolean, ctx: Ctx) {
  const group = approved ? m.approvals.filter((x) => !alwaysAsks(x) && !isUntrusted(x)) : [...m.approvals];
  if (!group.length) {
    const hasUntrusted = approved && m.approvals.some(isUntrusted);
    toast(
      m,
      approved
        ? (hasUntrusted ? 'Everything pending is untrusted or always-ask. Allow those one at a time.' : 'Everything pending always asks. Allow those one at a time.')
        : 'Nothing is pending.',
      'info',
    );
    return;
  }
  if (approved) {
    const origins = new Set(group.map(originKeyOf));
    if (origins.size > 1) {
      toast(m, `Pending requests span ${origins.size} origins. Allow each origin group separately (Y on a request).`, 'info');
      return;
    }
  }
  const skipped = m.approvals.length - group.length;
  decideGroup(
    m,
    group,
    approved,
    `all bots and tools${skipped ? ` (${skipped} excluded)` : ''}`,
    ctx,
    !approved,
  );
}
