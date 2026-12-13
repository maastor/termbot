import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import { safeReadBytes } from '../../src/app.js';
import { sanitize, sanitizeInline } from '../../src/term/width.js';
import { key, printable } from '../../src/term/input.js';
import { act, update } from '../../src/state/update.js';
import { openAdmin } from '../../src/state/admin.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Ana');

function setup(responses: Record<string, unknown> = {}, o: { cols?: number; rows?: number } = {}) {
  const m = onlineModel([A], { open: A.id, cols: o.cols ?? 80, rows: o.rows ?? 24 });
  Object.assign(m.features, { identity: true });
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

describe('M-8: ANSI & Unicode bidi sanitization', () => {
  it('strips Unicode bidi overrides and CSI/OSC/DCS escapes in sanitize and sanitizeInline', () => {
    const payload = 'safe\u202Egpj.exe\u202C\u2066hidden\u2069\u200E\u200F\u061C\x1b[31mred\x1b[0m\x1b]0;title\x07';
    expect(sanitize(payload)).toBe('safegpj.exehiddenred');
    expect(sanitizeInline(payload + '\nline2')).toBe('safegpj.exehiddenred line2');
  });

  it('truncates long adminView titles and footers to fit 80x24 without overflow', () => {
    const s = setup({}, { cols: 80, rows: 24 });
    openAdmin(s.m, s.ctx, {
      screen: 'long-test',
      title: 'A very long admin overlay title that would otherwise exceed eighty columns easily',
      keys: [
        { keys: ['a'], label: 'a action one', run: () => {} },
        { keys: ['b'], label: 'b action two', run: () => {} },
        { keys: ['c'], label: 'c action three', run: () => {} },
        { keys: ['d'], label: 'd action four', run: () => {} },
        { keys: ['e'], label: 'e action five', run: () => {} },
      ],
      rows: [{ id: '1', label: 'Row 1', detail: 'ok' }],
      loading: false,
    });
    const lines = s.screen().split('\n');
    expect(lines).toHaveLength(24);
    for (const ln of lines) expect(ln.length).toBeLessThanOrEqual(80);
  });
});

describe('M-9: safeReadBytes local file I/O guard', () => {
  it('rejects null bytes, directories, and oversized files; reads valid regular files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-safe-io-'));
    try {
      const okFile = path.join(dir, 'ok.md');
      fs.writeFileSync(okFile, '# Memory\n- fact one\n');
      const bigFile = path.join(dir, 'big.md');
      fs.writeFileSync(bigFile, Buffer.alloc(1024, 65));

      await expect(safeReadBytes('/tmp/foo\0bar')).rejects.toThrow(/Invalid file path/);
      await expect(safeReadBytes(dir)).rejects.toThrow(/Not a regular file/);
      await expect(safeReadBytes(bigFile, 512)).rejects.toThrow(/too large/);
      const buf = await safeReadBytes(okFile, 1024);
      expect(buf.toString('utf8')).toContain('fact one');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Slice 3: Memory recall, upkeep, proposals, MEMORY.md export/import', () => {
  const UPKEEP = {
    config: { agentId: A.id, enabled: false, time: '03:00', lastRunAt: null, lastStatus: null, lastError: null },
    nextRunAt: null,
    running: false,
    pending: {
      id: 'prop1',
      agentId: A.id,
      status: 'pending',
      note: 'Found 2 cleanups \u202Espoof\x1b[31m',
      createdAt: Date.now() - 60_000,
      resolvedAt: null,
      ops: [
        { op: 'rewrite', id: 'm1', content: 'Max prefers concise answers', type: 'preference', reason: 'clearer wording', before: [{ id: 'm1', content: 'Max likes short replies', type: 'preference' }] },
        { op: 'archive', id: 'm2', reason: 'stale task', before: [{ id: 'm2', content: 'Old Q1 item', type: 'workstream' }] },
      ],
    },
    recent: [],
  };

  it('toggles global memory recall and degrades cleanly on 404', async () => {
    const s = setup({ memorySettings: { recall: true }, putMemorySettings: { recall: false } });
    act(s.m, 'memory-recall', s.ctx); await settle(s.ctx);
    expect(s.call('putMemorySettings')[0].args).toEqual([false]);
    expect(s.m.toast?.text).toContain('off');

    const old = setup({ memorySettings: new ApiError(404, 'not_found', 'Not found') });
    act(old.m, 'memory-recall', old.ctx); await settle(old.ctx);
    expect(old.m.toast?.text).toMatch(/Update Maestro/);
  });

  it('opens Memory Upkeep at 80x24, edits schedule, inspects op, selects with space, applies and dismisses after confirm', async () => {
    const s = setup({
      memorySettings: { recall: true },
      memoryUpkeep: UPKEEP,
      putMemoryUpkeep: { ...UPKEEP, config: { ...UPKEEP.config, enabled: true, time: '04:30' } },
      applyMemoryProposal: { ...UPKEEP.pending, status: 'applied' },
      dismissMemoryProposal: { ...UPKEEP.pending, status: 'dismissed' },
      runMemoryUpkeep: { proposal: null, note: 'Up to date.' },
    });
    act(s.m, 'memory-upkeep', s.ctx); await settle(s.ctx);
    const frame = s.screen();
    expect(frame).toContain('Memory upkeep');
    expect(frame).toContain('Automatic memory recall: on');
    expect(frame).toContain('Nightly upkeep: off');
    expect(frame).toContain('rewrite [preference]');
    expect(frame).not.toContain('\u202E');
    expect(frame).not.toContain('\x1b[');

    // Edit schedule (row 1)
    s.press('down', 'enter');
    expect(s.top().kind).toBe('form');
    s.field(0, 'y'); s.field(1, '25:99'); s.press('enter');
    expect(s.top().error).toMatch(/HH:MM/);
    s.field(1, '04:30'); s.press('enter'); await settle(s.ctx);
    expect(s.call('putMemoryUpkeep')[0].args).toEqual([A.id, { enabled: true, time: '04:30' }]);

    // Inspect proposal op 0 (row 2)
    s.press('down', 'enter');
    expect(s.top().kind).toBe('detail');
    expect(s.screen()).toContain('Max likes short replies');
    expect(s.screen()).toContain('Max prefers concise answers');
    s.press('escape');

    // Deselect op 0 with space, then apply -> only op [1] is sent after confirm
    s.press('space');
    s.press('a');
    expect(s.top().kind).toBe('confirm');
    s.press('y'); await settle(s.ctx);
    expect(s.call('applyMemoryProposal')[0].args).toEqual(['prop1', [1]]);

    // Dismiss proposal after confirm
    s.press('x');
    expect(s.top().kind).toBe('confirm');
    s.press('y'); await settle(s.ctx);
    expect(s.call('dismissMemoryProposal')[0].args).toEqual(['prop1']);

    // Run upkeep now (R)
    s.press('R'); await settle(s.ctx);
    expect(s.call('runMemoryUpkeep')[0].args).toEqual([A.id]);
  });

  it('exports MEMORY.md via writeBytes and refuses existing file on EEXIST', async () => {
    const s = setup({ exportMemoryMd: Buffer.from('# Memory\n- hello\n') });
    let written: { p: string; data: Uint8Array } | null = null;
    s.ctx.writeBytes = async (p, data) => { written = { p, data }; return `/tmp/${p}`; };
    act(s.m, 'memory-export', s.ctx);
    expect(s.top().kind).toBe('form');
    s.press('enter'); await settle(s.ctx);
    expect(s.call('exportMemoryMd')).toHaveLength(1);
    expect(written).not.toBeNull();

    const s2 = setup({ exportMemoryMd: Buffer.from('# Memory\n') });
    s2.ctx.writeBytes = async () => { throw new Error('EEXIST: file already exists'); };
    act(s2.m, 'memory-export', s2.ctx);
    s2.press('enter'); await settle(s2.ctx);
    expect(s2.top().error).toMatch(/exists/i);
  });

  it('imports MEMORY.md with mandatory dryRun=true preview; cancel sends zero destructive POST', async () => {
    const s = setup({ importMemoryMd: { ok: true, dryRun: true, parsed: 3, added: 2, skipped: 1 } });
    s.ctx.readBytes = async () => Buffer.from('# Memory\n- one\n- two\n');
    act(s.m, 'memory-import', s.ctx);
    s.field(0, './MEMORY.md');
    s.press('enter'); await settle(s.ctx);
    expect(s.call('importMemoryMd')).toHaveLength(1);
    expect((s.call('importMemoryMd')[0].args[0] as any).dryRun).toBe(true);
    expect(s.top().kind).toBe('confirm');
    // Cancel -> no second call
    s.press('n'); await settle(s.ctx);
    expect(s.call('importMemoryMd')).toHaveLength(1);

    // Confirm -> sends dryRun: false
    s.press('enter'); await settle(s.ctx);
    expect(s.top().kind).toBe('confirm');
    s.press('y'); await settle(s.ctx);
    expect(s.call('importMemoryMd')).toHaveLength(3);
    expect((s.call('importMemoryMd')[2].args[0] as any).dryRun).toBe(false);
  });

  it('shows empty-state row when no upkeep proposals are pending', async () => {
    const s = setup({
      memorySettings: { recall: true },
      memoryUpkeep: { ...UPKEEP, pending: null },
    });
    act(s.m, 'memory-upkeep', s.ctx); await settle(s.ctx);
    expect(s.screen()).toContain('No pending upkeep proposals · press R to run upkeep');
  });

  it('skips confirm when Import MEMORY.md form is cancelled while dryRun is in-flight', async () => {
    let resolveDry!: (v: unknown) => void;
    const s = setup({
      importMemoryMd: () => new Promise((r) => { resolveDry = r; }),
    });
    s.ctx.readBytes = async () => Buffer.from('# Memory\n- one\n');
    act(s.m, 'memory-import', s.ctx);
    s.field(0, './MEMORY.md');
    s.press('enter');
    await Promise.resolve();
    await Promise.resolve();
    // Cancel form while dryRun=true is still pending
    s.press('escape');
    expect(s.m.overlays).toHaveLength(0);
    resolveDry({ ok: true, dryRun: true, parsed: 1, added: 1, skipped: 0 });
    await settle(s.ctx);
    expect(s.m.overlays).toHaveLength(0);
  });
});

describe('Slice 3: Identity extras (USER.md 409 conflict, history restore, approval policy)', () => {
  it('edits shared USER.md and handles 409 conflict with 3-way picker (M-10)', async () => {
    let putCount = 0;
    const s = setup({
      sharedUser: { content: 'Original user', hash: 'h1', exists: true },
      putSharedUser: async () => {
        putCount++;
        if (putCount === 1) throw new ApiError(409, 'conflict', 'Changed', { current: { hash: 'h2', content: 'Server version' } });
        return { content: 'My edited user', hash: 'h3', exists: true };
      },
    });
    s.ctx.edit = async () => 'My edited user';
    act(s.m, 'identity-user', s.ctx); await settle(s.ctx);
    expect(s.top().kind).toBe('picker');
    expect(s.top().title).toContain('Shared USER.md changed on the server');
    // Pick "Keep mine" -> retries with server's live hash 'h2'
    s.top().pick('mine'); await settle(s.ctx);
    expect(s.call('putSharedUser')).toHaveLength(2);
    expect(s.call('putSharedUser')[0].args).toEqual(['My edited user', 'h1']);
    expect(s.call('putSharedUser')[1].args).toEqual(['My edited user', 'h2']);
  });

  it('views history version and restores with confirm + live baseHash (M-10)', async () => {
    const s = setup({
      identity: {
        agentId: A.id,
        files: [{ file: 'SOUL.md', content: 'Live soul', hash: 'live-h9', exists: true, source: 'bot', path: '', title: 'Soul', purpose: '', cap: 4000, required: true, chars: 9 }],
      },
      identityHistory: [{ version: '1700000000', at: Date.now() - 3600_000, bytes: 42 }],
      identityHistoryVersion: { version: '1700000000', content: 'Older soul \u202Ebidi' },
      putIdentity: { file: 'SOUL.md', content: 'Older soul', hash: 'h10', exists: true },
    });
    s.m.view = 'identity';
    s.m.focus = 'chat';
    s.m.panels.identity = (await s.ctx.api.identity(A.id));
    s.press('h'); await settle(s.ctx);
    const histFrame = s.screen();
    expect(histFrame).toContain('History · SOUL.md');
    expect(histFrame).toContain('42 B · v1700000000');
    expect(histFrame).not.toContain('NaN');

    // View version
    s.press('enter'); await settle(s.ctx);
    expect(s.top().kind).toBe('detail');
    expect(s.screen()).toContain('Older soul bidi');
    expect(s.screen()).not.toContain('\u202E');
    s.press('escape');

    // Restore version -> requires confirm and sends live baseHash 'live-h9'
    s.press('R'); await settle(s.ctx);
    expect(s.top().kind).toBe('confirm');
    s.press('y'); await settle(s.ctx);
    expect(s.call('putIdentity')[0].args).toEqual([A.id, 'SOUL.md', 'Older soul \u202Ebidi', 'live-h9']);
  });

  it('updates global identity self-edit approval policy', async () => {
    const s = setup({
      identitySettings: { identityEditApproval: 'soul' },
      putIdentitySettings: { identityEditApproval: 'all' },
    });
    act(s.m, 'identity-approval', s.ctx); await settle(s.ctx);
    expect(s.top().kind).toBe('picker');
    s.top().pick('all'); await settle(s.ctx);
    expect(s.call('putIdentitySettings')[0].args).toEqual(['all']);
    expect(s.m.toast?.text).toContain('"all"');
  });

  it('shows all 8 identity rows (including Self-edit approval) and p prompt / h history footer at 80x24', async () => {
    const s = setup({}, { cols: 80, rows: 24 });
    s.m.view = 'identity';
    s.m.focus = 'chat';
    s.m.panels.identity = {
      agentId: A.id,
      files: [
        { file: 'SOUL.md', content: 'You are Ana.', hash: 'h1', exists: true, source: 'bot', path: '', title: 'Soul', purpose: '', cap: 12000, required: true, chars: 12 },
        { file: 'AGENTS.md', content: '', hash: '', exists: false, source: 'none', path: '', title: 'Operating rules', purpose: '', cap: 12000, required: false, chars: 0 },
        { file: 'USER.md', content: '', hash: '', exists: false, source: 'shared', path: '', title: 'User', purpose: '', cap: 12000, required: false, chars: 0 },
        { file: 'TOOLS.md', content: '', hash: '', exists: false, source: 'none', path: '', title: 'Tool notes', purpose: '', cap: 12000, required: false, chars: 0 },
      ],
      sharedUser: { content: 'Shared user', hash: 'su1', exists: true, chars: 11 },
      config: { workspace: 'own' },
      prompt: { chars: 1200 },
      approval: 'soul',
    };
    const frame = s.screen();
    expect(frame).toContain('Self-edit approval');
    expect(frame).toContain('p prompt');
    expect(frame).toContain('h history');
  });
});
