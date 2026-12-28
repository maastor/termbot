import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import {
  normalizeStateSummary,
  redactStateSummary,
  redactStateSummaryText,
} from '../../src/api/state-summaries.js';
import type { StateSummary } from '../../src/api/types.js';
import { commands } from '../../src/state/commands.js';
import { termbotSlashCommands } from '../../src/state/composer.js';
import {
  STATE_BLOCKER_TRUNCATE_CHARS,
  STATE_NEXT_TRUNCATE_CHARS,
  STATE_SUMMARY_STATUSES,
  STATE_SUMMARY_TRUNCATE_CHARS,
  formatCompactionLine,
  formatStateSummaryDetail,
  formatStateSummaryRow,
  openStateSummaries,
  parseStateSummaryArgs,
  sortStateSummariesNewestFirst,
} from '../../src/state/state-summaries.js';
import { act, onEvent, update } from '../../src/state/update.js';
import { key } from '../../src/term/input.js';
import { helpLines } from '../../src/ui/overlays.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const grok = agent('Grok');

const sampleStates: StateSummary[] = [
  {
    id: 'st-old',
    ticket: 'MT-204',
    agentId: grok.id,
    chatId: 'main',
    preset: 'handoff',
    status: 'done',
    summary: 'Older completed state',
    next: null,
    blockers: [],
    evidenceIds: ['ev-1'],
    compaction: { trigger: 'none' },
    createdAt: NOW - 900_000,
    updatedAt: NOW - 600_000,
  },
  {
    id: 'st-new',
    ticket: 'MT-206',
    agentId: grok.id,
    chatId: 'side-1',
    preset: 'checkpoint',
    status: 'blocked',
    summary: 'Slice 1 wired; waiting on compaction check',
    next: 'Run targeted unit tests and push PR',
    blockers: ['Waiting on server 409 busy test', 'Needs review'],
    evidenceIds: ['ev-new', 'ev-mid'],
    compaction: {
      trigger: 'manual',
      beforeTokens: 4200,
      afterTokens: 1100,
      compactedAt: NOW - 30_000,
    },
    createdAt: NOW - 300_000,
    updatedAt: NOW - 60_000,
  },
  {
    id: 'st-mid',
    ticket: 'MT-206',
    preset: 'checkpoint',
    status: 'working',
    summary: 'Drafting client and overlay',
    next: 'Add redaction helper',
    blockers: [],
    evidenceIds: [],
    compaction: { trigger: 'auto', beforeTokens: 3000, afterTokens: 900 },
    createdAt: NOW - 400_000,
    updatedAt: NOW - 200_000,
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

describe('State summary redaction & normalization', () => {
  it('redacts bearer, assignments, JSON keys, URL creds, and ghp_/gho_/sk- tokens idempotently', () => {
    const raw = [
      'Authorization: Bearer abcDEF123456.jwt.sig',
      'token=my_secret_token_99',
      'api-key: key_val_123',
      '{"api_key": "json_secret_value"}',
      'https://alice:s3cr3tpass@example.com/hook?token=urltok123&ok=1',
      'ghp_0123456789abcdef',
      'gho_abcdef0123456789',
      'sk-proj-1234567890abcdef',
    ].join('\n');

    const once = redactStateSummaryText(raw);
    expect(once).not.toContain('abcDEF123456.jwt.sig');
    expect(once).not.toContain('my_secret_token_99');
    expect(once).not.toContain('key_val_123');
    expect(once).not.toContain('json_secret_value');
    expect(once).not.toContain('s3cr3tpass');
    expect(once).not.toContain('urltok123');
    expect(once).not.toContain('ghp_0123456789abcdef');
    expect(once).not.toContain('gho_abcdef0123456789');
    expect(once).not.toContain('sk-proj-1234567890abcdef');
    expect(once).toContain('Bearer [redacted]');
    expect(once).toContain('token=[redacted]&ok=1');
    expect(once).toContain('https://alice:[redacted]@example.com/hook');
    expect(redactStateSummaryText(once)).toBe(once);
  });

  it('redactStateSummary redacts summary, next, and blockers[] without mutating input or blockers array', () => {
    const blockers = ['Blocked by ghp_secret123456', 'password=hunter2password'];
    const input = {
      ...sampleStates[1],
      summary: 'Using sk-proj-abcdef123456 for deploy',
      next: 'Rotate https://bob:pass123@example.com/api?api_key=rawkey',
      blockers,
    };
    const out = redactStateSummary(input);
    expect(out.summary).toBe('Using [redacted] for deploy');
    expect(out.next).toBe('Rotate https://bob:[redacted]@example.com/api?api_key=[redacted]');
    expect(out.blockers).toEqual(['Blocked by [redacted]', 'password=[redacted]']);
    expect(out.blockers).not.toBe(blockers);
    expect(input.summary).toContain('sk-proj-abcdef123456');
    expect(blockers[0]).toContain('ghp_secret123456');
  });

  it('normalizeStateSummary defaults missing arrays and compaction trigger', () => {
    const raw = {
      id: 'st-min',
      preset: 'checkpoint',
      status: 'working',
      summary: 'Bearer tok_abc123456',
      createdAt: NOW,
      updatedAt: NOW,
    } as unknown as StateSummary;
    const norm = normalizeStateSummary(raw);
    expect(norm.summary).toBe('Bearer [redacted]');
    expect(norm.blockers).toEqual([]);
    expect(norm.evidenceIds).toEqual([]);
    expect(norm.compaction).toEqual({ trigger: 'none' });
  });
});

describe('Api state summary methods & absent-endpoint handling', () => {
  it('createStateSummary allowlists, clones arrays, redacts before POST, and unwraps {state}', async () => {
    const blockers = ['token=blksecret'];
    const evidenceIds = ['ev-1'];
    const { fetchImpl, seen } = mockFetch({
      '/api/state-summaries': {
        status: 201,
        body: {
          state: {
            ...sampleStates[1],
            id: 'st-created',
            summary: 'Check gho_resp123456',
            next: 'Bearer respjwt123456',
            blockers: ['password=respsecret'],
          },
        },
      },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });
    const created = await api.createStateSummary({
      ticket: 'MT-206',
      agentId: grok.id,
      chatId: 'main',
      preset: 'checkpoint',
      status: 'working',
      summary: 'Key sk-send123456',
      next: 'Use https://u:pw@host/p',
      blockers,
      evidenceIds,
      ...({ extraField: 'drop-me' } as Record<string, unknown>),
    });

    expect(seen).toEqual([
      {
        method: 'POST',
        path: '/api/state-summaries',
        header: '1',
        body: {
          preset: 'checkpoint',
          status: 'working',
          summary: 'Key [redacted]',
          ticket: 'MT-206',
          agentId: grok.id,
          chatId: 'main',
          next: 'Use https://u:[redacted]@host/p',
          blockers: ['token=[redacted]'],
          evidenceIds: ['ev-1'],
        },
      },
    ]);
    expect(created.id).toBe('st-created');
    expect(created.summary).toBe('Check [redacted]');
    expect(created.next).toBe('Bearer [redacted]');
    expect(created.blockers).toEqual(['password=[redacted]']);
    expect(blockers[0]).toBe('token=blksecret');
  });

  it('listStateSummaries sends all query params and unwraps {states} or raw array', async () => {
    const { fetchImpl, seen } = mockFetch({
      '/api/state-summaries': { status: 200, body: { states: sampleStates } },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });

    expect(await api.listStateSummaries()).toHaveLength(3);
    expect(
      await api.listStateSummaries({
        ticket: 'MT-206',
        agentId: grok.id,
        chatId: 'side-1',
        status: 'blocked',
        preset: 'checkpoint',
        limit: 15,
      }),
    ).toHaveLength(3);
    expect(seen.map((s) => s.path)).toEqual([
      '/api/state-summaries',
      `/api/state-summaries?ticket=MT-206&agentId=${encodeURIComponent(grok.id)}&chatId=side-1&status=blocked&preset=checkpoint&limit=15`,
    ]);

    const rawArray = mockFetch({
      '/api/state-summaries': { status: 200, body: [sampleStates[0]] },
    });
    const apiArr = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: rawArray.fetchImpl });
    expect(await apiArr.listStateSummaries()).toEqual([sampleStates[0]]);
  });

  it('getStateSummary, patchStateSummary, and compactStateSummary call expected routes and redact', async () => {
    const { fetchImpl, seen } = mockFetch({
      '/api/state-summaries/st-new': {
        status: 200,
        body: { state: { ...sampleStates[1], summary: 'secret=my_real_secret' } },
      },
      '/api/state-summaries/st-new/compact': {
        status: 200,
        body: {
          state: {
            ...sampleStates[1],
            summary: 'Compacted Bearer xyz987654321',
            compaction: { trigger: 'manual', beforeTokens: 4200, afterTokens: 800, compactedAt: NOW },
          },
        },
      },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });

    const got = await api.getStateSummary('st-new');
    expect(got?.summary).toBe('secret=[redacted]');

    const patched = await api.patchStateSummary('st-new', {
      status: 'verifying',
      summary: 'Patched secret=s1',
      next: null,
      blockers: ['api_key=patchsecret'],
      evidenceIds: ['ev-2'],
      ...({ ticket: 'MT-999', agentId: 'a1', chatId: 'c1', preset: 'handoff', ignored: 'nope' } as Record<string, unknown>),
    });
    expect(patched.summary).toBe('secret=[redacted]');

    const compacted = await api.compactStateSummary('st-new');
    expect(compacted?.summary).toBe('Compacted Bearer [redacted]');
    expect(compacted?.compaction.afterTokens).toBe(800);

    expect(seen).toEqual([
      { method: 'GET', path: '/api/state-summaries/st-new', header: '1', body: undefined },
      {
        method: 'PATCH',
        path: '/api/state-summaries/st-new',
        header: '1',
        body: {
          status: 'verifying',
          summary: 'Patched secret=[redacted]',
          next: null,
          blockers: ['api_key=[redacted]'],
          evidenceIds: ['ev-2'],
        },
      },
      { method: 'POST', path: '/api/state-summaries/st-new/compact', header: '1', body: {} },
    ]);
  });

  it('handles 404/405/503 absent endpoints gracefully, preserves 409 busy and 404 not_found, and propagates 500', async () => {
    const old404 = mockFetch({});
    const api404 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: old404.fetchImpl });
    expect(await api404.listStateSummaries()).toBeNull();
    expect(await api404.getStateSummary('st-1')).toBeNull();
    expect(await api404.compactStateSummary('st-1')).toBeNull();

    const m405 = mockFetch({
      '/api/state-summaries': { status: 405, body: { error: 'Method not allowed' } },
      '/api/state-summaries/st-1': { status: 405, body: { error: 'Method not allowed' } },
      '/api/state-summaries/st-1/compact': { status: 405, body: { error: 'Method not allowed' } },
    });
    const api405 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: m405.fetchImpl });
    expect(await api405.listStateSummaries()).toBeNull();
    expect(await api405.getStateSummary('st-1')).toBeNull();
    expect(await api405.compactStateSummary('st-1')).toBeNull();

    const s503 = mockFetch({
      '/api/state-summaries': { status: 503, body: { error: 'Unavailable', code: 'unavailable' } },
      '/api/state-summaries/st-1': { status: 503, body: { error: 'Unavailable', code: 'unavailable' } },
      '/api/state-summaries/st-1/compact': { status: 503, body: { error: 'Unavailable', code: 'unavailable' } },
    });
    const api503 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: s503.fetchImpl });
    expect(await api503.listStateSummaries()).toBeNull();
    expect(await api503.getStateSummary('st-1')).toBeNull();
    expect(await api503.compactStateSummary('st-1')).toBeNull();

    const busy = mockFetch({
      '/api/state-summaries/st-1/compact': { status: 409, body: { error: 'State is busy', code: 'busy' } },
    });
    const apiBusy = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: busy.fetchImpl });
    await expect(apiBusy.compactStateSummary('st-1')).rejects.toMatchObject({ status: 409, code: 'busy' });

    const notFound = mockFetch({
      '/api/state-summaries/missing': { status: 404, body: { error: 'State not found', code: 'not_found' } },
      '/api/state-summaries/missing/compact': { status: 404, body: { error: 'State not found', code: 'not_found' } },
    });
    const apiNotFound = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: notFound.fetchImpl });
    await expect(apiNotFound.getStateSummary('missing')).rejects.toThrow('State not found');
    await expect(apiNotFound.compactStateSummary('missing')).rejects.toThrow('State not found');

    const fail = mockFetch({
      '/api/state-summaries': { status: 500, body: { error: 'Server boom' } },
      '/api/state-summaries/st-1': { status: 500, body: { error: 'Get boom' } },
      '/api/state-summaries/st-1/compact': { status: 500, body: { error: 'Compact boom' } },
    });
    const apiFail = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: fail.fetchImpl });
    await expect(apiFail.listStateSummaries()).rejects.toThrow('Server boom');
    await expect(apiFail.getStateSummary('st-1')).rejects.toThrow('Get boom');
    await expect(apiFail.createStateSummary({ preset: 'checkpoint', status: 'working', summary: 'x' })).rejects.toThrow('Server boom');
    await expect(apiFail.patchStateSummary('st-1', { status: 'done' })).rejects.toThrow('Get boom');
    await expect(apiFail.compactStateSummary('st-1')).rejects.toThrow('Compact boom');
  });
});

describe('State summary arg parsing, sorting & formatting', () => {
  it('uses exact contract status built-ins with no underscores', () => {
    expect(STATE_SUMMARY_STATUSES).toEqual(['ready', 'working', 'blocked', 'verifying', 'done']);
    expect(STATE_SUMMARY_STATUSES.some((s) => s.includes('_'))).toBe(false);
  });

  it('parses /state tickets, statuses, presets, show <id>, compact <id>, and rejects invalid input', () => {
    expect(parseStateSummaryArgs('')).toEqual({ mode: 'list' });
    expect(parseStateSummaryArgs('MT-206')).toEqual({ mode: 'list', ticket: 'MT-206' });
    expect(parseStateSummaryArgs('mt-206')).toEqual({ mode: 'list', ticket: 'MT-206' });
    for (const status of ['ready', 'working', 'blocked', 'verifying', 'done']) {
      expect(parseStateSummaryArgs(status)).toEqual({ mode: 'list', status });
    }
    expect(parseStateSummaryArgs('MT-206 BLOCKED')).toEqual({ mode: 'list', ticket: 'MT-206', status: 'blocked' });
    expect(parseStateSummaryArgs('preset:handoff')).toEqual({ mode: 'list', preset: 'handoff' });
    expect(parseStateSummaryArgs('show st-42')).toEqual({ mode: 'show', id: 'st-42' });
    expect(parseStateSummaryArgs('compact st-42')).toEqual({ mode: 'compact', id: 'st-42' });
    expect(parseStateSummaryArgs('in_progress').mode).toBe('invalid');
    expect(parseStateSummaryArgs('status:in_progress').mode).toBe('invalid');
    expect(parseStateSummaryArgs('show').mode).toBe('invalid');
    expect(parseStateSummaryArgs('compact').mode).toBe('invalid');
    expect(parseStateSummaryArgs('ticket:bad!').mode).toBe('invalid');
  });

  it('sorts newest-first by updatedAt without mutating, and renders & truncates row/detail fields redacted', () => {
    const sorted = sortStateSummariesNewestFirst(sampleStates);
    expect(sorted.map((x) => x.id)).toEqual(['st-new', 'st-mid', 'st-old']);
    expect(sampleStates[0].id).toBe('st-old');

    expect(formatCompactionLine(sampleStates[1].compaction, NOW)).toContain('manual · 4200 -> 1100 tokens');

    const row = formatStateSummaryRow({ ...sampleStates[1], summary: 'Key gho_rawtoken12345' }, NOW);
    expect(row.label).toBe('Key [redacted]');
    expect(row.detail).toContain('blocked');
    expect(row.detail).toContain('MT-206');
    expect(row.detail).toContain('checkpoint');
    expect(row.detail).toContain('4200->1100 tok');
    expect(row.detail).toContain('2 blockers');
    expect(row.tone).toBe('warn');

    const longSummary = 's'.repeat(STATE_SUMMARY_TRUNCATE_CHARS + 120);
    const longNext = 'n'.repeat(STATE_NEXT_TRUNCATE_CHARS + 80);
    const longBlocker = 'b'.repeat(STATE_BLOCKER_TRUNCATE_CHARS + 50);
    const detail = formatStateSummaryDetail(
      {
        ...sampleStates[1],
        summary: `Bearer rawjwt123456 ${longSummary}`,
        next: `token=rawtok123 ${longNext}`,
        blockers: [`password=rawpw123 ${longBlocker}`],
      },
      { now: NOW },
    );
    expect(detail).toContain('Status:     blocked');
    expect(detail).toContain('Ticket:     MT-206');
    expect(detail).toContain('Preset:     checkpoint');
    expect(detail).toContain('Compaction: manual · 4200 -> 1100 tokens');
    expect(detail).toContain('Evidence:   ev-new, ev-mid');
    expect(detail).toContain('Bearer [redacted]');
    expect(detail).toContain('token=[redacted]');
    expect(detail).toContain('password=[redacted]');
    expect(detail).not.toContain('rawjwt123456');
    expect(detail).not.toContain('rawtok123');
    expect(detail).not.toContain('rawpw123');
    expect(detail).toContain(`truncated, showing ${STATE_SUMMARY_TRUNCATE_CHARS} of`);
    expect(detail).toContain(`truncated, showing ${STATE_NEXT_TRUNCATE_CHARS} of`);
    expect(detail).toContain(`truncated, showing ${STATE_BLOCKER_TRUNCATE_CHARS} of`);
  });
});

describe('/state slash command, overlay, compact 409, SSE reload & 404 graceful handling', () => {
  it('registers /state in palette, slash commands, and help without breaking palette snapshot', () => {
    const m = onlineModel([grok], { open: grok.id });
    expect(commands(m).some((c) => c.id === 'state' && c.key === '/state')).toBe(true);
    expect(termbotSlashCommands().some((c) => c.name === 'state')).toBe(true);
    const helpTxt = helpLines(m, 80).map((l) => l.map((s) => s.text).join('')).join('\n');
    expect(helpTxt).toContain('/state');
  });

  it('lists newest-first, filters, reloads on SSE, shows redacted detail, and compacts via x and /state compact', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 100, rows: 30 });
    const ctx = fakeCtx(() => m, {
      listStateSummaries: [
        sampleStates[0],
        { ...sampleStates[1], summary: 'Gate ghp_leak123456 ok', blockers: ['secret=blkleak'] },
        sampleStates[2],
      ],
      getStateSummary: {
        ...sampleStates[1],
        summary: 'Gate ghp_leak123456 ok',
        next: 'token=nextleak',
        blockers: ['secret=blkleak'],
      },
      compactStateSummary: {
        ...sampleStates[1],
        summary: 'Compacted summary',
        compaction: { trigger: 'manual', beforeTokens: 4200, afterTokens: 700, compactedAt: NOW },
      },
    });

    m.input = { text: '/state', cursor: 6 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const overlay = m.overlays.at(-1);
    expect(overlay?.kind).toBe('admin');
    if (overlay?.kind === 'admin') {
      expect(overlay.a.rows.map((r) => r.id)).toEqual(['st-new', 'st-mid', 'st-old']);
    }
    const listText = view(m).toText();
    expect(listText).toContain('State Summaries');
    expect(listText).toContain('[redacted]');
    expect(listText).not.toContain('ghp_leak123456');

    // SSE reload
    const beforeCalls = ctx.calls.filter((c) => c.name === 'listStateSummaries').length;
    onEvent(m, { type: 'state_summary_changed', stateId: 'st-new', ticket: 'MT-206', status: 'blocked' }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'listStateSummaries').length).toBe(beforeCalls + 1);

    // `f` cycles filterStatus through exact contract built-ins and back to null
    const expectedCycle: (string | undefined)[] = ['ready', 'working', 'blocked', 'verifying', 'done', undefined];
    for (const expectedStatus of expectedCycle) {
      update(m, { type: 'key', key: key('f') }, ctx);
      await settle(ctx);
      const lastArg = ctx.calls.filter((c) => c.name === 'listStateSummaries').at(-1)?.args[0] as Record<string, unknown>;
      expect(lastArg.status).toBe(expectedStatus);
    }

    // Enter opens show detail overlay
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const detail = m.overlays.at(-1);
    expect(detail?.kind).toBe('detail');
    if (detail?.kind === 'detail') {
      expect(detail.text).toContain('Status:     blocked');
      expect(detail.text).toContain('Ticket:     MT-206');
      expect(detail.text).toContain('Preset:     checkpoint');
      expect(detail.text).toContain('Compaction: manual · 4200 -> 1100 tokens');
      expect(detail.text).not.toContain('ghp_leak123456');
      expect(detail.text).not.toContain('nextleak');
      expect(detail.text).not.toContain('blkleak');
    }
    update(m, { type: 'key', key: key('escape') }, ctx);

    // `x` triggers compaction and reloads list
    const beforeCompactReload = ctx.calls.filter((c) => c.name === 'listStateSummaries').length;
    update(m, { type: 'key', key: key('x') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'compactStateSummary').at(-1)?.args[0]).toBe('st-new');
    expect(ctx.calls.filter((c) => c.name === 'listStateSummaries').length).toBe(beforeCompactReload + 1);
    const compactedDetail = m.overlays.at(-1);
    expect(compactedDetail?.kind).toBe('detail');
    if (compactedDetail?.kind === 'detail') {
      expect(compactedDetail.text).toContain('Compaction completed.');
      expect(compactedDetail.text).toContain('4200 -> 700 tokens');
    }
    update(m, { type: 'key', key: key('escape') }, ctx);
    update(m, { type: 'key', key: key('escape') }, ctx);

    for (const [cmd, expected] of [
      ['/state MT-206', { ticket: 'MT-206', limit: 50 }],
      ['/state mt-206', { ticket: 'MT-206', limit: 50 }],
      ['/state blocked', { status: 'blocked', limit: 50 }],
    ] as const) {
      m.input = { text: cmd, cursor: cmd.length };
      update(m, { type: 'key', key: key('enter') }, ctx);
      await settle(ctx);
      expect(ctx.calls.filter((c) => c.name === 'listStateSummaries').at(-1)?.args[0]).toEqual(expected);
      update(m, { type: 'key', key: key('escape') }, ctx);
    }

    m.input = { text: '/state show st-new', cursor: 18 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'getStateSummary').at(-1)?.args[0]).toBe('st-new');
    update(m, { type: 'key', key: key('escape') }, ctx);

    m.input = { text: '/state compact st-new', cursor: 21 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'compactStateSummary').at(-1)?.args[0]).toBe('st-new');
    update(m, { type: 'key', key: key('escape') }, ctx);

    // Palette action opens state list
    act(m, 'state', ctx);
    await settle(ctx);
    expect(m.overlays.at(-1)?.kind).toBe('admin');
  });

  it('handles 409 busy on compact and old-server 404/null gracefully for list/show/compact', async () => {
    // 409 busy
    const mBusy = onlineModel([grok], { open: grok.id, cols: 100, rows: 30 });
    const ctxBusy = fakeCtx(() => mBusy, {
      compactStateSummary: () => new ApiError(409, 'busy', 'Already compacting'),
    });
    mBusy.input = { text: '/state compact st-new', cursor: 21 };
    update(mBusy, { type: 'key', key: key('enter') }, ctxBusy);
    await settle(ctxBusy);
    expect(view(mBusy).toText()).toMatch(/busy/i);
    expect(mBusy.toast?.text).toMatch(/busy/i);

    // null (absent endpoint)
    const m1 = onlineModel([grok], { open: grok.id, cols: 100, rows: 30 });
    const ctx1 = fakeCtx(() => m1);
    ctx1.api = new Proxy(ctx1.api, {
      get(target, prop, receiver) {
        if (prop === 'listStateSummaries' || prop === 'getStateSummary' || prop === 'compactStateSummary') {
          return () => {
            const p = Promise.resolve(null);
            ctx1.pending.push(p);
            return p;
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    openStateSummaries(m1, ctx1);
    await settle(ctx1);
    expect(view(m1).toText()).toMatch(/state unavailable/i);
    update(m1, { type: 'key', key: key('escape') }, ctx1);

    m1.input = { text: '/state show st-1', cursor: 16 };
    update(m1, { type: 'key', key: key('enter') }, ctx1);
    await settle(ctx1);
    expect(view(m1).toText()).toMatch(/state unavailable/i);
    update(m1, { type: 'key', key: key('escape') }, ctx1);

    m1.input = { text: '/state compact st-1', cursor: 19 };
    update(m1, { type: 'key', key: key('enter') }, ctx1);
    await settle(ctx1);
    expect(view(m1).toText()).toMatch(/state unavailable/i);

    // ApiError(404, 'http_404')
    const m2 = onlineModel([grok], { open: grok.id, cols: 100, rows: 30 });
    const ctx2 = fakeCtx(() => m2, {
      listStateSummaries: () => new ApiError(404, 'http_404', 'Not found'),
      getStateSummary: () => new ApiError(404, 'http_404', 'Not found'),
      compactStateSummary: () => new ApiError(404, 'http_404', 'Not found'),
    });
    openStateSummaries(m2, ctx2);
    await settle(ctx2);
    expect(view(m2).toText()).toMatch(/state unavailable/i);
    update(m2, { type: 'key', key: key('escape') }, ctx2);

    m2.input = { text: '/state show st-2', cursor: 16 };
    update(m2, { type: 'key', key: key('enter') }, ctx2);
    await settle(ctx2);
    expect(view(m2).toText()).toMatch(/state unavailable/i);
    update(m2, { type: 'key', key: key('escape') }, ctx2);

    m2.input = { text: '/state compact st-2', cursor: 19 };
    update(m2, { type: 'key', key: key('enter') }, ctx2);
    await settle(ctx2);
    expect(view(m2).toText()).toMatch(/state unavailable/i);

    // New server 404 not_found
    const m3 = onlineModel([grok], { open: grok.id, cols: 100, rows: 30 });
    const ctx3 = fakeCtx(() => m3, {
      getStateSummary: () => new ApiError(404, 'not_found', 'State not found'),
      compactStateSummary: () => new ApiError(404, 'not_found', 'State not found'),
    });
    m3.input = { text: '/state show missing-id', cursor: 22 };
    update(m3, { type: 'key', key: key('enter') }, ctx3);
    await settle(ctx3);
    expect(view(m3).toText()).toContain('State summary not found: missing-id.');
    update(m3, { type: 'key', key: key('escape') }, ctx3);

    m3.input = { text: '/state compact missing-id', cursor: 25 };
    update(m3, { type: 'key', key: key('enter') }, ctx3);
    await settle(ctx3);
    expect(view(m3).toText()).toContain('State summary not found: missing-id.');
  });
});
