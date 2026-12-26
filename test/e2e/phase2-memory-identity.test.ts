/**
 * Real-server PTY E2E for Phase 2 Slice 3:
 * - Memory recall toggle, per-bot Memory Upkeep schedule, MEMORY.md export/import (dry-run + confirm)
 * - Identity extras: shared USER.md editor + 409 conflict flow, revision history view/restore, approval policy
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEYS, type Pty } from '../harness/pty.js';
import { serverAvailable } from '../harness/server.js';
import { launch, type Launch } from './env.js';

const run = serverAvailable() && process.platform !== 'win32' ? describe : describe.skip;

run('e2e: phase2 slice 3 (memory ops + identity extras)', () => {
  let L: Launch;
  let p: Pty;
  let id = '';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-p2-s3-'));
  const editor = path.join(dir, 'ed.sh');

  fs.writeFileSync(editor, `#!/bin/sh
if [ -f "${dir}/race-user" ]; then rm -f "${dir}/race-user"; curl -s -o /dev/null -X PUT -H 'x-maestro: 1' -H 'content-type: application/json' -d '{"content":"Server updated USER.md"}' "$EDIT_URL/api/identity/user"; fi
printf '\\nUser prefers metric units.\\n' >> "$1"
`, { mode: 0o755 });

  const api = <T>(method: string, route: string, body?: unknown) => L.api<T>(method, route, body);
  const openBot = async () => {
    await p.keys(KEYS.esc, KEYS.esc, '/');
    await p.type('Nova');
    await p.keys(KEYS.enter);
    await p.waitFor('Message Nova');
    await p.keys(KEYS.esc, KEYS.tab);
  };

  beforeAll(async () => {
    L = await launch({
      agents: [{ name: 'Nova', avatar: '✨', title: 'Ops bot' }],
      pty: { cols: 120, rows: 36, env: { EDITOR: editor, VISUAL: editor } },
    });
    p = L.pty;
    id = (await api<{ id: string; name: string }[]>('GET', '/api/agents')).find((a) => a.name === 'Nova')!.id;
    fs.writeFileSync(editor, fs.readFileSync(editor, 'utf8').replace('#!/bin/sh\n', `#!/bin/sh\nEDIT_URL=${L.url}\n`));
    await p.waitFor('Nova');
    await openBot();
  });

  afterAll(async () => {
    await L?.done();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('memory: toggles recall, configures upkeep schedule, exports and imports MEMORY.md with dry-run confirm', async () => {
    await api('POST', '/api/memory', { content: 'Deployment window is Tuesdays', type: 'fact', agentId: id });
    await p.keys('5');
    await p.waitFor('Deployment window is Tuesdays');

    // Toggle recall with R
    await p.keys('R');
    await p.waitFor('Automatic memory recall is now off.');
    const settings1 = await api<{ recall: boolean }>('GET', '/api/memory/settings');
    expect(settings1.recall).toBe(false);

    // Open Memory Upkeep with u
    await p.keys('u');
    await p.waitFor('Memory upkeep · Nova');
    await p.waitFor('Automatic memory recall: off');
    // Toggle recall back on via enter
    await p.keys(KEYS.enter);
    await p.waitFor('Automatic memory recall is now on.');
    // Edit upkeep schedule
    await p.keys(KEYS.down, KEYS.enter);
    await p.waitFor('Upkeep schedule · Nova');
    await p.keys(KEYS.backspace, 'y', KEYS.tab);
    for (let i = 0; i < 6; i++) await p.keys(KEYS.backspace);
    await p.type('04:15');
    await p.keys(KEYS.enter);
    await p.waitFor('Upkeep scheduled at 04:15.');
    const upkeep = await api<{ config: { enabled: boolean; time: string } }>('GET', `/api/agents/${id}/memory-upkeep`);
    expect(upkeep.config.enabled).toBe(true);
    expect(upkeep.config.time).toBe('04:15');
    await p.keys(KEYS.esc);

    // Export MEMORY.md with E
    const exportPath = path.join(dir, 'exported-memory.md');
    await p.keys('E');
    await p.waitFor('Export MEMORY.md');
    for (let i = 0; i < 30; i++) await p.keys(KEYS.backspace);
    await p.type(exportPath);
    await p.keys(KEYS.enter);
    await p.waitFor('exported-memory.md', 10_000);
    expect(fs.existsSync(exportPath)).toBe(true);
    expect(fs.readFileSync(exportPath, 'utf8')).toContain('Deployment window is Tuesdays');

    // Import MEMORY.md with I (dry-run confirm -> yes)
    const importPath = path.join(dir, 'import-memory.md');
    fs.writeFileSync(importPath, '# Memory\n\n## Facts\n- Staging URL is https://staging.local\n');
    await p.keys('I');
    await p.waitFor('Import MEMORY.md');
    await p.type(importPath);
    await p.keys(KEYS.enter);
    await p.waitFor('Import import-memory.md?');
    await p.waitFor('Parsed: 1');
    await p.keys('y');
    await p.waitFor('Imported 1 memories', 10_000);
    const allMem = await api<{ content: string }[]>('GET', `/api/memory?agentId=${id}`);
    expect(allMem.some((m) => m.content.includes('Staging URL is https://staging.local'))).toBe(true);
  });

  it('identity extras: edits shared USER.md with 409 conflict, browses/restores history, sets approval policy', async () => {
    await p.keys('9');
    await p.waitFor('Shared USER.md');
    await p.waitFor('Self-edit approval');

    // Edit SOUL.md twice via API to ensure history exists, then browse history with h
    await api('PUT', `/api/agents/${id}/identity/SOUL.md`, { content: 'Version one soul' });
    await api('PUT', `/api/agents/${id}/identity/SOUL.md`, { content: 'Version two soul' });
    await p.waitFor('Version two soul');
    await p.keys('h');
    await p.waitFor('History · SOUL.md');
    await p.waitFor(' B · v');
    expect(p.screen()).not.toContain('NaN');
    await p.keys(KEYS.enter);
    await p.waitFor('Version one soul');
    await p.keys(KEYS.esc);
    // Restore version one
    await p.keys('R');
    await p.waitFor('Restore SOUL.md?');
    await p.keys('y');
    await p.waitFor('SOUL.md saved.');
    const restored = await api<{ content: string }>('GET', `/api/agents/${id}/identity/SOUL.md`);
    expect(restored.content).toBe('Version one soul');
    await p.keys(KEYS.esc);

    // Edit shared USER.md via palette with a 409 conflict race
    await api('PUT', '/api/identity/user', { content: 'Initial USER.md' });
    fs.writeFileSync(path.join(dir, 'race-user'), '');
    await p.keys(':');
    await p.waitFor('Commands');
    await p.type('Edit shared USER.md');
    await p.keys(KEYS.enter);
    await p.waitFor('Shared USER.md changed on the server', 10_000);
    await p.keys(KEYS.down, KEYS.enter); // Keep mine
    await p.waitFor('Shared USER.md saved.', 10_000);
    const su = await api<{ content: string }>('GET', '/api/identity/user');
    expect(su.content).toContain('User prefers metric units.');

    // Change approval policy via palette
    await p.keys(':');
    await p.waitFor('Commands');
    await p.type('Identity edit approval policy');
    await p.keys(KEYS.enter);
    await p.waitFor('Identity self-edit approval policy');
    await p.keys(KEYS.down, KEYS.enter); // 'all'
    await p.waitFor('Identity edit approval set to "all".');
    const pol = await api<{ identityEditApproval: string }>('GET', '/api/identity/settings');
    expect(pol.identityEditApproval).toBe('all');
  });
});
