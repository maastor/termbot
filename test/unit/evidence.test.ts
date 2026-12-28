import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import { redactEvidence, redactEvidenceText } from '../../src/api/evidence.js';
import type { Evidence } from '../../src/api/types.js';
import { commands } from '../../src/state/commands.js';
import { termbotSlashCommands } from '../../src/state/composer.js';
import {
  EVIDENCE_BODY_TRUNCATE_CHARS,
  formatEvidenceDetail,
  formatEvidenceRow,
  openEvidence,
  parseEvidenceArgs,
  sortEvidenceNewestFirst,
} from '../../src/state/evidence.js';
import { act, onEvent, update } from '../../src/state/update.js';
import { key } from '../../src/term/input.js';
import { helpLines } from '../../src/ui/overlays.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const grok = agent('Grok');

const sampleEvidence: Evidence[] = [
  {
    id: 'ev-old',
    kind: 'log',
    title: 'Older build log',
    body: 'Compiled ok',
    ticket: 'MT-204',
    createdAt: NOW - 600_000,
  },
  {
    id: 'ev-new',
    kind: 'verdict',
    title: 'MT-205 gate passed',
    body: 'All targeted tests green.',
    url: 'https://example.com/pr/52',
    ticket: 'MT-205',
    agentId: grok.id,
    threadId: `agent:${grok.id}`,
    createdAt: NOW - 60_000,
  },
  {
    id: 'ev-mid',
    kind: 'diff',
    title: 'Slice 1 diff',
    body: '+export interface Evidence {}',
    ticket: 'MT-205',
    createdAt: NOW - 300_000,
  },
];

function mockFetch(routes: Record<string, { status: number; body: unknown }>) {
  const seen: { method: string; path: string; header: string | null; body: unknown }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const u = new URL(url);
    const headers = new Headers(init?.headers);
    const rawBody = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    seen.push({
      method: init?.method ?? 'GET',
      path: u.pathname + u.search,
      header: headers.get('x-maestro'),
      body: rawBody,
    });
    const hit = routes[u.pathname] ?? { status: 404, body: { error: 'Not found', code: 'http_404' } };
    return new Response(JSON.stringify(hit.body), {
      status: hit.status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { fetchImpl, seen };
}

describe('Evidence redaction', () => {
  it('redacts bearer, assignments, JSON keys, URL creds/params, and ghp_/gho_/sk- tokens idempotently', () => {
    const raw = [
      'Authorization: Bearer abcDEF123456.jwt.sig',
      'token=my_secret_token_99',
      'api-key: key_val_123',
      'api_key=another_key_456',
      'password=hunter2password',
      'client_secret=supersecretval',
      '{"api_key": "json_secret_value"}',
      'https://alice:s3cr3tpass@example.com/hook?token=urltok123&ok=1',
      'ghp_0123456789abcdef',
      'gho_abcdef0123456789',
      'sk-proj-1234567890abcdef',
    ].join('\n');

    const once = redactEvidenceText(raw);
    expect(once).not.toContain('abcDEF123456.jwt.sig');
    expect(once).not.toContain('my_secret_token_99');
    expect(once).not.toContain('key_val_123');
    expect(once).not.toContain('another_key_456');
    expect(once).not.toContain('hunter2password');
    expect(once).not.toContain('supersecretval');
    expect(once).not.toContain('json_secret_value');
    expect(once).not.toContain('s3cr3tpass');
    expect(once).not.toContain('urltok123');
    expect(once).not.toContain('ghp_0123456789abcdef');
    expect(once).not.toContain('gho_abcdef0123456789');
    expect(once).not.toContain('sk-proj-1234567890abcdef');

    expect(once).toContain('Bearer [redacted]');
    expect(once).toContain('token=[redacted]&ok=1');
    expect(once).toContain('https://alice:[redacted]@example.com/hook');
    expect(once).toContain('"api_key": "[redacted]"');

    // Idempotent
    expect(redactEvidenceText(once)).toBe(once);
  });

  it('redactEvidence redacts title, body, and url without mutating input', () => {
    const input = {
      id: 'ev-sec',
      kind: 'log',
      title: 'Token ghp_secret123456 leaked',
      body: 'password=topsecret',
      url: 'https://example.com/?api_key=abc123&view=full',
      ticket: 'MT-205',
      createdAt: NOW,
    };
    const out = redactEvidence(input);
    expect(out.title).toBe('Token [redacted] leaked');
    expect(out.body).toBe('password=[redacted]');
    expect(out.url).toBe('https://example.com/?api_key=[redacted]&view=full');
    expect(input.title).toContain('ghp_secret123456');
  });
});

describe('Api evidence methods & absent-endpoint handling', () => {
  it('createEvidence allowlists and redacts before POST /api/evidence and unwraps {evidence}', async () => {
    const { fetchImpl, seen } = mockFetch({
      '/api/evidence': {
        status: 201,
        body: {
          evidence: {
            id: 'ev-1',
            kind: 'log',
            title: 'Build log sk-abcdef123456',
            body: 'Bearer xyz987654321',
            url: 'https://example.com?token=tok123&a=1',
            ticket: 'MT-205',
            agentId: grok.id,
            threadId: `agent:${grok.id}`,
            createdAt: NOW,
          },
        },
      },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });
    const created = await api.createEvidence({
      kind: 'log',
      title: 'Build log sk-abcdef123456',
      body: 'Bearer xyz987654321',
      url: 'https://example.com?token=tok123&a=1',
      ticket: 'MT-205',
      agentId: grok.id,
      threadId: `agent:${grok.id}`,
      ...({ extraField: 'drop-me' } as Record<string, unknown>),
    });

    expect(seen).toEqual([
      {
        method: 'POST',
        path: '/api/evidence',
        header: '1',
        body: {
          kind: 'log',
          title: 'Build log [redacted]',
          body: 'Bearer [redacted]',
          url: 'https://example.com?token=[redacted]&a=1',
          ticket: 'MT-205',
          agentId: grok.id,
          threadId: `agent:${grok.id}`,
        },
      },
    ]);
    expect(created.id).toBe('ev-1');
    expect(created.title).toBe('Build log [redacted]');
    expect(created.body).toBe('Bearer [redacted]');
    expect(created.url).toBe('https://example.com?token=[redacted]&a=1');
  });

  it('listEvidence sends query params, unwraps {evidence} or array, and redacts items', async () => {
    const { fetchImpl, seen } = mockFetch({
      '/api/evidence': { status: 200, body: { evidence: sampleEvidence } },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });

    expect(await api.listEvidence()).toHaveLength(3);
    expect(
      await api.listEvidence({ kind: 'diff', ticket: 'MT-205', agentId: grok.id, limit: 10 }),
    ).toHaveLength(3);
    expect(seen.map((s) => s.path)).toEqual([
      '/api/evidence',
      `/api/evidence?kind=diff&ticket=MT-205&agentId=${encodeURIComponent(grok.id)}&limit=10`,
    ]);

    const rawArray = mockFetch({
      '/api/evidence': { status: 200, body: [sampleEvidence[0]] },
    });
    const apiArr = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: rawArray.fetchImpl });
    expect(await apiArr.listEvidence()).toEqual([sampleEvidence[0]]);
  });

  it('getEvidence fetches GET /api/evidence/:id, unwraps {evidence}, and redacts', async () => {
    const { fetchImpl, seen } = mockFetch({
      '/api/evidence/ev-new': {
        status: 200,
        body: { evidence: { ...sampleEvidence[1], body: 'secret=my_real_secret' } },
      },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });
    const ev = await api.getEvidence('ev-new');
    expect(seen[0].path).toBe('/api/evidence/ev-new');
    expect(ev?.body).toBe('secret=[redacted]');
  });

  it('handles 404/405/503 absent endpoints gracefully, preserves 404 not_found on getEvidence, and propagates 500', async () => {
    const old404 = mockFetch({});
    const api404 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: old404.fetchImpl });
    expect(await api404.listEvidence()).toBeNull();
    expect(await api404.getEvidence('ev-1')).toBeNull();

    const m405 = mockFetch({
      '/api/evidence': { status: 405, body: { error: 'Method not allowed' } },
      '/api/evidence/ev-1': { status: 405, body: { error: 'Method not allowed' } },
    });
    const api405 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: m405.fetchImpl });
    expect(await api405.listEvidence()).toBeNull();
    expect(await api405.getEvidence('ev-1')).toBeNull();

    const s503 = mockFetch({
      '/api/evidence': { status: 503, body: { error: 'Unavailable', code: 'unavailable' } },
      '/api/evidence/ev-1': { status: 503, body: { error: 'Unavailable', code: 'unavailable' } },
    });
    const api503 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: s503.fetchImpl });
    expect(await api503.listEvidence()).toBeNull();
    expect(await api503.getEvidence('ev-1')).toBeNull();

    const notFound = mockFetch({
      '/api/evidence/missing': { status: 404, body: { error: 'Evidence not found', code: 'not_found' } },
    });
    const apiNotFound = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: notFound.fetchImpl });
    await expect(apiNotFound.getEvidence('missing')).rejects.toThrow('Evidence not found');

    const fail = mockFetch({
      '/api/evidence': { status: 500, body: { error: 'Server boom' } },
      '/api/evidence/ev-1': { status: 500, body: { error: 'Get boom' } },
    });
    const apiFail = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: fail.fetchImpl });
    await expect(apiFail.listEvidence()).rejects.toThrow('Server boom');
    await expect(apiFail.getEvidence('ev-1')).rejects.toThrow('Get boom');
    await expect(apiFail.createEvidence({ kind: 'log', title: 'x' })).rejects.toThrow('Server boom');
  });
});

describe('Evidence arg parsing, sorting & formatting', () => {
  it('parses /evidence preset kinds, custom slugs, tickets, and show <id>', () => {
    expect(parseEvidenceArgs('')).toEqual({ mode: 'list' });
    expect(parseEvidenceArgs('diff')).toEqual({ mode: 'list', kind: 'diff' });
    expect(parseEvidenceArgs('TEST')).toEqual({ mode: 'list', kind: 'test' });
    expect(parseEvidenceArgs('benchmark')).toEqual({ mode: 'list', kind: 'benchmark' });
    expect(parseEvidenceArgs('MT-205')).toEqual({ mode: 'list', ticket: 'MT-205' });
    expect(parseEvidenceArgs('mt-205')).toEqual({ mode: 'list', ticket: 'MT-205' });
    expect(parseEvidenceArgs('verdict MT-205')).toEqual({ mode: 'list', kind: 'verdict', ticket: 'MT-205' });
    expect(parseEvidenceArgs('show ev-42')).toEqual({ mode: 'show', id: 'ev-42' });
    expect(parseEvidenceArgs('show').mode).toBe('invalid');
  });

  it('sorts newest-first without mutating and truncates body in detail view', () => {
    const sorted = sortEvidenceNewestFirst(sampleEvidence);
    expect(sorted.map((x) => x.id)).toEqual(['ev-new', 'ev-mid', 'ev-old']);
    expect(sampleEvidence[0].id).toBe('ev-old');

    const row = formatEvidenceRow({ ...sampleEvidence[1], title: 'gho_rawtoken12345' }, NOW);
    expect(row.label).toBe('[redacted]');
    expect(row.detail).toContain('verdict');
    expect(row.detail).toContain('MT-205');

    const longBody = 'x'.repeat(EVIDENCE_BODY_TRUNCATE_CHARS + 250);
    const detail = formatEvidenceDetail(
      {
        ...sampleEvidence[1],
        title: 'Check sk-secret123456789',
        url: 'https://example.com/?token=rawurltoken',
        body: longBody,
      },
      { now: NOW },
    );
    expect(detail).toContain('Kind:    verdict');
    expect(detail).toContain('Title:   Check [redacted]');
    expect(detail).toContain('Ticket:  MT-205');
    expect(detail).toContain('URL:     https://example.com/?token=[redacted]');
    expect(detail).toContain(`truncated, showing ${EVIDENCE_BODY_TRUNCATE_CHARS} of ${longBody.length} chars`);
    expect(detail).not.toContain('sk-secret123456789');
    expect(detail).not.toContain('rawurltoken');
  });
});

describe('/evidence slash command, overlay, SSE reload & 404 graceful handling', () => {
  it('registers /evidence in palette, slash commands, and help', () => {
    const m = onlineModel([grok], { open: grok.id });
    expect(commands(m).some((c) => c.id === 'evidence' && c.key === '/evidence')).toBe(true);
    expect(termbotSlashCommands().some((c) => c.name === 'evidence')).toBe(true);
    const helpTxt = helpLines(m, 80).map((l) => l.map((s) => s.text).join('')).join('\n');
    expect(helpTxt).toContain('/evidence');
  });

  it('lists newest-first, filters by kind/ticket, shows redacted truncated detail, and reloads on evidence_created', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 100, rows: 30 });
    const leakyBody = `secret=superleakyvalue\n${'a'.repeat(EVIDENCE_BODY_TRUNCATE_CHARS + 50)}`;
    const ctx = fakeCtx(() => m, {
      listEvidence: [
        sampleEvidence[0],
        { ...sampleEvidence[1], title: 'Gate ghp_leak123456 ok' },
        sampleEvidence[2],
      ],
      getEvidence: {
        ...sampleEvidence[1],
        title: 'Gate ghp_leak123456 ok',
        url: 'https://example.com/pr/52?token=urlleak',
        body: leakyBody,
      },
    });

    // /evidence lists newest-first and redacts
    m.input = { text: '/evidence', cursor: 9 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const overlay = m.overlays.at(-1);
    expect(overlay?.kind).toBe('admin');
    if (overlay?.kind === 'admin') {
      expect(overlay.a.rows.map((r) => r.id)).toEqual(['ev-new', 'ev-mid', 'ev-old']);
    }
    const listText = view(m).toText();
    expect(listText).toContain('Evidence');
    expect(listText).toContain('[redacted]');
    expect(listText).not.toContain('ghp_leak123456');

    // SSE evidence_created reloads open Evidence overlay
    const beforeCalls = ctx.calls.filter((c) => c.name === 'listEvidence').length;
    onEvent(m, { type: 'evidence_created', evidenceId: 'ev-99', kind: 'test', ticket: 'MT-205' }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'listEvidence').length).toBe(beforeCalls + 1);

    // Enter opens show detail overlay
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const detail = m.overlays.at(-1);
    expect(detail?.kind).toBe('detail');
    if (detail?.kind === 'detail') {
      expect(detail.text).toContain('Kind:    verdict');
      expect(detail.text).toContain('Ticket:  MT-205');
      expect(detail.text).toContain('URL:     https://example.com/pr/52?token=[redacted]');
      expect(detail.text).toContain('truncated, showing');
      expect(detail.text).not.toContain('ghp_leak123456');
      expect(detail.text).not.toContain('urlleak');
      expect(detail.text).not.toContain('superleakyvalue');
    }

    // Close both overlays and verify /evidence <kind>, /evidence <ticket>, /evidence show <id>
    update(m, { type: 'key', key: key('escape') }, ctx);
    update(m, { type: 'key', key: key('escape') }, ctx);

    for (const [cmd, expected] of [
      ['/evidence diff', { kind: 'diff', limit: 50 }],
      ['/evidence benchmark', { kind: 'benchmark', limit: 50 }],
      ['/evidence MT-205', { ticket: 'MT-205', limit: 50 }],
      ['/evidence mt-205', { ticket: 'MT-205', limit: 50 }],
    ] as const) {
      m.input = { text: cmd, cursor: cmd.length };
      update(m, { type: 'key', key: key('enter') }, ctx);
      await settle(ctx);
      expect(ctx.calls.filter((c) => c.name === 'listEvidence').at(-1)?.args[0]).toEqual(expected);
      update(m, { type: 'key', key: key('escape') }, ctx);
    }

    m.input = { text: '/evidence show ev-new', cursor: 21 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'getEvidence').at(-1)?.args[0]).toBe('ev-new');
    expect(m.overlays.at(-1)?.kind).toBe('detail');
    update(m, { type: 'key', key: key('escape') }, ctx);

    // Palette action opens evidence list
    act(m, 'evidence', ctx);
    await settle(ctx);
    expect(m.overlays.at(-1)?.kind).toBe('admin');
  });

  it('handles old-server 404 / null gracefully without crashing for list and show', async () => {
    // listEvidence & getEvidence return null (absent endpoint; fakeCtx uses `??` so stub methods directly)
    const m1 = onlineModel([grok], { open: grok.id, cols: 100, rows: 30 });
    const ctx1 = fakeCtx(() => m1);
    ctx1.api = new Proxy(ctx1.api, {
      get(target, prop, receiver) {
        if (prop === 'listEvidence' || prop === 'getEvidence') {
          return () => {
            const p = Promise.resolve(null);
            ctx1.pending.push(p);
            return p;
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    openEvidence(m1, ctx1);
    await settle(ctx1);
    expect(view(m1).toText()).toMatch(/evidence unavailable/i);
    update(m1, { type: 'key', key: key('escape') }, ctx1);

    m1.input = { text: '/evidence show ev-1', cursor: 19 };
    update(m1, { type: 'key', key: key('enter') }, ctx1);
    await settle(ctx1);
    expect(view(m1).toText()).toMatch(/evidence unavailable/i);

    // listEvidence & getEvidence reject with ApiError(404, 'http_404')
    const m2 = onlineModel([grok], { open: grok.id, cols: 100, rows: 30 });
    const ctx2 = fakeCtx(() => m2, {
      listEvidence: () => new ApiError(404, 'http_404', 'Not found'),
      getEvidence: () => new ApiError(404, 'http_404', 'Not found'),
    });
    openEvidence(m2, ctx2);
    await settle(ctx2);
    expect(view(m2).toText()).toMatch(/evidence unavailable/i);
    update(m2, { type: 'key', key: key('escape') }, ctx2);

    m2.input = { text: '/evidence show ev-2', cursor: 19 };
    update(m2, { type: 'key', key: key('enter') }, ctx2);
    await settle(ctx2);
    expect(view(m2).toText()).toMatch(/evidence unavailable/i);

    // New server 404 not_found for missing item
    const m3 = onlineModel([grok], { open: grok.id, cols: 100, rows: 30 });
    const ctx3 = fakeCtx(() => m3, {
      getEvidence: () => new ApiError(404, 'not_found', 'Evidence not found'),
    });
    m3.input = { text: '/evidence show missing-id', cursor: 25 };
    update(m3, { type: 'key', key: key('enter') }, ctx3);
    await settle(ctx3);
    expect(view(m3).toText()).toContain('Evidence not found: missing-id.');
  });
});
