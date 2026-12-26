/**
 * Real PTY E2E: MT-69 usage honesty parity.
 * Verifies:
 * 1) Chat header displays resolved model name when known (instead of CLI default)
 *    and `ctx unknown` (instead of invented 32k / 0%) when unreported.
 * 2) Usage overlay explains CLI token overhead and renders single-day zero-cost
 *    chart without duplicate date or zero-axis labels.
 */
import http from 'node:http';
import type net from 'node:net';
import { describe, expect, it } from 'vitest';
import { KEYS, Pty } from '../harness/pty.js';
import { freePort } from '../harness/server.js';
import { home } from './env.js';

async function startMockMaestro() {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const sockets = new Set<net.Socket>();
  const sse = new Set<http.ServerResponse>();
  const agent = {
    id: 'agent-mt69-1',
    name: 'Claudebot',
    title: 'CLI assistant',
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
        provider: 'claude-code',
        model: 'CLI default',
        checks: {},
        features: [],
      });
    }
    if (p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write('event: hello\ndata: {"bootId":"mock-boot-mt69","replay":"none"}\n\n');
      sse.add(res);
      req.on('close', () => sse.delete(res));
      return;
    }
    if (p === '/api/agents') return json(res, 200, [agent]);
    if (p === '/api/approvals') return json(res, 200, []);
    if (p === '/api/pause') return json(res, 200, { all: false, bots: [] });
    if (p === `/api/agents/${agent.id}/messages/page`) return json(res, 200, { messages: [], hasMore: false, oldestId: null });
    if (p === '/api/llm/capabilities') return json(res, 200, { provider: 'claude-code', effortLevels: ['low', 'high'] });
    if (p === `/api/threads/${encodeURIComponent(`agent:${agent.id}`)}/llm`) {
      return json(res, 200, {
        override: {},
        agentOverride: { provider: 'claude-code' },
        effective: {
          providerId: 'claude-code',
          model: 'CLI default',
          resolvedModel: 'claude-sonnet-4-5',
          effortLevels: ['low', 'high'],
          effort: null,
          sources: { provider: 'agent', model: 'cli-default', effort: 'default', contextWindow: 'fallback' },
          window: { tokens: 32000, source: 'fallback' },
          agentic: true,
        },
      });
    }
    if (p === '/api/context') {
      return json(res, 200, {
        provider: 'claude-code',
        model: 'CLI default',
        resolvedModel: 'claude-sonnet-4-5',
        window: 32000,
        source: 'fallback',
        usage: {
          threadId: `agent:${agent.id}`,
          agentId: agent.id,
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
          reported: false,
          resolvedModel: 'claude-sonnet-4-5',
          updatedAt: Date.now(),
        },
      });
    }
    if (p === '/api/usage') {
      return json(res, 200, {
        today: { tokens: 48_200, usd: 0, calls: 1 },
        month: { tokens: 48_200, usd: 0, calls: 1 },
        byBot: [{ agentId: agent.id, name: agent.name, tokens: 48_200, usd: 0, calls: 1 }],
        byDay: [{ date: '2026-12-26', tokens: 48_200, usd: 0, calls: 1 }],
        caps: { global: null, bots: {} },
        prices: {},
        pause: { all: false, bots: [] },
      });
    }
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

const run = process.platform !== 'win32' ? describe : describe.skip;

run('e2e: MT-69 usage honesty parity', () => {
  it('shows resolved model + ctx unknown in header, and CLI overhead note + deduped single-day zero-cost chart in Usage', async () => {
    const srv = await startMockMaestro();
    const p = new Pty({
      cols: 110,
      rows: 30,
      env: { TERMBOT_HOME: home(srv.url), NO_COLOR: '1' },
    });
    try {
      await p.waitFor('Claudebot', 15_000);
      await p.keys(KEYS.enter);
      await p.waitFor('claude-sonnet-4-5', 10_000);
      await p.waitFor('ctx unknown', 10_000);

      const headerScreen = p.screen();
      expect(headerScreen).toContain('claude-sonnet-4-5');
      expect(headerScreen).toContain('ctx unknown');
      expect(headerScreen).not.toContain('32k ctx');
      expect(headerScreen).not.toContain('ctx 0%');
      expect(headerScreen).not.toContain('CLI default');

      // Open Usage overlay via U (from bots/chat nav)
      await p.keys(KEYS.esc, 'U');
      await p.waitFor('CLI totals include CLI system prompts, tools, and cached context.', 10_000);
      await p.waitFor('Last 30 days by cost', 10_000);

      const usageScreen = p.screen();
      expect(usageScreen).toContain('CLI totals include CLI system prompts, tools, and cached context.');
      expect(usageScreen).toContain('12-26');
      expect(usageScreen).not.toContain('12-26 12-26');

      const lines = usageScreen.split('\n');
      const titleIdx = lines.findIndex((l) => l.includes('Last 30 days by cost'));
      const dateIdx = lines.findIndex((l, i) => i > titleIdx && l.includes('12-26'));
      expect(titleIdx).toBeGreaterThan(-1);
      expect(dateIdx).toBe(titleIdx + 6);
      expect(lines[dateIdx].match(/12-26/g)).toHaveLength(1);
      const barRows = lines.slice(titleIdx + 1, dateIdx);
      const zeroAxisRows = barRows.filter((l) => /(?:\$0\.00|\b0\b)/.test(l));
      expect(zeroAxisRows).toHaveLength(1);
      expect(zeroAxisRows[0]).toContain('$0.00');
    } finally {
      await p.kill();
      await srv.stop();
    }
  }, 40_000);
});
