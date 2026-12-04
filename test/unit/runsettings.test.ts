import { describe, expect, it } from 'vitest';
import { emptyRun, readContext, readLlm, runLabel, fetchRun, tokens } from '../../src/state/runsettings.js';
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
      get: (p: string) => (p.includes('/llm') ? llm : { provider: 'mock', model: 'mock', window: 32000, source: 'fallback', overrides: { model: null } }),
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
    expect(view(t.m).toText()).toContain('mock · 32k ctx');
    t.press('m');
    const o = t.m.overlays.at(-1)!;
    expect(o.kind).toBe('picker');
    const txt = view(t.m).toText();
    expect(txt).toContain('Effort');
    expect(txt).toContain('needs a newer local-grokbot');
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
