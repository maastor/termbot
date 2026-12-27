import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import type { ConnectorCatalogResponse, ConnectorPreset, McpServerView } from '../../src/api/types.js';
import { adminOverlay } from '../../src/state/admin.js';
import { commands } from '../../src/state/commands.js';
import { termbotSlashCommands } from '../../src/state/composer.js';
import {
  WRITE_APPROVAL_NOTE,
  buildPresetServerPayload,
  connectionStatus,
  redactSecret,
  formatConnectorDetail,
  formatConnectorRow,
  nextPresetServerName,
  openConnectors,
} from '../../src/state/connectors.js';
import { act, onEvent, update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const grok = agent('Grok');

const githubPreset: ConnectorPreset = {
  id: 'github',
  name: 'GitHub',
  defaultServerName: 'github',
  description: 'Search repositories, inspect issues and pull requests, read files, and create updates via the GitHub MCP server.',
  transport: 'stdio',
  command: 'npx',
  args: ['-y', '@modelcontextprotocol/server-github'],
  auth: 'none',
  requiredEnvKeys: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
  scopes: ['repo', 'read:org'],
  risk: 'read-write',
  riskSummary: 'Can read and modify repositories, issues, and pull requests allowed by your token. Calls ask for approval by default.',
  defaultPolicy: 'ask',
  docsUrl: 'https://github.com/modelcontextprotocol/servers',
  scopeNote: 'Use a fine-grained token scoped to specific repos when adding this preset for a single bot.',
};

const linearPreset: ConnectorPreset = {
  id: 'linear',
  name: 'Linear',
  defaultServerName: 'linear',
  description: 'Query issues, projects, and cycles, and create or update Linear tasks over Streamable HTTP with OAuth.',
  transport: 'http',
  url: 'https://mcp.linear.app/mcp',
  auth: 'oauth',
  requiredEnvKeys: [],
  scopes: ['read', 'write', 'issues:create'],
  risk: 'read-write',
  riskSummary: 'Can read workspace items and create or update issues. Calls ask for approval by default.',
  defaultPolicy: 'ask',
  docsUrl: 'https://linear.app/docs/mcp',
  scopeNote: 'Scope to one bot to keep Linear issue mutations limited to that bot.',
};

const vercelPreset: ConnectorPreset = {
  id: 'vercel',
  name: 'Vercel',
  defaultServerName: 'vercel',
  description: 'Inspect Vercel projects, deployment status, and runtime logs over Streamable HTTP with OAuth.',
  transport: 'http',
  url: 'https://mcp.vercel.com',
  auth: 'oauth',
  requiredEnvKeys: [],
  scopes: ['deployments:read', 'projects:read', 'logs:read'],
  risk: 'read',
  riskSummary: 'Read-only access to projects, deployments, and logs in this preset.',
  defaultPolicy: 'ask',
  docsUrl: 'https://vercel.com/docs/mcp/vercel-mcp',
  scopeNote: 'Available to all bots by default, or scope to a deployment/review bot.',
};

const slackPreset: ConnectorPreset = {
  id: 'slack',
  name: 'Slack',
  defaultServerName: 'slack',
  description: 'List channels, read message history, post replies, and add reactions in your Slack workspace.',
  transport: 'stdio',
  command: 'npx',
  args: ['-y', '@modelcontextprotocol/server-slack'],
  auth: 'none',
  requiredEnvKeys: ['SLACK_BOT_TOKEN'],
  scopes: ['chat:write', 'channels:read', 'channels:history', 'users:read'],
  risk: 'read-write',
  riskSummary: 'Can read channel messages and post visible messages or reactions. Calls ask for approval by default.',
  defaultPolicy: 'ask',
  docsUrl: 'https://github.com/modelcontextprotocol/servers',
  scopeNote: 'Bot-scoped installs limit which bot can read or post to Slack channels.',
};

const notionPreset: ConnectorPreset = {
  id: 'notion',
  name: 'Notion',
  defaultServerName: 'notion',
  description: 'Search Notion pages and databases, read content, and create or update workspace pages.',
  transport: 'stdio',
  command: 'npx',
  args: ['-y', '@notionhq/notion-mcp-server'],
  auth: 'none',
  requiredEnvKeys: ['NOTION_TOKEN'],
  scopes: ['read_content', 'update_content', 'insert_content'],
  risk: 'read-write',
  riskSummary: 'Can read, insert, and edit content in pages shared with the integration. Calls ask for approval by default.',
  defaultPolicy: 'ask',
  docsUrl: 'https://developers.notion.com/docs/mcp',
  scopeNote: 'Share only the target pages with your Notion integration token, especially for bot-scoped installs.',
};

const sampleCatalog: ConnectorCatalogResponse = {
  version: 1,
  scopeNote: 'Install a preset for all bots (agentId: null) or scope it to one bot (agentId).',
  presets: [githubPreset, linearPreset, vercelPreset],
};

function makeServer(name: string): McpServerView {
  return {
    id: `srv-${name}`,
    name,
    agentId: null,
    enabled: false,
    transport: 'stdio',
    command: 'npx',
    args: [],
    url: '',
    env: [],
    headers: [],
    auth: 'none',
    defaultPolicy: 'ask',
    status: { state: 'disabled' },
    tools: [],
  };
}

describe('Api connector catalog methods & absent-endpoint handling', () => {
  function mockFetch(routes: Record<string, { status: number; body: unknown }>) {
    const seen: { method: string; path: string; header: string | null }[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const u = new URL(url);
      const headers = new Headers(init?.headers);
      seen.push({
        method: init?.method ?? 'GET',
        path: u.pathname + u.search,
        header: headers.get('x-maestro'),
      });
      const hit = routes[u.pathname] ?? { status: 404, body: { error: 'Not found', code: 'http_404' } };
      return new Response(JSON.stringify(hit.body), {
        status: hit.status,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    return { fetchImpl, seen };
  }

  it('calls catalog and preset endpoints with query filters, x-maestro header, and { preset } unwrapping', async () => {
    const { fetchImpl, seen } = mockFetch({
      '/api/connectors/catalog': { status: 200, body: sampleCatalog },
      '/api/connectors/catalog/github': { status: 200, body: { preset: githubPreset } },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });

    expect(await api.connectorCatalog()).toEqual(sampleCatalog);
    expect(await api.connectorCatalog({ transport: 'stdio', risk: 'read-write' })).toEqual(sampleCatalog);
    expect(await api.connectorPreset('github')).toEqual(githubPreset);

    expect(seen).toEqual([
      { method: 'GET', path: '/api/connectors/catalog', header: '1' },
      { method: 'GET', path: '/api/connectors/catalog?transport=stdio&risk=read-write', header: '1' },
      { method: 'GET', path: '/api/connectors/catalog/github', header: '1' },
    ]);
  });

  it('normalizes raw array catalog responses and raw preset responses', async () => {
    const { fetchImpl } = mockFetch({
      '/api/connectors/catalog': { status: 200, body: [githubPreset] },
      '/api/connectors/catalog/linear': { status: 200, body: linearPreset },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });

    expect(await api.connectorCatalog()).toEqual({ version: 1, scopeNote: '', presets: [githubPreset] });
    expect(await api.connectorPreset('linear')).toEqual(linearPreset);
  });

  it('returns null when absent/unavailable (404 http_404, 405, 503 unavailable), preserves 404 not_found on preset detail, and propagates 400/500', async () => {
    const missing404 = mockFetch({});
    const api404 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: missing404.fetchImpl });
    expect(await api404.connectorCatalog()).toBeNull();
    expect(await api404.connectorPreset('github')).toBeNull();

    const missing405 = mockFetch({
      '/api/connectors/catalog': { status: 405, body: { error: 'Method not allowed' } },
      '/api/connectors/catalog/github': { status: 405, body: { error: 'Method not allowed' } },
    });
    const api405 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: missing405.fetchImpl });
    expect(await api405.connectorCatalog()).toBeNull();
    expect(await api405.connectorPreset('github')).toBeNull();

    const unavail503 = mockFetch({
      '/api/connectors/catalog': { status: 503, body: { error: 'Disabled', code: 'unavailable' } },
      '/api/connectors/catalog/github': { status: 503, body: { error: 'Disabled', code: 'unavailable' } },
    });
    const api503 = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: unavail503.fetchImpl });
    expect(await api503.connectorCatalog()).toBeNull();
    expect(await api503.connectorPreset('github')).toBeNull();

    const notFoundPreset = mockFetch({
      '/api/connectors/catalog/missing': { status: 404, body: { error: 'Connector preset not found', code: 'not_found' } },
    });
    const apiNotFound = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: notFoundPreset.fetchImpl });
    await expect(apiNotFound.connectorPreset('missing')).rejects.toThrow('Connector preset not found');

    const fail = mockFetch({
      '/api/connectors/catalog': { status: 400, body: { error: 'Invalid transport', code: 'validation' } },
      '/api/connectors/catalog/github': { status: 500, body: { error: 'Catalog boom' } },
    });
    const apiFail = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: fail.fetchImpl });
    await expect(apiFail.connectorCatalog()).rejects.toThrow('Invalid transport');
    await expect(apiFail.connectorPreset('github')).rejects.toThrow('Catalog boom');
  });
});

describe('connector naming, payload building & formatting', () => {
  it('picks non-colliding server names including case-insensitive and slug collisions', () => {
    expect(nextPresetServerName('github', [])).toBe('github');
    expect(nextPresetServerName('github', ['linear'])).toBe('github');
    expect(nextPresetServerName('github', ['GitHub'])).toBe('github-2');
    expect(nextPresetServerName('github', ['github', 'github-2'])).toBe('github-3');
    expect(nextPresetServerName('my-app', ['my_app'])).toBe('my-app-2');
  });

  it('builds stdio and http payloads following the contract without plaintext secret values', () => {
    const ghPayload = buildPresetServerPayload(githubPreset, {
      agentId: grok.id,
      existingNames: ['github'],
    });
    expect(ghPayload).toEqual({
      name: 'github-2',
      agentId: grok.id,
      enabled: false,
      defaultPolicy: 'ask',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: [{ name: 'GITHUB_PERSONAL_ACCESS_TOKEN', secret: true }],
      auth: 'none',
    });
    expect('value' in (ghPayload.env as Record<string, unknown>[])[0]).toBe(false);

    const linearPayload = buildPresetServerPayload(linearPreset, {
      agentId: null,
      existingNames: [],
    });
    expect(linearPayload).toEqual({
      name: 'linear',
      agentId: null,
      enabled: true,
      defaultPolicy: 'ask',
      transport: 'http',
      url: 'https://mcp.linear.app/mcp',
      auth: 'oauth',
      headers: [],
    });
  });

  it('formats rows with risk tones, secret counts, and installed badges, and formats detail with contract notes', () => {
    const ghRow = formatConnectorRow(githubPreset, { installedCount: 1 });
    expect(ghRow.tone).toBe('warn');
    expect(ghRow.label).toBe('GitHub');
    expect(ghRow.detail).toContain('stdio');
    expect(ghRow.detail).toContain('1 secret');
    expect(ghRow.detail).toContain('read-write');
    expect(ghRow.detail).toContain('policy: ask');
    expect(ghRow.detail).toContain('installed');

    const vercelRow = formatConnectorRow(vercelPreset, { installedCount: 2 });
    expect(vercelRow.tone).toBe('ok');
    expect(vercelRow.detail).toContain('oauth');
    expect(vercelRow.detail).toContain('read-only');
    expect(vercelRow.detail).toContain('installed (2)');

    const ghDetail = formatConnectorDetail(githubPreset, {
      catalogScopeNote: sampleCatalog.scopeNote,
      scopeAgentName: 'Grok',
    });
    expect(ghDetail).toContain('ID:              github');
    expect(ghDetail).toContain('Command:         npx -y @modelcontextprotocol/server-github');
    expect(ghDetail).toContain('Install scope:   bot: Grok');
    expect(ghDetail).toContain('GITHUB_PERSONAL_ACCESS_TOKEN (write-only placeholder)');
    expect(ghDetail).toContain('Installed disabled.');
    expect(ghDetail).toContain(githubPreset.scopeNote);
    expect(ghDetail).toContain(sampleCatalog.scopeNote);

    const linearDetail = formatConnectorDetail(linearPreset);
    expect(linearDetail).toContain('URL:             https://mcp.linear.app/mcp');
    expect(linearDetail).toContain('OAuth sign-in');
    expect(linearDetail).toContain('POST /api/mcp/servers/:id/oauth/start');
  });
});

describe('connectors overlay, slash commands & install flows', () => {
  it('registers connectors in palette and slash commands, opens via /connectors, /CONNECTOR, filters, and palette action', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    expect(commands(m).some((c) => c.id === 'connectors')).toBe(true);
    expect(termbotSlashCommands().some((c) => c.name === 'connectors')).toBe(true);

    const ctx = fakeCtx(() => m, {
      connectorCatalog: sampleCatalog,
      mcpServers: [makeServer('github')],
    });

    m.input = { text: '/connectors', cursor: 11 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const screen = view(m).toText();
    expect(screen).toContain('Connector catalog');
    expect(screen).toContain('GitHub');
    expect(screen).toContain('Linear');
    expect(screen).toContain('Vercel');
    expect(screen).toContain('installed');
    expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);

    update(m, { type: 'key', key: key('escape') }, ctx);
    m.input = { text: '/CONNECTOR', cursor: 10 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(adminOverlay(m, 'connectors')).toBeTruthy();

    update(m, { type: 'key', key: key('escape') }, ctx);
    m.input = { text: '/connectors stdio', cursor: 17 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'connectorCatalog').at(-1)?.args[0]).toEqual({ transport: 'stdio' });

    update(m, { type: 'key', key: key('escape') }, ctx);
    m.input = { text: '/connectors read', cursor: 16 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'connectorCatalog').at(-1)?.args[0]).toEqual({ risk: 'read' });

    update(m, { type: 'key', key: key('escape') }, ctx);
    act(m, 'connectors', ctx);
    await settle(ctx);
    expect(adminOverlay(m, 'connectors')).toBeTruthy();
  });

  it('inspects detail, installs stdio with secret placeholders and collision naming, installs OAuth enabled, scopes bot, filters, copies, opens mcp, and reloads on SSE', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, {
      connectorCatalog: sampleCatalog,
      connectorPreset: (id: string) => sampleCatalog.presets.find((p) => p.id === id) ?? null,
      mcpServers: [makeServer('github')],
      createMcp: (payload: Record<string, unknown>) => ({ id: 'new-srv', name: payload.name }),
    });

    openConnectors(m, ctx);
    await settle(ctx);

    // Inspect GitHub preset detail with Enter (scroll to secret placeholders below the fold)
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'connectorPreset')?.args[0]).toBe('github');
    update(m, { type: 'key', key: key('end') }, ctx);
    expect(view(m).toText()).toContain('GITHUB_PERSONAL_ACCESS_TOKEN');
    update(m, { type: 'key', key: key('escape') }, ctx);

    // Cycle scope to Grok (s) and install GitHub preset (collision -> github-2, disabled + secret placeholder)
    update(m, { type: 'key', key: printable('s') }, ctx);
    expect(view(m).toText()).toContain('scope: Grok');
    update(m, { type: 'key', key: printable('i') }, ctx);
    expect(m.overlays.at(-1)?.kind).toBe('confirm');
    const ghConfirm = view(m).toText();
    expect(ghConfirm).toContain('github-2');
    expect(ghConfirm).toContain('disabled');
    expect(ghConfirm).toContain('GITHUB_PERSONAL_ACCESS_TOKEN');
    update(m, { type: 'key', key: printable('y') }, ctx);
    await settle(ctx);
    const ghCreated = ctx.calls.filter((c) => c.name === 'createMcp')[0]?.args[0] as Record<string, unknown>;
    expect(ghCreated).toEqual({
      name: 'github-2',
      agentId: grok.id,
      enabled: false,
      defaultPolicy: 'ask',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: [{ name: 'GITHUB_PERSONAL_ACCESS_TOKEN', secret: true }],
      auth: 'none',
    });
    expect('value' in (ghCreated.env as Record<string, unknown>[])[0]).toBe(false);
    expect(m.toast?.text).toContain('disabled');
    expect(m.toast?.text).toContain('GITHUB_PERSONAL_ACCESS_TOKEN');

    // Reset scope to all bots (s), move to Linear (j), inspect OAuth note, and install enabled
    update(m, { type: 'key', key: printable('s') }, ctx);
    expect(view(m).toText()).toContain('scope: all bots');
    update(m, { type: 'key', key: printable('j') }, ctx);
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    update(m, { type: 'key', key: key('end') }, ctx);
    expect(view(m).toText()).toContain('OAuth sign-in');
    update(m, { type: 'key', key: key('escape') }, ctx);

    update(m, { type: 'key', key: printable('i') }, ctx);
    expect(m.overlays.at(-1)?.kind).toBe('confirm');
    expect(view(m).toText()).toContain('auth: oauth');
    update(m, { type: 'key', key: printable('y') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'createMcp')[1]?.args[0]).toEqual({
      name: 'linear',
      agentId: null,
      enabled: true,
      defaultPolicy: 'ask',
      transport: 'http',
      url: 'https://mcp.linear.app/mcp',
      auth: 'oauth',
      headers: [],
    });
    expect(m.toast?.text).toContain('OAuth');

    // Copy detail with y
    update(m, { type: 'key', key: printable('y') }, ctx);
    expect(ctx.copied.at(-1)).toContain('ID:              linear');

    // Cycle transport (t) and risk (f) filters
    update(m, { type: 'key', key: printable('t') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'connectorCatalog').at(-1)?.args[0]).toEqual({ transport: 'stdio' });

    update(m, { type: 'key', key: printable('f') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'connectorCatalog').at(-1)?.args[0]).toEqual({
      transport: 'stdio',
      risk: 'read',
    });

    // SSE mcp_changed reloads catalog
    const beforeSse = ctx.calls.filter((c) => c.name === 'connectorCatalog').length;
    onEvent(m, { type: 'mcp_changed' }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'connectorCatalog').length).toBe(beforeSse + 1);

    // Open MCP servers with m
    update(m, { type: 'key', key: printable('m') }, ctx);
    await settle(ctx);
    expect(adminOverlay(m, 'mcp')).toBeTruthy();
  });

  it('degrades gracefully when connector catalog endpoint is absent (null, 404, 405, 503) and displays 500 errors', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctxNull = fakeCtx(() => m);
    const origApi = ctxNull.api;
    ctxNull.api = new Proxy(origApi, {
      get(target, prop) {
        if (prop === 'connectorCatalog') {
          return () => {
            const p = Promise.resolve(null);
            ctxNull.pending.push(p);
            return p;
          };
        }
        return (target as unknown as Record<PropertyKey, unknown>)[prop];
      },
    });
    act(m, 'connectors', ctxNull);
    await settle(ctxNull);

    const screen = view(m).toText();
    expect(screen).toContain('Connector catalog is not available');
    expect(screen).toContain('Endpoint unavailable');
    expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);

    // i, t, f are guarded when unavailable
    const callsBefore = ctxNull.calls.length;
    update(m, { type: 'key', key: printable('i') }, ctxNull);
    update(m, { type: 'key', key: printable('t') }, ctxNull);
    update(m, { type: 'key', key: printable('f') }, ctxNull);
    expect(m.overlays.at(-1)?.kind).toBe('admin');
    expect(ctxNull.calls.length).toBe(callsBefore);

    update(m, { type: 'key', key: key('escape') }, ctxNull);
    expect(m.overlays).toHaveLength(0);

    for (const err of [
      new ApiError(404, 'http_404', 'Not Found'),
      new ApiError(405, 'http_405', 'Method Not Allowed'),
      new ApiError(503, 'unavailable', 'Connectors unavailable'),
    ]) {
      const ctxErr = fakeCtx(() => m, { connectorCatalog: () => err });
      openConnectors(m, ctxErr);
      await settle(ctxErr);
      expect(view(m).toText()).toContain('Endpoint unavailable');
      update(m, { type: 'key', key: key('escape') }, ctxErr);
    }

    const ctx500 = fakeCtx(() => m, { connectorCatalog: () => new ApiError(500, 'http_500', 'Catalog DB offline') });
    openConnectors(m, ctx500);
    await settle(ctx500);
    expect(view(m).toText()).toContain('Catalog DB offline');
  });
});

describe('GitHub connector slice 1 (catalog entry, connect, status, redaction)', () => {
  const TOKEN = 'ghp_SuperSecretToken1234567890';
  const type = (m: ReturnType<typeof onlineModel>, ctx: ReturnType<typeof fakeCtx>, text: string) => {
    for (const ch of text) update(m, { type: 'key', key: printable(ch) }, ctx);
  };

  it('matches the Maestro github preset (id, label, scopes, env key, policy)', () => {
    expect(githubPreset).toMatchObject({
      id: 'github',
      name: 'GitHub',
      scopes: ['repo', 'read:org'],
      requiredEnvKeys: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
      defaultPolicy: 'ask',
      risk: 'read-write',
    });
    const row = formatConnectorRow(githubPreset);
    expect(row.id).toBe('github');
    expect(row.label).toBe('GitHub');
    const detail = formatConnectorDetail(githubPreset, { status: 'needs token (disabled)' });
    expect(detail).toContain('repo, read:org');
    expect(detail).toContain(WRITE_APPROVAL_NOTE);
    expect(detail).toContain('Status:          needs token (disabled)');
    expect(detail).not.toContain(TOKEN);
  });

  it('derives connection status from installed servers', () => {
    expect(connectionStatus(githubPreset, [])).toBeUndefined();
    expect(connectionStatus(githubPreset, [makeServer('github')])).toBe('needs token (disabled)');
    expect(connectionStatus(githubPreset, [{ ...makeServer('github'), enabled: true, status: { state: 'ready' } }])).toBe('connected');
    expect(formatConnectorRow(githubPreset, { installedCount: 1, status: 'connected' }).detail).toContain('connected');
  });

  it('redactSecret strips the token wherever it appears', () => {
    expect(redactSecret(`bad ${TOKEN} and ${TOKEN}`, TOKEN)).toBe('bad [redacted] and [redacted]');
    expect(redactSecret('nothing', '')).toBe('nothing');
  });

  it('connect prompts a masked token, patches write-only env, and never echoes it', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, {
      connectorCatalog: { presets: [githubPreset] },
      mcpServers: [makeServer('github')],
      patchMcp: () => ({ id: 'srv-github' }),
    });
    openConnectors(m, ctx);
    await settle(ctx);
    expect(view(m).toText()).toContain('c connect');
    update(m, { type: 'key', key: printable('c') }, ctx);
    type(m, ctx, TOKEN);
    const screen = view(m).toText();
    expect(screen).toContain('GITHUB_PERSONAL_ACCESS_TOKEN');
    expect(screen).toContain('approval');
    expect(screen).not.toContain(TOKEN);
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const patch = ctx.calls.find((c) => c.name === 'patchMcp');
    expect(patch?.args[0]).toBe('srv-github');
    expect(patch?.args[1]).toEqual({ env: [{ name: 'GITHUB_PERSONAL_ACCESS_TOKEN', value: TOKEN, secret: true }], enabled: true });
    const everything = JSON.stringify({ toasts: m.toast, screen: view(m).toText(), copied: ctx.copied });
    expect(everything).not.toContain(TOKEN);
  });

  it('redacts the token when the server echoes it in an error', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, {
      connectorCatalog: { presets: [githubPreset] },
      mcpServers: [makeServer('github')],
      patchMcp: () => new ApiError(400, "validation", `invalid token ${TOKEN}`),
    });
    openConnectors(m, ctx);
    await settle(ctx);
    update(m, { type: 'key', key: printable('c') }, ctx);
    type(m, ctx, TOKEN);
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const out = view(m).toText();
    expect(out).toContain('[redacted]');
    expect(out).not.toContain(TOKEN);
    expect(JSON.stringify(m.toast)).not.toContain(TOKEN);
  });

  it('install confirm carries the write-approval note; connect on old server (404) toasts gracefully', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, { connectorCatalog: { presets: [githubPreset] } });
    openConnectors(m, ctx);
    await settle(ctx);
    update(m, { type: 'key', key: printable('i') }, ctx);
    expect(view(m).toText()).toContain('approval');
    update(m, { type: 'key', key: key('escape') }, ctx);

    const old = fakeCtx(() => m);
    const base = old.api;
    old.api = new Proxy(base, { get: (t, prop) => (prop === 'connectorCatalog' ? () => Promise.resolve(null) : (t as any)[prop]) });
    update(m, { type: 'key', key: key('escape') }, old);
    openConnectors(m, old);
    await settle(old);
    update(m, { type: 'key', key: printable('c') }, old);
    expect(view(m).toText()).toContain('not available on this Maestro server');
    expect(old.calls.some((c) => c.name === 'patchMcp' || c.name === 'createMcp')).toBe(false);
  });
});

describe('Slack connector slice 1 (catalog entry, connect, status, redaction)', () => {
  const TOKEN = 'slack-test-token-not-real';
  const TEAM_ID = 'T0123456789';
  const slackMultiSecretPreset: ConnectorPreset = {
    ...slackPreset,
    requiredEnvKeys: ['SLACK_BOT_TOKEN', 'SLACK_TEAM_ID'],
  };
  const type = (m: ReturnType<typeof onlineModel>, ctx: ReturnType<typeof fakeCtx>, text: string) => {
    for (const ch of text) update(m, { type: 'key', key: printable(ch) }, ctx);
  };

  it('matches the Maestro slack preset (id, label, scopes, env key, policy) and builds disabled payload', () => {
    expect(slackPreset).toMatchObject({
      id: 'slack',
      name: 'Slack',
      scopes: ['chat:write', 'channels:read', 'channels:history', 'users:read'],
      requiredEnvKeys: ['SLACK_BOT_TOKEN'],
      defaultPolicy: 'ask',
      risk: 'read-write',
    });
    const row = formatConnectorRow(slackPreset);
    expect(row.id).toBe('slack');
    expect(row.label).toBe('Slack');
    const detail = formatConnectorDetail(slackPreset, { status: 'needs token (disabled)' });
    expect(detail).toContain('chat:write, channels:read, channels:history, users:read');
    expect(detail).toContain(WRITE_APPROVAL_NOTE);
    expect(detail).toContain('Status:          needs token (disabled)');
    expect(detail).not.toContain(TOKEN);

    const payload = buildPresetServerPayload(slackPreset, { agentId: grok.id, existingNames: [] });
    expect(payload).toEqual({
      name: 'slack',
      agentId: grok.id,
      enabled: false,
      defaultPolicy: 'ask',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-slack'],
      env: [{ name: 'SLACK_BOT_TOKEN', secret: true }],
      auth: 'none',
    });
    expect('value' in (payload.env as Record<string, unknown>[])[0]).toBe(false);
  });

  it('derives connection status from installed servers', () => {
    expect(connectionStatus(slackPreset, [])).toBeUndefined();
    expect(connectionStatus(slackPreset, [makeServer('slack')])).toBe('needs token (disabled)');
    expect(connectionStatus(slackPreset, [{ ...makeServer('slack'), enabled: true, status: { state: 'ready' } }])).toBe('connected');
    expect(formatConnectorRow(slackPreset, { installedCount: 1, status: 'connected' }).detail).toContain('connected');
  });

  it('connect prompts a masked token, patches write-only env, and never echoes it', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, {
      connectorCatalog: { presets: [slackPreset] },
      mcpServers: [makeServer('slack')],
      patchMcp: () => ({ id: 'srv-slack' }),
    });
    openConnectors(m, ctx);
    await settle(ctx);
    expect(view(m).toText()).toContain('c connect');
    update(m, { type: 'key', key: printable('c') }, ctx);
    type(m, ctx, TOKEN);
    const screen = view(m).toText();
    expect(screen).toContain('SLACK_BOT_TOKEN');
    expect(screen).toContain('approval');
    expect(screen).not.toContain(TOKEN);
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const patch = ctx.calls.find((c) => c.name === 'patchMcp');
    expect(patch?.args[0]).toBe('srv-slack');
    expect(patch?.args[1]).toEqual({ env: [{ name: 'SLACK_BOT_TOKEN', value: TOKEN, secret: true }], enabled: true });
    expect(m.toast?.text).toContain('Token saved for slack');
    const everything = JSON.stringify({ toasts: m.toast, screen: view(m).toText(), copied: ctx.copied });
    expect(everything).not.toContain(TOKEN);
  });

  it('connects multi-secret Slack preset (SLACK_BOT_TOKEN + SLACK_TEAM_ID) masked and redacts both on error', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, {
      connectorCatalog: { presets: [slackMultiSecretPreset] },
      mcpServers: [makeServer('slack')],
      patchMcp: () => ({ id: 'srv-slack' }),
    });
    openConnectors(m, ctx);
    await settle(ctx);
    update(m, { type: 'key', key: printable('c') }, ctx);
    type(m, ctx, TOKEN);
    update(m, { type: 'key', key: key('tab') }, ctx);
    type(m, ctx, TEAM_ID);
    const screen = view(m).toText();
    expect(screen).toContain('SLACK_BOT_TOKEN');
    expect(screen).toContain('SLACK_TEAM_ID');
    expect(screen).toContain('approval');
    expect(screen).not.toContain(TOKEN);
    expect(screen).not.toContain(TEAM_ID);
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const patch = ctx.calls.find((c) => c.name === 'patchMcp');
    expect(patch?.args[0]).toBe('srv-slack');
    expect(patch?.args[1]).toEqual({
      env: [
        { name: 'SLACK_BOT_TOKEN', value: TOKEN, secret: true },
        { name: 'SLACK_TEAM_ID', value: TEAM_ID, secret: true },
      ],
      enabled: true,
    });
    expect(m.toast?.text).toContain('Credentials saved for slack');

    const mErr = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctxErr = fakeCtx(() => mErr, {
      connectorCatalog: { presets: [slackMultiSecretPreset] },
      mcpServers: [makeServer('slack')],
      patchMcp: () => new ApiError(400, 'validation', `bad token ${TOKEN} for team ${TEAM_ID}`),
    });
    openConnectors(mErr, ctxErr);
    await settle(ctxErr);
    update(mErr, { type: 'key', key: printable('c') }, ctxErr);
    type(mErr, ctxErr, TOKEN);
    update(mErr, { type: 'key', key: key('tab') }, ctxErr);
    type(mErr, ctxErr, TEAM_ID);
    update(mErr, { type: 'key', key: key('enter') }, ctxErr);
    await settle(ctxErr);
    const out = view(mErr).toText();
    expect(out).toContain('[redacted]');
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain(TEAM_ID);
    expect(JSON.stringify(mErr.toast)).not.toContain(TOKEN);
    expect(JSON.stringify(mErr.toast)).not.toContain(TEAM_ID);
  });

  it('redacts the token when the server echoes it in an error', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, {
      connectorCatalog: { presets: [slackPreset] },
      mcpServers: [makeServer('slack')],
      patchMcp: () => new ApiError(400, 'validation', `invalid token ${TOKEN}`),
    });
    openConnectors(m, ctx);
    await settle(ctx);
    update(m, { type: 'key', key: printable('c') }, ctx);
    type(m, ctx, TOKEN);
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const out = view(m).toText();
    expect(out).toContain('[redacted]');
    expect(out).not.toContain(TOKEN);
    expect(JSON.stringify(m.toast)).not.toContain(TOKEN);
  });

  it('install confirm and connect confirm carry write-approval note; connect on old server (404/null) toasts gracefully', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, { connectorCatalog: { presets: [slackPreset] } });
    openConnectors(m, ctx);
    await settle(ctx);
    update(m, { type: 'key', key: printable('i') }, ctx);
    expect(view(m).toText()).toContain('approval');
    update(m, { type: 'key', key: key('escape') }, ctx);

    update(m, { type: 'key', key: printable('c') }, ctx);
    const connectConfirm = view(m).toText();
    expect(connectConfirm).toContain('Install Slack and connect?');
    expect(connectConfirm).toContain('approval');
    update(m, { type: 'key', key: key('escape') }, ctx);

    const old = fakeCtx(() => m);
    const base = old.api;
    old.api = new Proxy(base, { get: (t, prop) => (prop === 'connectorCatalog' ? () => Promise.resolve(null) : (t as any)[prop]) });
    update(m, { type: 'key', key: key('escape') }, old);
    openConnectors(m, old);
    await settle(old);
    update(m, { type: 'key', key: printable('c') }, old);
    expect(view(m).toText()).toContain('not available on this Maestro server');
    expect(old.calls.some((c) => c.name === 'patchMcp' || c.name === 'createMcp')).toBe(false);
  });
});

describe('Linear connector slice 1 (catalog entry, connect, status, redaction)', () => {
  const API_KEY = 'linear-test-key-not-real';
  const linearAuthNote = 'Slice 1 uses a Linear API key stored in encrypted secrets.json or a bot-scoped Credential vault entry. Linear OAuth sign-in is a planned follow-up.';
  const linearBearerPreset: ConnectorPreset = {
    ...linearPreset,
    auth: 'bearer',
    requiredEnvKeys: [],
    defaultPolicy: 'auto_readonly',
    authNote: linearAuthNote,
  };
  const linearBearerKeyPreset: ConnectorPreset = {
    ...linearPreset,
    auth: 'bearer',
    requiredEnvKeys: ['LINEAR_API_KEY'],
    defaultPolicy: 'auto_readonly',
  };
  const linearStdioPreset: ConnectorPreset = {
    id: 'linear',
    name: 'Linear',
    defaultServerName: 'linear',
    description: linearPreset.description,
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@linear/mcp-server'],
    auth: 'none',
    requiredEnvKeys: ['LINEAR_API_KEY'],
    scopes: ['read', 'write', 'issues:create'],
    risk: 'read-write',
    riskSummary: linearPreset.riskSummary,
    defaultPolicy: 'auto_readonly',
    docsUrl: 'https://linear.app/docs/mcp',
    scopeNote: 'Scope to one bot to keep Linear issue mutations limited to that bot.',
  };
  const type = (m: ReturnType<typeof onlineModel>, ctx: ReturnType<typeof fakeCtx>, text: string) => {
    for (const ch of text) update(m, { type: 'key', key: printable(ch) }, ctx);
  };

  it('matches the Maestro linear preset metadata, builds disabled payloads, and formats detail notes', () => {
    expect(linearPreset).toMatchObject({
      id: 'linear',
      name: 'Linear',
      defaultServerName: 'linear',
      url: 'https://mcp.linear.app/mcp',
      scopes: ['read', 'write', 'issues:create'],
      risk: 'read-write',
      docsUrl: 'https://linear.app/docs/mcp',
      scopeNote: 'Scope to one bot to keep Linear issue mutations limited to that bot.',
    });

    const bearerRow = formatConnectorRow(linearBearerPreset);
    expect(bearerRow.id).toBe('linear');
    expect(bearerRow.label).toBe('Linear');
    expect(bearerRow.detail).toContain('bearer');

    const detail = formatConnectorDetail(linearBearerPreset, { status: 'needs token (disabled)' });
    expect(detail).toContain('read, write, issues:create');
    expect(detail).toContain(WRITE_APPROVAL_NOTE);
    expect(detail).toContain('Bearer token');
    expect(detail).toContain('Auth note');
    expect(detail).toContain(linearAuthNote);
    expect(detail).toContain('Status:          needs token (disabled)');
    expect(detail).not.toContain(API_KEY);

    const bearerPayload = buildPresetServerPayload(linearBearerPreset, { agentId: grok.id, existingNames: [] });
    expect(bearerPayload).toEqual({
      name: 'linear',
      agentId: grok.id,
      enabled: false,
      defaultPolicy: 'auto_readonly',
      transport: 'http',
      url: 'https://mcp.linear.app/mcp',
      auth: 'bearer',
      headers: [],
    });

    const bearerKeyPayload = buildPresetServerPayload(linearBearerKeyPreset, { agentId: grok.id, existingNames: [] });
    expect(bearerKeyPayload).toEqual({
      name: 'linear',
      agentId: grok.id,
      enabled: false,
      defaultPolicy: 'auto_readonly',
      transport: 'http',
      url: 'https://mcp.linear.app/mcp',
      auth: 'bearer',
      headers: [],
      env: [{ name: 'LINEAR_API_KEY', secret: true }],
    });
    expect('value' in (bearerKeyPayload.env as Record<string, unknown>[])[0]).toBe(false);
  });

  it('derives connection status from installed servers for bearer and env-key Linear presets', () => {
    expect(connectionStatus(linearBearerPreset, [])).toBeUndefined();
    expect(connectionStatus(linearBearerPreset, [makeServer('linear')])).toBe('needs token (disabled)');
    expect(connectionStatus(linearBearerPreset, [{ ...makeServer('linear'), enabled: true, status: { state: 'ready' } }])).toBe('connected');
    expect(connectionStatus(linearBearerPreset, [{ ...makeServer('linear'), enabled: true, status: { state: 'needs_auth' } }])).toBe('needs_auth');
    expect(formatConnectorRow(linearBearerPreset, { installedCount: 1, status: 'connected' }).detail).toContain('connected');
    expect(connectionStatus(linearStdioPreset, [makeServer('linear')])).toBe('needs token (disabled)');
  });

  it('connects HTTP bearer Linear preset masked via generic c flow and supports install-then-connect', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, {
      connectorCatalog: { presets: [linearBearerPreset] },
      mcpServers: [makeServer('linear')],
      patchMcp: () => ({ id: 'srv-linear' }),
    });
    openConnectors(m, ctx);
    await settle(ctx);
    expect(view(m).toText()).toContain('c connect');
    update(m, { type: 'key', key: printable('c') }, ctx);
    type(m, ctx, API_KEY);
    const screen = view(m).toText();
    expect(screen).toContain('Bearer token / API key');
    expect(screen).toContain('approval');
    expect(screen).not.toContain(API_KEY);
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const patch = ctx.calls.find((c) => c.name === 'patchMcp');
    expect(patch?.args[0]).toBe('srv-linear');
    expect(patch?.args[1]).toEqual({ bearerToken: API_KEY, enabled: true });
    expect(m.toast?.text).toContain('Token saved for linear');
    const everything = JSON.stringify({ toasts: m.toast, screen: view(m).toText(), copied: ctx.copied });
    expect(everything).not.toContain(API_KEY);

    // Install-then-connect when Linear is not installed yet
    const mNew = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctxNew = fakeCtx(() => mNew, {
      connectorCatalog: { presets: [linearBearerPreset] },
      createMcp: () => ({ id: 'srv-linear-new', name: 'linear' }),
      patchMcp: () => ({ id: 'srv-linear-new' }),
    });
    openConnectors(mNew, ctxNew);
    await settle(ctxNew);
    update(mNew, { type: 'key', key: printable('c') }, ctxNew);
    const confirmText = view(mNew).toText();
    expect(confirmText).toContain('Install Linear and connect?');
    expect(confirmText).toContain('approval');
    update(mNew, { type: 'key', key: printable('y') }, ctxNew);
    await settle(ctxNew);
    expect(ctxNew.calls.find((c) => c.name === 'createMcp')?.args[0]).toMatchObject({
      name: 'linear',
      enabled: false,
      auth: 'bearer',
    });
    type(mNew, ctxNew, API_KEY);
    expect(view(mNew).toText()).not.toContain(API_KEY);
    update(mNew, { type: 'key', key: key('enter') }, ctxNew);
    await settle(ctxNew);
    expect(ctxNew.calls.find((c) => c.name === 'patchMcp')?.args).toEqual([
      'srv-linear-new',
      { bearerToken: API_KEY, enabled: true },
    ]);
    expect(mNew.toast?.text).toContain('Token saved for linear');
    expect(JSON.stringify({ toasts: mNew.toast, screen: view(mNew).toText(), copied: ctxNew.copied })).not.toContain(API_KEY);
  });

  it('connects Linear with LINEAR_API_KEY (both HTTP bearer and stdio) masked and never echoed', async () => {
    const mHttp = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctxHttp = fakeCtx(() => mHttp, {
      connectorCatalog: { presets: [linearBearerKeyPreset] },
      mcpServers: [makeServer('linear')],
      patchMcp: () => ({ id: 'srv-linear' }),
    });
    openConnectors(mHttp, ctxHttp);
    await settle(ctxHttp);
    update(mHttp, { type: 'key', key: printable('c') }, ctxHttp);
    type(mHttp, ctxHttp, API_KEY);
    const httpScreen = view(mHttp).toText();
    expect(httpScreen).toContain('LINEAR_API_KEY');
    expect(httpScreen).toContain('approval');
    expect(httpScreen).not.toContain(API_KEY);
    update(mHttp, { type: 'key', key: key('enter') }, ctxHttp);
    await settle(ctxHttp);
    expect(ctxHttp.calls.find((c) => c.name === 'patchMcp')?.args).toEqual([
      'srv-linear',
      {
        bearerToken: API_KEY,
        env: [{ name: 'LINEAR_API_KEY', value: API_KEY, secret: true }],
        enabled: true,
      },
    ]);
    expect(JSON.stringify({ toasts: mHttp.toast, screen: view(mHttp).toText(), copied: ctxHttp.copied })).not.toContain(API_KEY);

    const mStdio = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctxStdio = fakeCtx(() => mStdio, {
      connectorCatalog: { presets: [linearStdioPreset] },
      mcpServers: [makeServer('linear')],
      patchMcp: () => ({ id: 'srv-linear' }),
    });
    openConnectors(mStdio, ctxStdio);
    await settle(ctxStdio);
    update(mStdio, { type: 'key', key: printable('c') }, ctxStdio);
    type(mStdio, ctxStdio, API_KEY);
    const stdioScreen = view(mStdio).toText();
    expect(stdioScreen).toContain('LINEAR_API_KEY');
    expect(stdioScreen).not.toContain(API_KEY);
    update(mStdio, { type: 'key', key: key('enter') }, ctxStdio);
    await settle(ctxStdio);
    expect(ctxStdio.calls.find((c) => c.name === 'patchMcp')?.args).toEqual([
      'srv-linear',
      {
        env: [{ name: 'LINEAR_API_KEY', value: API_KEY, secret: true }],
        enabled: true,
      },
    ]);
    expect(JSON.stringify({ toasts: mStdio.toast, screen: view(mStdio).toText(), copied: ctxStdio.copied })).not.toContain(API_KEY);
  });

  it('redacts the Linear API key when the server echoes it in an error (bearer and env-key flows)', async () => {
    for (const preset of [linearBearerPreset, linearBearerKeyPreset]) {
      const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
      const ctx = fakeCtx(() => m, {
        connectorCatalog: { presets: [preset] },
        mcpServers: [makeServer('linear')],
        patchMcp: () => new ApiError(400, 'validation', `invalid api key ${API_KEY}`),
      });
      openConnectors(m, ctx);
      await settle(ctx);
      update(m, { type: 'key', key: printable('c') }, ctx);
      type(m, ctx, API_KEY);
      update(m, { type: 'key', key: key('enter') }, ctx);
      await settle(ctx);
      const out = view(m).toText();
      expect(out).toContain('[redacted]');
      expect(out).not.toContain(API_KEY);
      expect(JSON.stringify(m.toast)).not.toContain(API_KEY);
    }
  });

  it('install confirm and connect confirm carry write-approval note; old server (null/404) degrades gracefully on i and c', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, { connectorCatalog: { presets: [linearBearerPreset] } });
    openConnectors(m, ctx);
    await settle(ctx);
    update(m, { type: 'key', key: printable('i') }, ctx);
    const installConfirm = view(m).toText();
    expect(installConfirm).toContain('auth: bearer');
    expect(installConfirm).toContain('approval');
    update(m, { type: 'key', key: key('escape') }, ctx);

    update(m, { type: 'key', key: printable('c') }, ctx);
    const connectConfirm = view(m).toText();
    expect(connectConfirm).toContain('Install Linear and connect?');
    expect(connectConfirm).toContain('approval');
    update(m, { type: 'key', key: key('escape') }, ctx);

    const oldNull = fakeCtx(() => m);
    const base = oldNull.api;
    oldNull.api = new Proxy(base, { get: (t, prop) => (prop === 'connectorCatalog' ? () => Promise.resolve(null) : (t as any)[prop]) });
    update(m, { type: 'key', key: key('escape') }, oldNull);
    openConnectors(m, oldNull);
    await settle(oldNull);
    update(m, { type: 'key', key: printable('c') }, oldNull);
    expect(view(m).toText()).toContain('not available on this Maestro server');
    update(m, { type: 'key', key: printable('i') }, oldNull);
    expect(view(m).toText()).toContain('not available on this Maestro server');
    expect(oldNull.calls.some((c) => c.name === 'patchMcp' || c.name === 'createMcp')).toBe(false);

    const m404 = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const old404 = fakeCtx(() => m404, { connectorCatalog: () => new ApiError(404, 'http_404', 'Not Found') });
    openConnectors(m404, old404);
    await settle(old404);
    update(m404, { type: 'key', key: printable('c') }, old404);
    expect(view(m404).toText()).toContain('not available on this Maestro server');
    update(m404, { type: 'key', key: printable('i') }, old404);
    expect(view(m404).toText()).toContain('not available on this Maestro server');
    expect(old404.calls.some((c) => c.name === 'patchMcp' || c.name === 'createMcp')).toBe(false);
  });
});

describe('Notion connector slice 1 (catalog entry, connect, status, redaction)', () => {
  const TOKEN = 'notion-test-token-not-real';
  const notionAuthNote = 'Share only the pages and databases this bot should access with your Notion integration token.';
  const notionAutoReadonlyPreset: ConnectorPreset = {
    ...notionPreset,
    defaultPolicy: 'auto_readonly',
    authNote: notionAuthNote,
  };
  const type = (m: ReturnType<typeof onlineModel>, ctx: ReturnType<typeof fakeCtx>, text: string) => {
    for (const ch of text) update(m, { type: 'key', key: printable(ch) }, ctx);
  };

  it('matches the Maestro notion preset, builds disabled payload, and formats row/detail notes', () => {
    expect(notionPreset).toMatchObject({
      id: 'notion',
      name: 'Notion',
      defaultServerName: 'notion',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@notionhq/notion-mcp-server'],
      auth: 'none',
      requiredEnvKeys: ['NOTION_TOKEN'],
      scopes: ['read_content', 'update_content', 'insert_content'],
      risk: 'read-write',
      defaultPolicy: 'ask',
      docsUrl: 'https://developers.notion.com/docs/mcp',
    });

    const row = formatConnectorRow(notionPreset);
    expect(row.id).toBe('notion');
    expect(row.label).toBe('Notion');
    expect(row.tone).toBe('warn');
    expect(row.detail).toContain('stdio');
    expect(row.detail).toContain('1 secret');
    expect(row.detail).toContain('read-write');
    expect(row.detail).toContain('policy: ask');

    const detail = formatConnectorDetail(notionPreset, { status: 'needs token (disabled)' });
    expect(detail).toContain('read_content, update_content, insert_content');
    expect(detail).toContain('NOTION_TOKEN (write-only placeholder)');
    expect(detail).toContain(WRITE_APPROVAL_NOTE);
    expect(detail).toContain('Status:          needs token (disabled)');
    expect(detail).toContain(notionPreset.scopeNote);
    expect(detail).not.toContain(TOKEN);

    const autoDetail = formatConnectorDetail(notionAutoReadonlyPreset, { status: 'needs token (disabled)' });
    expect(autoDetail).toContain('Default policy:  auto_readonly');
    expect(autoDetail).toContain('Auth note');
    expect(autoDetail).toContain(notionAuthNote);
    expect(autoDetail).toContain(WRITE_APPROVAL_NOTE);

    const payload = buildPresetServerPayload(notionPreset, { agentId: grok.id, existingNames: [] });
    expect(payload).toEqual({
      name: 'notion',
      agentId: grok.id,
      enabled: false,
      defaultPolicy: 'ask',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@notionhq/notion-mcp-server'],
      env: [{ name: 'NOTION_TOKEN', secret: true }],
      auth: 'none',
    });
    expect('value' in (payload.env as Record<string, unknown>[])[0]).toBe(false);
  });

  it('derives connection status from installed servers and refreshes row status on scope cycle', async () => {
    expect(connectionStatus(notionPreset, [])).toBeUndefined();
    expect(connectionStatus(notionPreset, [makeServer('notion')])).toBe('needs token (disabled)');
    expect(connectionStatus(notionPreset, [{ ...makeServer('notion'), enabled: true, status: { state: 'ready' } }])).toBe('connected');
    expect(connectionStatus(notionPreset, [{ ...makeServer('notion'), enabled: true, status: { state: 'connected' } }])).toBe('connected');
    expect(connectionStatus(notionPreset, [{ ...makeServer('notion'), enabled: true, status: { state: 'needs_auth' } }])).toBe('needs_auth');
    expect(connectionStatus(notionPreset, [{ ...makeServer('notion'), enabled: true, status: { state: 'error' } }])).toBe('error');

    const row = formatConnectorRow(notionPreset, { installedCount: 1, status: 'connected' });
    expect(row.detail).toContain('installed');
    expect(row.detail).toContain('connected');

    const m = onlineModel([grok], { open: grok.id, cols: 120, rows: 24 });
    const ctx = fakeCtx(() => m, {
      connectorCatalog: { presets: [notionPreset] },
      mcpServers: [
        { ...makeServer('notion'), agentId: null, enabled: false },
        { ...makeServer('notion-2'), agentId: grok.id, enabled: true, status: { state: 'ready' } },
      ],
    });
    openConnectors(m, ctx);
    await settle(ctx);
    expect(view(m).toText()).toContain('needs token (disabled)');

    update(m, { type: 'key', key: printable('s') }, ctx);
    const scopedScreen = view(m).toText();
    expect(scopedScreen).toContain('scope: Grok');
    expect(scopedScreen).toContain('connected');
  });

  it('connects Notion masked via generic c flow (validation, existing server, and install-then-connect)', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, {
      connectorCatalog: { presets: [notionPreset] },
      mcpServers: [makeServer('notion')],
      patchMcp: () => ({ id: 'srv-notion' }),
    });
    openConnectors(m, ctx);
    await settle(ctx);
    expect(view(m).toText()).toContain('c connect');
    update(m, { type: 'key', key: printable('c') }, ctx);
    update(m, { type: 'key', key: key('enter') }, ctx);
    expect(view(m).toText()).toContain('Paste the token');
    expect(ctx.calls.some((c) => c.name === 'patchMcp')).toBe(false);

    type(m, ctx, TOKEN);
    const screen = view(m).toText();
    expect(screen).toContain('NOTION_TOKEN');
    expect(screen).toContain('approval');
    expect(screen).not.toContain(TOKEN);
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const patch = ctx.calls.find((c) => c.name === 'patchMcp');
    expect(patch?.args).toEqual([
      'srv-notion',
      { env: [{ name: 'NOTION_TOKEN', value: TOKEN, secret: true }], enabled: true },
    ]);
    expect(m.toast?.text).toContain('Token saved for notion');
    expect(JSON.stringify({ toasts: m.toast, screen: view(m).toText(), copied: ctx.copied })).not.toContain(TOKEN);

    // Install-then-connect when Notion is not installed yet
    const mNew = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctxNew = fakeCtx(() => mNew, {
      connectorCatalog: { presets: [notionPreset] },
      createMcp: () => ({ id: 'srv-notion-new', name: 'notion' }),
      patchMcp: () => ({ id: 'srv-notion-new' }),
    });
    openConnectors(mNew, ctxNew);
    await settle(ctxNew);
    update(mNew, { type: 'key', key: printable('c') }, ctxNew);
    const confirmText = view(mNew).toText();
    expect(confirmText).toContain('Install Notion and connect?');
    expect(confirmText).toContain('approval');
    update(mNew, { type: 'key', key: printable('y') }, ctxNew);
    await settle(ctxNew);
    const created = ctxNew.calls.find((c) => c.name === 'createMcp')?.args[0] as Record<string, unknown>;
    expect(created).toMatchObject({
      name: 'notion',
      enabled: false,
      transport: 'stdio',
      env: [{ name: 'NOTION_TOKEN', secret: true }],
    });
    expect('value' in (created.env as Record<string, unknown>[])[0]).toBe(false);
    type(mNew, ctxNew, TOKEN);
    expect(view(mNew).toText()).not.toContain(TOKEN);
    update(mNew, { type: 'key', key: key('enter') }, ctxNew);
    await settle(ctxNew);
    expect(ctxNew.calls.find((c) => c.name === 'patchMcp')?.args).toEqual([
      'srv-notion-new',
      { env: [{ name: 'NOTION_TOKEN', value: TOKEN, secret: true }], enabled: true },
    ]);
    expect(mNew.toast?.text).toContain('Token saved for notion');
    expect(JSON.stringify({ toasts: mNew.toast, screen: view(mNew).toText(), copied: ctxNew.copied })).not.toContain(TOKEN);
  });

  it('redacts the Notion token when the server echoes it in an error', async () => {
    expect(redactSecret(`bad ${TOKEN} and ${TOKEN}`, TOKEN)).toBe('bad [redacted] and [redacted]');
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, {
      connectorCatalog: { presets: [notionPreset] },
      mcpServers: [makeServer('notion')],
      patchMcp: () => new ApiError(400, 'validation', `invalid notion token ${TOKEN}`),
    });
    openConnectors(m, ctx);
    await settle(ctx);
    update(m, { type: 'key', key: printable('c') }, ctx);
    type(m, ctx, TOKEN);
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const out = view(m).toText();
    expect(out).toContain('[redacted]');
    expect(out).not.toContain(TOKEN);
    expect(JSON.stringify(m.toast)).not.toContain(TOKEN);
  });

  it('install and connect confirms carry write-approval note; old server (null/404) degrades gracefully', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m, { connectorCatalog: { presets: [notionPreset] } });
    openConnectors(m, ctx);
    await settle(ctx);
    update(m, { type: 'key', key: printable('i') }, ctx);
    const installConfirm = view(m).toText();
    expect(installConfirm).toContain('NOTION_TOKEN');
    expect(installConfirm).toContain('approval');
    update(m, { type: 'key', key: key('escape') }, ctx);

    update(m, { type: 'key', key: printable('c') }, ctx);
    const connectConfirm = view(m).toText();
    expect(connectConfirm).toContain('Install Notion and connect?');
    expect(connectConfirm).toContain('approval');
    update(m, { type: 'key', key: key('escape') }, ctx);

    const oldNull = fakeCtx(() => m);
    const base = oldNull.api;
    oldNull.api = new Proxy(base, { get: (t, prop) => (prop === 'connectorCatalog' ? () => Promise.resolve(null) : (t as any)[prop]) });
    update(m, { type: 'key', key: key('escape') }, oldNull);
    openConnectors(m, oldNull);
    await settle(oldNull);
    update(m, { type: 'key', key: printable('c') }, oldNull);
    expect(view(m).toText()).toContain('not available on this Maestro server');
    update(m, { type: 'key', key: printable('i') }, oldNull);
    expect(view(m).toText()).toContain('not available on this Maestro server');
    expect(oldNull.calls.some((c) => c.name === 'patchMcp' || c.name === 'createMcp')).toBe(false);

    const m404 = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const old404 = fakeCtx(() => m404, { connectorCatalog: () => new ApiError(404, 'http_404', 'Not Found') });
    openConnectors(m404, old404);
    await settle(old404);
    update(m404, { type: 'key', key: printable('c') }, old404);
    expect(view(m404).toText()).toContain('not available on this Maestro server');
    update(m404, { type: 'key', key: printable('i') }, old404);
    expect(view(m404).toText()).toContain('not available on this Maestro server');
    expect(old404.calls.some((c) => c.name === 'patchMcp' || c.name === 'createMcp')).toBe(false);

    const mPatch404 = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const oldPatch404 = fakeCtx(() => mPatch404, {
      connectorCatalog: { presets: [notionPreset] },
      mcpServers: [makeServer('notion')],
      patchMcp: () => new ApiError(404, 'http_404', `route missing ${TOKEN}`),
    });
    openConnectors(mPatch404, oldPatch404);
    await settle(oldPatch404);
    update(mPatch404, { type: 'key', key: printable('c') }, oldPatch404);
    type(mPatch404, oldPatch404, TOKEN);
    update(mPatch404, { type: 'key', key: key('enter') }, oldPatch404);
    await settle(oldPatch404);
    const errOut = view(mPatch404).toText();
    expect(errOut).toContain('not available on this Maestro server');
    expect(errOut).not.toContain(TOKEN);
  });
});
