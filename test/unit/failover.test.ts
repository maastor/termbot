import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { ProviderView, Settings } from '../../src/api/types.js';
import { formatFailoverTarget } from '../../src/state/apikeys.js';
import type { Model } from '../../src/state/model.js';
import { act, update } from '../../src/state/update.js';
import { key } from '../../src/term/input.js';
import { panelItems } from '../../src/ui/panels.js';
import { themeByName } from '../../src/ui/theme.js';
import { buildTranscript, isFailoverNotice, prependTranscript, visible } from '../../src/ui/transcript.js';
import { view } from '../../src/ui/view.js';
import { lineWidth } from '../../src/ui/wrap.js';
import { agent, fakeCtx, msg, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Helper');

const PROVIDERS: ProviderView[] = [
  { id: 'anthropic', label: 'Anthropic', kind: 'anthropic', needsKey: true, keySet: true, keyHint: 'sk-…11', models: ['claude-sonnet-4'] },
  { id: 'openai', label: 'OpenAI', kind: 'openai', needsKey: true, keySet: true, keyHint: 'sk-…22', models: ['gpt-4o'] },
];

function setupSettings(settingsOverrides: Partial<Settings> = {}) {
  let m!: Model;
  m = onlineModel([A], { open: A.id, cols: 120, rows: 36 });
  let stored: Settings = {
    provider: 'anthropic',
    model: 'claude-sonnet-4',
    shellApproval: 'ask',
    timezone: 'UTC',
    maxSteps: '10',
    workspaceDir: '/tmp',
    skillsDir: '/tmp',
    tools: [],
    ...settingsOverrides,
  };
  const ctx = fakeCtx(() => m, {
    get: (p: string) => {
      if (p === '/api/cli') return { clis: [] };
      if (p.startsWith('/api/llm/capabilities')) return new ApiError(404, 'http_404', 'not found');
      if (p.includes('/llm')) return { override: {}, effective: { providerId: stored.provider, model: stored.model } };
      return {};
    },
    providers: { providers: PROVIDERS, default: { provider: stored.provider, model: stored.model } },
    settings: () => stored,
    putSettings: (body: Record<string, unknown>) => {
      stored = { ...stored, ...body };
      return stored;
    },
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

describe('MT-48 slice1: Failover settings display & edit', () => {
  it('formats failover target strings for off, provider+model, partial, mock, and ascii', () => {
    expect(formatFailoverTarget(undefined, undefined)).toBe('off');
    expect(formatFailoverTarget('', '')).toBe('off');
    expect(formatFailoverTarget('openai', 'gpt-4o')).toBe('openai · gpt-4o');
    expect(formatFailoverTarget('openai', 'gpt-4o', true)).toBe('openai / gpt-4o');
    expect(formatFailoverTarget('openai', '')).toBe('openai');
    expect(formatFailoverTarget('', 'gpt-4o')).toBe('gpt-4o');
    expect(formatFailoverTarget('mock', 'mock')).toBe('mock (offline demo)');
  });

  it('displays failover row as off when unconfigured and as provider · model when configured', async () => {
    const off = setupSettings();
    act(off.m, 'view-settings', off.ctx);
    await settle(off.ctx);
    expect(rowText(off.m, ':failover')).toContain('Failover');
    expect(rowText(off.m, ':failover')).toContain('off');

    const on = setupSettings({ failoverProvider: 'openai', failoverModel: 'gpt-4o' });
    act(on.m, 'view-settings', on.ctx);
    await settle(on.ctx);
    expect(rowText(on.m, ':failover')).toContain('openai · gpt-4o');
  });

  it('edits failoverProvider and failoverModel via Settings form and can clear to off', async () => {
    const { m, ctx, press } = setupSettings();
    act(m, 'view-settings', ctx);
    await settle(ctx);
    selectRow(m, ':failover');

    press('enter');
    const top = m.overlays.at(-1);
    expect(top?.kind).toBe('form');
    if (top?.kind === 'form') {
      expect(top.title).toBe('Rate-limit failover');
      expect(top.fields.map((f) => f.key)).toEqual(['failoverProvider', 'failoverModel']);
      for (const ch of 'openai') press(ch);
      press('tab');
      for (const ch of 'gpt-4o') press(ch);
      press('enter');
    }
    await settle(ctx);

    const put = ctx.calls.find((c) => c.name === 'putSettings');
    expect(put?.args[0]).toEqual({ failoverProvider: 'openai', failoverModel: 'gpt-4o' });
    expect(m.panels.settings?.failoverProvider).toBe('openai');
    expect(m.panels.settings?.failoverModel).toBe('gpt-4o');
    expect(rowText(m, ':failover')).toContain('openai · gpt-4o');
    expect(m.toast?.text).toContain('Failover saved: openai · gpt-4o');

    // Clear both fields to turn failover off
    selectRow(m, ':failover');
    press('enter');
    const clearForm = m.overlays.at(-1);
    expect(clearForm?.kind).toBe('form');
    if (clearForm?.kind === 'form') {
      clearForm.fields[0].value.text = '';
      clearForm.fields[0].value.cursor = 0;
      clearForm.fields[1].value.text = '';
      clearForm.fields[1].value.cursor = 0;
      press('enter');
    }
    await settle(ctx);

    const puts = ctx.calls.filter((c) => c.name === 'putSettings');
    expect(puts.at(-1)?.args[0]).toEqual({ failoverProvider: '', failoverModel: '' });
    expect(rowText(m, ':failover')).toContain('off');
    expect(m.toast?.text).toContain('Failover turned off.');
  });

  it('documents CLI provider ids and zero-activity CLI primary rule in the :failover form hint and placeholder', async () => {
    const { m, ctx, press } = setupSettings();
    act(m, 'view-settings', ctx);
    await settle(ctx);
    selectRow(m, ':failover');

    press('enter');
    const top = m.overlays.at(-1);
    expect(top?.kind).toBe('form');
    if (top?.kind === 'form') {
      const providerField = top.fields[0];
      expect(providerField.key).toBe('failoverProvider');
      expect(providerField.placeholder).toContain('claude-code');
      expect(providerField.hint).toMatch(/CLI provider id/i);
      expect(providerField.hint).toMatch(/CLI primary only fails over before any output\/tool activity/i);
    }

    const rendered = view(m).toText().replace(/[│]/g, ' ').replace(/\s+/g, ' ');
    expect(rendered).toContain('claude-code');
    expect(rendered).toContain('CLI primary only fails over before any output/tool activity.');
  });
});

describe('MT-48 slice1: Failover notice rendering', () => {
  const failoverMeta = {
    kind: 'failover',
    fromProvider: 'anthropic',
    fromModel: 'claude-sonnet-4',
    toProvider: 'openai',
    toModel: 'gpt-4o',
    reason: 'rate_limit',
  };

  it('treats failover notices as visible for both system and assistant roles while keeping plain system messages hidden', () => {
    const sysFailover = msg(A, 'system', 'Switched after rate limit.', { meta: failoverMeta });
    const asstFailover = msg(A, 'assistant', 'Switched after rate limit.', { meta: failoverMeta });
    const plainSystem = msg(A, 'system', 'Internal system prompt');

    expect(isFailoverNotice(sysFailover)).toBe(true);
    expect(isFailoverNotice(asstFailover)).toBe(true);
    expect(visible(sysFailover)).toBe(true);
    expect(visible(asstFailover)).toBe(true);
    expect(visible(plainSystem)).toBe(false);
  });

  it('renders failover notice distinctly from assistant replies and preserves following assistant header', () => {
    for (const role of ['system', 'assistant'] as const) {
      const userMsg = msg(A, 'user', 'Summarize the doc', { createdAt: NOW - 60_000 });
      const notice = msg(A, role, 'Rate limit hit on anthropic/claude-sonnet-4; switched to openai/gpt-4o.', {
        createdAt: NOW - 55_000,
        meta: failoverMeta,
      });
      const reply = msg(A, 'assistant', 'Here is the summary.', {
        createdAt: NOW - 50_000,
        meta: { model: 'gpt-4o' },
      });
      const m = onlineModel([A], { open: A.id, cols: 100, rows: 30, messages: { [A.id]: [userMsg, notice, reply] } });
      const rendered = view(m).toText();

      expect(rendered).toContain('↻ Model failover · rate limit');
      expect(rendered).toContain('anthropic/claude-sonnet-4 → openai/gpt-4o');
      expect(rendered).toContain('Rate limit hit on anthropic/claude-sonnet-4');
      expect(rendered).toContain('switched to');
      // Following assistant reply still renders its own header (not merged into the notice).
      expect(rendered).toMatch(/Helper\s+\d+:\d+ [AP]M · gpt-4o/);
      expect(rendered).toContain('Here is the summary.');
      // Notice itself does not get a bot header above it.
      const lines = rendered.split('\n');
      const noticeLine = lines.findIndex((l) => l.includes('Model failover'));
      expect(noticeLine).toBeGreaterThan(0);
      expect(lines[noticeLine - 1]).not.toContain('Helper');
    }
  });

  it('renders failover notice in ASCII mode within width and keeps thinking indicator when running', () => {
    const notice = msg(A, 'system', 'Switched to fallback model after rate limit.', {
      createdAt: NOW - 5_000,
      meta: failoverMeta,
    });
    const opts = {
      theme: themeByName('dark'),
      width: 56,
      agent: A,
      agentsById: new Map([[A.id, A]]),
      expanded: {},
      running: true,
      frame: 0,
      now: NOW,
      ascii: true,
      spriteMode: 'ascii' as const,
    };
    const tr = buildTranscript([notice], opts);
    const text = tr.lines.map((l) => l.map((s) => s.text).join('')).join('\n');
    expect(text).toContain('! Model failover | rate limit');
    expect(text).toContain('| anthropic/claude-sonnet-4 -> openai/gpt-4o');
    expect(text).toContain('Helper is thinking');
    for (const line of tr.lines) {
      expect(lineWidth(line)).toBeLessThanOrEqual(56);
      const raw = line.map((s) => s.text).join('');
      expect(raw).not.toMatch(/[^\x20-\x7e]/);
    }
  });

  it('prependTranscript preserves failover notice separation cleanly', () => {
    const older = [msg(A, 'user', 'Earlier question', { createdAt: NOW - 120_000 })];
    const notice = msg(A, 'assistant', 'Switched to openai/gpt-4o.', { createdAt: NOW - 60_000, meta: failoverMeta });
    const opts = {
      theme: themeByName('dark'),
      width: 80,
      agent: A,
      agentsById: new Map([[A.id, A]]),
      expanded: {},
      running: false,
      frame: 0,
      now: NOW,
      ascii: false,
      spriteMode: 'color' as const,
    };
    const prevTr = buildTranscript([notice], opts);
    const prepended = prependTranscript(older, prevTr, notice, opts);
    const full = buildTranscript([...older, notice], opts);
    expect(prepended).not.toBeNull();
    expect(prepended!.lines.map((l) => l.map((s) => s.text).join(''))).toEqual(
      full.lines.map((l) => l.map((s) => s.text).join('')),
    );
  });
});
