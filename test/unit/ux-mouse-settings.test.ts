import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import { key } from '../../src/term/input.js';
import type { Model } from '../../src/state/model.js';
import { act, loadRun, update } from '../../src/state/update.js';
import { emptyRun, readLayered, runLabel, sourceLabel } from '../../src/state/runsettings.js';
import { view } from '../../src/ui/view.js';
import type { HitRegion } from '../../src/ui/hits.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Shopping', { avatar: '🛍️', title: 'Deals' });
const B = agent('Research', { avatar: '🔭', title: 'Reads' });

function click(m: Model, ctx: ReturnType<typeof fakeCtx>, x: number, y: number) {
  update(m, { type: 'mouse', action: 'down', button: 0, x, y }, ctx);
}

function hitOf(m: Model, pred: (r: HitRegion) => boolean): HitRegion {
  const f = view(m);
  const h = f.hits.regions.find(pred);
  if (!h) throw new Error(`Expected hit region not found; available: ${f.hits.regions.map((r) => r.action.kind).join(', ')}`);
  return h;
}

function center(r: HitRegion) {
  return { x: r.rect.x + Math.floor(r.rect.w / 2), y: r.rect.y + Math.floor(r.rect.h / 2) };
}

function setupLayered(opts: { cols?: number; rows?: number; open?: string; eff?: Record<string, unknown>; agentOverride?: Record<string, unknown>; chatOverride?: Record<string, unknown> } = {}) {
  let m!: Model;
  let state = {
    override: opts.chatOverride ?? {},
    agentOverride: opts.agentOverride ?? {},
    effective: {
      providerId: 'claude-code',
      model: 'opus',
      effort: null as string | null,
      effortLevels: ['low', 'medium', 'high', 'max'],
      cliConfigSource: '~/.claude/settings.json',
      sources: { provider: 'agent', model: 'cli-config', effort: 'default', contextWindow: 'table' },
      window: { tokens: 200000, source: 'table' },
      agentic: true,
      ...(opts.eff ?? {}),
    },
  };
  m = onlineModel([A, B], { open: opts.open ?? A.id, cols: opts.cols ?? 120, rows: opts.rows ?? 36, messages: { [A.id]: [], [B.id]: [] } });
  const ctx = fakeCtx(() => m, {
    get: (p: string) => {
      if (p.startsWith('/api/llm/capabilities')) return { provider: 'claude-code', effortLevels: ['low', 'medium', 'high', 'max'] };
      if (p === '/api/cli') return { clis: [{ id: 'claude-code', installed: true }, { id: 'codex', installed: true }] };
      if (p.includes('/llm')) return state;
      return {};
    },
    put: (p: string, body: any) => {
      if (p.startsWith('/api/agents/')) state = { ...state, agentOverride: { ...body } };
      else if (p.startsWith('/api/threads/')) state = { ...state, override: { ...body } };
      state = {
        ...state,
        effective: {
          ...state.effective,
          ...(body.provider ? { providerId: body.provider } : {}),
          ...(body.model ? { model: body.model } : {}),
          effort: body.effort ?? null,
          ...(body.contextWindow ? { contextWindow: body.contextWindow, window: { tokens: body.contextWindow, source: p.startsWith('/api/threads/') ? 'chat' : 'agent' } } : {}),
        },
      };
      return state;
    },
    providers: {
      providers: [
        { id: 'xai', label: 'xAI', kind: 'openai', needsKey: true, keySet: true, models: ['grok-4', 'grok-4-mini'], staticModels: ['grok-4', 'grok-4-mini'] },
        { id: 'claude-code', label: 'Claude Code', kind: 'cli', models: ['opus', 'sonnet'], staticModels: ['opus', 'sonnet'] },
        { id: 'codex', label: 'Codex CLI', kind: 'cli', models: ['gpt-5-codex'], staticModels: ['gpt-5-codex'] },
      ],
      default: { provider: 'xai', model: 'grok-4' },
    },
    settings: { provider: 'xai', model: 'grok-4', shellApproval: 'ask', timezone: 'UTC', maxSteps: 10, workspaceDir: '/tmp/ws' },
    tasks: [{ id: 't1', agentId: A.id, parentThreadId: null, title: 'Watch prices', prompt: 'watch', status: 'done', result: 'ok', createdAt: NOW - 1000, finishedAt: NOW }],
    routines: [{ id: 'r1', agentId: A.id, name: 'Morning brief', cron: '0 9 * * *', prompt: 'hi', enabled: true, running: false }],
    memory: [{ id: 'm1', agentId: null, content: 'Prefers concise replies', createdAt: NOW }],
  });
  const press = (...ks: string[]) => {
    for (const k of ks) {
      update(m, {
        type: 'key',
        key: k.length === 1 ? key(k, {}, k) : key(k.replace(/^(ctrl|alt)\+/, ''), { ctrl: k.startsWith('ctrl+'), alt: k.startsWith('alt+') }),
      }, ctx);
    }
  };
  return { get m() { return m; }, ctx, press };
}

describe('1. Mouse clicks everywhere via hit-target registry', () => {
  it.each([
    { cols: 80, rows: 24 },
    { cols: 100, rows: 30 },
    { cols: 140, rows: 40 },
  ])('clicks tabs cleanly at $cols×$rows without pre-rendering', async ({ cols, rows }) => {
    const t = setupLayered({ cols, rows });
    // Compute tab coordinates from view(t.m), then test headless click on a fresh model of the same layout
    for (let i = 0; i < 8 && !view(t.m).hits.regions.some((r) => r.action.kind === 'tab' && r.action.view === 'settings'); i++) {
      const more = hitOf(t.m, (r) => r.action.kind === 'tab-shift' && r.action.dir === 1);
      click(t.m, t.ctx, center(more).x, center(more).y);
    }
    const settingsTab = hitOf(t.m, (r) => r.action.kind === 'tab' && r.action.view === 'settings');
    const pt = center(settingsTab);
    click(t.m, t.ctx, pt.x, pt.y);
    await settle(t.ctx);
    expect(t.m.view).toBe('settings');
    expect(t.m.focus).toBe('chat');

    for (let i = 0; i < 8 && !view(t.m).hits.regions.some((r) => r.action.kind === 'tab' && r.action.view === 'chat'); i++) {
      const more = hitOf(t.m, (r) => r.action.kind === 'tab-shift' && r.action.dir === -1);
      click(t.m, t.ctx, center(more).x, center(more).y);
    }
    const chatTab = hitOf(t.m, (r) => r.action.kind === 'tab' && r.action.view === 'chat');
    click(t.m, t.ctx, center(chatTab).x, center(chatTab).y);
    expect(t.m.view).toBe('chat');
  });

  it('clicks header controls: model line, chat title, active tasks, and pending approvals', async () => {
    const t = setupLayered({ cols: 120, rows: 36 });
    loadRun(t.m, A.id, t.ctx);
    await settle(t.ctx);
    t.m.features.multipleChats = true;
    t.m.features.parallelTasks = true;
    t.m.chats[A.id] = [{ id: 'main', agentId: A.id, threadId: `agent:${A.id}`, title: 'Main chat', main: true, archived: false, createdAt: NOW, updatedAt: NOW, messageCount: 0 }];
    t.m.chatTasks[`agent:${A.id}`] = [{
      id: 'ct1', agentId: A.id, parentThreadId: `agent:${A.id}`, chatId: 'main', taskThreadId: 'task:ct1',
      taskNumber: 1, title: 'Build feature', status: 'running', awaitingHuman: 'none',
      createdAt: NOW, updatedAt: NOW,
    } as any];
    t.m.approvals = [{ id: 'ap1', agentId: A.id, threadId: `agent:${A.id}`, tool: 'shell', args: { command: 'ls' }, reason: 'check', createdAt: NOW, expiresAt: NOW + 60_000 }];

    // Click model line -> Model settings
    const modelHit = hitOf(t.m, (r) => r.action.kind === 'header-model');
    click(t.m, t.ctx, center(modelHit).x, center(modelHit).y);
    expect(t.m.overlays.at(-1)).toMatchObject({ kind: 'picker', id: 'run-settings', sticky: true });
    t.press('escape');

    // Click chat title -> Chats overlay
    const chatsHit = hitOf(t.m, (r) => r.action.kind === 'header-chats');
    click(t.m, t.ctx, center(chatsHit).x, center(chatsHit).y);
    expect(t.m.overlays.at(-1)?.kind).toBe('chats');
    t.press('escape');

    // Click active tasks indicator -> Tasks overlay
    const tasksHit = hitOf(t.m, (r) => r.action.kind === 'header-tasks');
    click(t.m, t.ctx, center(tasksHit).x, center(tasksHit).y);
    expect(t.m.overlays.at(-1)?.kind).toBe('chat-tasks');
    t.press('escape');

    // Click pending approvals indicator -> Approvals overlay
    const apprHit = hitOf(t.m, (r) => r.action.kind === 'header-approvals');
    click(t.m, t.ctx, center(apprHit).x, center(apprHit).y);
    expect(t.m.overlays.at(-1)?.kind).toBe('approvals');
    t.press('escape');
  });

  it('panel rows: single click selects without deleting; clicking already-selected or double-clicking opens', async () => {
    const t = setupLayered({ cols: 120, rows: 36 });
    act(t.m, 'view-tasks', t.ctx);
    await settle(t.ctx);
    t.m.panels.tasks = [
      { id: 't1', agentId: A.id, parentThreadId: null, title: 'Task One', prompt: 'one', status: 'done', result: 'res1', createdAt: NOW - 2000, finishedAt: NOW },
      { id: 't2', agentId: A.id, parentThreadId: null, title: 'Task Two', prompt: 'two', status: 'done', result: 'res2', createdAt: NOW - 1000, finishedAt: NOW },
    ];
    t.m.panels.idx = 0;

    // Single click on row 1 selects it without opening detail
    const row1 = hitOf(t.m, (r) => r.action.kind === 'panel-row' && r.action.idx === 1);
    click(t.m, t.ctx, center(row1).x, center(row1).y);
    expect(t.m.panels.idx).toBe(1);
    expect(t.m.overlays.length).toBe(0);

    // Second click on already-selected row opens detail overlay
    click(t.m, t.ctx, center(row1).x, center(row1).y);
    expect(t.m.overlays.at(-1)?.kind).toBe('detail');
    expect((t.m.overlays.at(-1) as any).text).toContain('Task Two');
  });

  it('footer keyhint chips trigger their actions on click', () => {
    const t = setupLayered({ cols: 140, rows: 36 });
    t.m.focus = 'chat';
    const palHit = hitOf(t.m, (r) => r.action.kind === 'footer-hint' && r.action.action === 'palette');
    click(t.m, t.ctx, center(palHit).x, center(palHit).y);
    expect(t.m.overlays.at(-1)?.kind).toBe('palette');

    // Click a palette row immediately activates it (e.g. Switch theme keeps palette open)
    (t.m.overlays.at(-1) as any).query = { text: 'Switch theme', cursor: 12 };
    const palRow = hitOf(t.m, (r) => r.action.kind === 'overlay-row' && r.action.overlayKind === 'palette' && r.action.idx === 0);
    const themeBefore = t.m.cfg.theme;
    click(t.m, t.ctx, center(palRow).x, center(palRow).y);
    expect(t.m.cfg.theme).not.toBe(themeBefore);

    // Click outside modal (0, 0) closes top overlay
    click(t.m, t.ctx, 0, 0);
    expect(t.m.overlays.length).toBe(0);

    const helpHit = hitOf(t.m, (r) => r.action.kind === 'footer-hint' && r.action.action === 'help');
    click(t.m, t.ctx, center(helpHit).x, center(helpHit).y);
    expect(t.m.overlays.at(-1)?.kind).toBe('help');
  });

  it('overlays: confirm yes/no/cancel buttons, form field focus, approvals click, and outside-click close', () => {
    const t = setupLayered({ cols: 120, rows: 36 });
    let confirmed = 0;
    t.m.overlays.push({ kind: 'confirm', title: 'Delete?', body: 'Sure?', yes: () => { confirmed++; }, danger: true });
    const noBtn = hitOf(t.m, (r) => r.action.kind === 'overlay-confirm' && r.action.choice === 'no');
    click(t.m, t.ctx, center(noBtn).x, center(noBtn).y);
    expect(t.m.overlays.length).toBe(0);
    expect(confirmed).toBe(0);

    t.m.overlays.push({ kind: 'confirm', title: 'Delete?', body: 'Sure?', yes: () => { confirmed++; }, danger: true });
    const yesBtn = hitOf(t.m, (r) => r.action.kind === 'overlay-confirm' && r.action.choice === 'yes');
    click(t.m, t.ctx, center(yesBtn).x, center(yesBtn).y);
    expect(t.m.overlays.length).toBe(0);
    expect(confirmed).toBe(1);

    // Form field click focuses field
    act(t.m, 'new-agent', t.ctx);
    expect(t.m.overlays.at(-1)?.kind).toBe('form');
    expect((t.m.overlays.at(-1) as any).idx).toBe(0);
    const field2 = hitOf(t.m, (r) => r.action.kind === 'overlay-form-field' && r.action.idx === 2);
    click(t.m, t.ctx, center(field2).x, center(field2).y);
    expect((t.m.overlays.at(-1) as any).idx).toBe(2);
    // Clicking outside form closes it
    click(t.m, t.ctx, 0, 0);
    expect(t.m.overlays.length).toBe(0);

    // Approvals overlay: single click selects row, second click opens bot chat
    t.m.approvals = [
      { id: 'ap1', agentId: A.id, threadId: `agent:${A.id}`, tool: 'shell', args: { command: 'ls' }, reason: 'r1', createdAt: NOW, expiresAt: NOW + 60_000 },
      { id: 'ap2', agentId: B.id, threadId: `agent:${B.id}`, tool: 'shell', args: { command: 'pwd' }, reason: 'r2', createdAt: NOW, expiresAt: NOW + 60_000 },
    ];
    act(t.m, 'approvals', t.ctx);
    const apRow1 = hitOf(t.m, (r) => r.action.kind === 'overlay-row' && r.action.overlayKind === 'approvals' && r.action.idx === 1);
    click(t.m, t.ctx, center(apRow1).x, center(apRow1).y);
    expect(t.m.overlays.at(-1)).toMatchObject({ kind: 'approvals', idx: 1 });
    click(t.m, t.ctx, center(apRow1).x, center(apRow1).y);
    expect(t.m.overlays.length).toBe(0);
    expect(t.m.openId).toBe(B.id);
  });
});

describe('2. Per-bot settings inside 7 Settings', () => {
  it('loads run settings on entering 7 Settings, renders This bot + Global providers, skips headers, and single-clicks open pickers', async () => {
    const t = setupLayered({ cols: 120, rows: 36 });
    expect(t.m.runSettings[A.id]?.loaded).toBeFalsy();
    act(t.m, 'view-settings', t.ctx);
    await settle(t.ctx);

    expect(t.m.runSettings[A.id]?.loaded).toBe(true);
    const txt = view(t.m).toText();
    expect(txt).toContain(`This bot — ${A.name}`);
    expect(txt).toContain('from ~/.claude/settings.json');
    expect(txt).toContain('200k');
    expect(txt).toContain('table est.');
    expect(txt).toContain('Global providers & keys');

    // Initial selection skips :hdr-bot (idx 0) and lands on :bot-model (idx 1)
    expect(t.m.panels.idx).toBe(1);

    // Navigating down skips :hdr-global cleanly
    t.press('down', 'down', 'down', 'down');
    expect(t.m.panels.idx).toBe(6); // first global provider (xai), skipped idx 5 (:hdr-global)
    t.press('up');
    expect(t.m.panels.idx).toBe(4); // back to :bot-scope, skipped :hdr-global

    // Single click on This bot Model opens pickModel directly
    const botModelHit = hitOf(t.m, (r) => r.action.kind === 'panel-row' && r.action.key === ':bot-model');
    click(t.m, t.ctx, center(botModelHit).x, center(botModelHit).y);
    await settle(t.ctx);
    expect(t.m.overlays.at(-1)).toMatchObject({ kind: 'picker', title: `Model for ${A.name}` });
    t.press('escape');

    // Single click on Applies to toggles scope live
    const scopeHit = hitOf(t.m, (r) => r.action.kind === 'panel-row' && r.action.key === ':bot-scope');
    click(t.m, t.ctx, center(scopeHit).x, center(scopeHit).y);
    expect(t.m.runSettings[A.id].scope).toBe('chat');
  });
});

describe('3. Sticky Model settings, Command Palette navigation, and same-provider preservation', () => {
  it('keeps Model settings open across Model -> Context -> Effort with live refresh and closes on Esc', async () => {
    const t = setupLayered({ cols: 120, rows: 36 });
    loadRun(t.m, A.id, t.ctx);
    await settle(t.ctx);

    act(t.m, 'run-settings', t.ctx);
    expect(t.m.overlays.length).toBe(1);
    expect(t.m.overlays[0]).toMatchObject({ kind: 'picker', id: 'run-settings', sticky: true });

    // Pick Model -> pushes sub-picker on top
    t.press('enter');
    await settle(t.ctx);
    expect(t.m.overlays.length).toBe(2);
    const modPicker = t.m.overlays[1] as Extract<Model['overlays'][number], { kind: 'picker' }>;
    const sonnetIdx = modPicker.items.findIndex((i) => i.value === 'claude-code\u0001sonnet');
    modPicker.idx = sonnetIdx;
    t.press('enter');
    await settle(t.ctx);

    // Sub-picker popped, runMenu stayed open & refreshed with sonnet
    expect(t.m.overlays.length).toBe(1);
    expect((t.m.overlays[0] as any).items[0].label).toContain('sonnet');
    expect(t.m.toast?.text).toBe(`Saved for ${A.name}: claude-code · sonnet`);

    // Pick Context -> stays open & refreshes
    const ctxRow = hitOf(t.m, (r) => r.action.kind === 'overlay-row' && r.action.overlayKind === 'picker' && r.action.idx === 1);
    click(t.m, t.ctx, center(ctxRow).x, center(ctxRow).y);
    expect(t.m.overlays.length).toBe(2);
    const ctxPicker = t.m.overlays[1] as Extract<Model['overlays'][number], { kind: 'picker' }>;
    ctxPicker.idx = ctxPicker.items.findIndex((i) => i.value === '128000');
    t.press('enter');
    await settle(t.ctx);
    expect(t.m.overlays.length).toBe(1);
    expect((t.m.overlays[0] as any).items[1].label).toContain('128k');

    // Pick Effort -> stays open & refreshes
    const effRow = hitOf(t.m, (r) => r.action.kind === 'overlay-row' && r.action.overlayKind === 'picker' && r.action.idx === 2);
    click(t.m, t.ctx, center(effRow).x, center(effRow).y);
    expect(t.m.overlays.length).toBe(2);
    const effPicker = t.m.overlays[1] as Extract<Model['overlays'][number], { kind: 'picker' }>;
    effPicker.idx = effPicker.items.findIndex((i) => i.value === 'high');
    t.press('enter');
    await settle(t.ctx);
    expect(t.m.overlays.length).toBe(1);
    expect((t.m.overlays[0] as any).items[2].label).toContain('high');

    // Esc closes sticky runMenu
    t.press('escape');
    expect(t.m.overlays.length).toBe(0);
  });

  it('keeps Command Palette open underneath settings actions and closes on one-shot navigation', async () => {
    const t = setupLayered({ cols: 120, rows: 36 });
    loadRun(t.m, A.id, t.ctx);
    await settle(t.ctx);

    t.press('ctrl+k');
    expect(t.m.overlays.map((o) => o.kind)).toEqual(['palette']);

    // Filter to Model settings and press enter -> palette stays underneath
    (t.m.overlays[0] as any).query = { text: 'Model settings', cursor: 14 };
    (t.m.overlays[0] as any).idx = 0;
    t.press('enter');
    expect(t.m.overlays.map((o) => o.kind)).toEqual(['palette', 'picker']);

    // Esc returns cleanly to palette
    t.press('escape');
    expect(t.m.overlays.map((o) => o.kind)).toEqual(['palette']);

    // Theme keeps palette open too
    (t.m.overlays[0] as any).query = { text: 'Switch theme', cursor: 12 };
    (t.m.overlays[0] as any).idx = 0;
    const prevTheme = t.m.cfg.theme;
    t.press('enter');
    expect(t.m.cfg.theme).not.toBe(prevTheme);
    expect(t.m.overlays.map((o) => o.kind)).toEqual(['palette']);

    // One-shot navigation closes palette
    (t.m.overlays[0] as any).query = { text: 'Go to Settings', cursor: 14 };
    (t.m.overlays[0] as any).idx = 0;
    t.press('enter');
    expect(t.m.overlays.length).toBe(0);
    expect(t.m.view).toBe('settings');
  });

  it('preserves effort & contextWindow on same-provider model switch, and clears them with toast note on cross-provider switch', async () => {
    const t = setupLayered({
      cols: 120,
      rows: 36,
      agentOverride: { provider: 'claude-code', model: 'opus', effort: 'high', contextWindow: 128000 },
      eff: { providerId: 'claude-code', model: 'opus', effort: 'high', contextWindow: 128000 },
    });
    loadRun(t.m, A.id, t.ctx);
    await settle(t.ctx);

    // Same-provider switch: claude-code opus -> claude-code sonnet
    act(t.m, 'pick-model', t.ctx);
    await settle(t.ctx);
    const p1 = t.m.overlays.at(-1) as Extract<Model['overlays'][number], { kind: 'picker' }>;
    p1.idx = p1.items.findIndex((i) => i.value === 'claude-code\u0001sonnet');
    t.press('enter');
    await settle(t.ctx);
    const putSame = t.ctx.calls.filter((c) => c.name === 'put').at(-1)!;
    expect(putSame.args[1]).toEqual({ provider: 'claude-code', model: 'sonnet', effort: 'high', contextWindow: 128000 });
    expect(t.m.toast?.text).toBe(`Saved for ${A.name}: claude-code · sonnet`);

    // Cross-provider switch: claude-code -> xai grok-4
    act(t.m, 'pick-model', t.ctx);
    await settle(t.ctx);
    const p2 = t.m.overlays.at(-1) as Extract<Model['overlays'][number], { kind: 'picker' }>;
    p2.idx = p2.items.findIndex((i) => i.value === 'xai\u0001grok-4');
    t.press('enter');
    await settle(t.ctx);
    const putCross = t.ctx.calls.filter((c) => c.name === 'put').at(-1)!;
    expect(putCross.args[1]).toEqual({ provider: 'xai', model: 'grok-4' });
    expect(t.m.toast?.text).toBe(`Saved for ${A.name}: xai · grok-4 (cleared effort & context)`);
  });
});

describe('4. Source labels, always-visible effort, and mono pinned-tile styling', () => {
  it('formats human-readable source labels and always displays effort when supported', () => {
    expect(sourceLabel('cli-config', '~/.claude/settings.json')).toBe('from ~/.claude/settings.json');
    expect(sourceLabel('cli-default')).toBe('CLI default');
    expect(sourceLabel('agent')).toBe('this bot');
    expect(sourceLabel('chat')).toBe('this chat');
    expect(sourceLabel('global')).toBe('server default');
    expect(sourceLabel('table')).toBe('table est.');

    const r = emptyRun();
    readLayered(r, {
      override: {},
      agentOverride: {},
      effective: {
        providerId: 'claude-code',
        model: 'opus',
        effort: null,
        effortLevels: ['low', 'medium', 'high'],
        cliConfigSource: '~/.claude/settings.json',
        sources: { provider: 'global', model: 'cli-config', effort: 'default', contextWindow: 'table' },
        window: { tokens: 200000, source: 'table' },
      },
    });
    expect(runLabel(r)).toBe('claude-code · opus (cli) · 200k ctx est · effort default');
  });

  it('distinguishes focused vs open non-focused pinned tiles in mono (NO_COLOR=1)', () => {
    const m = onlineModel([A, B], { open: A.id, caps: { color: 0, unicode: true }, cols: 120, rows: 36 });
    m.local.pins = [A.id, B.id];
    m.focus = 'bots';
    m.botCursor = B.id; // B is focused, A is open (non-focused)

    const f = view(m);
    const findTileLabelStyle = (name: string) => {
      const leftMax = 35;
      for (let y = 0; y < f.rows; y++) {
        let row = '';
        for (let x = 0; x < leftMax; x++) row += f.cells[y * f.cols + x].cont ? '' : f.cells[y * f.cols + x].ch;
        const idx = row.indexOf(name);
        if (idx >= 0) return f.cells[y * f.cols + idx].style;
      }
      return undefined;
    };

    const focusedSt = findTileLabelStyle('Research');
    const openSt = findTileLabelStyle('Shopping');
    expect(focusedSt).toMatchObject({ inverse: true, bold: true });
    expect(openSt).toMatchObject({ underline: true, bold: true });
    expect(openSt?.inverse).toBeFalsy();
  });
});

describe('5. Review hardening: rollback, offline guard, mouse button filter, sensitive footer hints', () => {
  it('rolls back optimistic putLlm state + overlay on PUT failure and does not poison the next PUT body', async () => {
    let failNext = true;
    let m!: Model;
    const initial = {
      override: {},
      agentOverride: { provider: 'claude-code', model: 'opus' },
      effective: {
        providerId: 'claude-code',
        model: 'opus',
        effort: null as string | null,
        effortLevels: ['low', 'medium', 'high'],
        sources: { provider: 'agent', model: 'agent', effort: 'default', contextWindow: 'table' },
        window: { tokens: 200000, source: 'table' },
        agentic: true,
      },
    };
    m = onlineModel([A, B], { open: A.id, cols: 120, rows: 36, messages: { [A.id]: [] } });
    const ctx = fakeCtx(() => m, {
      get: (p: string) => {
        if (p.startsWith('/api/llm/capabilities')) return { provider: 'claude-code', effortLevels: ['low', 'medium', 'high'] };
        if (p === '/api/cli') return { clis: [{ id: 'claude-code', installed: true }] };
        if (p.includes('/llm')) return initial;
        return {};
      },
      put: (_p: string, b: any) => {
        if (failNext) { failNext = false; return new ApiError(400, 'http_400', 'bad model'); }
        return { ...initial, agentOverride: b, effective: { ...initial.effective, ...b } };
      },
      providers: {
        providers: [{ id: 'claude-code', label: 'Claude Code', kind: 'cli', models: ['opus', 'sonnet'], staticModels: ['opus', 'sonnet'] }],
        default: { provider: 'claude-code', model: 'opus' },
      },
    });
    const press = (k: string) => update(m, { type: 'key', key: k.length === 1 ? key(k, {}, k) : key(k) }, ctx);

    loadRun(m, A.id, ctx);
    await settle(ctx);
    act(m, 'run-settings', ctx);
    expect((m.overlays[0] as any).items[0].label).toContain('opus');

    // Attempt to switch to sonnet -> PUT fails with 400
    press('enter'); // opens pickModel on top of sticky runMenu
    await settle(ctx);
    const modPicker = m.overlays[1] as Extract<Model['overlays'][number], { kind: 'picker' }>;
    modPicker.idx = modPicker.items.findIndex((i) => i.value === 'claude-code\u0001sonnet');
    press('enter');
    await settle(ctx);

    // Rolled back to opus in runSettings AND sticky runMenu overlay, with error toast
    expect(m.runSettings[A.id].model).toBe('opus');
    expect(m.runSettings[A.id].agentOverride).toEqual({ provider: 'claude-code', model: 'opus' });
    expect((m.overlays[0] as any).items[0].label).toContain('opus');
    expect(m.toast).toMatchObject({ kind: 'error', text: 'bad model' });

    // Next PUT (effort=high) must carry rolled-back model 'opus', NOT rejected 'sonnet'
    act(m, 'pick-effort', ctx);
    const effPicker = m.overlays.at(-1) as Extract<Model['overlays'][number], { kind: 'picker' }>;
    effPicker.idx = effPicker.items.findIndex((i) => i.value === 'high');
    press('enter');
    await settle(ctx);
    const puts = ctx.calls.filter((c) => c.name === 'put');
    expect(puts.at(-1)?.args).toEqual([`/api/agents/${A.id}/llm`, { provider: 'claude-code', model: 'opus', effort: 'high' }]);
  });

  it('rolls back optimistic pickContext state on legacy /api/context PUT failure', async () => {
    let m!: Model;
    m = onlineModel([A], { open: A.id, cols: 120, rows: 36, messages: { [A.id]: [] } });
    const ctx = fakeCtx(() => m, {
      get: (p: string) => (p.startsWith('/api/llm/capabilities')
        ? new ApiError(404, 'http_404', 'not found')
        : p.includes('/llm')
          ? { override: {}, effective: { providerId: 'mock', model: 'mock' } }
          : { provider: 'mock', model: 'mock', window: 32000, source: 'fallback', overrides: { model: null } }),
      put: () => new ApiError(500, 'http_500', 'context save failed'),
    });

    loadRun(m, A.id, ctx);
    await settle(ctx);
    act(m, 'run-settings', ctx);
    expect(m.runSettings[A.id].window).toBe(32000);

    act(m, 'pick-context', ctx);
    const ctxPicker = m.overlays.at(-1) as Extract<Model['overlays'][number], { kind: 'picker' }>;
    ctxPicker.idx = ctxPicker.items.findIndex((i) => i.value === '64000');
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);

    expect(m.runSettings[A.id].window).toBe(32000);
    expect(m.runSettings[A.id].contextOverride).toBeNull();
    expect((m.overlays[0] as any).items[1].label).toContain('32k');
    expect(m.toast).toMatchObject({ kind: 'error', text: 'context save failed' });
  });

  it('blocks putLlm and pickContext mutations when offline and makes zero PUT calls', async () => {
    const t = setupLayered({ cols: 120, rows: 36 });
    loadRun(t.m, A.id, t.ctx);
    await settle(t.ctx);

    // Go offline before picking effort
    t.m.conn = { ...t.m.conn, state: 'offline' };
    act(t.m, 'pick-effort', t.ctx);
    const effPicker = t.m.overlays.at(-1) as Extract<Model['overlays'][number], { kind: 'picker' }>;
    effPicker.idx = effPicker.items.findIndex((i) => i.value === 'high');
    t.press('enter');
    await settle(t.ctx);

    expect(t.ctx.calls.filter((c) => c.name === 'put')).toHaveLength(0);
    expect(t.m.runSettings[A.id].effort).toBeNull();
    expect(t.m.toast).toMatchObject({ kind: 'error' });

    // Also verify legacy pickContext when offline
    let m2!: Model;
    m2 = onlineModel([A], { open: A.id, cols: 120, rows: 36, messages: { [A.id]: [] } });
    const ctx2 = fakeCtx(() => m2, {
      get: (p: string) => (p.startsWith('/api/llm/capabilities')
        ? new ApiError(404, 'http_404', 'not found')
        : p.includes('/llm')
          ? { override: {}, effective: { providerId: 'mock', model: 'mock' } }
          : { provider: 'mock', model: 'mock', window: 32000, source: 'fallback', overrides: { model: null } }),
      put: () => ({}),
    });
    loadRun(m2, A.id, ctx2);
    await settle(ctx2);
    m2.conn = { ...m2.conn, state: 'retrying' };
    act(m2, 'pick-context', ctx2);
    const cp = m2.overlays.at(-1) as Extract<Model['overlays'][number], { kind: 'picker' }>;
    cp.idx = cp.items.findIndex((i) => i.value === '64000');
    update(m2, { type: 'key', key: key('enter') }, ctx2);
    await settle(ctx2);
    expect(ctx2.calls.filter((c) => c.name === 'put')).toHaveLength(0);
    expect(m2.runSettings[A.id].window).toBe(32000);
  });

  it('ignores right-click (button 2) and middle-click (button 1) everywhere, including confirm and tabs', () => {
    const t = setupLayered({ cols: 140, rows: 36 });
    const settingsTab = hitOf(t.m, (r) => r.action.kind === 'tab' && r.action.view === 'settings');
    const tabPt = center(settingsTab);
    update(t.m, { type: 'mouse', action: 'down', button: 2, x: tabPt.x, y: tabPt.y }, t.ctx);
    update(t.m, { type: 'mouse', action: 'down', button: 1, x: tabPt.x, y: tabPt.y }, t.ctx);
    expect(t.m.view).toBe('chat');

    let confirmed = 0;
    t.m.overlays.push({ kind: 'confirm', title: 'Delete?', body: 'Sure?', yes: () => { confirmed++; }, danger: true });
    const yesBtn = hitOf(t.m, (r) => r.action.kind === 'overlay-confirm' && r.action.choice === 'yes');
    const yesPt = center(yesBtn);
    update(t.m, { type: 'mouse', action: 'down', button: 2, x: yesPt.x, y: yesPt.y }, t.ctx);
    update(t.m, { type: 'mouse', action: 'down', button: 1, x: yesPt.x, y: yesPt.y }, t.ctx);
    expect(confirmed).toBe(0);
    expect(t.m.overlays.length).toBe(1);
  });

  it('does not expose or fire approve or panel-cancel via footer-hint mouse clicks', async () => {
    const t = setupLayered({ cols: 140, rows: 36 });
    // Approval bar active in input context -> footer renders "y a approve" but NOT as a clickable hit
    t.m.focus = 'input';
    t.m.approvals = [{ id: 'ap1', agentId: A.id, threadId: `agent:${A.id}`, tool: 'shell', args: { command: 'rm -rf /tmp/x' }, reason: 'danger', createdAt: NOW, expiresAt: NOW + 60_000 }];
    t.press('ctrl+p', 'enter');
    const fAppr = view(t.m);
    expect(fAppr.toText()).toContain('y a approve');
    expect(fAppr.hits.regions.some((r) => r.action.kind === 'footer-hint' && r.action.action === 'approve')).toBe(false);
    // Clicking directly on "y a approve" in the footer does not approve
    const apprLines = fAppr.toText().split('\n');
    const apprY = apprLines.findIndex((l) => l.includes('y a approve'));
    expect(apprY).toBeGreaterThanOrEqual(0);
    const apprX = apprLines[apprY].indexOf('y a approve');
    click(t.m, t.ctx, apprX + 1, apprY);
    await settle(t.ctx);
    expect(t.ctx.calls.some((c) => c.name === 'decide')).toBe(false);
    expect(t.m.approvals.length).toBe(1);

    // Tasks panel -> footer renders "c cancel" but NOT as a clickable hit
    t.m.approvals = [];
    act(t.m, 'view-tasks', t.ctx);
    await settle(t.ctx);
    const fTasks = view(t.m);
    expect(fTasks.toText()).toContain('c cancel');
    expect(fTasks.hits.regions.some((r) => r.action.kind === 'footer-hint' && r.action.action === 'panel-cancel')).toBe(false);
    const tasksLines = fTasks.toText().split('\n');
    const cancelY = tasksLines.findIndex((l) => l.includes('c cancel'));
    expect(cancelY).toBeGreaterThanOrEqual(0);
    const cancelX = tasksLines[cancelY].indexOf('c cancel');
    click(t.m, t.ctx, cancelX + 1, cancelY);
    await settle(t.ctx);
    expect(t.ctx.calls.some((c) => c.name === 'cancelTask')).toBe(false);
  });
});
