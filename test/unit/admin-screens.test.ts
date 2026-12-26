import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import { key, printable } from '../../src/term/input.js';
import { act, onEvent, update } from '../../src/state/update.js';
import { adminOverlay } from '../../src/state/admin.js';
import { splitArgs, parseKv } from '../../src/state/manage.js';
import { parseConditions } from '../../src/state/triggers.js';
import { chartLines, sparkline } from '../../src/state/usage.js';
import { planLines } from '../../src/state/portable.js';
import { isOutsideEvent, routineRunLabel, viaLabel } from '../../src/ui/badges.js';
import { commands } from '../../src/state/commands.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Ana'), B = agent('Bo');
const POLICY = { global: { level: 'balanced', alwaysAskOff: [] }, options: { levels: [{ id: 'balanced', label: 'Balanced' }, { id: 'cautious', label: 'Cautious' }, { id: 'custom', label: 'Custom' }], risks: ['read', 'write'], alwaysAsk: [{ id: 'money', label: 'Spending money', locked: true }, { id: 'delete', label: 'Deleting files', locked: false }] } };
const RULES = [{ id: 'ru1', effect: 'allow', tool: 'shell', target: 'npm test', agentId: A.id, text: '' }, { id: 'ru2', effect: 'deny', tool: 'write_file', target: '', agentId: null, text: 'no' }];

function setup(responses: Record<string, unknown> = {}, o: { cols?: number; rows?: number } = {}) {
  const m = onlineModel([A, B], { open: A.id, cols: o.cols ?? 130, rows: o.rows ?? 36 });
  Object.assign(m.features, { approvalPolicy: true, secrets: true, usage: true, rooms: true });
  m.focus = 'bots';
  const ctx = fakeCtx(() => m, { approvalOptions: POLICY, approvalRules: RULES, ...responses });
  const press = (...ids: string[]) => { for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx); };
  const type = (s: string) => { for (const ch of s) press(ch); };
  const top = () => m.overlays[m.overlays.length - 1] as any;
  const field = (i: number, text: string) => { top().fields[i].value = { text, cursor: text.length }; };
  const call = (n: string) => ctx.calls.filter((c) => c.name === n);
  return { m, ctx, press, type, top, field, call, screen: () => view(m).toText() };
}

describe('approval policy editor', () => {
  it('lists the level, the always-ask switches and the rules; hidden on an old server', async () => {
    const s = setup(); act(s.m, 'policy', s.ctx); await settle(s.ctx);
    const t = s.screen();
    expect(t).toContain('Level: Balanced'); expect(t).toContain('Always ask: Spending money'); expect(t).toContain('allow shell npm test'); expect(t).toContain('deny write_file'); expect(t).toContain('all bots');
    const old = setup(); old.m.features.approvalPolicy = false; act(old.m, 'policy', old.ctx);
    expect(old.m.toast?.text).toMatch(/Update Maestro/); expect(old.m.overlays).toHaveLength(0);
    expect(commands(old.m).some((c) => c.id === 'policy')).toBe(false);
  });
  it('changes the global level through a picker and saves at once', async () => {
    const s = setup(); act(s.m, 'policy', s.ctx); await settle(s.ctx);
    s.press('enter'); expect(s.top().kind).toBe('picker');
    s.top().pick('cautious'); await settle(s.ctx);
    expect(s.call('putApprovalPolicy')[0].args[0]).toEqual({ scope: 'global', level: 'cautious' });
  });
  it('switches an always-ask kind (locked ones refuse) and cycles custom effects', async () => {
    const s = setup(); act(s.m, 'policy', s.ctx); await settle(s.ctx);
    s.press('down'); s.press('enter'); // money: locked
    expect(s.call('putApprovalPolicy')).toHaveLength(0); expect(s.m.toast?.text).toMatch(/cannot be switched off/);
    s.press('down'); s.press('enter'); await settle(s.ctx);
    expect(s.call('putApprovalPolicy')[0].args[0]).toEqual({ scope: 'global', alwaysAskOff: ['delete'] });
    const c = setup({ approvalOptions: { ...POLICY, global: { level: 'custom', custom: { read: 'allow' }, alwaysAskOff: [] } } }); act(c.m, 'policy', c.ctx); await settle(c.ctx);
    c.press('down'); c.press('down'); c.press('enter'); await settle(c.ctx); // risk write: ask -> deny
    expect(c.call('putApprovalPolicy')[0].args[0]).toEqual({ scope: 'global', custom: { read: 'allow', write: 'deny' } });
  });
  it('adds a rule (validated), and deletes one after a confirm', async () => {
    const s = setup(); act(s.m, 'policy', s.ctx); await settle(s.ctx);
    s.press('n'); expect(s.top().kind).toBe('form');
    s.field(0, 'maybe'); s.field(1, 'shell'); s.press('enter'); expect(s.top().error).toMatch(/allow or deny/);
    s.field(0, 'allow'); s.field(3, 'Nobody'); s.press('enter'); expect(s.top().error).toMatch(/No single bot/);
    s.field(3, 'Ana'); s.field(2, 'npm run build'); s.press('enter'); await settle(s.ctx);
    expect(s.call('addApprovalRule')[0].args[0]).toMatchObject({ effect: 'allow', tool: 'shell', target: 'npm run build', agentId: A.id });
    s.press('down', 'down', 'down'); s.press('d'); expect(s.top().kind).toBe('confirm'); s.press('y'); await settle(s.ctx);
    expect(s.call('deleteApprovalRule')[0].args).toEqual(['ru1']);
  });
  it('reloads on policy and rule events', async () => {
    const s = setup(); act(s.m, 'policy', s.ctx); await settle(s.ctx);
    const n = s.call('approvalOptions').length;
    onEvent(s.m, { type: 'approval_rules_changed' } as any, s.ctx); await settle(s.ctx);
    expect(s.call('approvalOptions').length).toBe(n + 1);
  });
  it('per-bot and per-chat level pickers send the right scope; "same as" clears', async () => {
    const s = setup({ putApprovalPolicy: {} }); act(s.m, 'policy-bot', s.ctx);
    expect(s.top().title).toContain('Ana'); s.top().pick('balanced'); await settle(s.ctx);
    expect(s.call('putApprovalPolicy')[0].args[0]).toEqual({ scope: 'agent', id: A.id, level: 'balanced' });
    act(s.m, 'policy-chat', s.ctx); s.top().pick(''); await settle(s.ctx);
    expect(s.call('putApprovalPolicy')[1].args[0]).toEqual({ scope: 'chat', id: `agent:${A.id}`, level: null });
  });
});

describe('stored secrets', () => {
  const LIST = [{ agentId: A.id, agentName: 'Ana', name: 'GITHUB_TOKEN', label: 'GitHub', origin: 'github.com', savedAt: Date.now() - 60000 }];
  it('shows names and origins only, deletes after a confirm, follows secrets_changed', async () => {
    const s = setup({ botSecrets: LIST }); act(s.m, 'stored-secrets', s.ctx); await settle(s.ctx);
    const t = s.screen(); expect(t).toContain('Ana · GITHUB_TOKEN'); expect(t).toContain('github.com');
    s.press('d'); expect(s.top().kind).toBe('confirm'); s.press('y'); await settle(s.ctx);
    expect(s.call('deleteBotSecret')[0].args).toEqual([A.id, 'GITHUB_TOKEN']);
    const n = s.call('botSecrets').length; onEvent(s.m, { type: 'secrets_changed' } as any, s.ctx); await settle(s.ctx);
    expect(s.call('botSecrets').length).toBeGreaterThan(n);
  });
  it('says so on an older server (404)', async () => {
    const s = setup({ botSecrets: new ApiError(404, 'not_found', 'Not found') }); act(s.m, 'stored-secrets', s.ctx); await settle(s.ctx);
    expect(s.screen()).toContain('Update Maestro');
  });
});

describe('MCP servers', () => {
  const SRV = { id: 's1', name: 'github', transport: 'stdio', enabled: true, command: 'npx', args: ['-y', 'x'], env: [{ name: 'TOKEN', secret: true }], headers: [], defaultPolicy: 'ask', timeoutSec: 120, agentId: null, status: { state: 'ready' }, tools: [{ name: 'create_issue', exposedName: 'github__create_issue', enabled: true, policy: 'inherit', effectivePolicy: 'ask' }, { name: 'list', exposedName: 'github__list', enabled: false, policy: 'auto', effectivePolicy: 'auto', annotations: { readOnlyHint: true } }] };
  it('lists servers with state and tool counts', async () => {
    const s = setup({ mcpServers: [SRV] }); act(s.m, 'mcp', s.ctx); await settle(s.ctx);
    const t = s.screen(); expect(t).toContain('github'); expect(t).toContain('stdio · ready'); expect(t).toContain('1/2 tools'); expect(t).toContain('all bots');
  });
  it('per-tool: space toggles, p cycles the mode, a enables all', async () => {
    const s = setup({ mcpServers: [SRV], patchMcpTools: {} }); act(s.m, 'mcp', s.ctx); await settle(s.ctx);
    s.press('enter'); await settle(s.ctx);
    expect(s.screen()).toContain('github__create_issue'); expect(s.screen()).toContain('read-only');
    s.press('space'); expect(s.call('patchMcpTools')[0].args).toEqual(['s1', [{ name: 'create_issue', enabled: false }]]);
    s.press('p'); expect(s.call('patchMcpTools')[1].args[1]).toEqual([{ name: 'create_issue', policy: 'ask' }]);
    s.press('a'); expect(s.call('patchMcpTools')[2].args[1]).toEqual([{ name: 'create_issue', enabled: true }, { name: 'list', enabled: true }]);
  });
  it('new server form validates and sends secrets in the body only', async () => {
    const s = setup({ mcpServers: [], createMcp: { id: 's2', name: 'x' } }); act(s.m, 'mcp', s.ctx); await settle(s.ctx);
    s.press('n'); expect(s.top().kind).toBe('form');
    s.press('enter'); expect(s.top().error).toMatch(/name is needed/);
    s.field(0, 'github'); s.field(1, 'ssh'); s.press('enter'); expect(s.top().error).toMatch(/stdio or http/);
    s.field(1, 'stdio'); s.field(2, 'npx'); s.field(3, '-y "@scope/server x"'); s.field(6, 'MODE=fast\n*TOKEN=sekret-123'); s.field(15, '0'); s.press('enter'); expect(s.top().error).toMatch(/Timeout/);
    s.field(15, '60'); s.press('enter'); await settle(s.ctx);
    const body = s.call('createMcp')[0].args[0] as any;
    expect(body).toMatchObject({ name: 'github', transport: 'stdio', command: 'npx', args: ['-y', '@scope/server x'], timeoutSec: 60, agentId: null });
    expect(body.env).toEqual([{ name: 'MODE', value: 'fast' }, { name: 'TOKEN', value: 'sekret-123', secret: true }]);
    expect(s.screen()).not.toContain('sekret-123');
  });
  it('edit leaves a blank secret alone; restart reports the state; delete confirms', async () => {
    const s = setup({ mcpServers: [SRV], patchMcp: {}, restartMcp: { status: { state: 'ready' }, tools: [1, 2] }, deleteMcp: {} }); act(s.m, 'mcp', s.ctx); await settle(s.ctx);
    s.press('e'); expect(s.top().fields[6].value.text).toBe('*TOKEN='); s.press('enter'); await settle(s.ctx);
    expect((s.call('patchMcp')[0].args[1] as any).env).toEqual([{ name: 'TOKEN', secret: true }]);
    s.press('R'); await settle(s.ctx); expect(s.m.toast?.text).toContain('github: ready'); expect(s.m.toast?.text).toContain('2 tools');
    s.press('d'); s.press('y'); await settle(s.ctx); expect(s.call('deleteMcp')[0].args).toEqual(['s1']);
  });
  it('import previews before it creates, and refuses an empty file', async () => {
    const s = setup({ mcpServers: [], importMcp: (_j: unknown, o: any) => (o.dryRun ? { preview: [{ name: 'fs', transport: 'stdio', command: 'npx' }], skipped: [{ name: 'dup', reason: 'exists' }] } : { created: [{}], skipped: [] }) });
    s.ctx.readText = async () => '{"mcpServers":{"fs":{"command":"npx"}}}';
    act(s.m, 'mcp', s.ctx); await settle(s.ctx); s.press('i'); s.field(0, '/tmp/mcp.json'); s.press('enter'); await settle(s.ctx);
    expect(s.top().kind).toBe('confirm'); expect(s.top().body).toContain('+ fs'); expect(s.top().body).toContain('dup: skipped');
    s.press('y'); await settle(s.ctx);
    expect(s.call('importMcp').map((c) => (c.args[1] as any).dryRun)).toEqual([true, undefined]);
  });
  it('helpers: splitArgs and parseKv', () => {
    expect(splitArgs(`a "b c" 'd e' f\\ g`)).toEqual(['a', 'b c', 'd e', 'f\\', 'g']);
    expect(parseKv('A=1\n*B=2\n*C=')).toEqual([{ name: 'A', value: '1' }, { name: 'B', value: '2', secret: true }, { name: 'C', secret: true }]);
    expect(parseKv('=x')).toMatch(/Bad line/);
  });
});

describe('routine triggers', () => {
  const R = { id: 'r1', agentId: A.id, name: 'Inbox', cron: '', prompt: 'p', enabled: true, lastRunAt: null, nextRunAt: null, createdAt: 1 };
  const T = { id: 't1', routineId: 'r1', kind: 'webhook', name: 'gh', enabled: true, trusted: false, maxPayloadChars: 20000, config: { includePayload: true }, filters: { conditions: [{ path: 'ref', op: 'equals', value: 'main' }] }, webhookPath: '/api/hooks/t1', status: { active: true, lastEventAt: Date.now() - 5000, lastOutcome: 'ran' } };
  it('shows "no schedule" for a routine without cron, and T opens its triggers', async () => {
    const s = setup({ routines: [R], triggers: [T] }); s.m.focus = 'chat'; s.press('4'); await settle(s.ctx);
    expect(s.screen()).toContain('no schedule');
    s.press('T');
    const state = adminOverlay(s.m, 'triggers:r1'); expect(state).toBeTruthy(); await settle(s.ctx);
    const t = s.screen(); expect(t).toContain('webhook · gh'); expect(t).toContain('untrusted'); expect(t).toContain('/api/hooks/t1');
  });
  it('palette entry picks one of this bot\'s routines', async () => {
    const s = setup({ routines: [R], triggers: [] }); act(s.m, 'triggers', s.ctx); await settle(s.ctx);
    expect(s.top().kind).toBe('picker'); s.press('enter'); await settle(s.ctx);
    expect(adminOverlay(s.m, 'triggers:r1')).toBeTruthy(); expect(s.screen()).toContain('No triggers');
  });
  it('creates a webhook trigger and shows the secret once, in a detail card', async () => {
    const s = setup({ routines: [R], triggers: [], createTrigger: { trigger: T, secret: 'whsec_abc' } });
    s.m.conn.url = 'http://127.0.0.1:7777/';
    const { openTriggers } = await import('../../src/state/triggers.js'); openTriggers(s.m, s.ctx, 'r1'); await settle(s.ctx);
    s.press('n'); s.press('enter');
    s.field(4, 'bad line'); s.press('enter'); expect(s.top().error).toMatch(/Bad condition/);
    s.field(4, '!action equals closed\nref exists'); s.press('enter'); await settle(s.ctx);
    const [, body] = s.call('createTrigger')[0].args as any[];
    expect(body).toMatchObject({ kind: 'webhook', trusted: false, includePayload: true, maxPayloadChars: 20000 });
    expect(body.filters.conditions).toEqual([{ path: 'action', op: 'equals', value: 'closed', negate: true }, { path: 'ref', op: 'exists' }]);
    expect(s.top().kind).toBe('detail'); expect(s.top().text).toContain('whsec_abc'); expect(s.top().text).toContain('http://127.0.0.1:7777/api/hooks/t1');
  });
  it('file and git forms validate; test, poll, rotate (confirm), delete (confirm), event log', async () => {
    const G = { ...T, id: 't2', kind: 'git', name: '', config: { repo: '/r', branch: 'main', intervalSec: 60 }, webhookPath: undefined };
    const ev = [{ id: 'e1', kind: 'git', outcome: 'ran', summary: 'new commit abc', reason: '', createdAt: Date.now() - 1000, runId: 'run1', preview: 'abc' }];
    const s = setup({ triggers: [T, G], routineEvents: ev, testTrigger: { ok: true }, pollTrigger: {}, rotateTrigger: { secret: 'new-secret' }, deleteTrigger: {}, createTrigger: { trigger: G } });
    const { openTriggers } = await import('../../src/state/triggers.js'); openTriggers(s.m, s.ctx, 'r1'); await settle(s.ctx);
    s.press('t'); expect(s.call('testTrigger')[0].args[0]).toBe('t1');
    s.press('p'); expect(s.call('pollTrigger')).toHaveLength(0); // webhook: refuses
    s.press('R'); expect(s.top().kind).toBe('confirm'); s.press('y'); await settle(s.ctx); expect(s.top().text).toContain('new-secret'); s.press('escape');
    s.press('down'); s.press('p'); expect(s.call('pollTrigger')[0].args[0]).toBe('t2');
    s.press('n'); s.press('down', 'down', 'enter'); s.press('enter'); expect(s.top().error).toMatch(/repository/);
    s.press('escape'); s.press('v'); await settle(s.ctx); expect(s.screen()).toContain('new commit abc');
    s.press('escape'); s.press('d'); s.press('y'); await settle(s.ctx); expect(s.call('deleteTrigger')[0].args).toEqual(['t2']);
    onEvent(s.m, { type: 'routine_event' } as any, s.ctx);
  });
  it('parseConditions', () => {
    expect(parseConditions('a.b contains hello world')).toEqual([{ path: 'a.b', op: 'contains', value: 'hello world' }]);
    expect(parseConditions('a matches')).toMatch(/needs a value/);
    expect(parseConditions('')).toEqual([]);
  });
  it('shows internal event triggers in routines panel, detail overlay, triggers overlay, and event log', async () => {
    const E = { id: 't3', routineId: 'r1', kind: 'event', name: 'on-done', enabled: true, trusted: true, maxPayloadChars: 20000, filters: { events: ['task_completed', 'routine_failed'] }, provenance: 'internal', status: { active: true, lastEventAt: Date.now() - 2000, lastOutcome: 'ran' } };
    const ev = [{ id: 'ev1', kind: 'event', eventType: 'task_completed', provenance: 'internal', outcome: 'ran', summary: 'task #4 completed', reason: '', createdAt: Date.now() - 1000, runId: 'run9', preview: '{"taskId":"t4"}' }];
    const s = setup({ routines: [R], triggers: [E], routineEvents: ev });
    s.m.focus = 'chat'; s.press('4'); await settle(s.ctx);
    const panel = s.screen();
    expect(panel).toContain('event: task_completed, routine_failed (internal)');
    s.press('enter');
    expect(s.top().kind).toBe('detail');
    expect(s.top().text).toContain('**Triggers**');
    expect(s.top().text).toContain('task_completed, routine_failed');
    expect(s.top().text).toContain('provenance: internal');
    s.press('escape'); s.press('T'); await settle(s.ctx);
    const trigScreen = s.screen();
    expect(trigScreen).toContain('event · on-done');
    expect(trigScreen).toContain('task_completed, routine_failed');
    expect(trigScreen).toContain('internal');
    s.press('v'); await settle(s.ctx);
    expect(s.screen()).toContain('event:task_completed');
    expect(s.screen()).toContain('internal');
    s.press('enter');
    expect(s.top().kind).toBe('detail');
    expect(s.top().text).toContain('Event type: task_completed');
    expect(s.top().text).toContain('Provenance: internal');
  });
  it('creates and edits internal event triggers with filters.events validation', async () => {
    const E = { id: 't3', routineId: 'r1', kind: 'event', name: 'watch', enabled: true, trusted: true, maxPayloadChars: 20000, filters: { events: ['task_completed'] }, provenance: 'internal', status: { active: true } };
    const s = setup({ routines: [R], triggers: [E], createTrigger: { trigger: E }, patchTrigger: E });
    const { openTriggers } = await import('../../src/state/triggers.js'); openTriggers(s.m, s.ctx, 'r1'); await settle(s.ctx);
    // Create via picker 4th item (Internal event)
    s.press('n'); s.press('down', 'down', 'down', 'enter');
    expect(s.top().kind).toBe('form');
    s.press('enter'); expect(s.top().error).toMatch(/at least one event type/i);
    s.field(1, 'bogus_event'); s.press('enter'); expect(s.top().error).toMatch(/Unknown event type/);
    s.field(0, 'after-approval');
    s.field(1, 'message_received, approval_decided, message_received');
    s.press('enter'); await settle(s.ctx);
    const [, createBody] = s.call('createTrigger')[0].args as any[];
    expect(createBody).toMatchObject({ kind: 'event', name: 'after-approval', trusted: true, filters: { events: ['message_received', 'approval_decided'] } });
    // Edit existing internal event trigger
    s.press('e');
    expect(s.top().kind).toBe('form');
    s.field(1, 'task_completed, routine_failed');
    s.press('enter'); await settle(s.ctx);
    const [patchId, patchBody] = s.call('patchTrigger')[0].args as any[];
    expect(patchId).toBe('t3');
    expect(patchBody.kind).toBeUndefined();
    expect(patchBody.filters.events).toEqual(['task_completed', 'routine_failed']);
  });
  it('labels internal event triggers in routine run transcript messages and approvals', () => {
    expect(viaLabel({ via: { kind: 'internal_event', eventType: 'task_completed' } })).toBe('internal event (task_completed)');
    expect(viaLabel({ via: { kind: 'event', eventType: 'routine_failed' } })).toBe('internal event (routine_failed)');
    expect(isOutsideEvent({ via: { kind: 'internal_event' } })).toBe(false);
    expect(routineRunLabel({ triggerKind: 'event', eventType: 'approval_decided', provenance: 'internal' })).toBe('event:approval_decided (internal)');
    expect(routineRunLabel({ via: { kind: 'internal_event', eventType: 'message_received' } })).toBe('event:message_received (internal)');
    expect(routineRunLabel({ kind: 'routine_prompt' })).toBeNull();
    const s = setup();
    const thread = `agent:${A.id}`;
    s.m.threads[thread] = {
      ...(s.m.threads[thread] ?? { hasMore: false, oldestId: null, loading: false, running: false, scroll: 0 }),
      loaded: true,
      messages: [
        { id: 'm1', threadId: thread, agentId: A.id, role: 'user', content: 'run triage', createdAt: Date.now() - 2000, meta: { kind: 'routine_prompt', triggerKind: 'event', eventType: 'task_completed', provenance: 'internal' } },
        { id: 'm2', threadId: thread, agentId: A.id, role: 'assistant', content: 'triaged', createdAt: Date.now() - 1000, meta: { kind: 'routine_result', triggerKind: 'event', eventType: 'routine_failed', provenance: 'internal' } },
      ],
    };
    const scr = s.screen();
    expect(scr).toContain('Routine prompt · event:task_completed (internal)');
    expect(scr).toContain('Routine finished · event:routine_failed (internal)');
  });
});

describe('usage chart and prices', () => {
  const days = Array.from({ length: 10 }, (_, i) => ({ date: `2026-11-${String(20 + i)}`, tokens: i * 1000, usd: i / 2, calls: i }));
  const USAGE = { today: { tokens: 1, usd: 0.1, calls: 1 }, month: { tokens: 9000, usd: 2.5, calls: 9 }, byBot: [{ agentId: A.id, name: 'Ana', tokens: 9000, usd: 2.5, calls: 9 }], byDay: days, caps: {}, prices: { sonnet: [3, 15] } };
  it('chartLines scales bars to the maximum and labels the axis', () => {
    const c = chartLines(days, 'usd', 40, 4);
    expect(c).toHaveLength(5); expect(c[0]).toContain('$4.50'); expect(c[0].trimEnd().endsWith('█')).toBe(true); expect(c[4]).toContain('11-20'); expect(c[4]).toContain('11-29');
    expect(chartLines(days, 'tokens', 40, 2)[0]).toContain('9.0k');
    expect(chartLines([], 'usd', 40, 4)).toEqual(['No usage in this period.']);
    expect(chartLines(days, 'usd', 40, 4, true).join('')).not.toMatch(/[▁-█]/);
    expect(sparkline(days, 'usd', 5)).toHaveLength(5);
    expect(chartLines(days.map((d) => ({ ...d, usd: 0 })), 'usd', 40, 3).join('')).toContain('0');
  });
  it('chartLines avoids duplicate labels for single-day and zero-cost periods', () => {
    const singleZero = chartLines([{ date: '2026-12-26', tokens: 42_000, usd: 0 }], 'usd', 40, 4);
    expect(singleZero).toHaveLength(5);
    const dateLine = singleZero[4];
    expect(dateLine.match(/12-26/g)).toHaveLength(1);
    const axisLabels = singleZero.slice(0, 4).map((l) => l.slice(0, 7).trim()).filter(Boolean);
    expect(axisLabels).toEqual(['$0.00']);

    const singleZeroTokens = chartLines([{ date: '2026-12-26', tokens: 0, usd: 0 }], 'tokens', 40, 3);
    expect(singleZeroTokens.slice(0, 3).map((l) => l.slice(0, 7).trim()).filter(Boolean)).toEqual(['0']);
    expect(singleZeroTokens[3].match(/12-26/g)).toHaveLength(1);
  });
  it('the overlay explains CLI token overhead, draws the chart, m switches the metric, d the range', async () => {
    const s = setup({ usage: USAGE }); act(s.m, 'usage', s.ctx); await settle(s.ctx);
    expect(s.screen()).toContain('CLI totals include CLI system prompts, tools, and cached context.');
    expect(s.screen()).toContain('by cost'); expect(s.screen()).toMatch(/[▁-█]{5}/);
    s.press('m'); expect(s.screen()).toContain('by tokens');
    s.press('d'); await settle(s.ctx); expect(s.call('usage').at(-1)!.args).toEqual([90]);
    s.press('d'); await settle(s.ctx); expect(s.call('usage').at(-1)!.args).toEqual([7]);
  });
  it('edits the price table: add (validated), edit, delete', async () => {
    const s = setup({ usage: USAGE, setPrices: {} }); act(s.m, 'prices', s.ctx); await settle(s.ctx);
    expect(s.screen()).toContain('sonnet'); expect(s.screen()).toContain('$3 in · $15 out');
    s.press('n'); s.field(0, 'haiku'); s.field(1, 'x'); s.press('enter'); expect(s.top().error).toMatch(/numbers/);
    s.field(1, '1'); s.field(2, '5'); s.press('enter'); await settle(s.ctx);
    expect(s.call('setPrices')[0].args[0]).toEqual({ sonnet: [3, 15], haiku: [1, 5] });
    s.press('enter'); s.field(0, '4'); s.press('enter'); await settle(s.ctx);
    expect(s.call('setPrices')[1].args[0]).toMatchObject({ sonnet: [4, 15] });
    s.press('d'); s.press('y'); await settle(s.ctx); expect(s.call('setPrices')[2].args[0]).toEqual({});
  });
});

describe('bot export and import', () => {
  it('exports with options to a new file and never prints a secret', async () => {
    const written: string[] = []; const s = setup({ exportAgent: Buffer.from('zipbytes') });
    s.ctx.writeBytes = async (p) => { written.push(p); return `/abs/${p}`; };
    act(s.m, 'export-bot', s.ctx); expect(s.top().fields[0].value.text).toBe('./ana.bot.zip');
    s.field(2, 'y'); s.press('enter'); await settle(s.ctx);
    expect(s.call('exportAgent')[0].args).toEqual([A.id, { memory: true, history: true, workspace: false }]); expect(written).toEqual(['./ana.bot.zip']);
    expect(s.m.toast?.text).toContain('/abs/./ana.bot.zip');
  });
  it('an existing file is not overwritten (EEXIST) and the form says so', async () => {
    const s = setup({ exportAgent: Buffer.from('z') }); s.ctx.writeBytes = async () => { throw new Error('EEXIST: file already exists'); };
    act(s.m, 'export-bot', s.ctx); s.press('enter'); await settle(s.ctx); expect(s.top().error).toMatch(/exists/);
  });
  it('import dry-runs, shows the plan, and only then creates', async () => {
    const s = setup({ importAgent: (_b: unknown, o: any) => (o.dryRun ? { ok: true, plan: { kind: 'maestro', name: 'Zed', skills: ['a', 'b'], memories: 3, warnings: [] } } : { ok: true, agent: agent('Zed') }) });
    s.ctx.readBytes = async () => Buffer.from('PK');
    act(s.m, 'import-bot', s.ctx); s.press('enter'); expect(s.top().error).toMatch(/Give the file/);
    s.field(0, '~/zed.bot.zip'); s.field(4, 'n'); s.press('enter'); await settle(s.ctx);
    expect(s.top().kind).toBe('confirm'); expect(s.top().body).toContain('skills: 2 (a, b)'); expect(s.top().body).toContain('memories: 3');
    expect(s.call('importAgent')).toHaveLength(1); s.press('y'); await settle(s.ctx);
    expect(s.call('importAgent')[1].args[1]).toEqual({ name: undefined, memory: true, history: false, workspace: false });
    expect(s.m.agents.some((a) => a.name === 'Zed')).toBe(true);
  });
  it('a missing file stays in the form with a message', async () => {
    const s = setup(); act(s.m, 'import-bot', s.ctx); s.field(0, '/nope.zip'); s.press('enter'); await settle(s.ctx);
    expect(s.top().kind).toBe('form'); expect(s.top().error).toMatch(/Can't read/);
  });
  it('planLines is generic', () => expect(planLines({ kind: 'x', skills: [], memories: 0, mcpServers: 2, files: { a: 1 }, warnings: ['w'] })).toEqual(['kind: x', 'mcp servers: 2', 'files: a 1', 'warnings: 1 (w)']));
});

describe('approval via labels', () => {
  it('names outside events and bots', () => {
    expect(viaLabel({ via: { kind: 'external_event', fromAgentName: 'an outside event (routine trigger)' } })).toBe('an outside event (routine trigger)');
    expect(viaLabel({ via: { kind: 'external_event' } })).toContain('outside event');
    expect(viaLabel({ via: { kind: 'agent_message', fromAgentName: 'Bo' } })).toBe('a message from Bo');
    expect(viaLabel({ via: { kind: 'agent_reply', fromAgentName: 'Bo' } })).toBe('a reply from Bo');
    expect(viaLabel({ via: { kind: 'something_new' } })).toBe('something new'); expect(viaLabel({})).toBe('');
  });
  it('shows on the approval bar and in the list', () => {
    const s = setup(); s.m.approvals = [{ id: 'ap1', agentId: A.id, threadId: `agent:${A.id}`, tool: 'shell', args: { command: 'ls' }, reason: 'needs ok', createdAt: Date.now(), expiresAt: Date.now() + 60000, via: { kind: 'external_event', fromAgentName: 'an outside event (routine trigger)', agentMessageId: 'e1' } } as any];
    expect(s.screen()).toContain('via an outside event'); s.press('ctrl+p'); expect(s.screen()).toContain('via an outside event');
  });
});

describe('every new overlay fits 80 columns', () => {
  const lines80 = (t: string) => t.split('\n').every((l) => [...l].length <= 80);
  it('policy, secrets, mcp, triggers, prices, usage chart, rooms picker render inside 80x24', async () => {
    const USAGE = { today: { tokens: 1, usd: 0.1, calls: 1 }, month: { tokens: 9, usd: 2, calls: 9 }, byBot: [{ agentId: A.id, name: 'Ana', tokens: 9, usd: 2, calls: 9 }], byDay: Array.from({ length: 30 }, (_, i) => ({ date: `2026-11-${String(1 + i).padStart(2, '0')}`, tokens: i * 10, usd: i / 3 })), caps: {}, prices: { sonnet: [3, 15] } };
    const R = { id: 'r1', agentId: A.id, name: 'Inbox', cron: '', prompt: 'p', enabled: true, lastRunAt: null, nextRunAt: null, createdAt: 1 };
    const cases: [string, () => void, string][] = [
      ['policy', () => {}, 'Level: Balanced'], ['stored-secrets', () => {}, 'GITHUB'], ['mcp', () => {}, 'github'], ['prices', () => {}, 'sonnet'], ['usage', () => {}, 'by cost'],
    ];
    for (const [id, , want] of cases) {
      const s = setup({ botSecrets: [{ agentId: A.id, agentName: 'Ana', name: 'GITHUB_TOKEN', origin: 'github.com' }], mcpServers: [{ id: 's1', name: 'github', transport: 'stdio', enabled: true, status: { state: 'ready' }, tools: [] }], usage: USAGE, routines: [R], triggers: [] }, { cols: 80, rows: 24 });
      act(s.m, id, s.ctx); await settle(s.ctx);
      const t = s.screen(); expect(t, id).toContain(want); expect(lines80(t), id).toBe(true);
    }
    const s = setup({ triggers: [{ id: 't1', kind: 'file', enabled: true, trusted: true, config: { paths: ['/a/very/long/path/that/goes/on/and/on/and/on/forever/and/ever'] }, filters: {}, status: {} }] }, { cols: 80, rows: 24 });
    const { openTriggers } = await import('../../src/state/triggers.js'); openTriggers(s.m, s.ctx, 'r1'); await settle(s.ctx);
    expect(lines80(s.screen())).toBe(true); expect(s.screen()).toContain('file');
    const r = setup({}, { cols: 80, rows: 24 }); const { memberPicker } = await import('../../src/state/rooms.js'); memberPicker(r.m, r.ctx);
    expect(r.screen()).toContain('Ana'); expect(lines80(r.screen())).toBe(true);
  });
});

describe('rooms: member picker, hop limit, unread', () => {
  const NOW = Date.now();
  const ROOM = { id: 'r1', name: 'Trip', leadAgentId: null, maxHops: 3, memberIds: [A.id], createdAt: 1, updatedAt: NOW };
  const rmsg = (o: Record<string, unknown>) => ({ id: `m${Math.random()}`, roomId: 'r1', author: 'bot', agentId: B.id, authorName: 'Bo', content: 'yo', meta: null, createdAt: NOW + 1, ...o });
  it('picker edits members and lead of an existing room (m)', async () => {
    const s = setup({ rooms: [ROOM], updateRoom: ROOM }); s.m.rooms = [ROOM as any]; s.press('M'); await settle(s.ctx);
    s.press('m'); expect(s.screen()).toContain('Members of Trip'); expect(s.screen()).toContain('1 member');
    s.press('down'); s.press('space'); s.press('l'); expect(s.screen()).toContain('2 members'); expect(s.screen()).toContain('lead Bo');
    s.press('enter'); await settle(s.ctx);
    expect(s.call('updateRoom')[0].args).toEqual(['r1', { memberIds: [A.id, B.id], leadAgentId: B.id }]);
  });
  it('picker refuses an empty group; "a" selects everyone', async () => {
    const s = setup({ rooms: [ROOM] }); s.m.rooms = [ROOM as any]; s.press('M'); await settle(s.ctx);
    s.press('m'); s.press('space'); s.press('enter'); expect(s.screen()).toContain('Pick at least one bot'); expect(s.call('updateRoom')).toHaveLength(0);
    s.press('a'); expect(s.screen()).toContain('2 members');
  });
  it('a new group with empty Members opens the picker, then creates with the hop limit', async () => {
    const s = setup({ rooms: [], createRoom: { ...ROOM, id: 'r9' }, roomMessages: { room: ROOM, messages: [], typing: [] } }); s.press('M'); await settle(s.ctx);
    s.press('n'); s.field(0, 'Dinner'); s.field(2, '11'); s.press('enter'); expect(s.top().error).toMatch(/0 to 10/);
    s.field(2, '5'); s.press('enter'); expect(s.screen()).toContain('New group: Dinner');
    s.press('space'); s.press('enter'); await settle(s.ctx);
    expect(s.call('createRoom')[0].args[0]).toEqual({ memberIds: [A.id], leadAgentId: null, name: 'Dinner', maxHops: 5 });
  });
  it('hop limit is edited in the group form and sent as maxHops', async () => {
    const s = setup({ rooms: [ROOM], updateRoom: ROOM }); s.m.rooms = [ROOM as any]; s.press('M'); await settle(s.ctx);
    s.press('e'); expect(s.top().fields[2].value.text).toBe('3'); s.field(2, '0'); s.press('enter'); await settle(s.ctx);
    expect((s.call('updateRoom')[0].args[1] as any).maxHops).toBe(0);
  });
  it('counts replies you have not seen, clears on opening, and ignores your own and system notes', async () => {
    const s = setup({ rooms: [ROOM], roomMessages: { room: ROOM, messages: [rmsg({})], typing: [] } });
    s.m.rooms = [ROOM as any]; s.m.local.lastRead['room:r1'] = NOW - 1000; s.m.roomSeeded.clear();
    const { loadRooms } = await import('../../src/state/rooms.js'); loadRooms(s.m, s.ctx); await settle(s.ctx);
    expect(s.m.roomUnread).toEqual({ r1: 1 }); expect(commands(s.m).find((c) => c.id === 'rooms')!.label).toContain('1 new');
    onEvent(s.m, { type: 'room_message', message: rmsg({ author: 'user', agentId: null }) } as any, s.ctx);
    onEvent(s.m, { type: 'room_message', message: rmsg({ author: 'system', agentId: null }) } as any, s.ctx);
    expect(s.m.roomUnread.r1).toBe(1);
    onEvent(s.m, { type: 'room_message', message: rmsg({ createdAt: NOW + 5 }) } as any, s.ctx); expect(s.m.roomUnread.r1).toBe(2);
    s.press('M'); await settle(s.ctx); expect(s.screen()).toContain('(2) Trip');
    s.press('enter'); await settle(s.ctx); expect(s.m.roomUnread.r1).toBeUndefined();
    onEvent(s.m, { type: 'room_message', message: rmsg({ createdAt: NOW + 9 }) } as any, s.ctx); expect(s.m.roomUnread.r1).toBeUndefined();
    expect(s.m.local.lastRead['room:r1']).toBeGreaterThanOrEqual(NOW + 9);
  });
  it('a room seen for the first time starts at zero (no flood), and deleted rooms are forgotten', async () => {
    const s = setup({ rooms: [ROOM] }); s.m.rooms = [ROOM as any]; s.m.roomUnread = { gone: 4 }; s.m.local.lastRead['room:gone'] = 1;
    const { loadRooms } = await import('../../src/state/rooms.js'); loadRooms(s.m, s.ctx); await settle(s.ctx);
    expect(s.m.roomUnread).toEqual({}); expect(s.m.local.lastRead['room:r1']).toBe(NOW); expect(s.m.local.lastRead['room:gone']).toBeUndefined();
  });
});
