import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { ApiError } from '../../src/api/client.js';
import type { Providers, WorkspaceView } from '../../src/api/types.js';
import { canClearProviderKey, maskApiKey, providerKeyPatch, redactSecret, SETTINGS_SCREENS } from '../../src/state/apikeys.js';
import { canEditWorkspaceFile, extOf, isSafeTextContent, MAX_EDIT_BYTES, splitDirAndName, validateFileName, validateWorkspacePath } from '../../src/state/files.js';
import { act, ensureBotVisible, update } from '../../src/state/update.js';
import { botsLayout, effectiveBotScroll, layout, TILE_H } from '../../src/ui/layout.js';
import { helpLines } from '../../src/ui/overlays.js';
import { panelItems } from '../../src/ui/panels.js';
import { view } from '../../src/ui/view.js';
import { key } from '../../src/term/input.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Alpha', { avatar: '🦊' });
const B = agent('Beta', { avatar: '🐻' });
const press = (m: Parameters<typeof update>[0], k: ReturnType<typeof key>, ctx: Parameters<typeof update>[2]) => update(m, { type: 'key', key: k }, ctx);

const PROVIDERS: Providers = {
  providers: [
    { id: 'xai', label: 'xAI (Grok)', needsKey: true, keySet: true, keyHint: 'xai-…9a1f', keySource: 'settings', models: ['grok-4'] },
    { id: 'openai', label: 'OpenAI', needsKey: true, keySet: false, keyHint: null, keySource: null, models: ['gpt-4.1'] },
    { id: 'anthropic', label: 'Anthropic', needsKey: true, keySet: true, keyHint: 'sk-a…1234', keySource: 'env', models: ['claude-sonnet-4'] },
    { id: 'mock', label: 'Mock', needsKey: false, keySet: false, keyHint: null, keySource: null, models: ['mock'] },
  ],
  default: { provider: 'xai', model: 'grok-4' },
};

function setupSettings(o: { cols?: number; rows?: number; putProvider?: (...args: any[]) => Promise<unknown> } = {}) {
  const m = onlineModel([A, B], { open: A.id, cols: o.cols ?? 120, rows: o.rows ?? 36 });
  m.features.approvalPolicy = true;
  m.features.secrets = true;
  m.features.usage = true;
  m.features.rooms = true;
  m.panels.settings = { provider: 'xai', model: 'grok-4', shellApproval: 'ask', timezone: 'UTC', maxSteps: 10, workspaceDir: '/tmp/ws' };
  m.panels.providers = structuredClone(PROVIDERS);
  const ctx = fakeCtx(() => m, {
    settings: async () => m.panels.settings,
    providers: async () => m.panels.providers,
    putProvider: o.putProvider ?? (async () => ({ ok: true })),
    approvalOptions: async () => ({ global: { level: 'balanced', alwaysAskOff: [] }, options: { levels: [], risks: [], alwaysAsk: [] } }),
    approvalRules: async () => [],
    mcpServers: async () => [],
    botSecrets: async () => [],
    routines: async () => [],
    usage: async () => ({ days: 30, totals: { input: 0, output: 0, cached: 0, usd: 0, calls: 0 }, byBot: [], byDay: [], caps: { global: null, bots: {} } }),
    backupSchedule: async () => ({ schedule: { enabled: false, time: '03:00', keep: 7, includeWorkspace: true }, dir: '/tmp/b', lastRun: null }),
    backups: async () => ({ dir: '/tmp/b', backups: [] }),
    computers: async () => ({ enabled: false, computers: [], backends: [] }),
    channels: async () => ({ channels: [] }),
    rooms: async () => [],
  });
  m.view = 'settings';
  m.focus = 'chat';
  return { m, ctx };
}

describe('Wave 3.1: Masked API key management in 7 Settings', () => {
  it('opens a masked write-only form, never renders raw key, and wipes buffer on submit', async () => {
    const { m, ctx } = setupSettings();
    const items = panelItems(m);
    const openaiIdx = items.findIndex((it) => it.key === 'openai');
    expect(openaiIdx).toBeGreaterThan(0);
    m.panels.idx = openaiIdx;

    press(m, key('K', {}, 'K'), ctx);
    const top = m.overlays.at(-1);
    expect(top?.kind).toBe('form');
    if (top?.kind === 'form') {
      expect(top.fields[0].mask).toBe(true);
      // Type a secret key and render the screen
      for (const ch of 'sk-secret-value-999') press(m, key(ch, {}, ch), ctx);
      const rendered = view(m).toText();
      expect(rendered).not.toContain('sk-secret-value-999');
      expect(rendered).toContain('•••••••••••••••••••');
      // Submit
      press(m, key('enter'), ctx);
      expect(top.fields[0].value.text).toBe('');
    }
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'putProvider')?.args).toEqual(['openai', { apiKey: 'sk-secret-value-999' }]);
    expect(m.toast?.text).toContain('OpenAI key saved');
    expect(m.toast?.text).not.toContain('sk-secret-value-999');
  });

  it('clears a stored key via x + confirm modal, blocks env-sourced and keyless providers', async () => {
    const { m, ctx } = setupSettings();
    const items = panelItems(m);

    // xAI (stored key) -> confirm modal -> PUT { clearApiKey: true }
    m.panels.idx = items.findIndex((it) => it.key === 'xai');
    press(m, key('x', {}, 'x'), ctx);
    expect(m.overlays.at(-1)?.kind).toBe('confirm');
    press(m, key('y', {}, 'y'), ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'putProvider')?.args).toEqual(['xai', { clearApiKey: true }]);

    // Anthropic (env key) -> refused without confirm (re-query panelItems after loadPanel)
    m.panels.idx = panelItems(m).findIndex((it) => it.key === 'anthropic');
    press(m, key('x', {}, 'x'), ctx);
    expect(m.overlays.length).toBe(0);
    expect(m.toast?.text).toMatch(/environment variable/i);

    // Mock (needsKey: false) -> refused on K and x
    m.panels.idx = panelItems(m).findIndex((it) => it.key === 'mock');
    press(m, key('K', {}, 'K'), ctx);
    expect(m.overlays.length).toBe(0);
    expect(m.toast?.text).toMatch(/does not use an API key/i);
  });

  it('enforces offline-write guard and rolls back + redacts secret on failed PUT', async () => {
    const secret = 'sk-super-secret-leak-test';
    const { m, ctx } = setupSettings({
      putProvider: async () => { throw new ApiError(500, 'err', `Server rejected ${secret}`); },
    });
    const items = panelItems(m);
    m.panels.idx = items.findIndex((it) => it.key === 'openai');

    // Offline guard
    m.conn.state = 'offline';
    press(m, key('K', {}, 'K'), ctx);
    expect(m.overlays.length).toBe(0);
    expect(m.toast?.text).toMatch(/offline/i);

    // Online but PUT fails -> error toast redacts raw secret and providers state is intact
    m.conn.state = 'online';
    const before = structuredClone(m.panels.providers);
    press(m, key('K', {}, 'K'), ctx);
    for (const ch of secret) press(m, key(ch, {}, ch), ctx);
    press(m, key('enter'), ctx);
    await settle(ctx);
    expect(m.panels.providers).toEqual(before);
    expect(m.toast?.kind).toBe('error');
    expect(m.toast?.text).not.toContain(secret);
    expect(m.toast?.text).toContain('[redacted]');
  });

  it('property: maskApiKey, redactSecret, and providerKeyPatch preserve write-only invariants', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 64 }), fc.string({ maxLength: 64 }), (raw, prefix) => {
        const masked = maskApiKey(raw);
        expect(Array.from(masked).length).toBe(Array.from(raw).length);
        for (const ch of masked) expect(ch).toBe('•');

        const errMsg = `${prefix} ${raw} ${raw.trim()}`;
        const scrubbed = redactSecret(errMsg, raw);
        if (raw.trim().length > 0 && !'[redacted]'.includes(raw) && !'[redacted]'.includes(raw.trim())) {
          expect(scrubbed).not.toContain(raw);
          expect(scrubbed).not.toContain(raw.trim());
        }

        const patch = providerKeyPatch(raw);
        if (raw.trim().length > 0) expect(patch).toEqual({ apiKey: raw.trim() });
        else expect(patch).toEqual({ clearApiKey: true });
      }),
      { numRuns: 100 },
    );
  });

  it('canClearProviderKey only permits stored keys on key-requiring providers', () => {
    expect(canClearProviderKey({ needsKey: false, keySet: true }).ok).toBe(false);
    expect(canClearProviderKey({ needsKey: true, keySet: false }).ok).toBe(false);
    expect(canClearProviderKey({ needsKey: true, keySet: true, keySource: 'env' }).ok).toBe(false);
    expect(canClearProviderKey({ needsKey: true, keySet: true, keySource: 'settings' }).ok).toBe(true);
  });
});

describe('Wave 3.2: Surfaced admin/parity screens in 7 Settings and ? help', () => {
  it('surfaces all 9 parity/admin screens in 7 Settings and opens them on enter', async () => {
    const { m, ctx } = setupSettings({ cols: 120, rows: 36 });
    const items = panelItems(m);
    for (const sc of SETTINGS_SCREENS) {
      const idx = items.findIndex((it) => it.key === sc.key);
      expect(idx, `missing ${sc.label} in 7 Settings`).toBeGreaterThan(0);
    }

    // Open MCP from 7 Settings via enter
    m.panels.idx = items.findIndex((it) => it.key === ':open-mcp');
    press(m, key('enter'), ctx);
    await settle(ctx);
    expect(m.overlays.at(-1)?.kind).toBe('admin');
    press(m, key('escape'), ctx);

    // Open Rooms from 7 Settings via enter
    m.panels.idx = items.findIndex((it) => it.key === ':open-rooms');
    press(m, key('enter'), ctx);
    await settle(ctx);
    expect(m.overlays.at(-1)?.kind).toBe('rooms');
  });

  it('surfaces all 9 screens in ? help and renders cleanly at 80x24 with zero clipping', () => {
    const { m } = setupSettings({ cols: 80, rows: 24 });
    const lines = helpLines(m, 72).map((l) => l.map((s) => s.text).join('')).join('\n');
    for (const name of ['Policy', 'MCP', 'Secrets', 'Triggers', 'Usage', 'Backups', 'Computers', 'Channels', 'Rooms']) {
      expect(lines).toContain(name);
    }
    const frame80 = view(m).toText();
    for (const row of frame80.split('\n')) expect(row.length).toBeLessThanOrEqual(80);
  });
});

describe('Wave 3.3: Pinned-grid clipping fix (80x24 & 120x36)', () => {
  it('property: zero partially-sliced pinned tiles across generated heights, pinned counts, and scroll offsets', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(80, 120),
        fc.integer({ min: 14, max: 44 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 0, max: 14 }),
        fc.integer({ min: -5, max: 120 }),
        (cols, rows, pinnedCount, unpinnedCount, rawScroll) => {
          const total = pinnedCount + unpinnedCount;
          const agents = Array.from({ length: total }, (_, i) => agent(`Bot${i + 1}`, { avatar: '🤖' }));
          const m = onlineModel(agents, { cols, rows });
          m.focus = 'bots';
          m.local.pins = agents.slice(0, pinnedCount).map((a) => a.id);
          m.botScroll = rawScroll;

          const L = layout(m);
          expect(L.left).not.toBeNull();
          const listW = L.left!.w - 2;
          const listH = L.left!.h - 4;
          const bl = botsLayout(m, listW);
          const scroll = effectiveBotScroll(bl, m.botScroll, listH);

          // Invariant 1: scroll never lands strictly inside a pinned tile row
          if (bl.pinnedHeight > 0 && scroll > 0 && scroll < bl.pinnedHeight) {
            expect(scroll % TILE_H).toBe(0);
          }

          // Invariant 2: every pinned tile hit-target rendered by view(m) has full height (TILE_H - 1 = 6)
          // and lies completely inside [listTop, listBottom].
          const f = view(m);
          const listTop = L.left!.y + 3;
          const listBottom = listTop + listH;
          const pinnedSet = new Set(m.local.pins);
          for (const hr of f.hits.regions) {
            if (hr.action.kind === 'bot' && pinnedSet.has(hr.action.agentId)) {
              expect(hr.rect.y).toBeGreaterThanOrEqual(listTop);
              expect(hr.rect.y + hr.rect.h).toBeLessThanOrEqual(listBottom);
              expect(hr.rect.h).toBe(TILE_H - 1);
            }
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('ensureBotVisible scrolls cleanly past pinned tiles without slicing at 80x24', () => {
    const agents = Array.from({ length: 14 }, (_, i) => agent(`Bot${i + 1}`));
    const m = onlineModel(agents, { cols: 80, rows: 24 });
    m.focus = 'bots';
    m.local.pins = agents.slice(0, 6).map((a) => a.id);
    // Select an unpinned bot below the fold
    m.botCursor = agents[10].id;
    ensureBotVisible(m);
    const L = layout(m);
    const bl = botsLayout(m, L.left!.w - 2);
    if (m.botScroll > 0 && m.botScroll < bl.pinnedHeight) {
      expect(m.botScroll % TILE_H).toBe(0);
    }
    const f = view(m);
    const pinnedSet = new Set(m.local.pins);
    for (const hr of f.hits.regions) {
      if (hr.action.kind === 'bot' && pinnedSet.has(hr.action.agentId)) {
        expect(hr.rect.h).toBe(TILE_H - 1);
      }
    }
  });
});

describe('Wave 3.4: Safe create, edit, and delete in 6 Files', () => {
  function setupFiles(ws: WorkspaceView, editReturn: string | null = 'updated content\n') {
    const m = onlineModel([A], { open: A.id, cols: 100, rows: 30 });
    m.view = 'files';
    m.focus = 'chat';
    m.panels.files = ws;
    m.panels.filesPath = ws.path;
    const ctx = fakeCtx(() => m, {
      workspace: async () => ws,
      downloadFileForEdit: async () => ({ data: Buffer.from(ws.type === 'file' ? ws.content : ''), version: 'first' }),
      uploadFile: async () => ({ ok: true, name: 'x', size: 10 }),
      deleteFile: async () => ({ ok: true }),
    });
    ctx.edit = async () => editReturn;
    return { m, ctx };
  }

  it('creates a new file via n form, rejects traversal names, and enforces offline guard', async () => {
    const dirView: WorkspaceView = { type: 'dir', path: 'docs', root: '/tmp/ws', entries: [{ name: 'readme.md', dir: false, size: 12, mtime: 1000 }] };
    const { m, ctx } = setupFiles(dirView);

    // Offline blocks create
    m.conn.state = 'offline';
    press(m, key('n', {}, 'n'), ctx);
    expect(m.overlays.length).toBe(0);
    expect(m.toast?.text).toMatch(/offline/i);

    // Online opens form
    m.conn.state = 'online';
    press(m, key('n', {}, 'n'), ctx);
    expect(m.overlays.at(-1)?.kind).toBe('form');

    // Attempt traversal name -> rejected in-place with form error
    for (const ch of '../evil.txt') press(m, key(ch, {}, ch), ctx);
    press(m, key('enter'), ctx);
    expect(m.overlays.at(-1)?.kind).toBe('form');
    expect((m.overlays.at(-1) as any).error).toMatch(/path separators/i);
    expect(ctx.calls.filter((c) => c.name === 'uploadFile')).toHaveLength(0);

    // Replace with valid name + content
    const formOv = m.overlays.at(-1) as Extract<typeof m.overlays[number], { kind: 'form' }>;
    formOv.fields[0].value = { text: 'notes.md', cursor: 8 };
    formOv.fields[1].value = { text: '# Hello\n', cursor: 8 };
    press(m, key('enter'), ctx);
    await settle(ctx);
    const up = ctx.calls.find((c) => c.name === 'uploadFile');
    expect(up?.args).toEqual([{ agentId: A.id, dir: 'docs', name: 'notes.md', dataBase64: Buffer.from('# Hello\n', 'utf8').toString('base64'), overwrite: false }]);
  });

  it('edits safe text files in $EDITOR and blocks binary / oversized / truncated files', async () => {
    const fileView: WorkspaceView = { type: 'file', path: 'docs/notes.md', size: 5, content: 'hello', truncated: false, binary: false };
    const { m, ctx } = setupFiles(fileView, 'hello world');
    press(m, key('e', {}, 'e'), ctx);
    await settle(ctx);
    const up = ctx.calls.find((c) => c.name === 'uploadFile');
    expect(up?.args).toEqual([{ agentId: A.id, dir: 'docs', name: 'notes.md', dataBase64: Buffer.from('hello world', 'utf8').toString('base64'), expectedVersion: 'first' }]);

    // Binary file blocked
    const bin = setupFiles({ type: 'file', path: 'pic.png', size: 100, content: '', truncated: false, binary: true });
    press(bin.m, key('e', {}, 'e'), bin.ctx);
    await settle(bin.ctx);
    expect(bin.m.toast?.text).toMatch(/binary/i);
    expect(bin.ctx.calls.filter((c) => c.name === 'uploadFile')).toHaveLength(0);

    // Truncated / oversized file blocked
    const big = setupFiles({ type: 'file', path: 'huge.log', size: MAX_EDIT_BYTES + 1, content: 'abc', truncated: true, binary: false });
    press(big.m, key('e', {}, 'e'), big.ctx);
    await settle(big.ctx);
    expect(big.m.toast?.text).toMatch(/too large/i);
    expect(big.ctx.calls.filter((c) => c.name === 'uploadFile')).toHaveLength(0);
  });

  it('deletes a file from file view with confirm() modal and returns to parent dir', async () => {
    const fileView: WorkspaceView = { type: 'file', path: 'docs/notes.md', size: 5, content: 'hello', truncated: false, binary: false };
    const { m, ctx } = setupFiles(fileView);
    press(m, key('x', {}, 'x'), ctx);
    expect(m.overlays.at(-1)?.kind).toBe('confirm');
    press(m, key('y', {}, 'y'), ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'deleteFile')?.args).toEqual(['docs/notes.md', A.id]);
    expect(m.panels.filesPath).toBe('docs');
  });

  it('property: path-traversal, separator, null-byte, control-char, and size invariants always hold', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (s) => {
        const fn = validateFileName(s);
        if (fn.ok) {
          expect(fn.value.length).toBeGreaterThan(0);
          expect(fn.value.length).toBeLessThanOrEqual(255);
          expect(fn.value).not.toBe('.');
          expect(fn.value).not.toBe('..');
          expect(fn.value).not.toContain('/');
          expect(fn.value).not.toContain('\\');
          expect(fn.value).not.toContain('\0');
        }
        const wp = validateWorkspacePath(s);
        if (wp.ok) {
          expect(wp.value.startsWith('/')).toBe(false);
          expect(wp.value).not.toContain('\\');
          expect(wp.value).not.toContain('\0');
          expect(wp.value.split('/')).not.toContain('..');
        }
        const sp = splitDirAndName(s);
        if (sp.ok) {
          expect(sp.value.dir.split('/')).not.toContain('..');
          expect(sp.value.name).not.toContain('/');
          expect(sp.value.name).not.toBe('..');
          expect(sp.value.name).not.toBe('.');
        }
      }),
      { numRuns: 200 },
    );

    expect(canEditWorkspaceFile({ type: 'file', path: 'a.txt', size: 10, content: 'a\0b', truncated: false, binary: false }).ok).toBe(false);
    expect(isSafeTextContent('a\0b').ok).toBe(false);
    expect(isSafeTextContent('x'.repeat(MAX_EDIT_BYTES + 1)).ok).toBe(false);
    expect(isSafeTextContent('ok text').ok).toBe(true);
    expect(extOf('notes.MD')).toBe('md');
    expect(extOf('Makefile')).toBe('txt');
  });
});
