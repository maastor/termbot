import { describe, expect, it } from 'vitest';
import { EventStream } from '../../src/api/events.js';
import type { AppEvent, RunProgressEvent } from '../../src/api/types.js';
import { forgetThread } from '../../src/state/chats.js';
import {
  activeRunProgress,
  activeRunProgressForAgent,
  formatElapsedMs,
  formatRunProgress,
  ingestRunProgress,
  MAX_PROGRESS_LABEL_WIDTH,
  MAX_PROGRESS_TOOL_WIDTH,
  progressSummaryText,
  RUN_PROGRESS_ORPHAN_MS,
  RUN_PROGRESS_STALE_MS,
  sanitizeProgressText,
} from '../../src/state/progress.js';
import { onEvent, onHello, onReset, onStreamStatus, tick, update } from '../../src/state/update.js';
import { key as mkKey } from '../../src/term/input.js';
import { width } from '../../src/term/width.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, msg, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Alpha');
const B = agent('Beta');
const MAIN_TH = `agent:${A.id}`;
const SIDE_TH = 'chat:c1';

function makeProgress(over: Partial<RunProgressEvent> = {}): RunProgressEvent {
  return {
    type: 'run.progress',
    agentId: A.id,
    threadId: MAIN_TH,
    phase: 'tool',
    tool: 'web_search',
    label: 'Searching docs',
    elapsedMs: 2_000,
    at: NOW,
    ...over,
  };
}

describe('run.progress ingestion and EventStream', () => {
  it('ingests started, tool, and tool_done keyed by threadId (main and side chat)', () => {
    let m = onlineModel([A, B], { open: A.id, messages: { [A.id]: [msg(A, 'user', 'hi', { createdAt: NOW - 1000 })] } });
    const ctx = fakeCtx(() => m);

    onEvent(m, makeProgress({ phase: 'started', tool: undefined, label: 'Booting run', elapsedMs: 0, at: NOW + 1 }), ctx);
    expect(m.runProgress[MAIN_TH]).toMatchObject({
      agentId: A.id,
      threadId: MAIN_TH,
      phase: 'started',
      label: 'Booting run',
      elapsedMs: 0,
      at: NOW + 1,
    });
    expect(m.runProgress[MAIN_TH].tool).toBeUndefined();

    onEvent(m, makeProgress({ phase: 'tool', tool: 'read_file', label: 'Reading config', elapsedMs: 1_200, at: NOW + 2 }), ctx);
    expect(m.runProgress[MAIN_TH]).toMatchObject({
      phase: 'tool',
      tool: 'read_file',
      label: 'Reading config',
      elapsedMs: 1_200,
      at: NOW + 2,
    });

    onEvent(m, makeProgress({ phase: 'tool_done', tool: 'read_file', label: undefined, elapsedMs: 2_500, at: NOW + 3 }), ctx);
    expect(m.runProgress[MAIN_TH]).toMatchObject({
      phase: 'tool_done',
      tool: 'read_file',
      elapsedMs: 2_500,
      at: NOW + 3,
    });
    expect(m.runProgress[MAIN_TH].label).toBeUndefined();

    onEvent(m, makeProgress({ threadId: SIDE_TH, phase: 'tool', tool: 'shell', label: 'Running tests', elapsedMs: 500, at: NOW + 4 }), ctx);
    expect(m.runProgress[SIDE_TH]).toMatchObject({
      agentId: A.id,
      threadId: SIDE_TH,
      phase: 'tool',
      tool: 'shell',
      label: 'Running tests',
    });
    expect(m.runProgress[MAIN_TH]?.tool).toBe('read_file');
  });

  it('dispatches run.progress over SSE via EventStream', async () => {
    const received: AppEvent[] = [];
    const payload = makeProgress({ phase: 'tool', tool: 'grep', label: 'Scanning repo', elapsedMs: 1_500, at: NOW + 10 });
    const enc = new TextEncoder();
    const sse = `event: hello\ndata: ${JSON.stringify({ replay: 'exact', running: [] })}\n\n`
      + `id: 42\nevent: message\ndata: ${JSON.stringify(payload)}\n\n`;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode(sse));
        controller.close();
      },
    });
    const stream = new EventStream('http://127.0.0.1:9999', {
      hello() {},
      event(e) { received.push(e); },
      reset() {},
      status() {},
    }, {
      fetchImpl: async () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      maxBackoffMs: 10,
    });
    stream.start();
    await new Promise((r) => setTimeout(r, 30));
    stream.close();
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(payload);
  });
});

describe('run.progress visible rendering and width safety', () => {
  it('renders sanitized label/tool and ticking elapsed time in header, transcript, and sidebar', () => {
    let m = onlineModel([A, B], {
      open: A.id,
      cols: 120,
      rows: 36,
      messages: { [A.id]: [msg(A, 'user', 'Check repo', { createdAt: NOW - 5_000 })] },
    });
    const ctx = fakeCtx(() => m);
    onEvent(m, { type: 'run_state', threadId: MAIN_TH, agentId: A.id, running: true }, ctx);
    onEvent(m, makeProgress({ tool: 'web_search', label: 'Looking up API', elapsedMs: 0, at: NOW + 1 }), ctx);

    const screen0 = view(m).toText();
    expect(screen0).toContain('web_search: Looking up API · 0s');
    expect(screen0).toContain('^c to stop');

    tick(m, NOW + 3_400);
    const screen3 = view(m).toText();
    expect(screen3).toContain('web_search: Looking up API · 3s');

    tick(m, NOW + 65_100);
    const screen65 = view(m).toText();
    expect(screen65).toContain('web_search: Looking up API · 1m05s');
  });

  it('respects width bounds at 120x36 and 80x24 and emits strictly printable ASCII in ascii mode', () => {
    let m = onlineModel([A, B], {
      open: A.id,
      cols: 80,
      rows: 24,
      caps: { unicode: false, color: 0 },
      messages: { [A.id]: [msg(A, 'user', 'Run check', { createdAt: NOW - 2_000 })] },
    });
    const ctx = fakeCtx(() => m);
    onEvent(m, { type: 'run_state', threadId: MAIN_TH, agentId: A.id, running: true }, ctx);
    onEvent(m, makeProgress({
      tool: 'very_long_tool_name_with_details',
      label: 'Performing a very long operation description across many files and directories',
      elapsedMs: 12_000,
      at: NOW + 1,
    }), ctx);

    const txt = view(m).toText();
    for (const line of txt.split('\n')) {
      expect(width(line)).toBeLessThanOrEqual(80);
    }
    const formatted = formatRunProgress(m.runProgress[MAIN_TH], m.now, 24, true);
    expect(width(formatted)).toBeLessThanOrEqual(24);
    expect(formatted).toMatch(/^[\x20-\x7e]+$/);
    expect(formatted).toContain('12s');

    const formattedNarrow = formatRunProgress(m.runProgress[MAIN_TH], m.now, 10, true);
    expect(width(formattedNarrow)).toBeLessThanOrEqual(10);
    expect(formattedNarrow).toMatch(/^[\x20-\x7e]+$/);
  });

  it('formats elapsed durations cleanly across seconds, minutes, hours, and invalid numbers', () => {
    expect(formatElapsedMs(0)).toBe('0s');
    expect(formatElapsedMs(-500)).toBe('0s');
    expect(formatElapsedMs(Number.NaN)).toBe('0s');
    expect(formatElapsedMs(9_999)).toBe('9s');
    expect(formatElapsedMs(65_000)).toBe('1m05s');
    expect(formatElapsedMs(3_661_000)).toBe('1h01m');
  });

  it('isolates side-chat progress from main-chat header and transcript', () => {
    let m = onlineModel([A, B], {
      open: A.id,
      cols: 120,
      rows: 36,
      messages: { [A.id]: [msg(A, 'user', 'Main hello', { createdAt: NOW - 2_000 })] },
    });
    m.features.multipleChats = true;
    const ctx = fakeCtx(() => m);
    onEvent(m, makeProgress({ threadId: SIDE_TH, tool: 'shell', label: 'Side job', elapsedMs: 4_000, at: NOW + 1 }), ctx);

    expect(activeRunProgress(m, MAIN_TH)).toBeNull();
    expect(activeRunProgress(m, SIDE_TH)?.label).toBe('Side job');
    expect(activeRunProgressForAgent(m, A.id)?.label).toBe('Side job');

    const screen = view(m).toText();
    const rightLines = screen.split('\n').map((l) => l.slice(36)).join('\n');
    expect(rightLines).not.toContain('Side job');
    expect(screen).toContain('Side job');
  });
});

describe('run.progress sanitization and no reasoning/secrets', () => {
  it('strips ANSI, OSC, bidi, CR/LF, redacts secret-like tokens, and truncates long values', () => {
    const raw = '\x1b[31mstep\x1b[0m\n\x1b]0;evil\x07\u202esk-1234567890abcdef Bearer eyJhbGciOiJIUzI1NiJ9.abcdef api_key=supersecret';
    const clean = sanitizeProgressText(raw, 200);
    expect(clean).not.toMatch(/[\x1b\x07\r\n\u202e]/);
    expect(clean).not.toContain('sk-1234567890abcdef');
    expect(clean).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(clean).not.toContain('supersecret');
    expect(clean).toContain('[redacted]');

    const pem = sanitizeProgressText('loading -----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAK', 200);
    expect(pem).not.toContain('BEGIN RSA PRIVATE KEY');
    expect(pem).toContain('[redacted]');

    const longTool = sanitizeProgressText('x'.repeat(100), MAX_PROGRESS_TOOL_WIDTH);
    const longLabel = sanitizeProgressText('y'.repeat(100), MAX_PROGRESS_LABEL_WIDTH);
    expect(width(longTool)).toBeLessThanOrEqual(MAX_PROGRESS_TOOL_WIDTH);
    expect(width(longLabel)).toBeLessThanOrEqual(MAX_PROGRESS_LABEL_WIDTH);
  });

  it('drops non-whitelisted fields such as reasoning, thinking, args, and secret', () => {
    let m = onlineModel([A], { open: A.id });
    const ctx = fakeCtx(() => m);
    const dirty = {
      ...makeProgress({ tool: 'shell', label: 'Running build', at: NOW + 1 }),
      reasoning: 'PRIVATE CHAIN OF THOUGHT',
      thinking: 'SECRET THOUGHT',
      args: { token: 'ghp_1234567890abcdef' },
      secret: 'top-secret-value',
    } as unknown as RunProgressEvent;

    onEvent(m, dirty, ctx);
    const stored = m.runProgress[MAIN_TH] as unknown as Record<string, unknown>;
    expect(stored.reasoning).toBeUndefined();
    expect(stored.thinking).toBeUndefined();
    expect(stored.args).toBeUndefined();
    expect(stored.secret).toBeUndefined();

    const txt = view(m).toText();
    expect(txt).toContain('shell: Running build');
    expect(txt).not.toContain('PRIVATE CHAIN');
    expect(txt).not.toContain('SECRET THOUGHT');
    expect(txt).not.toContain('top-secret-value');
    expect(txt).not.toContain('ghp_1234567890abcdef');
  });
});

describe('run.progress clear conditions', () => {
  it('clears on finished and failed phases', () => {
    let m = onlineModel([A], { open: A.id });
    const ctx = fakeCtx(() => m);

    onEvent(m, makeProgress({ at: NOW + 1 }), ctx);
    expect(activeRunProgress(m, MAIN_TH)).not.toBeNull();
    onEvent(m, makeProgress({ phase: 'finished', at: NOW + 2 }), ctx);
    expect(activeRunProgress(m, MAIN_TH)).toBeNull();

    onEvent(m, makeProgress({ at: NOW + 3 }), ctx);
    expect(activeRunProgress(m, MAIN_TH)).not.toBeNull();
    onEvent(m, makeProgress({ phase: 'failed', at: NOW + 4 }), ctx);
    expect(activeRunProgress(m, MAIN_TH)).toBeNull();
  });

  it('clears on run_state running:false', () => {
    let m = onlineModel([A], { open: A.id });
    const ctx = fakeCtx(() => m);
    onEvent(m, { type: 'run_state', threadId: MAIN_TH, agentId: A.id, running: true }, ctx);
    onEvent(m, makeProgress({ at: NOW + 1 }), ctx);
    expect(activeRunProgress(m, MAIN_TH)).not.toBeNull();

    onEvent(m, { type: 'run_state', threadId: MAIN_TH, agentId: A.id, running: false }, ctx);
    expect(activeRunProgress(m, MAIN_TH)).toBeNull();
  });

  it('clears on run_stop event (by threadId and by agentId) and on local stop action', async () => {
    let m = onlineModel([A, B], { open: A.id });
    const ctx = fakeCtx(() => m, { stop: { stopped: true } });

    onEvent(m, makeProgress({ threadId: MAIN_TH, at: NOW + 1 }), ctx);
    onEvent(m, { type: 'run_stop', threadId: MAIN_TH }, ctx);
    expect(activeRunProgress(m, MAIN_TH)).toBeNull();

    onEvent(m, makeProgress({ threadId: MAIN_TH, agentId: A.id, at: NOW + 2 }), ctx);
    onEvent(m, makeProgress({ threadId: SIDE_TH, agentId: A.id, at: NOW + 3 }), ctx);
    onEvent(m, makeProgress({ threadId: `agent:${B.id}`, agentId: B.id, at: NOW + 4 }), ctx);
    onEvent(m, { type: 'run_stop', agentId: A.id }, ctx);
    expect(activeRunProgress(m, MAIN_TH)).toBeNull();
    expect(activeRunProgress(m, SIDE_TH)).toBeNull();
    expect(activeRunProgress(m, `agent:${B.id}`)).not.toBeNull();

    onEvent(m, { type: 'run_state', threadId: MAIN_TH, agentId: A.id, running: true }, ctx);
    onEvent(m, makeProgress({ threadId: MAIN_TH, agentId: A.id, at: NOW + 5 }), ctx);
    update(m, { type: 'key', key: mkKey('ctrl+c') }, ctx);
    await settle(ctx);
    expect(ctx.calls.some((c) => c.name === 'stop')).toBe(true);
    expect(activeRunProgress(m, MAIN_TH)).toBeNull();
  });

  it('clears on onReset, SSE disconnect (retrying), onHello when not running, and forgetThread', () => {
    let m = onlineModel([A], { open: A.id });
    const ctx = fakeCtx(() => m);

    onEvent(m, makeProgress({ at: NOW + 1 }), ctx);
    onReset(m, ctx);
    expect(m.runProgress).toEqual({});
    expect(m.runProgressAt).toEqual({});

    onEvent(m, makeProgress({ at: NOW + 2 }), ctx);
    onStreamStatus(m, { state: 'retrying', attempt: 1, error: 'stream ended', nextRetryMs: 500 });
    expect(m.runProgress).toEqual({});
    expect(m.runProgressAt).toEqual({});

    onEvent(m, makeProgress({ threadId: MAIN_TH, at: NOW + 3 }), ctx);
    onEvent(m, makeProgress({ threadId: SIDE_TH, at: NOW + 4 }), ctx);
    onHello(m, { replay: 'exact', running: [SIDE_TH] }, true, ctx);
    expect(activeRunProgress(m, MAIN_TH)).toBeNull();
    expect(activeRunProgress(m, SIDE_TH)).not.toBeNull();

    forgetThread(m, SIDE_TH);
    expect(m.runProgress[SIDE_TH]).toBeUndefined();
    expect(m.runProgressAt[SIDE_TH]).toBeUndefined();
  });
});

describe('run.progress stale/out-of-order safety and missing finish', () => {
  it('ignores older at while active, prevents resurrection after clear, and allows newer at', () => {
    let m = onlineModel([A], { open: A.id });
    const ctx = fakeCtx(() => m);

    expect(ingestRunProgress(m, makeProgress({ label: 'Step 2', at: 200 }))).toBe(true);
    expect(ingestRunProgress(m, makeProgress({ label: 'Step 1', at: 150 }))).toBe(false);
    expect(m.runProgress[MAIN_TH]?.label).toBe('Step 2');

    // Clear via finished phase
    expect(ingestRunProgress(m, makeProgress({ phase: 'finished', at: 250 }))).toBe(true);
    expect(m.runProgress[MAIN_TH]).toBeUndefined();
    // Stale and same-timestamp non-terminal cannot resurrect
    expect(ingestRunProgress(m, makeProgress({ label: 'Ghost old', at: 249 }))).toBe(false);
    expect(ingestRunProgress(m, makeProgress({ label: 'Ghost eq', at: 250 }))).toBe(false);
    expect(m.runProgress[MAIN_TH]).toBeUndefined();

    // Clear via run_state false also blocks same-at resurrection
    expect(ingestRunProgress(m, makeProgress({ label: 'Run 2', at: 300 }))).toBe(true);
    onEvent(m, { type: 'run_state', threadId: MAIN_TH, agentId: A.id, running: false }, ctx);
    expect(ingestRunProgress(m, makeProgress({ label: 'Ghost after stop', at: 300 }))).toBe(false);
    expect(m.runProgress[MAIN_TH]).toBeUndefined();

    // Strictly newer at starts cleanly again
    expect(ingestRunProgress(m, makeProgress({ label: 'Run 3', at: 301 }))).toBe(true);
    expect(m.runProgress[MAIN_TH]?.label).toBe('Run 3');
  });

  it('expires missing finish for orphaned and stale running progress and falls back to working', () => {
    let m = onlineModel([A], { open: A.id, messages: { [A.id]: [msg(A, 'user', 'hi', { createdAt: NOW - 1000 })] } });
    const ctx = fakeCtx(() => m);

    // Orphaned (not in m.running)
    onEvent(m, makeProgress({ label: 'Orphaned', at: NOW + 1 }), ctx);
    tick(m, NOW + RUN_PROGRESS_ORPHAN_MS);
    expect(activeRunProgress(m, MAIN_TH)).not.toBeNull();
    tick(m, NOW + RUN_PROGRESS_ORPHAN_MS + 1);
    expect(activeRunProgress(m, MAIN_TH)).toBeNull();
    expect(m.runProgress[MAIN_TH]).toBeUndefined();

    // Active running thread silent too long -> falls back to legacy working indicator
    onEvent(m, { type: 'run_state', threadId: MAIN_TH, agentId: A.id, running: true }, ctx);
    onEvent(m, makeProgress({ label: 'Stuck step', at: NOW + RUN_PROGRESS_ORPHAN_MS + 2 }), ctx);
    tick(m, NOW + RUN_PROGRESS_ORPHAN_MS + RUN_PROGRESS_STALE_MS + 2);
    expect(activeRunProgress(m, MAIN_TH)).toBeNull();
    const txt = view(m).toText();
    expect(txt).not.toContain('Stuck step');
    expect(txt).toContain('working · ^c to stop');
    expect(txt).toContain('Alpha is thinking');
  });

  it('ignores malformed run.progress events without throwing', () => {
    const m = onlineModel([A], { open: A.id });
    expect(ingestRunProgress(m, makeProgress({ phase: 'bogus' as any }))).toBe(false);
    expect(ingestRunProgress(m, makeProgress({ at: Number.NaN }))).toBe(false);
    expect(ingestRunProgress(m, makeProgress({ threadId: '', agentId: '' }))).toBe(false);
    expect(m.runProgress).toEqual({});
  });
});

describe('old-server compatibility', () => {
  it('renders legacy working and thinking indicators unchanged when server never sends run.progress', () => {
    let m = onlineModel([A], {
      open: A.id,
      cols: 120,
      rows: 36,
      messages: { [A.id]: [msg(A, 'user', 'Hello old server', { createdAt: NOW - 2_000 })] },
    });
    const ctx = fakeCtx(() => m);

    onEvent(m, { type: 'run_state', threadId: MAIN_TH, agentId: A.id, running: true }, ctx);
    const workingScreen = view(m).toText();
    expect(workingScreen).toContain('working · ^c to stop');
    expect(workingScreen).toContain('Alpha is thinking');

    const reply = msg(A, 'assistant', '', { createdAt: NOW - 500, meta: { streaming: true } });
    onEvent(m, { type: 'message', message: reply }, ctx);
    onEvent(m, { type: 'delta', threadId: MAIN_TH, messageId: reply.id, text: 'Hi back!' }, ctx);
    expect(view(m).toText()).toContain('Hi back!');

    onEvent(m, { type: 'run_state', threadId: MAIN_TH, agentId: A.id, running: false }, ctx);
    const doneScreen = view(m).toText();
    expect(doneScreen).not.toContain('working · ^c to stop');
    expect(doneScreen).not.toContain('Alpha is thinking');
  });
});

describe('progressSummaryText deduplication and parity', () => {
  function state(over: Partial<{
    phase: 'started' | 'tool' | 'tool_done';
    tool: string;
    label: string;
    elapsedMs: number;
    at: number;
    receivedAt: number;
  }> = {}) {
    return {
      agentId: A.id,
      threadId: MAIN_TH,
      phase: 'tool' as const,
      elapsedMs: 0,
      at: NOW,
      receivedAt: NOW,
      ...over,
    };
  }

  it('dedups case and separator variants (_, -, ., space, camelCase, joined)', () => {
    for (const label of [
      'Running READ_FILE',
      'Running read-file',
      'Running read.file',
      'Running read file',
      'Running readFile',
      'Running readfile',
    ]) {
      expect(progressSummaryText(state({ tool: 'read_file', label }))).toBe(label);
    }
  });

  it('handles namespaced and partial leaf tool names without short-leaf false positives', () => {
    expect(progressSummaryText(state({ tool: 'mcp/github/search_code', label: 'Running search_code' }))).toBe('Running search_code');
    expect(progressSummaryText(state({ tool: 'mcp/github/search_code', label: 'Running search code' }))).toBe('Running search code');
    expect(progressSummaryText(state({ tool: 'mcp/github/search_code', label: 'Running search_co…' }))).toBe('Running search_co…');
    expect(progressSummaryText(state({ tool: 'mcp:read_file', label: 'Running read_file' }))).toBe('Running read_file');
    expect(progressSummaryText(state({ tool: 'mcp/github/ab', label: 'Running ab' }))).toBe('mcp/github/ab: Running ab');
  });

  it('matches truncated forms (ellipsis on label, tool, both, and hard-truncated)', () => {
    expect(progressSummaryText(state({ tool: 'read_file', label: 'Running read_fi…' }))).toBe('Running read_fi…');
    expect(progressSummaryText(state({ tool: 'read_file', label: 'Running read_fi...' }))).toBe('Running read_fi...');
    expect(progressSummaryText(state({ tool: 'very_long_tool_na…', label: 'Running very_long_tool_name' }))).toBe('Running very_long_tool_name');
    expect(progressSummaryText(state({ tool: 'very_long_tool_na…', label: 'Running very_long_to…' }))).toBe('Running very_long_to…');
    expect(progressSummaryText(state({ tool: 'very_long_to…', label: 'Running very_long_tool_na…' }))).toBe('Running very_long_tool_na…');
    expect(progressSummaryText(state({ tool: 'very_long_tool_name', label: 'Running very_long_to' }))).toBe('Running very_long_to');
    expect(progressSummaryText(state({ tool: 'very_long_to', label: 'Running very_long_tool_name' }))).toBe('Running very_long_tool_name');
  });

  it('dedups self-duplicated labels (prefix, multi-colon, trailing, repeated halves, space-separated)', () => {
    expect(progressSummaryText(state({ tool: 'read_file', label: 'read_file: Running read_file' }))).toBe('Running read_file');
    expect(progressSummaryText(state({ tool: 'mcp:read_file', label: 'mcp:read_file: Running read_file' }))).toBe('Running read_file');
    expect(progressSummaryText(state({ tool: 'read_file', label: 'read_file · Running read_file' }))).toBe('Running read_file');
    expect(progressSummaryText(state({ tool: 'read_file', label: 'read_file - Running read_file' }))).toBe('Running read_file');
    expect(progressSummaryText(state({ tool: 'read_file', label: 'read_file:read_file' }))).toBe('read_file');
    expect(progressSummaryText(state({ tool: 'read_file', label: 'read_file: read_file: Reading config' }))).toBe('read_file: Reading config');
    expect(progressSummaryText(state({ label: 'read_file · read_file: Reading config' }))).toBe('read_file: Reading config');
    expect(progressSummaryText(state({ tool: 'read_file', label: 'read_file · read_file: Reading config' }))).toBe('read_file: Reading config');
    expect(progressSummaryText(state({ tool: 'read_file', label: 'Running read_file: read_file' }))).toBe('Running read_file');
    expect(progressSummaryText(state({ tool: 'read_file', label: 'read_file done: read_file' }))).toBe('read_file done');
    expect(progressSummaryText(state({ label: 'read_file read_file' }))).toBe('read_file');
    expect(progressSummaryText(state({ label: 'Running read_file Running read_file' }))).toBe('Running read_file');
    expect(progressSummaryText(state({ label: 'Running read_file Running read_fi…' }))).toBe('Running read_file');
    expect(progressSummaryText(state({ tool: 'read_file', label: 'read_file Running read_file' }))).toBe('Running read_file');
    expect(progressSummaryText(state({ tool: 'read_file', label: 'Running read_file read_file' }))).toBe('Running read_file');
    expect(progressSummaryText(state({ tool: 'web_search', label: 'Running web_search web search' }))).toBe('Running web_search');
  });

  it('preserves non-duplicate labels and avoids substring false positives', () => {
    expect(progressSummaryText(state({ tool: 'web_search', label: 'Looking up API' }))).toBe('web_search: Looking up API');
    expect(progressSummaryText(state({ tool: 'read_file', label: 'Running read_file: file' }))).toBe('Running read_file: file');
    expect(progressSummaryText(state({ tool: 'read_file', label: 'Running read_file: package.json' }))).toBe('Running read_file: package.json');
    expect(progressSummaryText(state({ tool: 'ls', label: 'Calls API' }))).toBe('ls: Calls API');
    expect(progressSummaryText(state({ tool: 'run', label: 'Running build' }))).toBe('run: Running build');
    expect(progressSummaryText(state({ label: 'Check src/config: config' }))).toBe('Check src/config: config');
  });

  it('preserves phase fallback text and elapsed formatting via formatRunProgress', () => {
    expect(formatRunProgress(state({ phase: 'started', elapsedMs: 2_000 }), NOW, 40)).toBe('starting · 2s');
    expect(formatRunProgress(state({ phase: 'tool_done', tool: 'read_file', elapsedMs: 5_000 }), NOW, 40)).toBe('read_file done · 5s');
    expect(formatRunProgress(state({ phase: 'tool_done', elapsedMs: 5_000 }), NOW, 40)).toBe('step done · 5s');
    expect(formatRunProgress(state({ phase: 'tool', elapsedMs: 65_000 }), NOW, 40)).toBe('working · 1m05s');
    expect(formatRunProgress(state({ phase: 'tool', tool: 'read_file', label: 'read_file: Running read_file', elapsedMs: 3_000 }), NOW, 40, true)).toBe('Running read_file - 3s');
  });

  it('does not leak extra reasoning, prompt, or tool IO fields', () => {
    const dirty = {
      ...state({ tool: 'read_file', label: 'read_file: Running read_file', elapsedMs: 4_000 }),
      reasoning: 'PRIVATE_REASONING',
      prompt: 'PRIVATE_PROMPT',
      toolInput: 'PRIVATE_INPUT',
      toolOutput: 'PRIVATE_OUTPUT',
    } as Parameters<typeof progressSummaryText>[0];
    const summary = progressSummaryText(dirty);
    const formatted = formatRunProgress(dirty, NOW, 80);
    for (const text of [summary, formatted]) {
      expect(text).toContain('Running read_file');
      expect(text).not.toContain('PRIVATE_REASONING');
      expect(text).not.toContain('PRIVATE_PROMPT');
      expect(text).not.toContain('PRIVATE_INPUT');
      expect(text).not.toContain('PRIVATE_OUTPUT');
    }
  });
});
