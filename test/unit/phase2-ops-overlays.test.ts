import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import { key, printable } from '../../src/term/input.js';
import { act, onHealth, update } from '../../src/state/update.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Ana');

function setup(responses: Record<string, unknown> = {}, o: { cols?: number; rows?: number; scheduledBackups?: boolean } = {}) {
  const m = onlineModel([A], { open: A.id, cols: o.cols ?? 80, rows: o.rows ?? 24 });
  Object.assign(m.features, { identity: true, scheduledBackups: o.scheduledBackups ?? true });
  m.focus = 'bots';
  const ctx = fakeCtx(() => m, responses);
  const press = (...ids: string[]) => {
    for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx);
  };
  const top = () => m.overlays[m.overlays.length - 1] as any;
  const field = (i: number, text: string) => { top().fields[i].value = { text, cursor: text.length }; };
  const call = (n: string) => ctx.calls.filter((c) => c.name === n);
  return { m, ctx, press, top, field, call, screen: () => view(m).toText() };
}

describe('Slice 4: Backups & restore (M-5, M-8, M-9, feature detection)', () => {
  const SCHED = {
    schedule: { enabled: true, cadence: 'daily', time: '03:00', weekday: 0, keep: 7, includeWorkspace: true },
    status: { lastRunAt: Date.now() - 60_000, lastStatus: 'ok', lastFile: 'maestro-scheduled-20261213-030000.tar.gz', lastError: null },
    nextRunAt: Date.now() + 3600_000,
    running: false,
  };
  const LIST = {
    dir: '/tmp/backups',
    backups: [
      { name: 'maestro-scheduled-20261213-030000.tar.gz', size: 4096, mtime: Date.now() - 60_000, kind: 'scheduled' },
      { name: 'bad\u202Ename\x1b[31m.tar.gz', size: 1024, mtime: Date.now() - 120_000, kind: 'manual' },
    ],
  };

  it('detects scheduled-backups feature from /api/health', () => {
    const s = setup({}, { scheduledBackups: false });
    onHealth(s.m, { ok: true, version: '0.2.0', uptimeSec: 1, schemaVersion: 1, provider: 'mock', model: 'mock', checks: {}, features: ['scheduled-backups'] }, s.ctx);
    expect(s.m.features.scheduledBackups).toBe(true);
  });

  it('renders at 80x24, edits schedule, runs backup, deletes after danger confirm, strips bidi/ANSI', async () => {
    const s = setup({
      backupSchedule: SCHED,
      backups: LIST,
      putBackupSchedule: SCHED,
      runBackupNow: { ok: true, backup: LIST.backups[0], pruned: [] },
      deleteBackupFile: { ok: true, deleted: LIST.backups[0].name },
    });
    act(s.m, 'backups', s.ctx); await settle(s.ctx);
    const frame = s.screen();
    expect(frame.split('\n')).toHaveLength(24);
    for (const ln of frame.split('\n')) expect(ln.length).toBeLessThanOrEqual(80);
    expect(frame).toContain('Backups & restore');
    expect(frame).toContain('Daily 03:00 (keep 7, +ws)');
    expect(frame).toContain('Scheduled backups: on');
    expect(frame).toContain('maestro-scheduled-20261213-030000.tar.gz  4.0 KB');
    expect(frame).not.toContain('scheduled · 4.0 KB');
    expect(frame).not.toContain('\u202E');
    expect(frame).not.toContain('\x1b[');

    // Edit schedule
    s.press('enter');
    expect(s.top().kind).toBe('form');
    s.field(4, '999'); s.press('enter');
    expect(s.top().error).toMatch(/1\.\.90/);
    s.field(4, '14'); s.press('enter'); await settle(s.ctx);
    expect(s.call('putBackupSchedule')[0].args[0]).toMatchObject({ keep: 14, enabled: true });

    // Run backup now
    s.press('b'); await settle(s.ctx);
    expect(s.call('runBackupNow')).toHaveLength(1);

    // Delete saved backup (row 1) -> danger confirm
    s.press('down', 'd');
    expect(s.top().kind).toBe('confirm');
    expect(s.top().danger).toBe(true);
    s.press('y'); await settle(s.ctx);
    expect(s.call('deleteBackupFile')[0].args).toEqual([LIST.backups[0].name]);
  });

  it('downloads backup without secrets=1 and enforces mandatory dryRun=1 before restore (M-5, M-9)', async () => {
    const s = setup({
      backupSchedule: SCHED,
      backups: LIST,
      downloadBackup: Buffer.from('gzip-bytes'),
      restoreBackup: {
        ok: true, dryRun: true,
        manifest: { appVersion: '0.2.0', schemaVersion: 1, createdAt: '2026-12-13T03:00:00Z', includes: { workspace: true }, counts: { agents: 2, messages: 10 } },
        files: 5, bytes: 2048, secrets: 0,
      },
    });
    s.ctx.writeBytes = async (p) => `/tmp/${p}`;
    s.ctx.readBytes = async () => Buffer.from('gzip-archive');

    act(s.m, 'backups', s.ctx); await settle(s.ctx);
    // Download
    s.press('w');
    expect(s.top().kind).toBe('form');
    s.press('enter'); await settle(s.ctx);
    expect(s.call('downloadBackup')[0].args[0]).toEqual({ workspace: true });

    // Restore: must call dryRun=true first; cancel sends zero dryRun=false
    s.press('R');
    expect(s.top().kind).toBe('form');
    s.field(0, './backup.tar.gz');
    s.press('enter'); await settle(s.ctx);
    expect(s.call('restoreBackup')).toHaveLength(1);
    expect(s.call('restoreBackup')[0].args[1]).toBe(true);
    expect(s.top().kind).toBe('confirm');
    expect(s.top().danger).toBe(true);
    expect(s.screen()).toContain('agents: 2');
    s.press('n'); await settle(s.ctx);
    expect(s.call('restoreBackup')).toHaveLength(1);

    // Confirm -> sends dryRun=false
    s.press('enter'); await settle(s.ctx);
    s.press('y'); await settle(s.ctx);
    expect(s.call('restoreBackup')).toHaveLength(3);
    expect(s.call('restoreBackup')[2].args[1]).toBe(false);
  });

  it('degrades gracefully on older Maestro without scheduled-backups feature', async () => {
    const s = setup({}, { scheduledBackups: false });
    act(s.m, 'backups', s.ctx); await settle(s.ctx);
    expect(s.screen()).toContain('Manual backups only');
    s.press('b');
    expect(s.m.toast?.text).toMatch(/Update Maestro/);
  });

  it('skips confirm when Restore form is cancelled while dryRun=1 is in-flight', async () => {
    let resolveDry!: (v: unknown) => void;
    const s = setup({
      backupSchedule: SCHED,
      backups: LIST,
      restoreBackup: () => new Promise((r) => { resolveDry = r; }),
    });
    s.ctx.readBytes = async () => Buffer.from('gzip-archive');
    act(s.m, 'backups', s.ctx); await settle(s.ctx);
    s.press('R');
    expect(s.top().kind).toBe('form');
    s.field(0, './backup.tar.gz');
    s.press('enter');
    await Promise.resolve();
    await Promise.resolve();
    // Cancel restore form while dryRun=1 is in-flight
    s.press('escape');
    expect(s.top().kind).toBe('admin');
    resolveDry({
      ok: true, dryRun: true,
      manifest: { appVersion: '0.2.0', schemaVersion: 1, createdAt: '2026-12-13T03:00:00Z', includes: {}, counts: {} },
      files: 1, bytes: 100, secrets: 0,
    });
    await settle(s.ctx);
    expect(s.top().kind).toBe('admin');
  });
});

describe('Slice 4: Computers text-only overlay (M-5 masked secrets)', () => {
  const COMP = {
    id: 'c1', name: 'dev-ssh', backend: 'ssh',
    status: { state: 'stopped', detail: 'idle' },
    config: { host: '10.0.0.5', user: 'ubuntu', port: 22 },
    autoStart: true, idleStopMinutes: 30, shared: false, relaxApprovals: false,
  };
  const RESP = { enabled: true, computers: [COMP], backends: { docker: { available: false, detail: 'no sock' }, ssh: { available: true, detail: 'ok' } } };

  it('masks SSH key, strips CR/LF, omits blank secret on edit, and never echoes secret in frames/toasts', async () => {
    const SECRET_KEY = '-----BEGIN-FAKE-SSH-KEY-9999-----';
    const s = setup({
      computers: RESP,
      agentsComputers: { [A.id]: 'c1' },
      createComputer: { ...COMP, id: 'c2', name: 'new-ssh' },
      patchComputer: COMP,
      testComputer: { ok: true, detail: 'SSH handshake ok' },
      computerAction: { status: { state: 'running' }, computer: COMP },
      assignComputer: { agentId: A.id, computerId: 'c1' },
      deleteComputer: { ok: true },
    });
    act(s.m, 'computers', s.ctx); await settle(s.ctx);
    const frame = s.screen();
    expect(frame.split('\n')).toHaveLength(24);
    expect(frame).toContain('Computers (text-only)');
    expect(frame).toContain('dev-ssh');
    expect(frame).toContain('n/e edit');
    expect(frame).toContain('s power');

    // Create SSH computer with masked secret
    s.press('n');
    expect(s.top().kind).toBe('picker');
    s.press('down', 'enter'); // pick SSH via real key input
    expect(s.top().kind).toBe('form');
    s.field(0, 'new-ssh');
    s.field(1, '10.0.0.9');
    s.field(2, 'ubuntu');
    s.field(3, '22');
    s.field(4, `${SECRET_KEY}\r\n`);
    const formFrame = s.screen();
    expect(formFrame).not.toContain(SECRET_KEY);
    expect(formFrame).toContain('•');
    s.press('enter'); await settle(s.ctx);
    expect(s.call('createComputer')[0].args[0]).toMatchObject({
      name: 'new-ssh', backend: 'ssh', secrets: { sshKey: SECRET_KEY },
    });
    expect(s.m.toast?.text ?? '').not.toContain(SECRET_KEY);

    // Edit existing computer leaving sshKey blank -> omits secrets from PATCH
    s.press('down', 'e');
    expect(s.top().kind).toBe('form');
    s.press('enter'); await settle(s.ctx);
    expect((s.call('patchComputer')[0].args[1] as any).secrets).toBeUndefined();

    // SSH is externally managed, and assigned computers cannot be deleted.
    s.press('t'); await settle(s.ctx);
    expect(s.call('testComputer')[0].args).toEqual(['c1']);
    s.press('s');
    expect(s.top().kind).toBe('picker');
    s.press('enter'); await settle(s.ctx);
    expect(s.call('computerAction')[0].args).toEqual(['c1', 'refresh']);
    s.press('d');
    expect(s.m.toast?.text).toMatch(/Move assigned bots/);
    expect(s.call('deleteComputer')).toHaveLength(0);
  });

  it('preserves newlines in pasted multi-line PEM SSH key while staying masked', async () => {
    const PEM_CRLF = '-----BEGIN OPENSSH PRIVATE KEY-----\r\nb3BlbnNzaC1rZXktdjE=\r\nLINE2SECRET\n-----END OPENSSH PRIVATE KEY-----\r\n';
    const PEM_EXPECTED = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjE=\nLINE2SECRET\n-----END OPENSSH PRIVATE KEY-----';
    const s = setup({
      computers: RESP,
      agentsComputers: {},
      createComputer: { ...COMP, id: 'c3', name: 'pem-ssh' },
    });
    act(s.m, 'computers', s.ctx); await settle(s.ctx);
    s.press('n');
    s.press('down', 'enter'); // SSH
    expect(s.top().kind).toBe('form');
    s.field(0, 'pem-ssh');
    s.field(1, '10.0.0.10');
    s.field(2, 'ubuntu');
    s.field(3, '22');
    // Focus sshKey (field 4) and paste multi-line PEM key
    s.top().idx = 4;
    update(s.m, { type: 'paste', text: PEM_CRLF }, s.ctx);
    const formFrame = s.screen();
    expect(formFrame).toContain('•');
    expect(formFrame).not.toContain('BEGIN OPENSSH');
    expect(formFrame).not.toContain('b3BlbnNzaC1rZXktdjE');
    expect(formFrame).not.toContain('LINE2SECRET');
    s.press('enter'); await settle(s.ctx);
    expect((s.call('createComputer')[0].args[0] as any).secrets.sshKey).toBe(PEM_EXPECTED);
  });

  it('configures an existing Lume VM with custom port and a Cua server without confusing their lifecycle', async () => {
    const vm = { ...COMP, backend: 'cua', config: { lumeVm: 'demo', serverPort: 9010 }, managesLifecycle: true };
    const remote = { ...vm, id: 'c2', managesLifecycle: false, config: { url: 'https://example.invalid' } };
    const s = setup({ computers: { ...RESP, computers: [vm, remote], assignments: {} }, createComputer: vm });
    act(s.m, 'computers', s.ctx); await settle(s.ctx);
    s.press('n', 'down', 'down', 'enter');
    s.field(0, 'Lume');
    s.press('enter');
    expect(s.top().error).toContain('URL or existing Lume VM');
    s.field(2, 'demo'); s.field(3, '9010');
    s.press('enter'); await settle(s.ctx);
    expect(s.call('createComputer')[0].args[0]).toMatchObject({ backend: 'cua', config: { url: '', lumeVm: 'demo', serverPort: 9010 } });
    s.press('down', 's');
    expect(s.top().items.map((i: any) => i.value)).toEqual(['start', 'stop', 'refresh']);
    s.press('escape', 'down', 's');
    expect(s.top().items.map((i: any) => i.value)).toEqual(['refresh']);
    s.press('escape', 'e');
    s.field(4, 'cloud-box'); s.field(5, 'masked-value'); s.top().idx = 5;
    expect(s.screen()).not.toContain('masked-value');
    s.press('enter'); await settle(s.ctx);
    expect(s.call('patchComputer')[0].args[1]).toMatchObject({ config: { url: 'https://example.invalid', containerName: 'cloud-box' }, secrets: { cuaApiKey: 'masked-value' } });
  });

  it('supports Podman, and requires y before wiping a managed container', async () => {
    const c = { ...COMP, backend: 'docker', config: { cli: 'podman' } };
    const s = setup({ computers: { ...RESP, computers: [c], assignments: {} }, createComputer: c, computerAction: { status: { state: 'missing' } } });
    act(s.m, 'computers', s.ctx); await settle(s.ctx);
    s.press('n', 'enter');
    s.field(0, 'Podman'); s.field(2, 'podman'); s.press('enter'); await settle(s.ctx);
    expect(s.call('createComputer')[0].args[0]).toMatchObject({ backend: 'docker', config: { cli: 'podman', network: 'none' } });
    s.press('down', 's', 'down', 'down', 'enter');
    expect(s.top().danger).toBe(true);
    expect(s.screen()).toMatch(/volume/);
    s.press('enter');
    expect(s.call('computerAction')).toHaveLength(0);
    s.press('y'); await settle(s.ctx);
    expect(s.call('computerAction')[0].args).toEqual(['c1', 'reset']);
  });

  const BOX = { ...COMP, name: 'Guest', backend: 'apple-container', updatedAt: 42, status: { state: 'missing' }, config: {} };

  it('shows unassigned, disabled and unreadable targets distinctly, including older server responses', async () => {
    const s = setup({ computers: { ...RESP, computers: [] }, agentsComputers: {} });
    act(s.m, 'assign-computer', s.ctx); await settle(s.ctx);
    expect(s.screen()).toContain('No computers yet');
    expect(s.screen()).toContain('This machine');
    s.press('enter');
    expect(s.call('assignComputer')).toHaveLength(0);
    const failed = setup({ computers: RESP, agentsComputers: new Error('disconnected') });
    act(failed.m, 'computers', failed.ctx); await settle(failed.ctx);
    expect(failed.screen()).toContain('target unknown');
    expect(failed.screen()).not.toContain('Maestro host');
    failed.press('a'); await settle(failed.ctx);
    expect(failed.top().kind).toBe('admin');
    expect(failed.m.toast?.text).toContain('disconnected');
    const off = setup({ computers: { ...RESP, enabled: false, assignments: {} } });
    act(off.m, 'assign-computer', off.ctx); await settle(off.ctx);
    expect(off.screen()).toContain('Computers disabled');
    off.press('down', 'enter', 'y');
    expect(off.call('assignComputer')).toHaveLength(0);
  });

  it('confirms the open bot, reads back its exact target, then returns only that bot to the host while disabled', async () => {
    const other = agent('Bea');
    const assigns: Record<string, string> = { [other.id]: BOX.id };
    let enabled = true;
    const s = setup({
      computers: () => ({ ...RESP, enabled, computers: [{ ...BOX, shared: true, agents: Object.keys(assigns) }], assignments: { ...assigns } }),
      assignComputer: (agentId: string, computerId: string | null) => {
        if (computerId) assigns[agentId] = computerId; else delete assigns[agentId];
        return { agentId, computerId };
      },
    });
    s.m.agents.push(other);
    s.m.botCursor = other.id;
    act(s.m, 'computers', s.ctx); await settle(s.ctx);
    s.press('a'); await settle(s.ctx);
    expect(s.screen()).toContain('Assign computer to Ana');
    expect(s.screen()).toContain('Apple container');
    s.press('down', 'enter');
    expect(s.screen()).toContain('Coding CLIs');
    expect(s.screen()).toContain('Other bots can see files');
    s.press('n');
    expect(s.call('assignComputer')).toHaveLength(0);
    s.press('a'); await settle(s.ctx);
    s.press('down', 'enter', 'y'); await settle(s.ctx);
    expect(s.call('assignComputer')[0].args).toEqual([A.id, BOX.id, null, 42]);
    expect(s.m.toast).toMatchObject({ kind: 'ok', text: expect.stringContaining('Ana → Guest') });
    expect(s.screen()).toContain('Ana: Guest');
    enabled = false;
    s.press('a'); await settle(s.ctx);
    expect(s.screen()).toContain('blocked');
    s.press('home', 'enter', 'y'); await settle(s.ctx);
    expect(s.call('assignComputer')[1].args).toEqual([A.id, null, BOX.id, undefined]);
    expect(s.m.toast?.text).toContain('This machine');
    expect(assigns).toEqual({ [other.id]: BOX.id });
  });

  it('does not save after a bot switch, disconnect, stale target, or concurrent change', async () => {
    const other = agent('Bea');
    for (const change of ['switch', 'disconnect', 'edit', 'reassigned']) {
      const res = { ...RESP, computers: [{ ...BOX }], assignments: {} as Record<string, string> };
      const s = setup({ computers: res });
      s.m.agents.push(other);
      act(s.m, 'assign-computer', s.ctx); await settle(s.ctx);
      s.press('down', 'enter');
      expect(s.top().kind).toBe('confirm');
      if (change === 'switch') s.m.openId = other.id;
      if (change === 'disconnect') s.m.conn.state = 'offline';
      if (change === 'edit') res.computers = [{ ...BOX, updatedAt: 43 }];
      if (change === 'reassigned') res.assignments[A.id] = 'new-id';
      s.press('y'); await settle(s.ctx);
      expect(s.call('assignComputer')).toHaveLength(0);
      expect(s.m.toast?.kind).toBe('error');
    }
  });

  it('reads a legacy assignment map before and after a host return and reports a failed readback', async () => {
    let saved = false;
    const s = setup({
      computers: { ...RESP, enabled: false, computers: [BOX] },
      agentsComputers: () => saved ? new Error('Connection lost') : { [A.id]: BOX.id },
      assignComputer: (agentId: string, computerId: null) => { saved = true; return { agentId, computerId }; },
    });
    act(s.m, 'assign-computer', s.ctx); await settle(s.ctx);
    expect(s.screen()).toContain('old server');
    s.press('home', 'enter', 'y'); await settle(s.ctx);
    expect(s.call('assignComputer')[0].args).toEqual([A.id, null]);
    expect(s.m.toast).toMatchObject({ kind: 'error', text: expect.stringContaining('Connection lost') });
  });

  it('does not allow taken or unavailable targets or claim success from a mismatched write or readback', async () => {
    const s = setup({ computers: { ...RESP, assignments: { other: BOX.id }, computers: [BOX, { ...BOX, id: 'err', status: { state: 'unavailable' } }] } });
    act(s.m, 'assign-computer', s.ctx); await settle(s.ctx);
    s.press('down', 'enter', 'down', 'enter');
    expect(s.call('assignComputer')).toHaveLength(0);
    for (const agentId of [A.id, 'other']) {
      const t = setup({ computers: { ...RESP, computers: [BOX], assignments: {} }, assignComputer: { agentId, computerId: BOX.id } });
      act(t.m, 'assign-computer', t.ctx); await settle(t.ctx);
      t.press('down', 'enter', 'y'); await settle(t.ctx);
      expect(t.m.toast).toMatchObject({ kind: 'error', text: expect.stringContaining('Could not verify') });
    }
  });
});

describe('Slice 4: Channels (Telegram) with M-5 masked token, pairing, chat trust', () => {
  const ACCT = {
    id: 'ch1', kind: 'telegram', agentId: A.id, name: 'OpsBot', enabled: true,
    mode: 'polling', unknownChats: 'pairing', tokenSet: true, tokenHint: '…7890',
    status: { state: 'connected' }, counts: { allowed: 1, pending: 0, blocked: 0 },
  };
  const CHAT = { chatId: '123456789', status: 'allowed', trust: 'guest', title: 'Max DM' };

  it('masks Telegram token, never leaks it in frames/toasts, omits blank token on PATCH, handles pairing and chats', async () => {
    const SECRET_TOKEN = '999888777:AAFakeTelegramSecretTokenXYZ';
    const s = setup({
      channels: { accounts: [ACCT] },
      createChannel: { ...ACCT, id: 'ch2' },
      patchChannel: ACCT,
      testChannel: { ok: true, username: 'ops_bot' },
      restartChannel: ACCT,
      pairChannel: { ...CHAT, trust: 'owner' },
      channelChats: [CHAT],
      patchChannelChat: { ...CHAT, status: 'blocked' },
      addChannelChat: CHAT,
      deleteChannelChat: { ok: true },
      deleteChannel: { ok: true },
    });
    act(s.m, 'channels', s.ctx); await settle(s.ctx);
    const frame = s.screen();
    expect(frame.split('\n')).toHaveLength(24);
    expect(frame).toContain('Channels (Telegram)');
    expect(frame).toContain('OpsBot');
    expect(frame).toContain('R restart');

    // New channel: token masked and zero-leak
    s.press('n');
    expect(s.top().kind).toBe('form');
    s.field(0, 'Ana');
    s.field(1, 'NewTg');
    s.field(2, `${SECRET_TOKEN}\r\n`);
    const formFrame = s.screen();
    expect(formFrame).not.toContain(SECRET_TOKEN);
    expect(formFrame).toContain('•');
    s.press('enter'); await settle(s.ctx);
    expect(s.call('createChannel')[0].args[0]).toMatchObject({
      kind: 'telegram', agentId: A.id, token: SECRET_TOKEN,
    });
    expect(s.m.toast?.text ?? '').not.toContain(SECRET_TOKEN);

    // Edit channel: shows tokenHint, blank token omitted on PATCH
    s.press('e');
    expect(s.top().kind).toBe('form');
    expect(s.screen()).toContain('…7890');
    s.press('enter'); await settle(s.ctx);
    expect((s.call('patchChannel')[0].args[1] as any).token).toBeUndefined();

    // Test, Restart, Pair
    s.press('t'); await settle(s.ctx);
    expect(s.call('testChannel')[0].args).toEqual(['ch1']);
    s.press('R'); await settle(s.ctx);
    expect(s.call('restartChannel')[0].args).toEqual(['ch1']);
    s.press('p');
    expect(s.top().kind).toBe('form');
    s.field(0, 'ABCD1234');
    s.field(1, 'owner');
    s.press('enter'); await settle(s.ctx);
    expect(s.call('pairChannel')[0].args).toEqual(['ch1', 'ABCD1234', 'owner']);

    // Chats sub-overlay: toggle allow/block, toggle trust, delete
    s.press('enter'); await settle(s.ctx);
    expect(s.screen()).toContain('Max DM');
    s.press('space'); await settle(s.ctx);
    expect(s.call('patchChannelChat')[0].args).toEqual(['ch1', '123456789', { status: 'blocked' }]);
    s.press('t'); await settle(s.ctx);
    expect(s.call('patchChannelChat')[1].args).toEqual(['ch1', '123456789', { trust: 'owner' }]);
    s.press('escape');

    // Delete channel
    s.press('d');
    expect(s.top().kind).toBe('confirm');
    s.press('y'); await settle(s.ctx);
    expect(s.call('deleteChannel')[0].args).toEqual(['ch1']);
  });
});
