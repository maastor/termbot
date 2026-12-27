import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import type { Approval, ApprovalAuditEntry, ApprovalProvenance } from '../../src/api/types.js';
import { key, printable } from '../../src/term/input.js';
import { act, loadAll, onEvent, update } from '../../src/state/update.js';
import { adminOverlay } from '../../src/state/admin.js';
import { SETTINGS_SCREENS } from '../../src/state/apikeys.js';
import { commands } from '../../src/state/commands.js';
import { termbotSlashCommands } from '../../src/state/composer.js';
import { advertisesApprovals, approvalsOverride, auditDetailText, decideApproval, isUntrusted, likeThis, openApprovalAudit, originKeyOf, provenanceText } from '../../src/state/approvals.js';
import { helpLines } from '../../src/ui/overlays.js';
import { keyCtx, pendingForOpen, view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Ana'), B = agent('Bo');
let n = 0;
const ap = (o: Partial<Approval> = {}): Approval => { n++; return { id: `ap${n}`, agentId: A.id, threadId: `agent:${A.id}`, tool: 'run_shell', args: { command: 'ls' }, reason: 'list files', createdAt: 1, expiresAt: 9e12, ...o }; };

function setup(o: { feature?: boolean; approvals?: Approval[]; responses?: Record<string, unknown> } = {}) {
  const m = onlineModel([A, B], { open: A.id, cols: 130, rows: 36 });
  m.focus = 'input';
  m.features.approvalPolicy = o.feature !== false;
  m.approvals = o.approvals ?? [];
  const ctx = fakeCtx(() => m, {
    approvalPolicy: { effective: { level: 'balanced', label: 'Balanced (set for this bot)' } },
    decideWith: { ok: true },
    decide: { ok: true },
    decideBulk: (ids: string[]) => ({ ok: true, resolved: ids }),
    bulkDeny: (f: { ids?: string[] } = {}) => ({ ok: true, bulkId: 'b1', denied: f.ids ?? [], count: f.ids?.length ?? 0, skipped: [] }),
    ...(o.responses ?? {}),
  });
  const press = (...ids: string[]) => { for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx); };
  return { m, ctx, press, screen: () => view(m).toText(), calls: (name: string) => ctx.calls.filter((c) => c.name === name) };
}

describe('approvals feature detection', () => {
  it('reads health features, capabilities and env', () => {
    expect(advertisesApprovals({ features: ['approval-policy'] })).toBe(true);
    expect(advertisesApprovals({ capabilities: { approvalPolicy: true } })).toBe(true);
    expect(advertisesApprovals({ features: [] })).toBe(false);
    expect(approvalsOverride({ TERMBOT_APPROVALS: '0' })).toBe(false);
    expect(approvalsOverride({ TERMBOT_APPROVALS: '1' })).toBe(true);
  });
  it('turns on by probe, loads the level, and stays off for an older server', async () => {
    const on = setup({ feature: false, responses: { agents: [A, B] } });
    loadAll(on.m, on.ctx); await settle(on.ctx);
    expect(on.m.features.approvalPolicy).toBe(true);
    expect(on.m.policy[A.id]).toBe('Balanced (set for this bot)');
    expect(on.screen()).toContain('approvals: Balanced');
    const off = setup({ feature: false, responses: { agents: [A, B], capabilities: new ApiError(404, 'x', 'x'), approvalPolicy: new ApiError(404, 'x', 'x') } });
    loadAll(off.m, off.ctx); await settle(off.ctx);
    expect(off.m.features.approvalPolicy).toBe(false);
    expect(off.screen()).not.toContain('approvals:');
  });
});

describe('inline approval card', () => {
  it('never steals printable input, including immediately on arrival and while too small', () => {
    const s = setup();
    const a = ap();
    onEvent(s.m, { type: 'approval_request', approval: a }, s.ctx);
    const letters = 'yandAgYNBD';
    s.press(...letters);
    expect(s.m.input.text).toBe(letters);
    expect(s.screen()).toContain(letters);
    expect(keyCtx(s.m)).toBe('input');
    s.press('ctrl+p', 'enter');
    expect(keyCtx(s.m)).toBe('approval');
    s.m.cols = 40;
    s.press('y', 'A', 'y');
    expect(s.m.approvals).toEqual([a]);
    expect(s.ctx.calls.some((c) => c.name.startsWith('decide'))).toBe(false);
  });
  it('keeps the second request on the same thread focused and shows its entire payload', () => {
    const first = ap(), second = ap({ args: { command: 'prefix'.repeat(100) + ' actual end', extra: { path: '/example' } } });
    const s = setup({ approvals: [first, second] });
    expect(s.screen()).toContain('^p review');
    expect(s.screen()).not.toContain('y once');
    s.press('ctrl+p', 'down', 'enter');
    expect(pendingForOpen(s.m)?.id).toBe(second.id);
    s.press('i', 'end');
    expect(s.screen()).toContain('actual end');
    expect(s.screen()).toContain('/example');
    s.press('escape', 'y', 'y');
    expect(s.calls('decideWith').map((c) => c.args[0])).toEqual([second.id]);
    expect(s.m.input.text).toBe('y');
    expect(s.m.approvals).toEqual([first]);
  });
  it('preserves ID across shifts and disarms a removed selection in the list or chat', () => {
    for (const enter of [false, true]) {
      const one = ap(), two = ap(), three = ap();
      const s = setup({ approvals: [one, two, three] });
      s.press('ctrl+p', 'down');
      onEvent(s.m, { type: 'approval_resolved', id: one.id, approved: false }, s.ctx);
      expect(s.m.overlays.at(-1)).toMatchObject({ idx: 0 });
      if (enter) s.press('enter');
      onEvent(s.m, { type: 'approval_resolved', id: two.id, approved: false }, s.ctx);
      s.press('y');
      expect(s.calls('decideWith')).toHaveLength(0);
      expect(s.m.approvals).toEqual([three]);
    }
  });
  it('y uses /decide once; A and g remember for the bot or everyone', async () => {
    const list = [ap(), ap({ rememberTool: 'shell', target: 'ls' }), ap()];
    const s = setup({ approvals: list });
    s.m.policy[A.id] = 'Balanced (set for this bot)';
    s.press('ctrl+p', 'enter');
    expect(s.screen()).toContain('A always (bot)');
    s.press('y'); await settle(s.ctx);
    expect(s.calls('decideWith')[0].args).toEqual([list[0].id, true, undefined]);
    s.press('ctrl+p', 'enter', 'A', 'enter');
    expect(s.screen()).toContain('Ana');
    expect(s.screen()).toContain('shell');
    expect(s.screen()).toContain('ls');
    expect(s.calls('decideWith')).toHaveLength(1);
    s.press('y'); await settle(s.ctx);
    expect(s.calls('decideWith')[1].args).toEqual([list[1].id, true, 'agent']);
    s.press('ctrl+p', 'g');
    expect(s.screen()).toContain('every bot');
    s.press('escape');
    expect(s.calls('decideWith')).toHaveLength(2);
    s.press('g', 'y'); await settle(s.ctx);
    expect(s.calls('decideWith')[2].args).toEqual([list[2].id, true, 'global']);
    expect(s.m.approvals).toHaveLength(0);
  });
  it('always-ask kinds cannot be remembered, only allowed once', async () => {
    const s = setup({ approvals: [ap({ kinds: ['payment'] })] });
    expect(s.screen()).toContain('always asks: payment');
    s.press('ctrl+p', 'enter', 'A'); await settle(s.ctx);
    expect(s.calls('decideWith')).toHaveLength(0);
    expect(s.m.approvals).toHaveLength(1);
    expect(s.m.toast?.text).toMatch(/always asks/);
    s.press('y'); await settle(s.ctx);
    expect(s.calls('decideWith')).toHaveLength(1);
  });
  it('an older server still uses the old route and hides remember', async () => {
    const s = setup({ feature: false, approvals: [ap()] });
    expect(s.screen()).not.toContain('always');
    s.press('ctrl+p', 'enter', 'A'); await settle(s.ctx);
    expect(s.calls('decideWith')).toHaveLength(0);
    s.press('y'); await settle(s.ctx);
    expect(s.calls('decide')[0].args).toEqual(['ap' + n, true]);
  });
  it('re-reads the list when a decision fails', async () => {
    const s = setup({ approvals: [ap()], responses: { decideWith: new ApiError(500, 'x', 'boom'), approvals: [] } });
    s.press('ctrl+p', 'n'); await settle(s.ctx);
    expect(s.m.toast?.text).toMatch(/Couldn't send/);
    expect(s.calls('approvals').length).toBeGreaterThan(0);
  });
  it('a 404 says it was already answered', async () => {
    const s = setup({ approvals: [ap()], responses: { decideWith: new ApiError(404, 'x', 'gone') } });
    s.press('ctrl+p', 'y'); await settle(s.ctx);
    expect(s.m.toast?.text).toMatch(/already answered/);
  });
});

describe('digest and bulk', () => {
  it('approval_digest rings once and the list offers bulk actions', async () => {
    const list = [ap(), ap(), ap({ agentId: B.id, threadId: `agent:${B.id}`, tool: 'web_fetch' }), ap({ kinds: ['push'] })];
    const s = setup({ feature: false, approvals: list });
    onEvent(s.m, { type: 'approval_digest', count: 4, byAgent: { [A.id]: 3, [B.id]: 1 }, byTool: { run_shell: 3 }, ids: list.map((x) => x.id) } as any, s.ctx);
    expect(s.m.features.approvalPolicy).toBe(true);
    expect(s.ctx.notified.at(-1)).toMatchObject({ title: '4 approvals waiting', urgent: true });
    s.press('ctrl+p');
    expect(s.screen()).toContain('Ana ×3, Bo ×1');
    s.press('Y', 'enter');
    expect(s.calls('decideBulk')).toHaveLength(0);
    expect(s.m.overlays.at(-1)).toMatchObject({ kind: 'confirm', danger: true });
    s.press('i');
    expect(s.m.overlays.at(-1)).toMatchObject({ kind: 'detail', text: expect.stringContaining(list[1].id) });
    s.press('escape', 'y'); await settle(s.ctx);
    // same bot + tool, always-ask excluded: ap-run_shell ×2 (the push one is a different record, also run_shell but kinds)
    expect((s.calls('decideBulk')[0].args[0] as string[]).length).toBe(2);
    expect(s.calls('decideBulk')[0].args[1]).toBe(true);
  });
  it('B allows everything except always-ask, D denies all', async () => {
    const list = [ap(), ap({ tool: 'web_fetch' }), ap({ kinds: ['payment'] })];
    const s = setup({ approvals: list });
    s.press('ctrl+p', 'B');
    expect(s.calls('decideBulk')).toHaveLength(0);
    expect(s.screen()).toContain('2 requests');
    s.press('y'); await settle(s.ctx);
    expect(s.calls('decideBulk')[0].args).toEqual([[list[0].id, list[1].id], true]);
    expect(s.m.approvals.map((x) => x.id)).toEqual([list[2].id]);
    s.press('ctrl+p', 'D');
    expect(s.calls('bulkDeny')).toHaveLength(0);
    s.press('y'); await settle(s.ctx);
    expect(s.calls('bulkDeny')[0].args).toEqual([{ ids: [list[2].id] }]);
  });
  it('keeps unresolved requests visible after a partial decision', async () => {
    const first = ap(), second = ap();
    const s = setup({ approvals: [first, second], responses: {
      decideBulk: { ok: true, resolved: [first.id] }, approvals: [second],
    } });
    s.press('ctrl+p', 'B', 'y');
    await settle(s.ctx);
    expect(s.m.approvals.map(a => a.id)).toEqual([second.id]);
    s.press('ctrl+p', 'i');
    expect(s.screen()).toContain(second.id);
  });
  it('freezes the confirmed IDs, rejects stale confirmations, and never decides while disconnected', () => {
    const one = ap(), two = ap(), later = ap();
    const s = setup({ approvals: [one, two] });
    s.press('ctrl+p', 'N');
    onEvent(s.m, { type: 'approval_request', approval: later }, s.ctx);
    s.press('y');
    expect(s.calls('decideBulk')[0].args).toEqual([[one.id, two.id], false]);
    s.press('ctrl+p', 'g');
    onEvent(s.m, { type: 'approval_resolved', id: later.id, approved: false }, s.ctx);
    onEvent(s.m, { type: 'approval_request', approval: ap() }, s.ctx);
    s.press('y');
    expect(s.calls('decideWith')).toHaveLength(0);
    s.m.conn.state = 'retrying';
    s.press('ctrl+p', 'y', 'B', 'y');
    expect(s.calls('decideWith')).toHaveLength(0);
    expect(s.calls('decideBulk')).toHaveLength(1);
  });
});

const prov = (o: Partial<ApprovalProvenance> = {}): ApprovalProvenance => ({
  originKind: 'user',
  originKey: 'user',
  untrusted: false,
  threadKind: 'chat',
  ...o,
});

describe('provenance, trust guards, 410, bulk-deny & audit', () => {
  it('computes originKeyOf, isUntrusted, and provenanceText with old-server fallback', () => {
    const legacy = ap();
    expect(originKeyOf(legacy)).toBe('user');
    expect(isUntrusted(legacy)).toBe(false);
    expect(provenanceText(legacy)).toBe('');

    const userTask = ap({ provenance: prov({ originKind: 'user', originKey: 'user', untrusted: false, threadKind: 'task' }) });
    expect(originKeyOf(userTask)).toBe('user');
    expect(isUntrusted(userTask)).toBe(false);
    expect(provenanceText(userTask)).toBe('origin: user (task)');

    const routine = ap({ provenance: prov({ originKind: 'routine', originKey: 'user', untrusted: false, threadKind: 'routine' }) });
    expect(provenanceText(routine)).toBe('origin: routine');

    const botMsg = ap({
      provenance: prov({
        originKind: 'agent_message',
        originKey: 'agent_message:id-bo',
        untrusted: true,
        fromAgentId: B.id,
        fromAgentName: 'Bo',
        hop: 2,
      }),
    });
    expect(originKeyOf(botMsg)).toBe('agent_message:id-bo');
    expect(isUntrusted(botMsg)).toBe(true);
    expect(provenanceText(botMsg)).toBe('[untrusted] bot Bo hop 2');

    const ext = ap({
      provenance: prov({
        originKind: 'external_event',
        originKey: 'external_event:webhook-1',
        untrusted: true,
        fromAgentName: 'GitHub webhook',
      }),
    });
    expect(provenanceText(ext)).toBe('[untrusted] external: GitHub webhook');
  });

  it('likeThis groups by agent+tool+originKey and excludes untrusted and always-ask', () => {
    const u1 = ap({ provenance: prov({ originKey: 'user', untrusted: false }) });
    const u2 = ap({ provenance: prov({ originKey: 'user', untrusted: false }) });
    const otherOrigin = ap({ provenance: prov({ originKind: 'routine', originKey: 'routine:r1', untrusted: false }) });
    const untrusted = ap({ provenance: prov({ originKind: 'agent_message', originKey: 'agent_message:id-bo', untrusted: true }) });
    const alwaysAsk = ap({ kinds: ['push'], provenance: prov({ originKey: 'user', untrusted: false }) });
    const s = setup({ approvals: [u1, u2, otherOrigin, untrusted, alwaysAsk] });
    expect(likeThis(s.m, u1).map((x) => x.id)).toEqual([u1.id, u2.id]);
    expect(likeThis(s.m, otherOrigin).map((x) => x.id)).toEqual([otherOrigin.id]);
    expect(likeThis(s.m, untrusted)).toEqual([]);
  });

  it('blocks remember-allow on untrusted while allowing allow-once, deny, and remember-deny', async () => {
    const untrusted = ap({
      provenance: prov({ originKind: 'agent_message', originKey: 'agent_message:id-bo', untrusted: true, fromAgentName: 'Bo' }),
    });
    const s = setup({ approvals: [untrusted] });
    s.press('ctrl+p', 'A');
    expect(s.calls('decideWith')).toHaveLength(0);
    expect(s.m.toast?.text).toMatch(/untrusted/i);
    s.press('g');
    expect(s.calls('decideWith')).toHaveLength(0);
    expect(s.m.toast?.text).toMatch(/untrusted/i);

    // Remember-deny is allowed on untrusted
    decideApproval(s.m, untrusted, false, s.ctx, 'agent');
    expect(s.m.overlays.at(-1)?.kind).toBe('confirm');
    s.press('y'); await settle(s.ctx);
    expect(s.calls('decideWith')).toHaveLength(1);
    expect(s.calls('decideWith')[0].args).toEqual([untrusted.id, false, 'agent']);

    // Allow once still works on untrusted
    const untrusted2 = ap({
      provenance: prov({ originKind: 'external_event', originKey: 'external_event:wh', untrusted: true }),
    });
    const s2 = setup({ approvals: [untrusted2] });
    s2.press('ctrl+p', 'y'); await settle(s2.ctx);
    expect(s2.calls('decideWith')[0].args).toEqual([untrusted2.id, true, undefined]);
  });

  it('blocks bulk-allow on untrusted and mixed origins, while deny-all uses bulkDeny across origins', async () => {
    const origA = ap({ provenance: prov({ originKey: 'user', untrusted: false }) });
    const origB = ap({ provenance: prov({ originKind: 'routine', originKey: 'routine:r1', untrusted: false }) });
    const untrusted = ap({ provenance: prov({ originKind: 'agent_message', originKey: 'agent_message:id-bo', untrusted: true }) });
    const s = setup({ approvals: [origA, origB, untrusted] });

    // B refuses when eligible span >1 origin
    s.press('ctrl+p', 'B');
    expect(s.calls('decideBulk')).toHaveLength(0);
    expect(s.m.toast?.text).toMatch(/2 origins/i);

    // Y on untrusted is blocked
    s.press('down', 'down', 'Y');
    expect(s.calls('decideBulk')).toHaveLength(0);
    expect(s.m.toast?.text).toMatch(/untrusted/i);

    // D denies all across origins via bulkDeny
    s.press('D', 'y'); await settle(s.ctx);
    expect(s.calls('bulkDeny')).toHaveLength(1);
    expect(s.calls('bulkDeny')[0].args).toEqual([{ ids: [origA.id, origB.id, untrusted.id] }]);
    expect(s.m.approvals).toHaveLength(0);
  });

  it('falls back to decideBulk when bulkDeny returns 404 on an older server', async () => {
    const one = ap(), two = ap();
    const s = setup({
      approvals: [one, two],
      responses: { bulkDeny: new ApiError(404, 'not_found', 'Not found') },
    });
    s.press('ctrl+p', 'D', 'y'); await settle(s.ctx);
    expect(s.calls('bulkDeny')).toHaveLength(1);
    expect(s.calls('decideBulk')).toHaveLength(1);
    expect(s.calls('decideBulk')[0].args).toEqual([[one.id, two.id], false]);
    expect(s.m.toast?.text).toMatch(/Denied 2/);
  });

  it('handles 410 expired the same as 404 in sendOne, decideBulk, and bulkDeny', async () => {
    const s1 = setup({ approvals: [ap()], responses: { decideWith: new ApiError(410, 'expired', 'expired') } });
    s1.press('ctrl+p', 'y'); await settle(s1.ctx);
    expect(s1.m.toast?.kind).toBe('info');
    expect(s1.m.toast?.text).toMatch(/already answered, expired or interrupted/);

    const s2 = setup({ approvals: [ap(), ap()], responses: { decideBulk: new ApiError(410, 'expired', 'expired'), approvals: [] } });
    s2.press('ctrl+p', 'B', 'y'); await settle(s2.ctx);
    expect(s2.m.toast?.kind).toBe('info');
    expect(s2.m.toast?.text).toMatch(/already answered, expired or interrupted/);

    const s3 = setup({ approvals: [ap(), ap()], responses: { bulkDeny: new ApiError(410, 'expired', 'expired'), approvals: [] } });
    s3.press('ctrl+p', 'D', 'y'); await settle(s3.ctx);
    expect(s3.m.toast?.kind).toBe('info');
    expect(s3.m.toast?.text).toMatch(/already answered, expired or interrupted/);
  });

  it('renders provenance with untrusted flag in approvals overlay', () => {
    const trusted = ap({ provenance: prov({ originKind: 'user', originKey: 'user', untrusted: false }) });
    const untrusted = ap({
      provenance: prov({ originKind: 'agent_message', originKey: 'agent_message:id-bo', untrusted: true, fromAgentName: 'Bo' }),
    });
    const s = setup({ approvals: [trusted, untrusted] });
    s.press('ctrl+p');
    const scr = s.screen();
    expect(scr).toContain('origin: user');
    expect(scr).toContain('[untrusted] bot Bo');
  });

  it('client bulkDeny and approvalAudit hit the expected Maestro endpoints', async () => {
    const reqs: { url: string; method: string; body?: string }[] = [];
    const api = new Api({
      baseUrl: 'http://127.0.0.1:7777',
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        reqs.push({ url: String(input), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined });
        const payload = String(input).includes('/bulk-deny')
          ? { ok: true, bulkId: 'blk1', denied: ['a1'], count: 1, skipped: [] }
          : [{ id: 'aud1', approvalId: 'a1', event: 'denied', agentId: A.id, tool: 'run_shell', createdAt: 1 }];
        return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    });
    const denyRes = await api.bulkDeny({ originKey: 'agent_message:id-bo', untrustedOnly: true });
    expect(denyRes.denied).toEqual(['a1']);
    const auditRes = await api.approvalAudit(25);
    expect(auditRes).toHaveLength(1);
    const auditDefault = await api.approvalAudit();
    expect(auditDefault).toHaveLength(1);

    expect(reqs[0]).toEqual({
      url: 'http://127.0.0.1:7777/api/approvals/bulk-deny',
      method: 'POST',
      body: JSON.stringify({ originKey: 'agent_message:id-bo', untrustedOnly: true }),
    });
    expect(reqs[1]).toEqual({
      url: 'http://127.0.0.1:7777/api/approvals/audit?limit=25',
      method: 'GET',
      body: undefined,
    });
    expect(reqs[2]).toEqual({
      url: 'http://127.0.0.1:7777/api/approvals/audit',
      method: 'GET',
      body: undefined,
    });
  });
});

describe('MT-150 inline approval bar provenance & audit viewer', () => {
  const linesFit = (txt: string, maxCols: number) => txt.split('\n').every((l) => [...l].length <= maxCols);

  it('renders inline approval bar provenance for trusted, untrusted (warn colour), none, and narrow 80x24', () => {
    // Trusted provenance
    const trusted = ap({
      provenance: prov({ originKind: 'user', originKey: 'user', untrusted: false, threadKind: 'task' }),
      reason: 'run build',
    });
    const sTrusted = setup({ approvals: [trusted] });
    const frameTrusted = view(sTrusted.m);
    const scrTrusted = frameTrusted.toText();
    expect(scrTrusted).toContain('origin: user (task) · run build');

    // Untrusted provenance with warn highlight
    const untrusted = ap({
      provenance: prov({ originKind: 'agent_message', originKey: 'agent_message:id-bo', untrusted: true, fromAgentId: B.id, fromAgentName: 'Bo', hop: 2 }),
      reason: 'peer requested shell',
    });
    const sUntrusted = setup({ approvals: [untrusted] });
    const frameUntrusted = view(sUntrusted.m);
    const scrUntrusted = frameUntrusted.toText();
    expect(scrUntrusted).toContain('[untrusted] bot Bo hop 2 · peer requested shell');
    // Verify warn foreground color is applied on the why line containing [untrusted]
    const whyRowIdx = scrUntrusted.split('\n').findIndex((l) => l.includes('[untrusted] bot Bo hop 2'));
    expect(whyRowIdx).toBeGreaterThan(-1);
    const colIdx = scrUntrusted.split('\n')[whyRowIdx].indexOf('[untrusted]');
    const cell = frameUntrusted.get(colIdx, whyRowIdx);
    expect(cell?.style.fg).toBe(sUntrusted.m.theme.warn);

    // No provenance (older server) -> no origin prefix, reason still shown
    const legacy = ap({ reason: 'plain legacy reason' });
    const sLegacy = setup({ approvals: [legacy] });
    const scrLegacy = sLegacy.screen();
    expect(scrLegacy).toContain('plain legacy reason');
    expect(scrLegacy).not.toContain('origin:');
    expect(scrLegacy).not.toContain('[untrusted]');

    // Narrow 80x24 safety with very long provenance + reason
    const narrow = ap({
      provenance: prov({
        originKind: 'external_event',
        originKey: 'external_event:wh',
        untrusted: true,
        fromAgentName: 'VeryLongWebhookSourceNameThatExceedsNarrowTerminalWidth',
        hop: 3,
      }),
      reason: 'A very long reason string that must be truncated cleanly inside an 80-column terminal without breaking the box border',
    });
    const sNarrow = setup({ approvals: [narrow] });
    sNarrow.m.cols = 80;
    sNarrow.m.rows = 24;
    const scrNarrow = sNarrow.screen();
    expect(scrNarrow).toContain('[untrusted] external:');
    expect(linesFit(scrNarrow, 80)).toBe(true);
  });

  it('audit viewer shows loading, entries with all metadata, detail inspection without leaking raw args/secrets, refresh, and esc close', async () => {
    const now = Date.now();
    let resolveAudit!: (v: ApprovalAuditEntry[]) => void;
    const pendingPromise = new Promise<ApprovalAuditEntry[]>((r) => { resolveAudit = r; });

    const entries: ApprovalAuditEntry[] = [
      {
        id: 'aud-1',
        approvalId: 'ap-101',
        event: 'denied',
        agentId: A.id,
        tool: 'run_shell',
        target: 'rm -rf /tmp/demo',
        risk: 'high',
        untrusted: true,
        status: 'denied',
        decisionSource: 'user',
        reason: 'blocked untrusted peer request',
        provenance: prov({ originKind: 'agent_message', originKey: 'agent_message:bo', untrusted: true, fromAgentId: B.id, fromAgentName: 'Bo', hop: 1 }),
        createdAt: now - 120_000,
      },
      {
        id: 'aud-2',
        approvalId: 'ap-102',
        event: 'approved',
        agentId: B.id,
        tool: 'web_fetch',
        target: 'https://example.com',
        originKind: 'user',
        originKey: 'user',
        untrusted: false,
        status: 'approved',
        decisionSource: 'rule',
        ruleId: 'ru-42',
        createdAt: now - 30_000,
      },
    ];
    // Simulate unexpected extra secret/args payload on the wire — must never be rendered.
    (entries[0] as any).args = { token: 'SUPER_SECRET_TOKEN_999', cmd: 'echo secret' };
    (entries[0] as any).secretValue = 'DO_NOT_LEAK_THIS';

    let callCount = 0;
    const s = setup({
      responses: {
        approvalAudit: () => {
          callCount++;
          return callCount === 1 ? pendingPromise : entries;
        },
      },
    });
    s.m.now = now;

    // Open via action -> loading state
    act(s.m, 'approval-audit', s.ctx);
    expect(adminOverlay(s.m, 'approval-audit')).toBeTruthy();
    expect(s.screen()).toContain('Approval audit');
    expect(s.screen()).toContain('Loading…');

    // Resolve entries
    resolveAudit(entries);
    await settle(s.ctx);
    const scr = s.screen();
    expect(scr).toContain('denied · run_shell rm -rf /tmp/demo');
    expect(scr).toContain('Ana');
    expect(scr).toContain('[untrusted] bot Bo hop 1');
    expect(scr).toContain('user');
    expect(scr).toContain('blocked');
    expect(scr).toContain('2m ago');
    expect(scr).toContain('approved · web_fetch https://example.com');
    expect(scr).toContain('Bo');
    expect(scr).toContain('origin: user');
    expect(scr).toContain('rule');
    expect(scr).not.toContain('SUPER_SECRET_TOKEN_999');
    expect(scr).not.toContain('DO_NOT_LEAK_THIS');

    // Enter opens detail overlay; full reason shown, raw args/secrets still excluded
    s.press('enter');
    expect(s.m.overlays.at(-1)?.kind).toBe('detail');
    const detailScr = s.screen();
    expect(detailScr).toContain('Decision source: user');
    expect(detailScr).toContain('Reason:          blocked untrusted peer request');
    expect(detailScr).toContain('Untrusted:       yes');
    expect(detailScr).toContain('Approval ID:     ap-101');
    expect(detailScr).not.toContain('SUPER_SECRET_TOKEN_999');
    expect(detailScr).not.toContain('DO_NOT_LEAK_THIS');

    // Esc closes detail, down moves selection, r refreshes, esc closes audit
    s.press('escape');
    expect(s.m.overlays.at(-1)?.kind).toBe('admin');
    s.press('down');
    expect(adminOverlay(s.m, 'approval-audit')?.idx).toBe(1);
    s.press('r');
    await settle(s.ctx);
    expect(s.calls('approvalAudit').length).toBe(2);

    // Live approval_resolved triggers reload
    onEvent(s.m, { type: 'approval_resolved', id: 'ap-102', approved: true }, s.ctx);
    await settle(s.ctx);
    expect(s.calls('approvalAudit').length).toBe(3);

    s.press('escape');
    expect(adminOverlay(s.m, 'approval-audit')).toBeNull();
  });

  it('audit viewer handles empty, 404/410 older-server, generic error, truncation, and 80x24 layout', async () => {
    // Empty state
    const sEmpty = setup({ responses: { approvalAudit: [] } });
    openApprovalAudit(sEmpty.m, sEmpty.ctx);
    await settle(sEmpty.ctx);
    expect(sEmpty.screen()).toContain('No approval audit entries yet.');

    // Older server 404
    const s404 = setup({ responses: { approvalAudit: new ApiError(404, 'not_found', 'Not found') } });
    openApprovalAudit(s404.m, s404.ctx);
    await settle(s404.ctx);
    expect(s404.screen()).toContain('Update Maestro');

    // Older server 410
    const s410 = setup({ responses: { approvalAudit: new ApiError(410, 'gone', 'Gone') } });
    openApprovalAudit(s410.m, s410.ctx);
    await settle(s410.ctx);
    expect(s410.screen()).toContain('Update Maestro');

    // Generic 500 error
    const s500 = setup({ responses: { approvalAudit: new ApiError(500, 'err', 'audit store offline') } });
    openApprovalAudit(s500.m, s500.ctx);
    await settle(s500.ctx);
    expect(s500.screen()).toContain('audit store offline');

    // Long strings truncated & 80x24 safe
    const longEntry: ApprovalAuditEntry = {
      id: 'aud-long',
      approvalId: 'ap-long',
      event: 'remember_rejected',
      agentId: A.id,
      tool: 'very_long_tool_name_exceeding_normal_limits_abcdefghijklmnopqrstuvwxyz',
      target: 'x'.repeat(300),
      originKind: 'external_event',
      untrusted: true,
      decisionSource: 'policy',
      reason: 'r'.repeat(400),
      createdAt: Date.now() - 5000,
    };
    const sNarrow = setup({ responses: { approvalAudit: [longEntry] } });
    sNarrow.m.cols = 80;
    sNarrow.m.rows = 24;
    openApprovalAudit(sNarrow.m, sNarrow.ctx);
    await settle(sNarrow.ctx);
    const narrowScr = sNarrow.screen();
    expect(narrowScr).toContain('Approval audit');
    expect(linesFit(narrowScr, 80)).toBe(true);
    const detail = auditDetailText(sNarrow.m, longEntry);
    expect(detail.length).toBeLessThan(900);
  });

  it('audit viewer is discoverable via command palette, /audit slash command, composer autocomplete, Settings, and Help', async () => {
    const s = setup({ responses: { approvalAudit: [] } });
    expect(commands(s.m).some((c) => c.id === 'approval-audit' && c.key === '/audit')).toBe(true);
    expect(termbotSlashCommands({ multipleChats: true, parallelTasks: true }).some((c) => c.name === 'audit')).toBe(true);
    expect(SETTINGS_SCREENS.some((sc) => sc.cmd === 'approval-audit')).toBe(true);
    const helpTxt = helpLines(s.m, 76).map((l) => l.map((x) => x.text).join('')).join('\n');
    expect(helpTxt).toContain('/audit');
    expect(helpTxt).toContain('Approval audit log');

    // Dispatch via /audit slash command in composer
    for (const ch of '/audit') s.press(ch);
    s.press('enter');
    await settle(s.ctx);
    expect(adminOverlay(s.m, 'approval-audit')).toBeTruthy();
    expect(s.calls('approvalAudit')).toHaveLength(1);
  });
});
