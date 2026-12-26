import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { Api, OWNER_HEADERS } from '../../src/api/client.js';
import type { ContextUsageSnapshot } from '../../src/api/types.js';
import { clampPercent, formatContextMeter } from '../../src/ui/context-meter.js';
import { chatsOverlayKey } from '../../src/state/chats.js';
import { act, onEvent, type Ctx } from '../../src/state/update.js';
import { key as mkKey } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { width } from '../../src/term/width.js';
import { lineWidth } from '../../src/ui/wrap.js';
import { agent, onlineModel, NOW } from '../helpers/fixtures.js';

function dummyCtx(api: Api): Ctx {
  return {
    api,
    schedule: () => {},
    notify: () => {},
    copy: () => {},
    edit: async () => null,
    persist: () => {},
    saveConfig: () => {},
    connect: () => {},
    quit: () => {},
    openUrl: () => {},
  } as unknown as Ctx;
}

describe('DELETE CSRF compatibility', () => {
  it('every DELETE helper sends x-maestro: 1 (and x-grokbot: 1)', async () => {
    const calls: { method: string; url: string; headers: Record<string, string> }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({
        method: String(init?.method ?? 'GET'),
        url: String(input),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
      });
      return new Response(JSON.stringify({ ok: true, deleted: 'x', removed: true }), { status: 200 });
    };
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });

    await api.del('/api/test');
    await api.deleteAgent('a1');
    await api.clear('a1');
    await api.clear('a1', 'c1');
    await api.deleteChat('a1', 'c1');
    await api.deleteRoutine('r1');
    await api.deleteMemory('m1');
    await api.deleteSkill('s1');
    await api.deleteIdentity('a1', 'SOUL.md');
    await api.deleteBotSkill('a1', 's1');
    await api.deleteFile('foo.txt', 'a1');
    await api.deleteRoom('rm1');
    await api.deleteApprovalRule('ar1');
    await api.deleteBotSecret('a1', 'KEY');
    await api.deleteMcp('mcp1');
    await api.deleteTrigger('tr1');
    await api.deleteBackupFile('b1.tar.gz');
    await api.deleteComputer('comp1');
    await api.deleteChannel('ch1');
    await api.deleteChannelChat('ch1', 'cc1');

    expect(calls.length).toBe(20);
    for (const c of calls) {
      expect(c.method).toBe('DELETE');
      expect(c.headers['x-maestro']).toBe('1');
      expect(c.headers['x-grokbot']).toBe('1');
    }
    expect(OWNER_HEADERS['x-maestro']).toBe('1');
  });
});

describe('context-meter property invariants (fast-check)', () => {
  const anyNum = fc.oneof(
    fc.double({ noDefaultInfinity: false, noNaN: false }),
    fc.integer({ min: -1_000_000, max: 10_000_000 }),
  );
  const usageArb: fc.Arbitrary<ContextUsageSnapshot> = fc.record({
    threadId: fc.string({ minLength: 1, maxLength: 32 }),
    agentId: fc.string({ minLength: 1, maxLength: 16 }),
    usedTokens: anyNum,
    maxTokens: anyNum,
    budgetTokens: anyNum,
    percent: anyNum,
    cacheReadTokens: anyNum,
    cacheWriteTokens: anyNum,
    compacting: fc.boolean(),
    compactionCount: anyNum,
    lastCompactedAt: fc.option(fc.integer({ min: 0, max: 2_000_000_000_000 }), { nil: null }),
    toolLevel: fc.integer({ min: 0, max: 4 }),
    overBudget: fc.boolean(),
    updatedAt: fc.integer({ min: 0, max: 2_000_000_000_000 }),
  });

  it('clamps percent to 0..100 integer and never exceeds maxWidth across arbitrary inputs', () => {
    fc.assert(
      fc.property(
        usageArb,
        fc.integer({ min: 4, max: 120 }),
        fc.boolean(),
        (usage, maxW, asciiMode) => {
          const out = formatContextMeter(usage, maxW, asciiMode);
          expect(out).not.toBeNull();
          if (!out) return;
          expect(Number.isInteger(out.percent)).toBe(true);
          expect(out.percent).toBeGreaterThanOrEqual(0);
          expect(out.percent).toBeLessThanOrEqual(100);
          expect(width(out.text)).toBeLessThanOrEqual(maxW);
          expect(out.text).not.toMatch(/[\r\n\x00-\x1f\x7f]/);
          expect(out.text).not.toContain('NaN');
          expect(out.text).not.toContain('Infinity');

          if (usage.compacting) {
            expect(out.tone).toBe('compacting');
          } else if (usage.overBudget || out.percent >= 95) {
            expect(out.tone).toBe('danger');
          } else if (out.percent >= 80) {
            expect(out.tone).toBe('warn');
          } else {
            expect(out.tone).toBe('normal');
          }
        },
      ),
      { numRuns: 250 },
    );
  });

  it('always fits inside 80-col header budget (18 cols) and displays cache indicator when room permits', () => {
    fc.assert(
      fc.property(usageArb, fc.boolean(), (usage, asciiMode) => {
        const out = formatContextMeter(usage, 18, asciiMode);
        expect(out).not.toBeNull();
        if (!out) return;
        expect(width(out.text)).toBeLessThanOrEqual(18);
        const cacheRead = Number.isFinite(usage.cacheReadTokens) ? Math.max(0, usage.cacheReadTokens) : 0;
        if (!usage.compacting && cacheRead > 0) {
          expect(out.cacheHit).toBe(true);
          expect(out.text).toContain(asciiMode ? ' c' : ' ⚡');
        }
      }),
      { numRuns: 150 },
    );
  });

  it('returns null when usage is missing or maxWidth < 4', () => {
    expect(formatContextMeter(null, 20)).toBeNull();
    expect(formatContextMeter(undefined, 20)).toBeNull();
    expect(clampPercent(Number.NaN)).toBe(0);
    expect(clampPercent(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampPercent(-50)).toBe(0);
    expect(clampPercent(180)).toBe(100);
  });

  it('shows ctx unknown instead of invented 0% when context usage is unreported', () => {
    const base: ContextUsageSnapshot = {
      threadId: 'agent:a1',
      agentId: 'a1',
      usedTokens: 0,
      maxTokens: 0,
      budgetTokens: 0,
      percent: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      compacting: false,
      compactionCount: 0,
      lastCompactedAt: null,
      toolLevel: 0,
      overBudget: false,
      updatedAt: NOW,
    };
    const zeroMax = formatContextMeter(base, 18);
    expect(zeroMax).toMatchObject({ text: 'ctx unknown', unknown: true, tone: 'normal' });

    const unreported = formatContextMeter({ ...base, maxTokens: 32_000, reported: false }, 18);
    expect(unreported).toMatchObject({ text: 'ctx unknown', unknown: true, tone: 'normal' });

    const fallbackWin = formatContextMeter({ ...base, maxTokens: 32_000, windowSource: 'fallback' }, 18);
    expect(fallbackWin).toMatchObject({ text: 'ctx unknown', unknown: true, tone: 'normal' });

    const narrow = formatContextMeter(base, 6);
    expect(narrow).toMatchObject({ text: 'ctx ?', unknown: true });

    const realZero = formatContextMeter({ ...base, maxTokens: 128_000, percent: 0 }, 18);
    expect(realZero).toMatchObject({ text: 'ctx 0%', unknown: false, percent: 0 });
  });
});

describe('SSE context.usage and compaction.status state & header render', () => {
  it('updates model state on SSE events and renders cleanly at 80x24 and 120x36', () => {
    const bot = agent('Coder', { avatar: '🤖', title: 'Writes code' });
    const m = onlineModel([bot], { open: bot.id, cols: 80, rows: 24 });
    m.focus = 'input';
    const ctx = dummyCtx(new Api({ baseUrl: 'http://127.0.0.1:7777' }));
    const thId = `agent:${bot.id}`;

    // Compaction status before any usage snapshot (older/cold thread)
    onEvent(m, {
      type: 'compaction.status',
      threadId: thId,
      agentId: bot.id,
      compacting: true,
      compactionCount: 1,
      lastCompactedAt: NOW,
    }, ctx);
    expect(m.contextUsage[thId]?.compacting).toBe(true);
    expect(m.contextUsage[thId]?.compactionCount).toBe(1);

    const frameCompacting80 = view(m).toText();
    expect(frameCompacting80).toContain('compacting…');
    for (const line of frameCompacting80.split('\n')) {
      expect(lineWidth([{ text: line }])).toBeLessThanOrEqual(80);
    }

    // Live context.usage snapshot with cache hit & warn level
    onEvent(m, {
      type: 'context.usage',
      usage: {
        threadId: thId,
        agentId: bot.id,
        usedTokens: 107_500,
        maxTokens: 128_000,
        budgetTokens: 100_000,
        percent: 84,
        cacheReadTokens: 64_200,
        cacheWriteTokens: 1_200,
        compacting: false,
        compactionCount: 1,
        lastCompactedAt: NOW,
        toolLevel: 0,
        overBudget: false,
        updatedAt: NOW,
      },
    }, ctx);
    expect(m.contextUsage[thId]?.percent).toBe(84);
    expect(m.contextUsage[thId]?.compacting).toBe(false);

    const frameWarn80 = view(m).toText();
    expect(frameWarn80).toContain('ctx 84% ⚡');
    for (const line of frameWarn80.split('\n')) {
      expect(lineWidth([{ text: line }])).toBeLessThanOrEqual(80);
    }

    // 120x36 wide layout
    m.cols = 120;
    m.rows = 36;
    const frameWarn120 = view(m).toText();
    expect(frameWarn120).toContain('ctx 84% ⚡');
    for (const line of frameWarn120.split('\n')) {
      expect(lineWidth([{ text: line }])).toBeLessThanOrEqual(120);
    }

    // Unreported context.usage with resolvedModel renders ctx unknown and updates header model
    onEvent(m, {
      type: 'context.usage',
      usage: {
        threadId: thId,
        agentId: bot.id,
        usedTokens: 0,
        maxTokens: 0,
        budgetTokens: 0,
        percent: null,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        compacting: false,
        compactionCount: 0,
        lastCompactedAt: null,
        toolLevel: 0,
        overBudget: false,
        updatedAt: NOW,
        reported: false,
        resolvedModel: 'claude-sonnet-4-5',
      },
    }, ctx);
    const frameUnknown = view(m).toText();
    expect(frameUnknown).toContain('ctx unknown');
    expect(frameUnknown).toContain('claude-sonnet-4-5');
    expect(frameUnknown).not.toContain('ctx 0%');
  });

  it('property: deleteChat and deleteAgent remove matching thread keys from m.contextUsage without touching other bots', async () => {
    const mkSnap = (agentId: string, threadId: string): ContextUsageSnapshot => ({
      threadId,
      agentId,
      usedTokens: 5000,
      maxTokens: 128_000,
      budgetTokens: 100_000,
      percent: 4,
      cacheReadTokens: 1000,
      cacheWriteTokens: 0,
      compacting: false,
      compactionCount: 0,
      lastCompactedAt: null,
      toolLevel: 0,
      overBudget: false,
      updatedAt: NOW,
    });

    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 4 }), async (extraChats) => {
        const target = agent('Target', { avatar: '🤖' });
        const keeper = agent('Keeper', { avatar: '🦊' });
        const m = onlineModel([target, keeper], { open: target.id, cols: 100, rows: 30 });
        const fetchImpl: typeof fetch = async (input) => {
          const url = String(input);
          if (url.includes('/chats')) return new Response(JSON.stringify([]), { status: 200 });
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        };
        const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });
        let dispatched = 0;
        const ctx: Ctx = {
          ...dummyCtx(api),
          dispatch: (fn: (model: typeof m) => void) => {
            dispatched++;
            fn(m);
          },
        } as unknown as Ctx;
        const flush = async (minDispatches: number) => {
          for (let i = 0; i < 50 && dispatched < minDispatches; i++) {
            await new Promise((r) => setTimeout(r, 1));
          }
        };

        const targetMain = `agent:${target.id}`;
        const keeperMain = `agent:${keeper.id}`;
        const sideChats = Array.from({ length: extraChats }, (_, i) => ({
          id: `chat0000000${i}`,
          agentId: target.id,
          threadId: `agent:${target.id}:chat:chat0000000${i}`,
          title: `Side ${i}`,
          main: false,
          archived: false,
          running: false,
          createdAt: NOW,
          updatedAt: NOW,
        }));
        m.chats[target.id] = [
          {
            id: 'main',
            agentId: target.id,
            threadId: targetMain,
            title: 'Main',
            main: true,
            archived: false,
            running: false,
            createdAt: NOW,
            updatedAt: NOW,
          },
          ...sideChats,
        ];
        m.contextUsage[targetMain] = mkSnap(target.id, targetMain);
        m.contextUsage[keeperMain] = mkSnap(keeper.id, keeperMain);
        for (const c of sideChats) m.contextUsage[c.threadId] = mkSnap(target.id, c.threadId);

        // 1) Delete first side chat via chatsOverlayKey
        const overlay = { kind: 'chats' as const, agentId: target.id, idx: 1, showArchived: false, loading: false };
        m.overlays.push(overlay);
        chatsOverlayKey(m, overlay, mkKey('d'), ctx);
        const confirmChat = m.overlays[m.overlays.length - 1];
        expect(confirmChat?.kind).toBe('confirm');
        const beforeChat = dispatched;
        if (confirmChat?.kind === 'confirm') confirmChat.yes();
        await flush(beforeChat + 1);

        expect(m.contextUsage[sideChats[0].threadId]).toBeUndefined();
        expect(m.contextUsage[targetMain]).toBeDefined();
        expect(m.contextUsage[keeperMain]).toBeDefined();

        // 2) Delete target agent via act('delete-agent')
        m.overlays.length = 0;
        act(m, 'delete-agent', ctx);
        const confirmAgent = m.overlays[m.overlays.length - 1];
        expect(confirmAgent?.kind).toBe('confirm');
        const beforeAgent = dispatched;
        if (confirmAgent?.kind === 'confirm') confirmAgent.yes();
        await flush(beforeAgent + 1);

        expect(m.contextUsage[targetMain]).toBeUndefined();
        for (const c of sideChats) expect(m.contextUsage[c.threadId]).toBeUndefined();
        expect(m.contextUsage[keeperMain]).toBeDefined();
      }),
      { numRuns: 10 },
    );
  });
});
