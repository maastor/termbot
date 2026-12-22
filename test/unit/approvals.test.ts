import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { Approval } from '../../src/api/types.js';
import { key, printable } from '../../src/term/input.js';
import { loadAll, onEvent, update } from '../../src/state/update.js';
import { advertisesApprovals, approvalsOverride } from '../../src/state/approvals.js';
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
  const ctx = fakeCtx(() => m, { approvalPolicy: { effective: { level: 'balanced', label: 'Balanced (set for this bot)' } }, decideWith: { ok: true }, decide: { ok: true }, decideBulk: (ids: string[]) => ({ ok: true, resolved: ids }), ...(o.responses ?? {}) });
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
    expect(s.calls('decideBulk')).toHaveLength(1);
    s.press('y'); await settle(s.ctx);
    expect(s.calls('decideBulk')[1].args).toEqual([[list[2].id], false]);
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
