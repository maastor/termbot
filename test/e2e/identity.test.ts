/**
 * Bot identity against the real Maestro (feature-detected): identity files edited in $EDITOR with the
 * server's conflict check, typed memory, per-bot vs shared skills, and templates. On a server without
 * identity, the same suite checks that none of it shows up.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEYS, type Pty } from '../harness/pty.js';
import { serverAvailable } from '../harness/server.js';
import { launch, sleep, type Launch } from './env.js';

const run = serverAvailable() && process.platform !== 'win32' ? describe : describe.skip;

run('e2e: bot identity', () => {
  let L: Launch; let p: Pty; let id = ''; let has = false;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-ed-'));
  const editor = path.join(dir, 'ed.sh');
  // $EDITOR: optionally lets "the bot" change the file on the server first (EDIT_RACE=1), then appends a line
  fs.writeFileSync(editor, `#!/bin/sh
if [ -f "${dir}/race" ]; then rm -f "${dir}/race"; curl -s -o /dev/null -X PUT -H 'x-maestro: 1' -H 'content-type: application/json' -d '{"content":"The bot rewrote its soul."}' "$EDIT_URL/api/agents/$EDIT_ID/identity/SOUL.md"; fi
printf '\\nAlways answer in one line.\\n' >> "$1"
`, { mode: 0o755 });
  const api = <T>(method: string, p: string, body?: unknown) => L.api<T>(method, p, body);
  const open = async () => { await p.keys(KEYS.esc, KEYS.esc, '/'); await p.type('Shopping'); await p.keys(KEYS.enter); await p.waitFor('Message Shopping'); await p.keys(KEYS.esc, KEYS.tab); };

  beforeAll(async () => {
    L = await launch({ agents: [{ name: 'Shopping', avatar: '🛍️', title: 'Finds the best price' }], pty: { cols: 150, rows: 44, env: { EDITOR: editor, VISUAL: editor } } });
    p = L.pty;
    id = (await api<{ id: string; name: string }[]>('GET', '/api/agents')).find((a) => a.name === 'Shopping')!.id;
    has = await fetch(`${L.url}/api/templates`).then((r) => r.ok);
    // the pty is already running, so the editor script gets the server URL and bot id written into it
    fs.writeFileSync(editor, fs.readFileSync(editor, 'utf8').replace('#!/bin/sh\n', `#!/bin/sh\nEDIT_URL=${L.url}; EDIT_ID=${id}\n`));
    await p.waitFor('Shopping');
  });
  afterAll(async () => { await L?.done(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('9 opens the identity view; e edits SOUL.md in $EDITOR and the server has it', async (t) => {
    if (!has) return t.skip();
    await open();
    await p.keys('9');
    await p.waitFor(/SOUL\.md\s+Soul/);
    const s = p.screen();
    expect(s).toContain('9 Identity');
    expect(s).toMatch(/AGENTS\.md\s+Operating rules/);
    expect(s).toContain('System prompt');
    await p.keys('e');
    await p.waitFor('SOUL.md saved', 10_000);
    const f = await api<{ content: string }>('GET', `/api/agents/${id}/identity/SOUL.md`);
    expect(f.content).toMatch(/Always answer in one line\.\n$/);
    await p.keys('p');
    await p.waitFor(/System prompt · [\d,]+ chars/);
    expect(p.screen()).toContain('Always answer in one line.');
    await p.keys(KEYS.esc);
  });

  it('a change on the server while editing is a conflict: Keep mine saves over it, nothing is lost silently', async (t) => {
    if (!has) return t.skip();
    fs.writeFileSync(path.join(dir, 'race'), '');
    await p.keys('e');
    await p.waitFor('SOUL.md changed on the server', 10_000);
    expect(p.screen()).toMatch(/Merge in \$EDITOR[\s\S]*Keep mine[\s\S]*Load theirs/);
    await p.keys(KEYS.down, KEYS.enter); // Keep mine
    await p.waitFor('SOUL.md saved', 10_000);
    const f = await api<{ content: string }>('GET', `/api/agents/${id}/identity/SOUL.md`);
    expect(f.content).not.toContain('The bot rewrote its soul.');
    expect(f.content.match(/Always answer in one line/g)?.length).toBe(2);
    const hist = await api<unknown[]>('GET', `/api/agents/${id}/identity/SOUL.md/history`);
    expect(hist.length).toBeGreaterThanOrEqual(2); // the bot's version is in the history
  });

  it('memory: type badges, f filters by type, t changes the type on the server', async (t) => {
    if (!has) return t.skip();
    await api('POST', '/api/memory', { content: 'Max prefers window seats', type: 'preference', agentId: null });
    await api('POST', '/api/memory', { content: 'Trip to Lisbon in March', type: 'workstream', agentId: id });
    await p.keys('4');
    await p.waitFor(/preference\s+Max prefers window seats/);
    expect(p.screen()).toMatch(/workstream\s+Trip to Lisbon in March\s+Shopping/);
    await p.keys('f', 'f'); // preference
    await p.waitFor('Memory · preference');
    expect(p.screen()).not.toContain('Trip to Lisbon');
    await p.keys('t');
    await p.waitFor('Memory type');
    await p.keys(KEYS.up, KEYS.enter); // preference → fact
    await p.waitFor('Now a fact.');
    const all = await api<{ content: string; type: string }[]>('GET', '/api/memory');
    expect(all.find((x) => x.content.startsWith('Max prefers'))?.type).toBe('fact');
    await p.keys('f', 'f', 'f', 'f'); // back to all
  });

  it('skills: the bot\'s own vs shared, and space switches a shared one off for this bot only', async (t) => {
    if (!has) return t.skip();
    await open();
    await api('PUT', `/api/agents/${id}/skills/price-check`, { description: 'Compare prices', body: '# Price check' });
    await p.keys('5');
    await p.waitFor(/price-check\s+this bot/);
    const shared = (await api<{ name: string; scope: string; enabled: boolean }[]>('GET', `/api/agents/${id}/skills`)).filter((s) => s.scope === 'shared');
    expect(shared.length).toBeGreaterThan(0);
    // select the first shared skill and switch it off
    const rows = p.screen().split('\n');
    const firstShared = rows.findIndex((l) => new RegExp(`${shared[0].name}\\s+shared`).test(l));
    const firstRow = rows.findIndex((l) => /[◆#] \S+\s+(this bot|shared)/.test(l));
    for (let i = 0; i < firstShared - firstRow; i++) await p.keys(KEYS.down);
    await p.keys(' ');
    await p.waitFor(`${shared[0].name} is off for this bot`);
    await p.waitFor(new RegExp(`${shared[0].name}\\s+shared · off`));
    const after = await api<{ name: string; enabled: boolean }[]>('GET', `/api/agents/${id}/skills`);
    expect(after.find((s) => s.name === shared[0].name)?.enabled).toBe(false);
    const other = (await api<{ id: string }[]>('GET', '/api/agents')).find((a) => a.id !== id)!;
    const unaffected = await api<{ name: string; enabled: boolean }[]>('GET', `/api/agents/${other.id}/skills`);
    expect(unaffected.find((s) => s.name === shared[0].name)?.enabled).toBe(true);
  });

  it('n on the bot list starts from a template', async (t) => {
    if (!has) return t.skip();
    await p.keys(KEYS.esc, KEYS.esc, KEYS.esc);
    await p.waitFor('enter open');
    await p.keys('n');
    await p.waitFor('New bot: start from a template');
    const s = p.screen();
    expect(s).toContain('Blank bot');
    expect(s).toMatch(/Coder/);
    const items = s.split('\n').filter((l) => /Blank bot|Assistant|Coder|Researcher|Writer|Trading/.test(l));
    const coder = items.findIndex((l) => l.includes('Coder'));
    for (let i = 0; i < coder; i++) await p.keys(KEYS.down);
    await p.keys(KEYS.enter);
    await p.waitFor('New Coder');
    await p.keys(KEYS.ctrl('u')); await p.type('Debugger'); await p.keys(KEYS.enter);
    await p.waitFor(/Created Debugger from Coder|Message Debugger/, 10_000);
    const bots = await api<{ id: string; name: string }[]>('GET', '/api/agents');
    const d = bots.find((b) => b.name === 'Debugger');
    expect(d).toBeTruthy();
    const soul = await api<{ content: string }>('GET', `/api/agents/${d!.id}/identity/SOUL.md`);
    expect(soul.content.length).toBeGreaterThan(20);
  });

  it('a server without identity shows none of it', async (t) => {
    if (has) return t.skip();
    await open();
    await sleep(500);
    expect(p.screen()).not.toContain('Identity');
    await p.keys('9');
    await p.waitFor('no bot identity files');
    await p.keys(KEYS.esc, KEYS.esc, KEYS.esc, 'n');
    await p.waitFor('New bot');
    expect(p.screen()).not.toContain('start from a template');
    await p.keys(KEYS.esc);
  });
});
