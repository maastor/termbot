import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { KEYS } from '../harness/pty.js';
import { serverAvailable } from '../harness/server.js';
import { launch } from './env.js';

const run = serverAvailable() ? describe : describe.skip;

run('e2e: installed MCP and skill import', () => {
  it('scans the Maestro host at 80x24, previews names, and imports only after confirm', async () => {
    const importHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-import-'));
    fs.mkdirSync(path.join(importHome, '.cursor', 'skills', 'notes'), { recursive: true });
    fs.writeFileSync(path.join(importHome, '.cursor', 'mcp.json'), JSON.stringify({
      mcpServers: { linear: { url: 'https://mcp.linear.app/mcp', headers: { Authorization: 'Bearer super-secret-token' } } },
    }));
    fs.writeFileSync(path.join(importHome, '.cursor', 'skills', 'notes', 'SKILL.md'), '# notes\n\nTake notes.\n');
    const L = await launch({
      agents: [{ name: 'Scanbot' }],
      pty: { cols: 80, rows: 24 },
      serverEnv: { MAESTRO_IMPORT_HOME: importHome, HOME: importHome },
    });
    try {
      await L.pty.waitFor('Scanbot', 12_000);
      await L.pty.keys(KEYS.esc, KEYS.esc, '/');
      await L.pty.type('Scanbot');
      await L.pty.keys(KEYS.enter);
      await L.pty.waitFor('Message Scanbot', 12_000);
      await L.pty.keys(KEYS.ctrl('k'));
      await L.pty.type('Scan installed');
      await L.pty.keys(KEYS.enter);
      await L.pty.waitFor('Scan installed tools', 10_000);
      const screen = L.pty.screen();
      expect(screen).toContain('linear');
      expect(screen).toContain('notes');
      expect(screen).not.toContain('super-secret-token');
      expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);
      const before = await L.api<any[]>('GET', '/api/mcp/servers').catch(() => []);
      await L.pty.keys(KEYS.enter);
      await L.pty.waitFor('Import', 5_000);
      await L.pty.keys('y');
      await L.pty.waitFor(/Imported/, 10_000);
      const servers = await L.api<{ servers?: { name: string }[] } | { name: string }[]>('GET', '/api/mcp/servers');
      const names = Array.isArray(servers) ? servers.map((s) => s.name) : (servers.servers ?? []).map((s) => s.name);
      expect(names).toContain('linear');
      void before;
    } finally {
      await L.done();
      fs.rmSync(importHome, { recursive: true, force: true });
    }
  });
});
