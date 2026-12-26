import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { CliStatus, ProviderView } from '../../src/api/types.js';
import type { Model } from '../../src/state/model.js';
import { cliStatusText, formatProviderDefault } from '../../src/state/apikeys.js';
import { act, onHello, update } from '../../src/state/update.js';
import { key } from '../../src/term/input.js';
import { panelItems } from '../../src/ui/panels.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Helper');

const PROVIDERS: ProviderView[] = [
  { id: 'xai', label: 'xAI', kind: 'openai', needsKey: true, keySet: true, keyHint: 'xai-…99', models: ['grok-4'] },
  { id: 'agy', label: 'Antigravity', kind: 'cli', staticModels: ['gemini-3-pro', 'claude-sonnet'] },
  { id: 'claude-code', label: 'Claude Code', kind: 'cli', staticModels: ['sonnet'] },
  { id: 'cursor', label: 'Cursor CLI', kind: 'cli', staticModels: [] },
  { id: 'codex', label: 'Codex CLI', kind: 'cli', staticModels: [] },
  { id: 'mock', label: 'Mock', kind: 'mock', staticModels: ['mock'] },
];

const CLIS: CliStatus[] = [
  { id: 'agy', label: 'Antigravity', installed: true, bin: '/usr/local/bin/agy', version: '1.4.2', auth: { state: 'login', detail: 'Signed in' } },
  { id: 'claude-code', label: 'Claude Code', installed: true, bin: '/usr/local/bin/claude', auth: { state: 'subscription', detail: 'Claude Max' } },
  { id: 'cursor', label: 'Cursor CLI', installed: true, bin: '/usr/local/bin/cursor-agent', version: '0.5.0', login: 'cursor-agent login', auth: { state: 'logged_out', detail: 'Not logged in' } },
  { id: 'codex', label: 'Codex CLI', installed: false, bin: null, version: null, install: 'npm i -g @openai/codex', auth: { state: 'logged_out' } },
];

function setupSettings(opts: {
  clis?: CliStatus[] | Error;
  providerModels?: unknown | ((id: string) => unknown);
  defaultProvider?: string;
  defaultModel?: string;
} = {}) {
  let m!: Model;
  m = onlineModel([A], { open: A.id, cols: 140, rows: 36 });
  const defProv = opts.defaultProvider ?? 'xai';
  const defMod = opts.defaultModel ?? 'grok-4';
  const ctx = fakeCtx(() => m, {
    get: (p: string) => {
      if (p === '/api/cli') {
        if (opts.clis instanceof Error) return opts.clis;
        return { clis: opts.clis ?? CLIS };
      }
      if (p.startsWith('/api/llm/capabilities')) return new ApiError(404, 'http_404', 'not found');
      if (p.includes('/llm')) return { override: {}, effective: { providerId: defProv, model: defMod } };
      return {};
    },
    providers: { providers: PROVIDERS, default: { provider: defProv, model: defMod } },
    settings: { provider: defProv, model: defMod, shellApproval: 'ask', timezone: 'UTC', maxSteps: '10', workspaceDir: '/tmp', skillsDir: '/tmp', tools: [] },
    putSettings: (body: Record<string, unknown>) => ({ provider: body.provider ?? defProv, model: body.model ?? defMod }),
    providerModels: opts.providerModels ?? ((id: string) => ({ models: id === 'xai' ? ['grok-4'] : [] })),
  });
  const press = (...ks: string[]) => {
    for (const k of ks) {
      update(m, { type: 'key', key: k.length === 1 ? key(k, {}, k) : key(k) }, ctx);
    }
  };
  return { get m() { return m; }, ctx, press };
}

function rowText(m: Model, id: string): string {
  const row = panelItems(m).find((r) => r.key === id);
  if (!row) throw new Error(`Row ${id} not found`);
  return row.cols.map((s) => s.text).join('');
}

function selectRow(m: Model, id: string) {
  const idx = panelItems(m).findIndex((r) => r.key === id);
  if (idx < 0) throw new Error(`Row ${id} not found`);
  m.panels.idx = idx;
}

describe('Settings CLI provider status and actions (MT-67)', () => {
  it('formats CLI status text for installed, version, api_key, sign in first, and not installed', () => {
    expect(cliStatusText({ id: 'agy', installed: true, version: '1.4.2', auth: { state: 'login' } })).toBe('installed 1.4.2');
    expect(cliStatusText({ id: 'claude-code', installed: true, auth: { state: 'subscription' } })).toBe('installed');
    expect(cliStatusText({ id: 'gemini-cli', installed: true, version: '0.9.0', auth: { state: 'api_key' } })).toBe('installed 0.9.0 · API key');
    expect(cliStatusText({ id: 'cursor', installed: true, version: '0.5.0', auth: { state: 'logged_out' } })).toBe('installed 0.5.0 · sign in first');
    expect(cliStatusText({ id: 'codex', installed: false })).toBe('not installed');
  });

  it('fetches /api/cli in Settings and renders installed/version/sign-in/not-installed on CLI rows', async () => {
    const { m, ctx } = setupSettings();
    act(m, 'view-settings', ctx);
    await settle(ctx);

    expect(rowText(m, 'agy')).toContain('installed 1.4.2');
    expect(rowText(m, 'agy')).not.toContain('no key needed');
    expect(rowText(m, 'claude-code')).toContain('installed');
    expect(rowText(m, 'claude-code')).not.toContain('no key needed');
    expect(rowText(m, 'cursor')).toContain('installed 0.5.0 · sign in first');
    expect(rowText(m, 'cursor')).toContain('cursor-agent login');
    expect(rowText(m, 'codex')).toContain('not installed');
    expect(rowText(m, 'codex')).toContain('npm i -g @openai/codex');
    // Non-CLI rows keep their existing status; mock is honestly labeled offline demo (not green "no key needed")
    expect(rowText(m, 'xai')).toContain('key xai-…99');
    expect(rowText(m, 'mock')).toContain('offline demo');
    expect(rowText(m, 'mock')).not.toContain('no key needed');
  });

  it('gracefully falls back when /api/cli is unavailable on older servers', async () => {
    const { m, ctx } = setupSettings({ clis: new ApiError(404, 'http_404', 'not found') });
    act(m, 'view-settings', ctx);
    await settle(ctx);

    expect(m.panels.error).toBeUndefined();
    expect(rowText(m, 'agy')).toContain('no key needed');
  });

  it('pressing p on a not-installed CLI warns with install hint and does not silently set default', async () => {
    const { m, ctx, press } = setupSettings();
    act(m, 'view-settings', ctx);
    await settle(ctx);
    selectRow(m, 'codex');

    press('p');
    await settle(ctx);

    expect(ctx.calls.filter((c) => c.name === 'putSettings')).toHaveLength(0);
    const overlay = m.overlays.at(-1);
    expect(overlay?.kind).toBe('confirm');
    if (overlay?.kind === 'confirm') {
      expect(overlay.title).toBe('Codex CLI is not installed');
      expect(overlay.body).toContain('npm i -g @openai/codex');
      expect(overlay.danger).toBe(true);
    }

    // Escape cancels without changing default
    press('escape');
    await settle(ctx);
    expect(m.overlays).toHaveLength(0);
    expect(ctx.calls.filter((c) => c.name === 'putSettings')).toHaveLength(0);

    // Explicit y confirmation sets default
    press('p', 'y');
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'putSettings')?.args[0]).toEqual({ provider: 'codex' });
  });

  it('pressing p on an installed signed-out CLI sets default and reminds to sign in first', async () => {
    const { m, ctx, press } = setupSettings();
    act(m, 'view-settings', ctx);
    await settle(ctx);
    selectRow(m, 'cursor');

    press('p');
    await settle(ctx);

    expect(ctx.calls.find((c) => c.name === 'putSettings')?.args[0]).toEqual({ provider: 'cursor' });
    expect(m.toast?.text).toContain('Sign in first: cursor-agent login');
  });

  it('pressing m on a not-installed CLI shows a visible warning with install hint', async () => {
    const { m, ctx, press } = setupSettings();
    act(m, 'view-settings', ctx);
    await settle(ctx);
    selectRow(m, 'codex');

    press('m');
    await settle(ctx);

    expect(ctx.calls.filter((c) => c.name === 'providerModels')).toHaveLength(0);
    expect(m.overlays).toHaveLength(0);
    expect(m.toast).toMatchObject({ kind: 'error' });
    expect(m.toast?.text).toContain('Codex CLI is not installed');
    expect(m.toast?.text).toContain('npm i -g @openai/codex');
  });

  it('pressing m on an installed CLI opens model picker using fetched or staticModels fallback', async () => {
    // /api/providers/agy/models returns empty -> falls back to staticModels
    const { m, ctx, press } = setupSettings({ providerModels: { models: [] } });
    act(m, 'view-settings', ctx);
    await settle(ctx);
    selectRow(m, 'agy');

    press('m');
    expect(m.toast?.text).toContain('Loading Antigravity models');
    await settle(ctx);

    const picker = m.overlays.at(-1);
    expect(picker?.kind).toBe('picker');
    if (picker?.kind === 'picker') {
      expect(picker.title).toBe('Antigravity models');
      expect(picker.items.map((i) => i.value)).toEqual(['gemini-3-pro', 'claude-sonnet', '\u0000custom']);
    }
  });

  it('pressing m on an installed CLI with no model list opens the custom model form with sign-in note when logged out', async () => {
    const { m, ctx, press } = setupSettings({ providerModels: new ApiError(404, 'http_404', 'not found') });
    act(m, 'view-settings', ctx);
    await settle(ctx);
    selectRow(m, 'cursor');

    press('m');
    await settle(ctx);

    const formOverlay = m.overlays.at(-1);
    expect(formOverlay?.kind).toBe('form');
    if (formOverlay?.kind === 'form') {
      expect(formOverlay.title).toBe('Default model for Cursor CLI');
      expect(formOverlay.fields[0].hint).toContain('Sign in first: cursor-agent login');
    }
  });

  it('pressing m while Settings is still loading gives visible feedback instead of silently dropping', async () => {
    const { m, ctx, press } = setupSettings();
    act(m, 'view-settings', ctx);
    await settle(ctx);
    selectRow(m, 'agy');
    m.panels.loading = true;

    press('m');
    expect(m.toast?.text).toContain('Wait for the current view to load.');
  });

  it('welcome picker uses the same status source and shows version for installed CLIs', async () => {
    let m!: Model;
    m = onlineModel([A], {});
    m.firstRun = true;
    m.conn.everOnline = false;
    const ctx = fakeCtx(() => m, {
      providers: { providers: PROVIDERS, default: { provider: 'mock', model: 'mock' } },
      get: (p: string) => (p === '/api/cli' ? { clis: CLIS } : []),
      putSettings: { provider: 'agy' },
    });
    onHello(m, { bootId: 'b', running: [], approvals: [], replay: 'exact' } as never, false, ctx);
    await settle(ctx);

    const o = m.overlays.at(-1);
    expect(o?.kind).toBe('picker');
    if (o?.kind === 'picker') {
      expect(o.items.map((i) => i.value)).toEqual(['agy', 'claude-code', 'cursor', 'codex', 'mock', '']);
      expect(o.items[0].hint).toBe('installed 1.4.2');
      expect(o.items[0].disabled).toBeUndefined();
      expect(o.items[1].hint).toBe('installed');
      expect(o.items[2].hint).toBe('installed 0.5.0 · sign in first');
      expect(o.items[3].disabled).toBe('not installed');
    }
    // Renders cleanly
    expect(view(m).toText()).toContain('Antigravity');
  });
});

describe('Fresh install mock provider consistency (MT-77)', () => {
  it('formatProviderDefault labels mock honestly and deduplicates matching provider/model', () => {
    expect(formatProviderDefault('mock', 'mock')).toBe('mock (offline demo)');
    expect(formatProviderDefault('mock', '')).toBe('mock (offline demo)');
    expect(formatProviderDefault('xai', 'grok-4')).toBe('xai · grok-4');
    expect(formatProviderDefault('claude-code', '')).toBe('claude-code');
    expect(formatProviderDefault('', '')).toBe('—');
  });

  it('Settings header, This bot, and Global providers show mock as offline demo without mock · mock', async () => {
    const { m, ctx } = setupSettings({ defaultProvider: 'mock', defaultModel: 'mock' });
    m.openId = A.id;
    m.runSettings[A.id] = {
      loaded: true, layered: true, scope: 'agent', agentOverride: {}, chatOverride: {},
      sources: { provider: 'global', model: 'default' }, agentic: false,
      provider: 'mock', model: 'mock', overrideModel: '', overrideProvider: '',
      modelSupported: true, window: 32000, windowSource: 'fallback',
      contextSupported: true, contextPerBot: true, contextOverride: null,
      effort: null, effortSupported: false, efforts: [],
    };
    act(m, 'view-settings', ctx);
    await settle(ctx);

    const rendered = view(m).toText();
    expect(rendered).toContain('mock (offline demo)');
    expect(rendered).not.toContain('mock · mock');
    expect(rendered).not.toContain('default · mock');

    const mockRow = panelItems(m).find((r) => r.key === 'mock');
    expect(mockRow).toBeDefined();
    const text = mockRow!.cols.map((c) => c.text).join('');
    expect(text).toContain('offline demo');
    expect(text).not.toContain('no key needed');
    expect(text).not.toContain('default · mock');
    const statusCol = mockRow!.cols.find((c) => c.text.includes('offline demo'));
    expect(statusCol?.style?.fg).toBe(m.theme.warn);

    expect(rowText(m, ':bot-model')).toContain('mock (offline demo)');
  });

  it('welcome onboarding updates health provider/model immediately on confirmation', async () => {
    let m!: Model;
    m = onlineModel([A], {});
    m.firstRun = true;
    m.conn.everOnline = false;
    const ctx = fakeCtx(() => m, {
      providers: { providers: PROVIDERS, default: { provider: 'mock', model: 'mock' } },
      get: (p: string) => (p === '/api/cli' ? { clis: CLIS } : []),
      putSettings: { provider: 'agy', model: 'gemini-3-pro' },
    });
    onHello(m, { bootId: 'b', running: [], approvals: [], replay: 'exact' } as never, false, ctx);
    await settle(ctx);
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);

    expect(m.conn.health?.provider).toBe('agy');
    expect(m.conn.health?.model).toBe('gemini-3-pro');
  });
});
