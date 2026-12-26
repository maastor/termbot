/**
 * Real PTY E2E: MT-73 Slice 1 per-run trace view.
 * Verifies both endpoint-present (GET /api/runs) and endpoint-absent (404 graceful degradation)
 * against a lightweight local mock Maestro HTTP server.
 */
import http from 'node:http';
import type net from 'node:net';
import { describe, expect, it } from 'vitest';
import { KEYS, Pty } from '../harness/pty.js';
import { freePort } from '../harness/server.js';
import { home } from './env.js';

interface MockServerOpts {
  runs?: unknown[] | null;
}

async function startMockMaestro(opts: MockServerOpts) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const sockets = new Set<net.Socket>();
  const sse = new Set<http.ServerResponse>();
  const agent = {
    id: 'agent-trace-1',
    name: 'Tracebot',
    title: 'Observability bot',
    description: '',
    systemPrompt: '',
    avatar: '🤖',
    color: '#6366f1',
    createdAt: Date.now() - 86_400_000,
  };

  const json = (res: http.ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', url);
    const p = u.pathname;
    if (p === '/api/health') {
      return json(res, 200, {
        ok: true,
        version: '0.6.1',
        apiVersion: 1,
        uptimeSec: 10,
        schemaVersion: 1,
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        checks: {},
        features: [],
      });
    }
    if (p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write('event: hello\ndata: {"bootId":"mock-boot-1","replay":"none"}\n\n');
      sse.add(res);
      req.on('close', () => sse.delete(res));
      return;
    }
    if (p === '/api/agents') return json(res, 200, [agent]);
    if (p === '/api/approvals') return json(res, 200, []);
    if (p === `/api/agents/${agent.id}/messages/page`) return json(res, 200, { messages: [], hasMore: false, oldestId: null });
    if (p === '/api/runs') {
      if (opts.runs === null) return json(res, 404, { error: 'Not found' });
      return json(res, 200, { runs: opts.runs ?? [] });
    }
    if (p === '/api/traces') return json(res, 404, { error: 'Not found' });
    return json(res, 404, { error: 'Not found' });
  });

  server.on('connection', (s) => {
    s.on('error', () => {});
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));

  return {
    url,
    async stop() {
      for (const r of sse) r.end();
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    },
  };
}

describe('e2e: MT-73 per-run trace view', () => {
  it('opens /traces, lists runs, and inspects full trace detail with token explanation', async () => {
    const now = Date.now();
    const srv = await startMockMaestro({
      runs: [
        {
          id: 'run-e2e-1',
          agentId: 'agent-trace-1',
          provider: 'anthropic',
          model: 'claude-sonnet-4-5',
          tokens: { system: 420, history: 900, tools: 180, output: 300, total: 1800, source: 'reported' },
          latencyMs: 1240,
          toolCalls: [{ name: 'read_file', latencyMs: 40, status: 'ok' }],
          failureClass: 'none',
          startedAt: now - 60_000,
        },
        {
          id: 'run-e2e-2',
          agentId: 'agent-trace-1',
          provider: 'openai',
          model: 'gpt-4o',
          tokens: { system: 200, history: 400, tools: 0, output: 0, total: 600, source: 'estimated' },
          latencyMs: 320,
          toolCalls: 0,
          failureClass: 'rate_limit',
          startedAt: now - 120_000,
        },
      ],
    });
    const p = new Pty({
      cols: 110,
      rows: 30,
      args: ['--ascii'],
      env: { TERMBOT_HOME: home(srv.url), NO_COLOR: '1' },
    });
    try {
      await p.waitFor('Tracebot', 12_000);
      await p.keys(KEYS.enter);
      await p.waitFor('Message Tracebot', 12_000);

      await p.type('/traces');
      await p.keys(KEYS.enter);
      await p.waitFor('anthropic/claude-sonnet-4-5', 10_000);

      const listScreen = p.screen();
      expect(listScreen).toContain('Run traces');
      expect(listScreen).toContain('anthropic/claude-sonnet-4-5');
      expect(listScreen).toContain('openai/gpt-4o');
      expect(listScreen).toContain('fail:rate_limit');

      // Inspect first run detail
      await p.keys(KEYS.enter);
      await p.waitFor('Resolved model: claude-sonnet-4-5', 8_000);
      const detailScreen = p.screen();
      expect(detailScreen).toContain('Provider:       anthropic');
      expect(detailScreen).toContain('Latency:        1.24s (1240 ms)');
      expect(detailScreen).toContain('Failure class:  none');
      expect(detailScreen).toContain('System:       420');
      expect(detailScreen).toContain('History:      900');
      expect(detailScreen).toContain('Tools:        180');
      expect(detailScreen).toContain('Output:       300');
      expect(detailScreen).toContain('Total:        1,800');
      expect(detailScreen).toContain('Explanation:  reported: exact counts reported by the model provider.');
      expect(detailScreen).toContain('read_file');

      // Escape back to list, then back to chat
      await p.keys(KEYS.esc);
      await p.waitFor('Showing 2 runs', 5_000);
      await p.keys(KEYS.esc);
      await p.waitFor('Message Tracebot', 5_000);
    } finally {
      await p.kill();
      await srv.stop();
    }
  });

  it('degrades gracefully when /api/runs and /api/traces return 404', async () => {
    const srv = await startMockMaestro({ runs: null });
    const p = new Pty({
      cols: 100,
      rows: 26,
      args: ['--ascii'],
      env: { TERMBOT_HOME: home(srv.url), NO_COLOR: '1' },
    });
    try {
      await p.waitFor('Tracebot', 12_000);
      await p.keys(KEYS.enter);
      await p.waitFor('Message Tracebot', 12_000);

      await p.keys(KEYS.ctrl('k'));
      await p.type('Run traces');
      await p.keys(KEYS.enter);
      await p.waitFor('Endpoint unavailable', 10_000);

      const screen = p.screen();
      expect(screen).toContain('Run traces are not available on this Maestro server yet');
      await p.keys(KEYS.esc);
      await p.waitFor('Message Tracebot', 5_000);
    } finally {
      await p.kill();
      await srv.stop();
    }
  });
});
