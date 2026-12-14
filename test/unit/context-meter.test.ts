import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { Api, OWNER_HEADERS } from '../../src/api/client.js';
import type { ContextUsageSnapshot } from '../../src/api/types.js';
import { clampPercent, formatContextMeter } from '../../src/ui/context-meter.js';
import { onEvent, type Ctx } from '../../src/state/update.js';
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
    saveLocal: () => {},
    saveCfg: () => {},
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
    await api.deleteFile('foo.txt');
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
  });
});
