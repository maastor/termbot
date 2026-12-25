import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import type { CompactResult, ContextUsageSnapshot } from '../../src/api/types.js';
import { commands } from '../../src/state/commands.js';
import { formatCompactedHeadline, formatCompactionSummaryLine } from '../../src/state/compaction.js';
import { termbotSlashCommands } from '../../src/state/composer.js';
import { ed } from '../../src/state/editor.js';
import { act, onEvent, update } from '../../src/state/update.js';
import { key as mkKey } from '../../src/term/input.js';
import { formatContextMeter } from '../../src/ui/context-meter.js';
import { view } from '../../src/ui/view.js';
import { lineWidth } from '../../src/ui/wrap.js';
import { agent, fakeCtx, msg, NOW, onlineModel, settle } from '../helpers/fixtures.js';

function sampleUsage(agentId: string, threadId: string, over: Partial<ContextUsageSnapshot> = {}): ContextUsageSnapshot {
  return {
    threadId,
    agentId,
    usedTokens: 64_000,
    maxTokens: 128_000,
    budgetTokens: 100_000,
    percent: 50,
    cacheReadTokens: 12_000,
    cacheWriteTokens: 0,
    compacting: false,
    compactionCount: 0,
    lastCompactedAt: null,
    toolLevel: 0,
    overBudget: false,
    updatedAt: NOW,
    ...over,
  };
}

describe('explicit compaction controls (MT-65)', () => {
  it('registers /compact in termbotSlashCommands and dispatches via composer Enter (case-insensitive)', async () => {
    const defs = termbotSlashCommands();
    const compactDef = defs.find((c) => c.name === 'compact');
    expect(compactDef).toEqual({
      name: 'compact',
      description: 'Compact context',
      usage: 'Use: /compact',
      insertText: '/compact',
    });

    const bot = agent('Coder');
    const thId = `agent:${bot.id}`;
    const m = onlineModel([bot], {
      open: bot.id,
      messages: { [thId]: [msg(bot, 'user', 'Hello'), msg(bot, 'assistant', 'Hi there')] },
    });
    const ctx = fakeCtx(() => m, {
      compact: (): CompactResult => ({
        ok: true,
        status: 'compacted',
        beforeTokens: 12_400,
        afterTokens: 3_200,
        summary: 'Summarized earlier setup and API design decisions.',
        coveredMessages: 8,
      }),
    });

    m.input = ed('/COMPACT');
    m.input.cursor = m.input.text.length;
    update(m, { type: 'key', key: mkKey('enter') }, ctx);
    await settle(ctx);

    expect(ctx.calls.some((c) => c.name === 'compact')).toBe(true);
    expect(m.input.text).toBe('');
    expect(m.toast?.text).toBe('Compacted: 12400 -> 3200 tokens');
    expect(m.toast?.kind).toBe('ok');
  });

  it('exposes "Compact context" in command palette when a chat is open and executes compaction', async () => {
    const bot = agent('Coder');
    const thId = `agent:${bot.id}`;
    const m = onlineModel([bot], { open: bot.id, messages: { [thId]: [msg(bot, 'user', 'Hi')] } });

    const list = commands(m);
    const cmd = list.find((c) => c.id === 'compact-context');
    expect(cmd).toBeDefined();
    expect(cmd?.label).toBe('Compact context');

    // Hidden when no chat is open
    m.openId = null;
    expect(commands(m).find((c) => c.id === 'compact-context')).toBeUndefined();

    // Executes via act('compact-context')
    m.openId = bot.id;
    const ctx = fakeCtx(() => m, {
      compact: (): CompactResult => ({
        ok: true,
        beforeTokens: 9000,
        afterTokens: 2100,
        summary: 'Captured auth flow and database schema choices.',
      }),
    });
    act(m, 'compact-context', ctx);
    await settle(ctx);

    expect(ctx.calls.filter((c) => c.name === 'compact')).toHaveLength(1);
    expect(m.compaction[thId]).toMatchObject({
      phase: 'done',
      beforeTokens: 9000,
      afterTokens: 2100,
    });
    expect(m.toast?.text).toBe('Compacted: 9000 -> 2100 tokens');
  });

  it('triggers compaction when clicking the header context meter or fallback Compact button', async () => {
    const bot = agent('Coder');
    const thId = `agent:${bot.id}`;
    const m = onlineModel([bot], {
      open: bot.id,
      cols: 100,
      rows: 30,
      messages: { [thId]: [msg(bot, 'user', 'Hi')] },
    });
    const ctx = fakeCtx(() => m, {
      compact: (): CompactResult => ({
        ok: true,
        beforeTokens: 8000,
        afterTokens: 1500,
        summary: 'Compressed initial conversation.',
      }),
    });

    // 1) Without usage snapshot: subtle clickable "Compact" button
    const frameNoUsage = view(m);
    expect(frameNoUsage.toText()).toContain('Compact');
    const btnHit = frameNoUsage.hits.regions.find((r) => r.action.kind === 'header-compact');
    expect(btnHit).toBeDefined();

    update(m, { type: 'mouse', button: 0, x: btnHit!.rect.x, y: btnHit!.rect.y, action: 'down' }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'compact')).toHaveLength(1);

    // 2) With usage snapshot: meter carries header-compact hit region
    m.contextUsage[thId] = sampleUsage(bot.id, thId, { percent: 72 });
    const frameWithUsage = view(m);
    expect(frameWithUsage.toText()).toContain('ctx 72%');
    const meterHit = frameWithUsage.hits.regions.find((r) => r.action.kind === 'header-compact');
    expect(meterHit).toBeDefined();

    update(m, { type: 'mouse', button: 0, x: meterHit!.rect.x, y: meterHit!.rect.y, action: 'down' }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'compact')).toHaveLength(2);
  });

  it('manual compaction updates contextUsage, shows tokens before->after & summary in transcript, and fits 80x24 and 120x36', async () => {
    const bot = agent('Coder');
    const thId = `agent:${bot.id}`;
    const m = onlineModel([bot], {
      open: bot.id,
      cols: 80,
      rows: 24,
      messages: { [thId]: [msg(bot, 'user', 'Build the feature'), msg(bot, 'assistant', 'Done building')] },
    });
    m.contextUsage[thId] = sampleUsage(bot.id, thId, { usedTokens: 96_000, maxTokens: 128_000, percent: 75, compactionCount: 1 });

    const ctx = fakeCtx(() => m, {
      compact: (): CompactResult => ({
        ok: true,
        status: 'compacted',
        beforeTokens: 96_000,
        afterTokens: 18_500,
        summary: 'Implemented explicit compaction API, state machine, and header meter.',
        coveredMessages: 14,
      }),
    });

    act(m, 'compact-context', ctx);
    // Optimistically marks compacting while in flight
    expect(m.compaction[thId]?.phase).toBe('running');
    expect(m.contextUsage[thId]?.compacting).toBe(true);

    await settle(ctx);

    expect(m.toast?.text).toBe('Compacted: 96000 -> 18500 tokens');
    expect(m.contextUsage[thId]?.usedTokens).toBe(18_500);
    expect(m.contextUsage[thId]?.compactionCount).toBe(2);
    expect(m.contextUsage[thId]?.compacting).toBe(false);
    expect(m.contextUsage[thId]?.percent).toBe(14);

    // 80x24 render checks
    const text80 = view(m).toText();
    expect(text80).toContain('Compacted: 96000 -> 18500');
    expect(text80).toContain('Implemented explicit compaction API');
    for (const line of text80.split('\n')) {
      expect(lineWidth([{ text: line }])).toBeLessThanOrEqual(80);
    }

    // 120x36 render checks
    m.cols = 120;
    m.rows = 36;
    const text120 = view(m).toText();
    expect(text120).toContain('Compacted: 96000 -> 18500 tokens');
    expect(text120).toContain('Implemented explicit compaction API');
    for (const line of text120.split('\n')) {
      expect(lineWidth([{ text: line }])).toBeLessThanOrEqual(120);
    }
  });

  it('Api.compact posts to primary /api/chats/:id/compact and falls back on 404 for main and side chats', async () => {
    // Primary route succeeds
    const primaryCalls: { method: string; url: string }[] = [];
    const apiPrimary = new Api({
      baseUrl: 'http://127.0.0.1:7777',
      fetchImpl: async (input, init) => {
        primaryCalls.push({ method: String(init?.method ?? 'GET'), url: String(input) });
        return new Response(JSON.stringify({ ok: true, beforeTokens: 5000, afterTokens: 1200, summary: 'Primary ok' }), { status: 200 });
      },
    });
    const res1 = await apiPrimary.compact('a1', 'main');
    expect(res1.beforeTokens).toBe(5000);
    expect(res1.afterTokens).toBe(1200);
    expect(primaryCalls).toEqual([{ method: 'POST', url: 'http://127.0.0.1:7777/api/chats/agent%3Aa1/compact' }]);

    // Fallback when primary returns 404 (main chat)
    const fallbackMainCalls: string[] = [];
    const apiFallbackMain = new Api({
      baseUrl: 'http://127.0.0.1:7777',
      fetchImpl: async (input) => {
        const url = String(input);
        fallbackMainCalls.push(url);
        if (url.includes('/api/chats/')) return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
        return new Response(JSON.stringify({ ok: true, beforeTokens: 4000, afterTokens: 900, summary: 'Fallback main' }), { status: 200 });
      },
    });
    const res2 = await apiFallbackMain.compact('a1', 'main');
    expect(res2.summary).toBe('Fallback main');
    expect(fallbackMainCalls).toEqual([
      'http://127.0.0.1:7777/api/chats/agent%3Aa1/compact',
      'http://127.0.0.1:7777/api/agents/a1/compact',
    ]);

    // Fallback when primary returns 404 (side chat)
    const fallbackSideCalls: string[] = [];
    const apiFallbackSide = new Api({
      baseUrl: 'http://127.0.0.1:7777',
      fetchImpl: async (input) => {
        const url = String(input);
        fallbackSideCalls.push(url);
        if (url.includes('/api/chats/')) return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
        return new Response(JSON.stringify({ ok: true, beforeTokens: 3000, afterTokens: 700, summary: 'Fallback side' }), { status: 200 });
      },
    });
    const res3 = await apiFallbackSide.compact('a1', 'side-42');
    expect(res3.summary).toBe('Fallback side');
    expect(fallbackSideCalls).toEqual([
      'http://127.0.0.1:7777/api/chats/chat%3Aside-42/compact',
      'http://127.0.0.1:7777/api/agents/a1/chats/side-42/compact',
    ]);
  });

  it('queues compaction while a turn is running and executes automatically when run_state becomes false', async () => {
    const bot = agent('Coder');
    const thId = `agent:${bot.id}`;
    const m = onlineModel([bot], {
      open: bot.id,
      cols: 100,
      rows: 30,
      messages: { [thId]: [msg(bot, 'user', 'Work on this')] },
    });
    m.running.add(thId);
    m.contextUsage[thId] = sampleUsage(bot.id, thId, { usedTokens: 70_000, percent: 55 });

    const ctx = fakeCtx(() => m, {
      compact: (): CompactResult => ({
        ok: true,
        beforeTokens: 70_000,
        afterTokens: 14_000,
        summary: 'Summarized build logs and test runs.',
      }),
    });

    m.input = ed('/compact');
    m.input.cursor = m.input.text.length;
    update(m, { type: 'key', key: mkKey('enter') }, ctx);

    // Must NOT call API while turn is running
    expect(ctx.calls.filter((c) => c.name === 'compact')).toHaveLength(0);
    expect(m.compaction[thId]?.phase).toBe('queued');
    expect(m.toast?.text).toContain('queued');

    // Header shows queued indicator
    const headerQueued = view(m).toText();
    expect(headerQueued).toContain('compact queued');
    const meterQueued = formatContextMeter(m.contextUsage[thId], 18, false, true);
    expect(meterQueued?.text).toBe('compact queued');
    expect(meterQueued?.tone).toBe('compacting');

    // Turn finishes via SSE run_state { running: false } -> triggers compaction automatically
    onEvent(m, { type: 'run_state', threadId: thId, agentId: bot.id, running: false }, ctx);
    await settle(ctx);

    expect(ctx.calls.filter((c) => c.name === 'compact')).toHaveLength(1);
    expect(m.toast?.text).toBe('Compacted: 70000 -> 14000 tokens');
    const finalText = view(m).toText();
    expect(finalText).toContain('Compacted: 70000 -> 14000 tokens');
    expect(finalText).toContain('Summarized build logs and test runs.');
  });

  it('refuses cleanly on duplicate queued/in-progress requests, HTTP 409 turn_running, and server-queued response', async () => {
    const bot = agent('Coder');
    const thId = `agent:${bot.id}`;
    const m = onlineModel([bot], { open: bot.id, messages: { [thId]: [msg(bot, 'user', 'Hi')] } });

    // 1) Duplicate while queued
    m.running.add(thId);
    const ctx1 = fakeCtx(() => m, {});
    act(m, 'compact-context', ctx1);
    expect(m.compaction[thId]?.phase).toBe('queued');
    act(m, 'compact-context', ctx1);
    expect(m.toast?.text).toBe('Compaction already queued for after the current turn.');
    expect(ctx1.calls.filter((c) => c.name === 'compact')).toHaveLength(0);

    // 2) Duplicate while already compacting
    m.running.delete(thId);
    m.compaction[thId] = { phase: 'running', startedAt: NOW };
    act(m, 'compact-context', ctx1);
    expect(m.toast?.text).toBe('Compaction already in progress.');
    expect(ctx1.calls.filter((c) => c.name === 'compact')).toHaveLength(0);

    // 3) Server returns HTTP 409 (turn_running) -> clear refusal and clears compacting: false
    delete m.compaction[thId];
    m.contextUsage[thId] = sampleUsage(bot.id, thId);
    const ctx409 = fakeCtx(() => m, {
      compact: () => new ApiError(409, 'turn_running', 'Agent busy'),
    });
    act(m, 'compact-context', ctx409);
    await settle(ctx409);
    expect(m.contextUsage[thId]?.compacting).toBe(false);
    expect(m.compaction[thId]?.phase).toBe('error');
    expect(m.toast?.kind).toBe('error');
    expect(m.toast?.text).toContain('Cannot compact while a turn is running');

    // 4) Server returns { status: 'queued' } -> enters queued state and clears compacting: false
    delete m.compaction[thId];
    const ctxQueued = fakeCtx(() => m, {
      compact: (): CompactResult => ({ status: 'queued', beforeTokens: 0, afterTokens: 0 }),
    });
    act(m, 'compact-context', ctxQueued);
    await settle(ctxQueued);
    expect(m.compaction[thId]?.phase).toBe('queued');
    expect(m.contextUsage[thId]?.compacting).toBe(false);
    expect(m.toast?.text).toBe('Compaction queued until the current turn finishes.');
  });

  it('keeps automatic compaction (compaction.status SSE event) intact and formatting helpers bounded', () => {
    const bot = agent('Coder');
    const thId = `agent:${bot.id}`;
    const m = onlineModel([bot], { open: bot.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, {});

    onEvent(m, {
      type: 'compaction.status',
      threadId: thId,
      agentId: bot.id,
      compacting: true,
      compactionCount: 2,
      lastCompactedAt: NOW,
    }, ctx);
    expect(m.contextUsage[thId]?.compacting).toBe(true);
    expect(view(m).toText()).toContain('compacting…');

    onEvent(m, {
      type: 'compaction.status',
      threadId: thId,
      agentId: bot.id,
      compacting: false,
      compactionCount: 3,
      lastCompactedAt: NOW + 1000,
    }, ctx);
    expect(m.contextUsage[thId]?.compacting).toBe(false);
    expect(m.contextUsage[thId]?.compactionCount).toBe(3);

    expect(formatCompactedHeadline(1234.6, 456.2)).toBe('Compacted: 1235 -> 456 tokens');
    expect(formatCompactionSummaryLine('Line one\n\tLine two   with spaces', 20).length).toBeLessThanOrEqual(20);
  });
});
