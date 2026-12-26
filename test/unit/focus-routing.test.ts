import { describe, expect, it } from 'vitest';
import { key } from '../../src/term/input.js';
import { act, reconcile, update } from '../../src/state/update.js';
import { view } from '../../src/ui/view.js';
import { InputParser } from '../../src/term/input.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const ava = agent('Ava', { title: 'Helper' });
const bob = agent('Bob', { title: 'Reviewer' });

function setup(opts: { color?: 0 | 1 | 2 | 3; unicode?: boolean; cols?: number; rows?: number } = {}) {
  const m = onlineModel([ava, bob], {
    open: ava.id,
    cols: opts.cols ?? 120,
    rows: opts.rows ?? 30,
    caps: { color: opts.color ?? 3, unicode: opts.unicode ?? true },
    messages: { [ava.id]: [], [bob.id]: [] },
  });
  m.features.multipleChats = true;
  m.features.parallelTasks = true;
  const ctx = fakeCtx(() => m, {
    agents: [ava, bob],
    providers: {
      providers: [
        { id: 'xai', label: 'xAI', kind: 'openai', needsKey: true, keySet: true, models: ['grok-4'], staticModels: ['grok-4'] },
        { id: 'openai', label: 'OpenAI', kind: 'openai', needsKey: true, keySet: true, models: ['gpt-4o'], staticModels: ['gpt-4o'] },
      ],
      default: { provider: 'xai', model: 'grok-4' },
    },
    settings: { provider: 'xai', model: 'grok-4', shellApproval: 'ask', timezone: 'UTC', maxSteps: 10, workspaceDir: '/tmp/ws' },
    putSettings: (body: Record<string, unknown>) => ({ provider: body.provider ?? 'xai', model: body.model ?? 'grok-4' }),
    providerModels: () => ({ models: ['gpt-4o', 'gpt-4o-mini'] }),
    get: (p: string) => {
      if (p === '/api/cli') return { clis: [] };
      if (p.includes('/llm')) return {
        override: {},
        agentOverride: {},
        effective: { providerId: 'xai', model: 'grok-4', effort: null, effortLevels: [], sources: { provider: 'default', model: 'default', effort: 'default', contextWindow: 'table' }, window: { tokens: 128000, source: 'table' } },
      };
      return {};
    },
  });
  const parser = new InputParser();
  const type = (text: string) => {
    for (const event of parser.feed(text)) update(m, event, ctx);
    reconcile(m);
  };
  const press = (...ids: string[]) => {
    for (const id of ids) {
      const k = id.length === 1
        ? key(id, {}, id)
        : key(id.replace(/^(ctrl|alt|shift)\+/, ''), {
            ctrl: id.startsWith('ctrl+'),
            alt: id.startsWith('alt+'),
            shift: id.startsWith('shift+'),
          });
      update(m, { type: 'key', key: k }, ctx);
      reconcile(m);
    }
  };
  const screen = () => view(m).toText();
  return { m, ctx, type, press, screen };
}

describe('MT-70 focus state, key routing, and settings cursor', () => {
  it('shows non-colour focus indicator in composer and footer, and changes visibly on Esc', () => {
    const { m, press, screen } = setup({ color: 0, unicode: false });
    expect(m.focus).toBe('input');
    const focusedText = screen();
    expect(focusedText).toContain('[COMPOSE]');
    expect(focusedText).toContain('> Compose');
    expect(focusedText).toContain('enter send');

    press('escape');
    expect(m.focus).not.toBe('input');
    const navText = screen();
    expect(navText).toContain('[NAV]');
    expect(navText).toContain('Nav (enter/i to type)');
    expect(navText).not.toContain('[COMPOSE]');
    expect(navText).not.toContain('> Compose');
    expect(navText).not.toContain('enter send');
  });

  it('routes 1-9 to composer text when focused, and to views when unfocused', async () => {
    const { m, ctx, press } = setup();
    expect(m.focus).toBe('input');
    press('1');
    expect(m.input.text).toBe('1');
    expect(m.view).toBe('chat');

    // Clear and exit composer to nav
    press('backspace', 'escape');
    expect(m.focus).not.toBe('input');

    press('8');
    await settle(ctx);
    expect(m.view).toBe('settings');
    expect(m.input.text).toBe('');

    press('1');
    expect(m.view).toBe('chat');
    expect(m.input.text).toBe('');
  });

  it('refocuses composer via Enter, i, or click from nav modes', () => {
    const { m, ctx, press } = setup();
    // From bots focus (after Esc) via i
    press('escape');
    expect(m.focus).toBe('bots');
    press('i');
    expect(m.focus).toBe('input');

    // From bots focus via Enter (refocuses open bot without resetting scroll or refetching)
    const thId = `agent:${ava.id}`;
    m.threads[thId] = {
      messages: [{ id: 'm1', agentId: ava.id, threadId: thId, role: 'assistant', content: 'line\n'.repeat(40), createdAt: 1000 }],
      hasMore: false, oldestId: 'm1', loaded: true, loading: false, loadingOlder: false,
    };
    m.chat[thId] = { scroll: 5, sel: null, expanded: {}, lastTotal: 0 };
    press('escape');
    expect(m.focus).toBe('bots');
    const callsBefore = ctx.calls.length;
    press('enter');
    expect(m.focus).toBe('input');
    expect(m.chat[thId].scroll).toBe(5);
    expect(ctx.calls.length).toBe(callsBefore);

    // From bots focus via Enter when botCursor is null still refocuses open bot
    press('escape');
    m.botCursor = null;
    press('enter');
    expect(m.focus).toBe('input');
    m.botCursor = ava.id;

    // From chat focus (e.g. after tabbing to chat or pressing 1 from a panel) via Enter
    press('tab', 'tab'); // input -> bots -> chat
    expect(m.focus).toBe('chat');
    press('enter');
    expect(m.focus).toBe('input');

    // From chat focus via i
    press('tab', 'tab');
    expect(m.focus).toBe('chat');
    press('i');
    expect(m.focus).toBe('input');

    // Via click on composer
    press('escape');
    expect(m.focus).toBe('bots');
    const hit = view(m).hits.regions.find((r) => r.action.kind === 'chat-input');
    expect(hit).toBeTruthy();
    update(m, { type: 'mouse', action: 'down', button: 0, x: hit!.rect.x + 2, y: hit!.rect.y + 1 }, ctx);
    expect(m.focus).toBe('input');
  });

  it('handles slash command typed in nav (bots, chat, panel) without swallowing or sending to model', async () => {
    // 1. After Esc (bots focus): typing /compact + Enter focuses composer with /compact (or hint), never sent to model
    const s1 = setup();
    s1.press('escape');
    s1.type('/compact\r');
    await settle(s1.ctx);
    expect(s1.ctx.calls.some((c) => c.name === 'send')).toBe(false);
    expect(s1.m.focus).toBe('input');
    expect(s1.m.input.text).toBe('/compact');
    expect(s1.m.toast?.text).toMatch(/\/compact/i);

    // 2. From chat nav focus: typing / focuses composer with '/' so /help runs instead of firing shortcuts
    const s2 = setup();
    s2.press('tab', 'tab'); // focus = chat
    expect(s2.m.focus).toBe('chat');
    s2.type('/help\r');
    await settle(s2.ctx);
    expect(s2.ctx.calls.some((c) => c.name === 'send')).toBe(false);
    expect(s2.ctx.calls.some((c) => c.name === 'createChat')).toBe(false);
    expect(s2.m.overlays.at(-1)?.kind).toBe('help');

    // 3. From panel focus (e.g. Settings): typing / switches to chat composer with '/'
    const s3 = setup();
    act(s3.m, 'view-settings', s3.ctx);
    await settle(s3.ctx);
    expect(s3.m.view).toBe('settings');
    s3.type('/help\r');
    await settle(s3.ctx);
    expect(s3.m.view).toBe('chat');
    expect(s3.ctx.calls.some((c) => c.name === 'send')).toBe(false);
    expect(s3.m.overlays.at(-1)?.kind).toBe('help');
  });

  it('renders a non-colour > selection marker in Settings visible in --no-color and --ascii', async () => {
    const { m, ctx, press, screen } = setup({ color: 0, unicode: false });
    act(m, 'view-settings', ctx);
    await settle(ctx);
    const s1 = screen();
    const selLines1 = s1.split('\n').filter((l) => /^.*\| > /.test(l) || /^.*│ > /.test(l) || l.includes(' > '));
    expect(selLines1.some((l) => l.includes('Model'))).toBe(true);

    press('down');
    const s2 = screen();
    const selLines2 = s2.split('\n').filter((l) => l.includes(' > '));
    expect(selLines2.some((l) => l.includes('Context'))).toBe(true);
    expect(selLines2.some((l) => l.includes('Model'))).toBe(false);
  });

  it('gives toast feedback for p and m in Settings on both provider and non-provider rows', async () => {
    const { m, ctx, press } = setup();
    act(m, 'view-settings', ctx);
    await settle(ctx);

    // Move to :bot-context (non-provider row) and press p / m -> toast hint, not silent
    press('down');
    m.toast = null;
    press('p');
    expect(m.toast?.text).toMatch(/provider/i);

    m.toast = null;
    press('m');
    expect(m.toast?.text).toMatch(/model|provider/i);

    // Move to OpenAI provider row and press p -> immediate + completion toast
    while (true) {
      const text = view(m).toText();
      if (text.split('\n').some((l) => l.includes('>') && l.includes('OpenAI'))) break;
      press('down');
    }
    m.toast = null;
    press('p');
    expect(m.toast?.text).toMatch(/OpenAI/i);
    await settle(ctx);
    expect(m.toast?.text).toMatch(/Default provider: OpenAI/);
  });
});
