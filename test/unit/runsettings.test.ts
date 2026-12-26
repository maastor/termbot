import { describe, expect, it } from 'vitest';
import { emptyRun, readContext, readLayered, readLlm, runLabel, fetchRun, tokens } from '../../src/state/runsettings.js';
import { ApiError } from '../../src/api/client.js';
import { key } from '../../src/term/input.js';
import { update } from '../../src/state/update.js';
import { view } from '../../src/ui/view.js';
import type { Model } from '../../src/state/model.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

describe('run settings capability parsing', () => {
  it('reads the current server shape (model only) and leaves effort disabled', () => {
    const r = emptyRun();
    readLlm(r, { override: {}, effective: { providerId: 'xai', model: 'grok-4' } });
    readContext(r, { provider: 'xai', model: 'grok-4', window: 131072, source: 'known', overrides: { model: null } });
    expect(r).toMatchObject({ modelSupported: true, provider: 'xai', model: 'grok-4', window: 131072, contextSupported: true, contextPerBot: false, effortSupported: false });
    expect(runLabel(r)).toBe('xai · grok-4 · 131k ctx');
  });
  it('enables effort and per-bot context when the server advertises them', () => {
    const r = emptyRun();
    readLlm(r, { override: { model: 'grok-4', effort: 'high', contextWindow: 64000 }, effective: { providerId: 'xai', model: 'grok-4', effort: 'high', contextWindow: 64000 }, supports: { effort: ['low', 'medium', 'high', 'max'], contextWindow: true } });
    expect(r).toMatchObject({ effortSupported: true, effort: 'high', efforts: ['low', 'medium', 'high', 'max'], contextPerBot: true, contextOverride: 64000, window: 64000 });
    expect(runLabel(r)).toBe('xai · grok-4 · 64k ctx · effort high');
  });
  it('degrades to disabled controls on 404 and formats tokens', async () => {
    const api = { get: async () => { throw new ApiError(404, 'http_404', 'not found'); }, put: async () => ({}) } as never;
    const r = await fetchRun(api, 'a');
    expect(r).toMatchObject({ loaded: true, modelSupported: false, contextSupported: false, effortSupported: false });
    expect(tokens(1_000_000)).toBe('1M');
    expect(tokens(32_000)).toBe('32k');
  });
});

describe('run settings menu', () => {
  const A = agent('Shopping');
  function setup(llm: unknown) {
    let m!: Model;
    m = onlineModel([A], { open: A.id, messages: { [A.id]: [] } });
    const ctx = fakeCtx(() => m, {
      get: (p: string) => (p.startsWith('/api/llm/capabilities') ? new ApiError(404, 'http_404', 'not found') : p.includes('/llm') ? llm : { provider: 'mock', model: 'mock', window: 32000, source: 'fallback', overrides: { model: null } }),
      put: (_p: string, b: unknown) => ({ override: b, effective: { providerId: 'mock', model: 'mock' } }),
      providers: { providers: [{ id: 'mock', label: 'Mock', models: ['mock', 'mock-large'] }, { id: 'xai', label: 'xAI', needsKey: true, keySet: false, models: ['grok-4'] }], default: { provider: 'mock', model: 'mock' } },
    });
    const press = (...ids: string[]) => { for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? key(id, {}, id) : key(id) }, ctx); };
    return { get m() { return m; }, ctx, press };
  }
  it('shows current values in the header, disables effort on an older server, and changes the model', async () => {
    const t = setup({ override: {}, effective: { providerId: 'mock', model: 'mock' } });
    update(t.m, { type: 'key', key: key('escape') }, t.ctx); // input → bots
    t.m.focus = 'chat';
    const { loadRun } = await import('../../src/state/update.js');
    loadRun(t.m, A.id, t.ctx);
    await settle(t.ctx);
    expect(view(t.m).toText()).toContain('mock · ctx unknown');
    expect(view(t.m).toText()).not.toContain('32k ctx');
    t.press('m');
    const o = t.m.overlays.at(-1)!;
    expect(o.kind).toBe('picker');
    const txt = view(t.m).toText();
    expect(txt).toContain('Effort');
    expect(txt).toContain('needs a newer Maestro');
    t.press('down', 'down', 'enter'); // Effort is disabled: stays open, explains
    expect(t.m.overlays.at(-1)?.kind).toBe('picker');
    expect(t.m.toast?.text).toMatch(/newer/);
    t.press('k', 'k', 'enter'); // Model
    await settle(t.ctx);
    const models = t.m.overlays.at(-1) as Extract<Model['overlays'][number], { kind: 'picker' }>;
    expect(models.items.map((i) => i.label)).toContain('Mock · mock-large');
    expect(models.items.find((i) => i.label === 'xAI · grok-4')?.disabled).toMatch(/API key/);
    models.idx = models.items.findIndex((i) => i.label === 'Mock · mock-large');
    t.press('enter');
    await settle(t.ctx);
    const put = t.ctx.calls.find((c) => c.name === 'put');
    expect(put?.args).toEqual([`/api/agents/${A.id}/llm`, { provider: 'mock', model: 'mock-large' }]);
  });
  it('sets effort through the llm endpoint when supported, keeping the model override', async () => {
    const t = setup({ override: { model: 'mock' }, effective: { providerId: 'mock', model: 'mock', effort: 'medium' }, supports: { effort: ['low', 'medium', 'high'] } });
    const { act, loadRun } = await import('../../src/state/update.js');
    loadRun(t.m, A.id, t.ctx); await settle(t.ctx);
    act(t.m, 'pick-effort', t.ctx);
    const o = t.m.overlays.at(-1) as Extract<Model['overlays'][number], { kind: 'picker' }>;
    o.idx = o.items.findIndex((i) => i.value === 'high');
    t.press('enter'); await settle(t.ctx);
    expect(t.ctx.calls.find((c) => c.name === 'put')?.args[1]).toMatchObject({ model: 'mock', effort: 'high' });
  });
  it('sets a per-model context window on servers without per-bot context', async () => {
    const t = setup({ override: {}, effective: { providerId: 'mock', model: 'mock' } });
    const { act, loadRun } = await import('../../src/state/update.js');
    loadRun(t.m, A.id, t.ctx); await settle(t.ctx);
    act(t.m, 'pick-context', t.ctx);
    const o = t.m.overlays.at(-1) as Extract<Model['overlays'][number], { kind: 'picker' }>;
    expect(o.title).toContain('all bots on this model');
    o.idx = o.items.findIndex((i) => i.value === '64000');
    t.press('enter'); await settle(t.ctx);
    expect(t.ctx.calls.find((c) => c.name === 'put')?.args).toEqual(['/api/context', { model: 'mock', contextWindow: 64000 }]);
  });
});

describe('layered run settings (chat → agent → global, CLI providers)', () => {
  const A = agent('Shopping');
  const eff = (o: Record<string, unknown> = {}) => ({ providerId: 'codex', model: 'gpt-5-codex', effortLevels: ['minimal', 'low', 'medium', 'high', 'xhigh'], sources: { provider: 'agent', model: 'agent', effort: 'default', contextWindow: 'default' }, window: { tokens: 32000, source: 'fallback' }, agentic: true, ...o });
  function setup(thread: Record<string, unknown>) {
    let m!: Model;
    m = onlineModel([A], { open: A.id, messages: { [A.id]: [] } });
    const ctx = fakeCtx(() => m, {
      get: (p: string) => p.startsWith('/api/llm/capabilities') ? { provider: 'mock', effortLevels: null }
        : p === '/api/cli' ? { clis: [{ id: 'codex', installed: true }, { id: 'gemini-cli', installed: false, install: 'npm i -g @google/gemini-cli' }] }
        : p.includes('/llm') ? thread : {},
      put: (_p: string, b: unknown) => ({ override: b, agentOverride: {}, effective: eff() }),
      providers: { providers: [
        { id: 'xai', label: 'xAI (Grok)', kind: 'openai', needsKey: true, keySet: true, staticModels: ['grok-4.7'] },
        { id: 'codex', label: 'Codex CLI', kind: 'cli', staticModels: [] },
        { id: 'gemini-cli', label: 'Gemini CLI', kind: 'cli', staticModels: ['gemini-3-pro'] },
      ], default: { provider: 'xai', model: 'grok-4.7' } },
    });
    const press = (...ks: string[]) => { for (const k of ks) update(m, { type: 'key', key: k.length === 1 ? key(k, {}, k) : key(k.replace('alt+', ''), { alt: k.startsWith('alt+') }) }, ctx); };
    return { m: () => m, ctx, press };
  }
  it('reads layers, sources and per-model effort levels', () => {
    const r = emptyRun();
    readLayered(r, { override: { effort: 'high' }, agentOverride: { provider: 'codex' }, effective: eff({ effort: 'high', sources: { provider: 'agent', model: 'agent', effort: 'chat', contextWindow: 'default' } }) });
    expect(r).toMatchObject({ layered: true, provider: 'codex', effortSupported: true, effort: 'high', chatOverride: { effort: 'high' }, agentOverride: { provider: 'codex' }, contextPerBot: true, agentic: true });
    expect(runLabel(r)).toBe('codex · gpt-5-codex (bot) · ctx unknown · effort high (chat)');
    const cli = emptyRun();
    readLayered(cli, { override: {}, agentOverride: {}, effective: eff({ providerId: 'claude-code', model: 'opus', effort: null, cliConfigSource: '~/.claude/settings.json', sources: { provider: 'agent', model: 'cli-config', effort: 'default', contextWindow: 'table' }, window: { tokens: 200000, source: 'table' } }) });
    expect(cli.cliConfigSource).toBe('~/.claude/settings.json');
    expect(runLabel(cli)).toBe('claude-code · opus (cli) · 200k ctx est · effort default');
    const none = emptyRun();
    readLayered(none, { override: {}, agentOverride: {}, effective: eff({ providerId: 'mock', model: 'mock', effortLevels: null }) });
    expect(none).toMatchObject({ effortSupported: false, effortNote: 'mock has no effort setting' });
  });
  it('shows resolved model name instead of CLI default and ctx unknown instead of invented 32k', async () => {
    const cli = emptyRun();
    readLayered(cli, {
      override: {},
      agentOverride: { provider: 'claude-code' },
      effective: {
        providerId: 'claude-code',
        model: 'CLI default',
        resolvedModel: 'claude-sonnet-4-5',
        effortLevels: ['low', 'high'],
        effort: null,
        sources: { provider: 'agent', model: 'cli-default', effort: 'default', contextWindow: 'unknown' },
        window: { tokens: null, source: 'unknown' },
        agentic: true,
      },
    });
    expect(runLabel(cli)).toBe('claude-code · claude-sonnet-4-5 · ctx unknown · effort default');
    expect(runLabel(cli)).not.toContain('CLI default');
    expect(runLabel(cli)).not.toContain('32k');

    const t = setup({
      override: {},
      agentOverride: { provider: 'claude-code' },
      effective: {
        providerId: 'claude-code',
        model: '',
        resolvedModel: 'claude-sonnet-4-5',
        effortLevels: ['low', 'high'],
        effort: null,
        sources: { provider: 'agent', model: 'cli-default', effort: 'default', contextWindow: 'fallback' },
        window: { tokens: 32000, source: 'fallback' },
        agentic: true,
      },
    });
    t.press('alt+m'); await settle(t.ctx);
    const header = view(t.m()).toText();
    expect(header).toContain('claude-code · claude-sonnet-4-5');
    expect(header).toContain('ctx unknown');
    expect(header).not.toContain('32k ctx');
    expect(header).not.toContain('CLI default');

    t.press('alt+m'); await settle(t.ctx);
    const menuText = view(t.m()).toText();
    expect(menuText).toContain('claude-sonnet-4-5');
    expect(menuText).toContain('(resolved)');
    expect(menuText).not.toContain('CLI default');
  });
  it('model picker lists CLI providers after API ones and disables ones not installed', async () => {
    const t = setup({ override: {}, agentOverride: {}, effective: eff() });
    t.press('alt+m'); await settle(t.ctx);
    t.press('alt+m'); await settle(t.ctx);
    expect(t.m().overlays.at(-1)).toMatchObject({ kind: 'picker' });
    t.press('enter'); await settle(t.ctx);
    const o = t.m().overlays.at(-1) as { items: { label: string; disabled?: string }[] };
    const labels = o.items.map((i) => i.label);
    expect(labels.indexOf('xAI (Grok) · grok-4.7')).toBeLessThan(labels.indexOf('CLI · Codex CLI · its default model'));
    expect(o.items.find((i) => i.label === 'CLI · Gemini CLI · gemini-3-pro')?.disabled).toBe('not installed');
    expect((t.m().overlays.at(-1) as { note?: string }).note).toContain('npm i -g @google/gemini-cli');
  });
  it('effort writes to the agent layer by default and to the chat layer after switching scope', async () => {
    const t = setup({ override: {}, agentOverride: { provider: 'codex' }, effective: eff() });
    t.press('alt+m'); await settle(t.ctx); t.press('alt+m'); await settle(t.ctx);
    t.press('down', 'down', 'enter'); // Effort (pushed on top of sticky runMenu)
    const pick = (label: string) => { const o = t.m().overlays.at(-1) as { items: { label: string }[]; idx: number }; o.idx = o.items.findIndex((i) => i.label === label); t.press('enter'); };
    pick('high'); await settle(t.ctx);
    const put1 = t.ctx.calls.filter((c) => c.name === 'put').at(-1)!;
    expect(put1.args).toEqual([`/api/agents/${A.id}/llm`, { provider: 'codex', effort: 'high' }]);
    // Sticky runMenu is still open underneath; toggle "Applies to" → this chat
    expect(t.m().overlays.at(-1)).toMatchObject({ kind: 'picker', id: 'run-settings', sticky: true });
    t.press('end', 'enter');
    expect(t.m().runSettings[A.id].scope).toBe('chat');
    t.press('up', 'enter'); pick('low'); await settle(t.ctx);
    const put2 = t.ctx.calls.filter((c) => c.name === 'put').at(-1)!;
    expect(put2.args).toEqual([`/api/threads/${encodeURIComponent(`agent:${A.id}`)}/llm`, { effort: 'low' }]);
  });
  it('effort is disabled with the model\'s reason when the model has no levels', async () => {
    const t = setup({ override: {}, agentOverride: {}, effective: eff({ providerId: 'mock', model: 'mock', effortLevels: null }) });
    t.press('alt+m'); await settle(t.ctx); t.press('alt+m'); await settle(t.ctx);
    const o = t.m().overlays.at(-1) as { items: { value: string; disabled?: string }[] };
    expect(o.items.find((i) => i.value === 'effort')?.disabled).toBe('mock has no effort setting');
  });
});
