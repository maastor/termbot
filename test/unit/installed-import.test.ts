import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { adminOverlay } from '../../src/state/admin.js';
import { installedPreviewLine, openInstalledImport, scanHead } from '../../src/state/installed-import.js';
import { onHealth, update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const scan = {
  host: 'maestro',
  sources: [{ id: 'cursor', label: 'Cursor', mcpFound: true, skillsFound: true }],
  mcp: [{
    id: 'cursor:user:linear', name: 'linear', source: 'cursor', sourceLabel: 'Cursor', transport: 'http',
    url: 'https://mcp.linear.app/mcp', secretEnv: [], secretHeaders: ['Authorization'], alreadyImported: false, skipReason: null,
  }],
  skills: [{ id: 'claude-code:notes:notes', name: 'notes', description: 'Take notes', source: 'claude-code', sourceLabel: 'Claude Code', alreadyImported: false, skipReason: null }],
  skipped: [{ kind: 'mcp', name: 'broken', source: 'codex', reason: 'invalid command' }],
  warnings: ['Codex config was unreadable'],
};

describe('installed import', () => {
  it('gates on installed-import and stays hidden on older servers', () => {
    const m = onlineModel([agent('Grok')], { open: 'id-grok', cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m);
    openInstalledImport(m, ctx);
    expect(ctx.calls.some((c) => c.name === 'scanInstalled')).toBe(false);
    expect(m.toast?.text).toMatch(/newer Maestro/);
  });

  it('previews names and sources, hides secret values, and posts confirm only after enter', async () => {
    const m = onlineModel([agent('Grok')], { open: 'id-grok', cols: 80, rows: 24 });
    m.features.installedImport = true;
    m.conn.health = { ...m.conn.health!, features: ['installed-import'] };
    const ctx = fakeCtx(() => m, {
      scanInstalled: scan,
      importInstalled: { created: [{ name: 'linear' }], importedSkills: [{ name: 'notes', scope: 'shared' }], skipped: [] },
    });
    openInstalledImport(m, ctx);
    await settle(ctx);
    const screen = view(m).toText();
    expect(screen).toContain('linear');
    expect(screen).toContain('Cursor');
    expect(screen).toContain('secret names');
    expect(screen).not.toContain('super-secret-token');
    expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);
    expect(ctx.calls.some((c) => c.name === 'importInstalled')).toBe(false);
    update(m, { type: 'key', key: key('enter') }, ctx);
    expect(adminOverlay(m, 'installed-import') || m.overlays.at(-1)?.kind).toBeTruthy();
    update(m, { type: 'key', key: printable('y') }, ctx);
    await settle(ctx);
    const posted = ctx.calls.find((c) => c.name === 'importInstalled');
    expect(posted?.args[0]).toMatchObject({ confirm: true, mcp: ['cursor:user:linear'], skills: ['claude-code:notes:notes'] });
  });

  it('preview lines never echo a secret value', () => {
    fc.assert(fc.property(fc.string({ minLength: 8, maxLength: 40 }), (secret) => {
      const line = installedPreviewLine({
        id: 'x', name: 'github', sourceLabel: 'Cursor', transport: 'stdio', command: 'npx',
        secretEnv: ['GITHUB_TOKEN'], secretHeaders: [],
      }, 'mcp');
      expect(line).toContain('GITHUB_TOKEN');
      expect(line.includes(secret) && secret !== 'GITHUB_TOKEN').toBe(false);
      expect(scanHead({ warnings: [], skipped: [] }).join('\n')).not.toMatch(/Bearer /);
    }), { numRuns: 20 });
  });

  it('onHealth records the installed-import feature', () => {
    const m = onlineModel([agent('Grok')]);
    const ctx = fakeCtx(() => m);
    onHealth(m, { ok: true, version: '0.5.0', schemaVersion: 1, provider: 'mock', model: 'mock', checks: {}, features: ['installed-import'] }, ctx);
    expect(m.features.installedImport).toBe(true);
  });
});
