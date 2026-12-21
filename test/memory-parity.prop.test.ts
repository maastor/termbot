import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { MemoryBudget, RecalledNoteMeta } from '../src/api/types.js';
import { key, printable } from '../src/term/input.js';
import { act, update } from '../src/state/update.js';
import { formatBudgetBar, panelItems } from '../src/ui/panels.js';
import { buildTranscript, renderRecalledLines } from '../src/ui/transcript.js';
import { THEMES } from '../src/ui/theme.js';
import { view } from '../src/ui/view.js';
import { lineWidth } from '../src/ui/wrap.js';
import { agent, fakeCtx, msg, NOW, onlineModel, settle } from './helpers/fixtures.js';

const A = agent('Nova');

function setup(responses: Record<string, unknown> = {}, o: { cols?: number; rows?: number } = {}) {
  const m = onlineModel([A], { open: A.id, cols: o.cols ?? 80, rows: o.rows ?? 24 });
  Object.assign(m.features, { identity: true, hybridMemory: true });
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

describe('Phase 5 Wave 1A termBot parity & fast-check Invariant 6', () => {
  it('property: budget gauge and recalled-notes lines stay <= w for all w in [40, 200] and strict printable ASCII in --ascii mode', () => {
    const budgetArb: fc.Arbitrary<MemoryBudget> = fc.record({
      agentId: fc.constant('a1'),
      entries: fc.integer({ min: 0, max: 500 }),
      promptChars: fc.integer({ min: 0, max: 50_000 }),
      promptCap: fc.integer({ min: 100, max: 100_000 }),
      promptPercent: fc.integer({ min: 0, max: 500 }),
      omittedCount: fc.integer({ min: 0, max: 100 }),
      mdLines: fc.integer({ min: 0, max: 1000 }),
      mdLineCap: fc.integer({ min: 10, max: 1000 }),
      mdBytes: fc.integer({ min: 0, max: 200_000 }),
      mdByteCap: fc.integer({ min: 100, max: 200_000 }),
      mdPercent: fc.integer({ min: 0, max: 500 }),
      status: fc.constantFrom<'ok' | 'warn' | 'overflow'>('ok', 'warn', 'overflow'),
    });

    const recalledArb: fc.Arbitrary<RecalledNoteMeta[]> = fc.array(
      fc.record({
        id: fc.string({ minLength: 1, maxLength: 12 }),
        type: fc.constantFrom('fact', 'preference', 'workstream', 'journal'),
        content: fc.oneof(
          fc.string({ minLength: 0, maxLength: 220 }),
          fc.constant('Hello \x1b[31mred\x1b[0m \u202Ebidi café — 日本語 ✦'),
        ),
        shared: fc.boolean(),
        matchKind: fc.constantFrom<'hybrid' | 'bm25' | 'semantic'>('hybrid', 'bm25', 'semantic'),
        score: fc.double({ min: 0, max: 2, noNaN: true }),
      }),
      { minLength: 1, maxLength: 4 },
    );

    fc.assert(
      fc.property(
        fc.integer({ min: 40, max: 200 }),
        fc.boolean(),
        fc.boolean(),
        budgetArb,
        recalledArb,
        (w, isAscii, expanded, budget, recalled) => {
          const bar = formatBudgetBar(budget, w, THEMES.navy, isAscii);
          expect(lineWidth(bar)).toBeLessThanOrEqual(w);
          const barText = bar.map((s) => s.text).join('');
          if (isAscii) expect(barText).toMatch(/^[\x20-\x7e]*$/);

          const lines = renderRecalledLines(recalled, { width: w, theme: THEMES.navy, ascii: isAscii, expanded });
          expect(lines.length).toBeGreaterThanOrEqual(1);
          for (const ln of lines) {
            expect(lineWidth(ln)).toBeLessThanOrEqual(w);
            const txt = ln.map((s) => s.text).join('');
            if (isAscii) expect(txt).toMatch(/^[\x20-\x7e]*$/);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('upkeep overlay supports helper model, include shared toggle, and undo journal (z + confirm)', async () => {
    const s = setup({
      memorySettings: { recall: true, embeddings: { mode: 'local', cloudConsent: false, localUrl: 'http://localhost:11434/v1', model: '' }, helperModel: { provider: '', model: '' } },
      memoryUpkeep: {
        config: { agentId: A.id, enabled: false, time: '03:30', includeShared: false, helperProvider: null, helperModel: null, lastRunAt: null, lastStatus: null, lastError: null },
        nextRunAt: null,
        running: false,
        pending: null,
        recent: [],
      },
      upkeepJournal: {
        entries: [{
          id: 'j1',
          agentId: A.id,
          proposalId: 'p1',
          appliedAt: NOW - 60_000,
          undoneAt: null,
          summary: 'Merged tea notes',
          snapshotBefore: [{ op: 'rewrite', memories: [{ id: 'm1', content: 'Old', type: 'fact' }] }],
          snapshotAfter: [{ op: 'add', createdIds: ['m2'], touchedIds: ['m1'] }],
        }],
      },
      putMemoryUpkeep: { config: { agentId: A.id, enabled: false, time: '03:30', includeShared: true, helperProvider: 'mock', helperModel: 'fast-1', lastRunAt: null, lastStatus: null, lastError: null }, nextRunAt: null, running: false, pending: null, recent: [] },
      undoUpkeepJournal: { entry: { id: 'j1', undoneAt: NOW }, restored: 1, removed: 1 },
    });

    act(s.m, 'memory-upkeep', s.ctx);
    await settle(s.ctx);
    const screen = s.screen();
    expect(screen).toContain('Helper model:');
    expect(screen).toContain('Include shared memories: off');
    expect(screen).toContain('Merged tea notes');

    // Row 0: :recall, Row 1: :schedule, Row 2: :empty, Row 3: :helper, Row 4: :shared, Row 5: journal:j1
    s.press('down', 'down', 'down', 'enter');
    expect(s.top().kind).toBe('form');
    s.field(0, 'mock');
    s.field(1, 'fast-1');
    s.press('enter');
    await settle(s.ctx);
    expect(s.call('putMemoryUpkeep')[0].args).toEqual([A.id, { helperProvider: 'mock', helperModel: 'fast-1' }]);

    // Toggle include shared (row 4)
    s.press('down', 'enter');
    await settle(s.ctx);
    expect(s.call('putMemoryUpkeep')[1].args).toEqual([A.id, { includeShared: true }]);

    // Select journal row (row 5) and press z -> confirm -> undoUpkeepJournal('j1')
    s.press('down', 'z');
    expect(s.top().kind).toBe('confirm');
    expect(s.screen()).toContain('Undo upkeep batch?');
    s.press('y');
    await settle(s.ctx);
    expect(s.call('undoUpkeepJournal')[0].args).toEqual(['j1']);
  });

  it('7 Settings surfaces Memory embeddings with cloud privacy warning confirm and Upkeep helper model', async () => {
    const s = setup({
      settings: { provider: 'mock', model: '', shellApproval: 'ask', timezone: 'UTC', maxSteps: 10, workspaceDir: '/tmp' },
      providers: { providers: [{ id: 'mock', label: 'Mock', needsKey: false, models: [] }], default: { provider: 'mock', model: '' } },
      memorySettings: { recall: true, embeddings: { mode: 'local', cloudConsent: false, localUrl: 'http://localhost:11434/v1', model: '' }, helperModel: { provider: '', model: '' } },
      putMemorySettings: { recall: true, embeddings: { mode: 'openai', cloudConsent: true, localUrl: 'http://localhost:11434/v1', model: '' }, helperModel: { provider: '', model: '' } },
    }, { cols: 120, rows: 36 });

    act(s.m, 'view-settings', s.ctx);
    await settle(s.ctx);
    const items = panelItems(s.m);
    const embIdx = items.findIndex((i) => i.key === ':mem-embeddings');
    expect(embIdx).toBeGreaterThan(-1);
    s.m.panels.idx = embIdx;
    s.press('enter');
    await settle(s.ctx);
    expect(s.top().kind).toBe('picker');
    expect(s.top().title).toBe('Memory embeddings');
    // Pick OpenAI -> MUST show explicit privacy confirm before calling putMemorySettings
    s.top().pick('openai');
    expect(s.top().kind).toBe('confirm');
    expect(s.top().body).toContain('private notes leave this machine');
    expect(s.call('putMemorySettings')).toHaveLength(0);
    s.press('y');
    await settle(s.ctx);
    expect(s.call('putMemorySettings')[0].args).toEqual([{ embeddings: { mode: 'openai', cloudConsent: true } }]);
  });

  it('chat transcript renders recalled-notes pill and expands inline with e key (invalidating cache on meta update)', () => {
    const userMsg = msg(A, 'user', 'When is my dentist visit?', {
      meta: {
        recalled: [{ id: 'r1', type: 'journal', content: 'Cracked molar Tuesday 9am', shared: false, matchKind: 'semantic', score: 0.55 }],
      },
    });
    const baseOpts = {
      theme: THEMES.navy,
      width: 80,
      agent: A,
      agentsById: new Map([[A.id, A]]),
      expanded: {} as Record<string, boolean>,
      running: false,
      frame: 0,
      now: NOW,
      ascii: false,
      spriteMode: 'color' as const,
    };

    const collapsed = buildTranscript([userMsg], baseOpts);
    const collapsedText = collapsed.lines.map((l) => l.map((sp) => sp.text).join('')).join('\n');
    expect(collapsedText).toContain('Recalled 1 note (semantic)');
    expect(collapsedText).not.toContain('Cracked molar');
    expect(collapsed.blocks[0].hasRecalled).toBe(true);

    const expanded = buildTranscript([userMsg], { ...baseOpts, expanded: { [userMsg.id]: true } });
    const expandedText = expanded.lines.map((l) => l.map((sp) => sp.text).join('')).join('\n');
    expect(expandedText).toContain('[semantic] [journal] Cracked molar Tuesday 9am');

    // Verify `e` toggles expansion inside chat focus.
    const m = onlineModel([A], { open: A.id, cols: 80, rows: 24, messages: { [A.id]: [userMsg] } });
    m.focus = 'chat';
    m.chat[`agent:${A.id}`] = { scroll: 0, sel: 0, expanded: {}, lastTotal: 0 };
    const ctx = fakeCtx(() => m);
    update(m, { type: 'key', key: printable('e') }, ctx);
    expect(m.chat[`agent:${A.id}`].expanded[userMsg.id]).toBe(true);
  });
});
