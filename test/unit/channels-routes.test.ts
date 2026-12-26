import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import type { ChannelAccount, ChannelRoute } from '../../src/api/types.js';
import {
  formatChannelRouteDetail,
  formatChannelRouteRow,
  isChannelRoutesUnavailableError,
  nextRouteTrigger,
  openChannels,
} from '../../src/state/channels.js';
import { commands } from '../../src/state/commands.js';
import { termbotSlashCommands } from '../../src/state/composer.js';
import { act, onEvent, update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Ana');
const B = agent('Ben');

const ACCT_1: ChannelAccount = {
  id: 'ch1',
  kind: 'telegram',
  agentId: A.id,
  name: 'OpsBot',
  enabled: true,
  mode: 'polling',
  unknownChats: 'pairing',
  bot: { id: 101, username: 'ops_bot', name: 'Ops' },
  tokenSet: true,
  tokenHint: '…7890',
  status: { state: 'running' },
  counts: { allowed: 2, pending: 1, blocked: 0 },
  routeCount: 2,
};

const ACCT_OLD: ChannelAccount = {
  id: 'ch2',
  kind: 'telegram',
  agentId: B.id,
  enabled: false,
  mode: 'webhook',
  unknownChats: 'ignore',
  bot: { id: 202, username: 'legacy_bot' },
  tokenSet: true,
  tokenHint: '…1111',
  status: { state: 'stopped' },
  counts: { allowed: 0, pending: 0, blocked: 0 },
};

const GROUP_ROUTE: ChannelRoute = {
  accountId: 'ch1',
  chatId: '-1001234567890',
  topicId: null,
  agentId: null,
  effectiveAgentId: A.id,
  trigger: 'mention',
  label: 'Team Ops',
  threadId: 'channel:ch1:-1001234567890',
  createdAt: 1000,
  updatedAt: 2000,
};

const TOPIC_ROUTE: ChannelRoute = {
  accountId: 'ch1',
  chatId: '-1001234567890',
  topicId: '42',
  agentId: B.id,
  effectiveAgentId: B.id,
  trigger: 'always',
  label: 'Deploys\u202E\x1b[31m',
  threadId: 'channel:ch1:-1001234567890:topic:42',
  createdAt: 1500,
  updatedAt: 2500,
};

function setup(responses: Record<string, unknown> = {}, o: { cols?: number; rows?: number } = {}) {
  const m = onlineModel([A, B], { open: A.id, cols: o.cols ?? 100, rows: o.rows ?? 24 });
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

function mockFetch(handler: (url: URL, init?: RequestInit) => { status: number; body: unknown }) {
  const seen: { method: string; path: string; maHeader: string | null; grokHeader: string | null; body: unknown }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const u = new URL(rawUrl);
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    seen.push({
      method: init?.method ?? 'GET',
      path: u.pathname + u.search,
      maHeader: headers.get('x-maestro'),
      grokHeader: headers.get('x-grokbot'),
      body,
    });
    const res = handler(u, init);
    return new Response(JSON.stringify(res.body), {
      status: res.status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { fetchImpl, seen };
}

describe('Api channel routes methods & absent-endpoint handling', () => {
  it('calls GET/POST/PATCH/DELETE /api/channels/:id/routes with strict bodies, CSRF headers, and optional topicId', async () => {
    const { fetchImpl, seen } = mockFetch((u, init) => {
      if (init?.method === 'GET' || !init?.method) return { status: 200, body: [GROUP_ROUTE, TOPIC_ROUTE] };
      if (init?.method === 'DELETE') return { status: 200, body: { ok: true } };
      return { status: init.method === 'POST' ? 201 : 200, body: GROUP_ROUTE };
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });

    expect(await api.channelRoutes('ch1')).toEqual([GROUP_ROUTE, TOPIC_ROUTE]);
    await api.createChannelRoute('ch1', {
      chatId: '-1001234567890',
      topicId: null,
      agentId: undefined,
      trigger: 'always',
      label: 'Team',
    });
    await api.patchChannelRoute('ch1', '-1001234567890', { trigger: 'off', agentId: null }, null);
    await api.patchChannelRoute('ch1', '-1001234567890', { label: 'Hotfixes' }, '42');
    await api.deleteChannelRoute('ch1', '-1001234567890', '');
    await api.deleteChannelRoute('ch1', '-1001234567890', '42');

    expect(seen).toEqual([
      { method: 'GET', path: '/api/channels/ch1/routes', maHeader: '1', grokHeader: '1', body: undefined },
      {
        method: 'POST',
        path: '/api/channels/ch1/routes',
        maHeader: '1',
        grokHeader: '1',
        body: { chatId: '-1001234567890', topicId: null, trigger: 'always', label: 'Team' },
      },
      {
        method: 'PATCH',
        path: '/api/channels/ch1/routes/-1001234567890',
        maHeader: '1',
        grokHeader: '1',
        body: { agentId: null, trigger: 'off' },
      },
      {
        method: 'PATCH',
        path: '/api/channels/ch1/routes/-1001234567890?topicId=42',
        maHeader: '1',
        grokHeader: '1',
        body: { label: 'Hotfixes' },
      },
      { method: 'DELETE', path: '/api/channels/ch1/routes/-1001234567890', maHeader: '1', grokHeader: '1', body: undefined },
      { method: 'DELETE', path: '/api/channels/ch1/routes/-1001234567890?topicId=42', maHeader: '1', grokHeader: '1', body: undefined },
    ]);
    expect('agentId' in (seen[1].body as Record<string, unknown>)).toBe(false);
  });

  it('returns null on absent routes endpoint (404 http_404, 405, 503 unavailable) and throws on real 404 not_found', async () => {
    for (const res of [
      { status: 404, body: { error: 'Not found', code: 'http_404' } },
      { status: 405, body: { error: 'Method not allowed', code: 'http_405' } },
      { status: 503, body: { error: 'Unavailable', code: 'unavailable' } },
    ]) {
      const { fetchImpl } = mockFetch(() => res);
      const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });
      expect(await api.channelRoutes('ch1')).toBeNull();
    }

    const { fetchImpl } = mockFetch(() => ({ status: 404, body: { error: 'Channel not found.', code: 'not_found' } }));
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });
    await expect(api.channelRoutes('missing')).rejects.toMatchObject({ status: 404, code: 'not_found' });
  });
});

describe('Channels slash command, discovery, and pure helpers', () => {
  it('registers /channels in composer slash commands, palette commands, and dispatches /channels & /CHANNEL', async () => {
    expect(termbotSlashCommands().some((c) => c.name === 'channels')).toBe(true);
    const s = setup({ channels: { accounts: [ACCT_1] } });
    expect(commands(s.m).find((c) => c.id === 'channels')?.key).toBe('/channels');

    for (const input of ['/channels', '/CHANNEL']) {
      const t = setup({ channels: { accounts: [ACCT_1] } });
      t.m.focus = 'input';
      t.m.input = { text: input, cursor: input.length };
      t.press('enter');
      await settle(t.ctx);
      expect(t.call('send')).toHaveLength(0);
      expect(t.top().kind).toBe('admin');
      expect(t.top().a.screen).toBe('channels');
    }
  });

  it('cycles triggers and formats route rows and detail with sanitization', () => {
    expect(nextRouteTrigger('mention')).toBe('always');
    expect(nextRouteTrigger('always')).toBe('off');
    expect(nextRouteTrigger('off')).toBe('mention');
    expect(isChannelRoutesUnavailableError(new ApiError(404, 'http_404', 'nope'))).toBe(true);
    expect(isChannelRoutesUnavailableError(new ApiError(404, 'not_found', 'Channel not found.'))).toBe(false);
    expect(isChannelRoutesUnavailableError(new ApiError(405, 'http_405', 'nope'))).toBe(true);
    expect(isChannelRoutesUnavailableError(new ApiError(503, 'unavailable', 'down'))).toBe(true);

    const resolve = (id: string) => (id === A.id ? 'Ana' : id === B.id ? 'Ben' : id);
    const row = formatChannelRouteRow(TOPIC_ROUTE, ACCT_1, resolve);
    expect(row.id).toBe('-1001234567890:42');
    expect(row.label).toBe('Deploys');
    expect(row.label).not.toContain('\x1b');
    expect(row.label).not.toContain('\u202E');
    expect(row.detail).toContain('always');
    expect(row.detail).toContain('bot Ben');
    expect(row.detail).toContain('topic 42');
    expect(row.tone).toBe('ok');

    const groupRow = formatChannelRouteRow({ ...GROUP_ROUTE, label: '' }, ACCT_1, resolve);
    expect(groupRow.detail).toContain('default (Ana)');
    expect(groupRow.detail).toContain('group');

    const detail = formatChannelRouteDetail(TOPIC_ROUTE, ACCT_1, resolve);
    expect(detail).toContain('-1001234567890');
    expect(detail).toContain('42');
    expect(detail).toContain('channel:ch1:-1001234567890:topic:42');
    expect(detail).toContain('Ben (override)');
  });
});

describe('Telegram fleet list, SSE updates, and routes sub-overlay CRUD', () => {
  it('renders fleet summary, @username, routeCount when present, omits cleanly on old server, reloads on channel events', async () => {
    const s = setup({
      channels: { accounts: [ACCT_1, ACCT_OLD], webhook: { host: '127.0.0.1', port: 8789, listening: true } },
    });
    act(s.m, 'channels', s.ctx); await settle(s.ctx);
    const frame = s.screen();
    expect(frame).toContain('Telegram fleet (2) · 1 running · 2 routes · webhook on');
    expect(frame).toContain('@ops_bot');
    expect(frame).toContain('2 routes');
    expect(frame).toContain('@legacy_bot');
    expect(frame).not.toContain('undefined');

    const before = s.call('channels').length;
    onEvent(s.m, { type: 'channels_changed' }, s.ctx);
    await settle(s.ctx);
    expect(s.call('channels').length).toBe(before + 1);

    onEvent(s.m, { type: 'channel', channel: ACCT_1 }, s.ctx);
    await settle(s.ctx);
    expect(s.call('channels').length).toBe(before + 2);
  });

  it('opens routes via g, inspects, validates/adds, edits (clearing bot -> null), cycles trigger, and deletes group & topic routes', async () => {
    const s = setup({
      channels: { accounts: [ACCT_1] },
      channelRoutes: [GROUP_ROUTE, TOPIC_ROUTE],
      createChannelRoute: { ...GROUP_ROUTE, chatId: '-100999', label: 'Alerts' },
      patchChannelRoute: { ...GROUP_ROUTE, trigger: 'always' },
      deleteChannelRoute: { ok: true },
    });
    openChannels(s.m, s.ctx); await settle(s.ctx);
    s.press('g'); await settle(s.ctx);

    const frame = s.screen();
    expect(frame).toContain('Routes · OpsBot');
    expect(frame).toContain('Team Ops');
    expect(frame).toContain('Deploys');
    expect(frame).not.toContain('\x1b[31m');
    expect(frame).not.toContain('\u202E');

    // Inspect detail
    s.press('enter');
    expect(s.top().kind).toBe('detail');
    expect(s.screen()).toContain('channel:ch1:-1001234567890');
    expect(s.screen()).toContain('(all topics / group default)');
    s.press('escape');

    // Add route validation errors
    s.press('n');
    expect(s.top().kind).toBe('form');
    s.field(0, '12345'); // positive chatId rejected
    s.press('enter');
    expect(s.top().error).toMatch(/negative/i);

    s.field(0, '-100999');
    s.field(1, 'abc'); // non-integer topicId rejected
    s.press('enter');
    expect(s.top().error).toMatch(/topic id/i);

    s.field(1, '77');
    s.field(2, 'GhostBot'); // unknown bot rejected
    s.press('enter');
    expect(s.top().error).toMatch(/No bot found/i);

    s.field(2, 'Ben');
    s.field(3, 'sometimes'); // invalid trigger rejected
    s.press('enter');
    expect(s.top().error).toMatch(/mention, always, or off/i);

    // Valid create
    s.field(3, 'always');
    s.field(4, 'Alerts');
    s.press('enter'); await settle(s.ctx);
    expect(s.call('createChannelRoute')[0].args).toEqual([
      'ch1',
      { chatId: '-100999', topicId: '77', agentId: B.id, trigger: 'always', label: 'Alerts' },
    ]);

    // Cycle trigger on group route (mention -> always)
    s.press('t'); await settle(s.ctx);
    expect(s.call('patchChannelRoute')[0].args).toEqual(['ch1', '-1001234567890', { trigger: 'always' }, null]);

    // Move to topic route, edit and clear bot override -> agentId: null
    s.press('down', 'e');
    expect(s.top().kind).toBe('form');
    s.field(0, '');
    s.field(1, 'off');
    s.field(2, 'Deploys');
    s.press('enter'); await settle(s.ctx);
    expect(s.call('patchChannelRoute')[1].args).toEqual([
      'ch1',
      '-1001234567890',
      { agentId: null, trigger: 'off', label: 'Deploys' },
      '42',
    ]);

    // Delete topic route
    s.press('d');
    expect(s.top().kind).toBe('confirm');
    s.press('y'); await settle(s.ctx);
    expect(s.call('deleteChannelRoute')[0].args).toEqual(['ch1', '-1001234567890', '42']);

    // Move to group route and delete it
    s.press('up', 'd');
    expect(s.top().kind).toBe('confirm');
    s.press('y'); await settle(s.ctx);
    expect(s.call('deleteChannelRoute')[1].args).toEqual(['ch1', '-1001234567890', null]);
  });

  it('handles older Maestro servers gracefully on routes and channels endpoints', async () => {
    // channelRoutes returns null (404 http_404 / 405)
    const s1 = setup({ channels: { accounts: [ACCT_1] } });
    const origApi = s1.ctx.api;
    s1.ctx.api = new Proxy(origApi, {
      get: (target, prop) => (prop === 'channelRoutes' ? async () => null : (target as any)[prop]),
    });
    openChannels(s1.m, s1.ctx); await settle(s1.ctx);
    s1.press('g'); await settle(s1.ctx);
    expect(s1.screen()).toContain('not available on this Maestro server yet');
    s1.press('n');
    expect(s1.top().kind).toBe('admin'); // no form opened
    expect(s1.m.toast?.text).toContain('Update Maestro');
    s1.press('escape');
    expect(s1.top().a.screen).toBe('channels');

    // channelRoutes rejects with ApiError(405)
    const s2 = setup({
      channels: { accounts: [ACCT_1] },
      channelRoutes: new ApiError(405, 'http_405', 'Method Not Allowed'),
    });
    openChannels(s2.m, s2.ctx); await settle(s2.ctx);
    s2.press('g'); await settle(s2.ctx);
    expect(s2.screen()).toContain('not available on this Maestro server yet');

    // channelRoutes rejects with real 404 not_found -> shows real error, not Update Maestro
    const s3 = setup({
      channels: { accounts: [ACCT_1] },
      channelRoutes: new ApiError(404, 'not_found', 'Channel not found.'),
    });
    openChannels(s3.m, s3.ctx); await settle(s3.ctx);
    s3.press('g'); await settle(s3.ctx);
    expect(s3.screen()).toContain('Channel not found.');
    expect(s3.screen()).not.toContain('Update Maestro');

    // channels() rejects with 404 http_404 -> friendly old-server message
    const s4 = setup({ channels: new ApiError(404, 'http_404', 'Not Found') });
    openChannels(s4.m, s4.ctx); await settle(s4.ctx);
    expect(s4.screen()).toContain('This server does not have that yet. Update Maestro.');
  });
});
