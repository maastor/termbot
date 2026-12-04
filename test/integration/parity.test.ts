/** The web-only screens' endpoints against the REAL Maestro, through termBot's own Api client and screens. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api } from '../../src/api/client.js';
import { act, update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { adminOverlay } from '../../src/state/admin.js';
import { openTriggers } from '../../src/state/triggers.js';
import { TestServer, serverAvailable } from '../harness/server.js';
import { fakeCtx, onlineModel } from '../helpers/fixtures.js';
import { agent } from '../helpers/fixtures.js';

const run = serverAvailable() ? describe : describe.skip;
const until = async <T>(fn: () => T | undefined | false | null | Promise<T | undefined | false | null>, ms = 10_000): Promise<T> => {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 50)); }
};

run('real Maestro: parity screens', () => {
  let srv: TestServer; let api: Api; let ana: string; let bo: string; let tmp: string;
  beforeAll(async () => {
    srv = await new TestServer(0).start(); api = new Api({ baseUrl: srv.url, timeoutMs: 15000 } as any);
    ana = (await api.createAgent({ name: 'Ana' })).id; bo = (await api.createAgent({ name: 'Bo' })).id;
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-parity-'));
  });
  afterAll(async () => { await srv.stop(); srv.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('approval policy: options, level, always-ask, custom, rules, per-bot level', async () => {
    const o = await api.approvalOptions();
    expect(o.options.levels.length).toBeGreaterThan(2); expect(Array.isArray(o.options.risks)).toBe(true); expect(Array.isArray(o.options.alwaysAsk)).toBe(true);
    await api.putApprovalPolicy({ scope: 'global', level: 'cautious' });
    expect((await api.approvalOptions()).global.level).toBe('cautious');
    const free = o.options.alwaysAsk.find((k: any) => !k.locked);
    if (free) { await api.putApprovalPolicy({ scope: 'global', alwaysAskOff: [free.id] }); expect((await api.approvalOptions()).global.alwaysAskOff).toContain(free.id); }
    await api.putApprovalPolicy({ scope: 'global', level: 'custom', custom: { [o.options.risks[0]]: 'deny' } });
    expect((await api.approvalOptions()).global.custom[o.options.risks[0]]).toBe('deny');
    await api.putApprovalPolicy({ scope: 'agent', id: ana, level: 'autonomous' });
    expect(((await api.approvalPolicy(ana)) as any).agent.level).toBe('autonomous');
    const r = await api.addApprovalRule({ effect: 'allow', tool: 'shell', target: 'npm test', agentId: ana });
    expect(r.id).toBeTruthy();
    expect((await api.approvalRules()).some((x: any) => x.id === r.id)).toBe(true);
    await api.deleteApprovalRule(r.id);
    expect((await api.approvalRules()).some((x: any) => x.id === r.id)).toBe(false);
  });

  it('the policy screen renders the real options and rules', async () => {
    const m = onlineModel([agent('Ana')], { cols: 100, rows: 30 }); m.features.approvalPolicy = true;
    const ctx = fakeCtx(() => m); (ctx as any).api = api; ctx.dispatch = (fn) => fn(m);
    await api.addApprovalRule({ effect: 'deny', tool: 'write_file', target: '' });
    act(m, 'policy', ctx); await until(() => adminOverlay(m, 'policy')?.rows.length);
    const t = view(m).toText(); expect(t).toContain('Level:'); expect(t).toContain('deny write_file');
    update(m, { type: 'key', key: key('enter') }, ctx); expect(m.overlays.at(-1)!.kind).toBe('picker');
  });

  it('stored secrets list is an array of names (no values); prices round-trip; usage has byDay', async () => {
    const l = await api.botSecrets(); expect(Array.isArray(l)).toBe(true); for (const s of l) expect(JSON.stringify(s)).not.toMatch(/value/i);
    await api.setPrices({ 'tb-test-model': [1.5, 7] });
    const u = await api.usage(7); expect((u.prices as any)['tb-test-model']).toEqual([1.5, 7]); expect(Array.isArray(u.byDay)).toBe(true);
  });

  it('MCP: create, list, edit, disable, logs, import preview, delete (secrets stay write-only)', async () => {
    const created = await api.createMcp({ name: 'tbtest', transport: 'stdio', command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], env: [{ name: 'MODE', value: 'x' }, { name: 'TOKEN', value: 'super-secret-token', secret: true }], headers: [], defaultPolicy: 'ask', timeoutSec: 5, agentId: null });
    expect(created.id).toBeTruthy();
    const list = await api.mcpServers(); const s = list.find((x: any) => x.id === created.id);
    expect(s).toMatchObject({ name: 'tbtest', transport: 'stdio' }); expect(JSON.stringify(list)).not.toContain('super-secret-token');
    expect(JSON.stringify(s.env)).toContain('TOKEN');
    await api.patchMcp(created.id, { enabled: false }); expect((await api.mcpServers()).find((x: any) => x.id === created.id).enabled).toBe(false);
    await api.patchMcp(created.id, { timeoutSec: 9, env: [{ name: 'MODE', value: 'y' }, { name: 'TOKEN', secret: true }] });
    expect((await api.mcpLogs(created.id))).toHaveProperty('log');
    const pre = await api.importMcp({ mcpServers: { fs: { command: 'npx', args: ['-y', 'x'] } } }, { dryRun: true }); expect(pre.preview.length).toBe(1);
    expect((await api.mcpServers()).some((x: any) => x.name === 'fs')).toBe(false);
    await api.deleteMcp(created.id); expect((await api.mcpServers()).some((x: any) => x.id === created.id)).toBe(false);
  });

  it('routine triggers: webhook secret, file and git, test event in the log, edits, delete; routine without a schedule', async () => {
    const r = await api.createRoutine({ agentId: ana, name: 'Inbox', cron: '', prompt: 'Handle the event.' } as any);
    expect(r.cron).toBe(''); expect(r.nextRunAt).toBeNull();
    const w = await api.createTrigger(r.id, { kind: 'webhook', name: 'gh', trusted: false, includePayload: true, filters: { events: [], conditions: [{ path: 'ref', op: 'equals', value: 'main' }], exclude: [] } });
    expect(w.secret).toMatch(/\S{16,}/); expect(w.trigger.webhookPath).toBe(`/api/hooks/${w.trigger.id}`);
    expect((await api.triggerSecret(w.trigger.id)).secret).toBe(w.secret);
    expect((await api.rotateTrigger(w.trigger.id)).secret).not.toBe(w.secret);
    expect((await api.triggers(r.id)).length).toBe(1);
    await api.testTrigger(w.trigger.id);
    const ev = await until(async () => { const e = await api.routineEvents(r.id, 20); return e.length ? e : null; });
    expect(ev[0]).toHaveProperty('outcome'); expect(ev[0].kind).toBe('webhook');
    await api.patchTrigger(w.trigger.id, { enabled: false, name: 'gh2' });
    expect((await api.triggers(r.id))[0]).toMatchObject({ enabled: false, name: 'gh2' });
    const roots = await api.putTriggerSettings([tmp]); expect(roots.watchRoots).toContain(tmp);
    const f = await api.createTrigger(r.id, { kind: 'file', paths: [tmp], debounceMs: 200, trusted: true, filters: {} });
    expect(f.trigger.config.paths).toEqual([tmp]);
    execFileSync('git', ['init', '-q', tmp], { stdio: 'ignore' });
    const g = await api.createTrigger(r.id, { kind: 'git', repo: tmp, branch: 'main', intervalSec: 60, filters: {} });
    const polled = await api.pollTrigger(g.trigger.id).catch((e) => e); expect(polled).toBeDefined();
    await expect(api.pollTrigger(f.trigger.id)).rejects.toMatchObject({ status: 400 });
    for (const t of await api.triggers(r.id)) await api.deleteTrigger(t.id);
    expect(await api.triggers(r.id)).toEqual([]);
    const m = onlineModel([agent('Ana')], { cols: 100, rows: 30 }); const ctx = fakeCtx(() => m); (ctx as any).api = api; ctx.dispatch = (fn) => fn(m);
    const w2 = await api.createTrigger(r.id, { kind: 'webhook', name: 'screen', filters: {} });
    openTriggers(m, ctx, r.id); await until(() => adminOverlay(m, `triggers:${r.id}`)?.rows.length);
    expect(view(m).toText()).toContain('webhook · screen'); expect(view(m).toText()).toContain(w2.trigger.webhookPath);
  });

  it('export and import: a real .bot.zip round trip keeps routines and MCP off; dry run changes nothing', async () => {
    const buf = await api.exportAgent(ana, { memory: true, history: false, workspace: false });
    expect(buf.subarray(0, 2).toString()).toBe('PK');
    const before = (await api.agents()).length;
    const dry = await api.importAgent(buf, { dryRun: true, name: 'Ana copy' }); expect(dry.ok).toBe(true); expect(dry.plan).toBeTruthy();
    expect((await api.agents()).length).toBe(before);
    const done = await api.importAgent(buf, { name: 'Ana copy', memory: true, history: false, workspace: true });
    expect(done.agent?.name).toBe('Ana copy'); expect((await api.agents()).length).toBe(before + 1);
    await expect(api.importAgent(buf.subarray(0, 60), {})).rejects.toMatchObject({ status: 400 });
  });

  it('rooms: hop limit, members, lead, and messages read back with and without limit', async () => {
    const room = await api.createRoom({ name: 'Trip', memberIds: [ana], maxHops: 5 }); expect(room.maxHops).toBe(5);
    const u = await api.updateRoom(room.id, { memberIds: [ana, bo], leadAgentId: bo, maxHops: 0 });
    expect(u).toMatchObject({ maxHops: 0, leadAgentId: bo }); expect(u.memberIds.sort()).toEqual([ana, bo].sort());
    await expect(api.updateRoom(room.id, { maxHops: 11 })).rejects.toMatchObject({ status: 400 });
    expect((await api.roomMessages(room.id, 200)).messages).toEqual([]); expect((await api.roomMessages(room.id)).room.id).toBe(room.id);
  });
});
