import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import type { VaultAuditEntry, VaultCredentialView, VaultGrantView, VaultSummary } from '../../src/api/types.js';
import { commands } from '../../src/state/commands.js';
import { termbotSlashCommands } from '../../src/state/composer.js';
import {
  formatExpiry,
  formatVaultCredentialDetail,
  formatVaultCredentialRow,
  openVaults,
} from '../../src/state/vaults.js';
import { act, update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const grok = agent('Grok');

const sampleSummary: VaultSummary = {
  backend: 'secrets.json',
  vaults: ['default', 'prod'],
};

const sampleCreds: VaultCredentialView[] = [
  {
    id: 'cred-1',
    vault: 'default',
    name: 'GITHUB_TOKEN',
    label: 'GitHub PAT',
    origin: 'https://api.github.com',
    description: 'Read-only repo token',
    expiresAt: NOW + 86_400_000 * 30,
    status: 'active',
    createdAt: NOW - 86_400_000 * 5,
    updatedAt: NOW - 3_600_000,
    grantCount: 1,
  },
  {
    id: 'cred-2',
    vault: 'prod',
    name: 'STRIPE_KEY',
    label: 'STRIPE_KEY',
    origin: 'https://api.stripe.com',
    description: '',
    expiresAt: NOW - 60_000,
    status: 'expired',
    createdAt: NOW - 86_400_000 * 10,
    updatedAt: NOW - 86_400_000 * 2,
    grantCount: 0,
  },
];

const sampleGrants: VaultGrantView[] = [
  {
    id: 'gr-1',
    credentialId: 'cred-1',
    credentialName: 'GITHUB_TOKEN',
    vault: 'default',
    scopeKind: 'bot',
    scopeId: grok.id,
    scopeName: 'Grok',
    grantedBy: 'owner',
    createdAt: NOW - 86_400_000,
    expiresAt: null,
    revokedAt: null,
    status: 'active',
  },
];

const sampleAudit: VaultAuditEntry[] = [
  {
    id: 'au-1',
    ts: NOW - 30_000,
    action: 'access_allowed',
    credentialId: 'cred-1',
    credentialName: 'GITHUB_TOKEN',
    vault: 'default',
    grantId: 'gr-1',
    actorKind: 'bot',
    actorId: grok.id,
    targetOrigin: 'https://api.github.com',
    reason: null,
    meta: null,
  },
];

describe('Api vault methods & absent-endpoint handling', () => {
  function mockFetch(routes: Record<string, { status: number; body: unknown }>) {
    const seen: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const u = new URL(url);
      seen.push(u.pathname + u.search);
      const hit = routes[u.pathname] ?? { status: 404, body: { error: 'Not found' } };
      return new Response(JSON.stringify(hit.body), {
        status: hit.status,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    return { fetchImpl, seen };
  }

  it('calls summary, credentials, grants, and audit endpoints with query params', async () => {
    const { fetchImpl, seen } = mockFetch({
      '/api/vault': { status: 200, body: sampleSummary },
      '/api/vault/credentials': { status: 200, body: sampleCreds },
      '/api/vault/grants': { status: 200, body: sampleGrants },
      '/api/vault/audit': { status: 200, body: sampleAudit },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });

    expect(await api.vaultSummary()).toEqual(sampleSummary);
    expect(await api.vaultCredentials({ vault: 'prod' })).toEqual(sampleCreds);
    expect(await api.vaultCredentials()).toEqual(sampleCreds);
    expect(await api.vaultGrants({ credentialId: 'cred-1', includeRevoked: true })).toEqual(sampleGrants);
    expect(await api.vaultAudit({ credentialId: 'cred-1', limit: 20 })).toEqual(sampleAudit);
    expect(seen).toEqual([
      '/api/vault',
      '/api/vault/credentials?vault=prod',
      '/api/vault/credentials',
      '/api/vault/grants?credentialId=cred-1&includeRevoked=1',
      '/api/vault/audit?credentialId=cred-1&limit=20',
    ]);
  });

  it('unwraps wrapped responses for credentials, grants, and audit', async () => {
    const { fetchImpl } = mockFetch({
      '/api/vault/credentials': { status: 200, body: { credentials: [sampleCreds[0]] } },
      '/api/vault/grants': { status: 200, body: { grants: sampleGrants } },
      '/api/vault/audit': { status: 200, body: { entries: sampleAudit } },
    });
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl });
    expect(await api.vaultCredentials()).toEqual([sampleCreds[0]]);
    expect(await api.vaultGrants()).toEqual(sampleGrants);
    expect(await api.vaultAudit()).toEqual(sampleAudit);
  });

  it('returns null on 404/405 and propagates 500 errors', async () => {
    const missing = mockFetch({ '/api/vault': { status: 405, body: { error: 'Method not allowed' } } });
    const apiMissing = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: missing.fetchImpl });
    expect(await apiMissing.vaultSummary()).toBeNull();
    expect(await apiMissing.vaultCredentials()).toBeNull();
    expect(await apiMissing.vaultGrants()).toBeNull();
    expect(await apiMissing.vaultAudit()).toBeNull();

    const fail = mockFetch({
      '/api/vault': { status: 500, body: { error: 'Vault boom' } },
      '/api/vault/credentials': { status: 500, body: { error: 'Creds boom' } },
      '/api/vault/grants': { status: 500, body: { error: 'Grants boom' } },
      '/api/vault/audit': { status: 500, body: { error: 'Audit boom' } },
    });
    const apiFail = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: fail.fetchImpl });
    await expect(apiFail.vaultSummary()).rejects.toThrow('Vault boom');
    await expect(apiFail.vaultCredentials()).rejects.toThrow('Creds boom');
    await expect(apiFail.vaultGrants()).rejects.toThrow('Grants boom');
    await expect(apiFail.vaultAudit()).rejects.toThrow('Audit boom');
  });
});

describe('credential vault formatting', () => {
  it('formats expiry, active/expired rows, and credential detail', () => {
    expect(formatExpiry(null, NOW)).toBe('never');
    expect(formatExpiry(NOW - 60_000, NOW)).toContain('expired');

    const activeRow = formatVaultCredentialRow(sampleCreds[0], NOW);
    expect(activeRow.label).toBe('default/GITHUB_TOKEN');
    expect(activeRow.tone).toBe('ok');
    expect(activeRow.detail).toContain('GitHub PAT');
    expect(activeRow.detail).toContain('https://api.github.com');
    expect(activeRow.detail).toContain('1 grant');
    expect(activeRow.detail).toContain('active');

    const expiredRow = formatVaultCredentialRow(sampleCreds[1], NOW);
    expect(expiredRow.label).toBe('prod/STRIPE_KEY');
    expect(expiredRow.tone).toBe('err');
    expect(expiredRow.detail).toContain('expired');
    expect(expiredRow.detail).not.toContain('STRIPE_KEY ·');

    const detail = formatVaultCredentialDetail(sampleCreds[0], {
      now: NOW,
      backend: 'secrets.json',
      grants: sampleGrants,
      audit: sampleAudit,
    });
    expect(detail).toContain('Vault:          default');
    expect(detail).toContain('Name:           GITHUB_TOKEN');
    expect(detail).toContain('Backend:        secrets.json');
    expect(detail).toContain('strictly write-only');
    expect(detail).toContain('Grants (1)');
    expect(detail).toContain('bot:Grok [active]');
    expect(detail).toContain('Recent audit (1)');
    expect(detail).toContain('access_allowed');
  });
});

describe('credential vaults overlay & commands', () => {
  it('registers vaults in command palette and slash commands, opens via /vaults, inspects grants+audit, copies, and cycles vault filter', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    expect(commands(m).some((c) => c.id === 'vaults')).toBe(true);
    expect(termbotSlashCommands().some((c) => c.name === 'vaults')).toBe(true);

    const ctx = fakeCtx(() => m, {
      vaultSummary: sampleSummary,
      vaultCredentials: sampleCreds,
      vaultGrants: sampleGrants,
      vaultAudit: sampleAudit,
    });
    m.input = { text: '/vaults', cursor: 7 };
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);

    const screen = view(m).toText();
    expect(screen).toContain('Credential vaults');
    expect(screen).toContain('default/GITHUB_TOKEN');
    expect(screen).toContain('prod/STRIPE_KEY');
    expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);

    // Inspect first credential with Enter -> loads grants + audit
    update(m, { type: 'key', key: key('enter') }, ctx);
    await settle(ctx);
    const detailScreen = view(m).toText();
    expect(detailScreen).toContain('GITHUB_TOKEN');
    expect(detailScreen).toContain('bot:Grok');
    expect(ctx.calls.find((c) => c.name === 'vaultGrants')?.args[0]).toEqual({ credentialId: 'cred-1', includeRevoked: true });
    expect(ctx.calls.find((c) => c.name === 'vaultAudit')?.args[0]).toEqual({ credentialId: 'cred-1', limit: 20 });
    // Scroll to bottom of detail overlay to verify audit section
    update(m, { type: 'key', key: key('end') }, ctx);
    expect(view(m).toText()).toContain('access_allowed');

    // Close detail, copy with y, cycle vault filter with v
    update(m, { type: 'key', key: key('escape') }, ctx);
    update(m, { type: 'key', key: printable('y') }, ctx);
    expect(ctx.copied.at(-1)).toContain('Name:           GITHUB_TOKEN');

    update(m, { type: 'key', key: printable('v') }, ctx);
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'vaultCredentials').at(-1)?.args[0]).toEqual({ vault: 'default' });
  });

  it('degrades gracefully when vault endpoints are absent (null or 404) and displays 500 errors', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctxNull = fakeCtx(() => m);
    const origApi = ctxNull.api;
    ctxNull.api = new Proxy(origApi, {
      get(target, prop) {
        if (prop === 'vaultSummary' || prop === 'vaultCredentials') {
          return () => {
            const p = Promise.resolve(null);
            ctxNull.pending.push(p);
            return p;
          };
        }
        return (target as unknown as Record<PropertyKey, unknown>)[prop];
      },
    });
    act(m, 'vaults', ctxNull);
    await settle(ctxNull);

    const screen = view(m).toText();
    expect(screen).toContain('Credential vaults are not available');
    expect(screen).toContain('Endpoint unavailable');
    expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);

    update(m, { type: 'key', key: key('escape') }, ctxNull);
    expect(m.overlays).toHaveLength(0);

    const ctx404 = fakeCtx(() => m, {
      vaultSummary: () => new ApiError(404, 'http_404', 'Not Found'),
      vaultCredentials: () => new ApiError(404, 'http_404', 'Not Found'),
    });
    openVaults(m, ctx404);
    await settle(ctx404);
    expect(view(m).toText()).toContain('Endpoint unavailable');

    const ctx500 = fakeCtx(() => m, {
      vaultSummary: sampleSummary,
      vaultCredentials: () => new ApiError(500, 'http_500', 'Vault DB offline'),
    });
    openVaults(m, ctx500);
    await settle(ctx500);
    expect(view(m).toText()).toContain('Vault DB offline');
  });
});
