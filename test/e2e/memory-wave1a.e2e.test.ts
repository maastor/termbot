/**
 * Real-server PTY E2E for Phase 5 Wave 1A (`MT-18`):
 * - `4 Memory` budget gauge bar at 80x24 and 120x36
 * - `u` Upkeep -> `R` run -> `a` apply -> `z` undo journal rollback
 * - `7 Settings` embedding mode privacy confirmation
 * - Chat recalled-notes pill + `e` inline expand
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEYS, sleep, type Pty } from '../harness/pty.js';
import { serverAvailable } from '../harness/server.js';
import { launch, type Launch } from './env.js';

const run = serverAvailable() && process.platform !== 'win32' ? describe : describe.skip;

run('e2e: phase5 wave 1a (hybrid memory, budget gauge, undo journal, cloud consent)', () => {
  let L: Launch;
  let p: Pty;
  let id = '';
  const DAY = 86_400_000;

  const api = <T>(method: string, route: string, body?: unknown) => L.api<T>(method, route, body);
  const openBot = async () => {
    await p.keys(KEYS.esc, KEYS.esc, '/');
    await p.type('Nova');
    await p.keys(KEYS.enter);
    await p.waitFor('Message Nova');
  };

  beforeAll(async () => {
    L = await launch({
      agents: [{ name: 'Nova', avatar: '✨', title: 'Memory bot' }],
      pty: { cols: 120, rows: 36 },
    });
    p = L.pty;
    id = (await api<{ id: string; name: string }[]>('GET', '/api/agents')).find((a) => a.name === 'Nova')!.id;
    // Seed 6 journal notes (oldest falls outside system prompt -> eligible for semantic recall) + 2 duplicate prefs for upkeep.
    await api('POST', '/api/memory', { content: 'Booked the dentist for Tuesday 9am about the cracked molar', type: 'journal', agentId: id });
    for (let i = 0; i < 5; i++) {
      await api('POST', '/api/memory', { content: `Daily note ${i}: walked the dog`, type: 'journal', agentId: id });
    }
    await api('POST', '/api/memory', { content: 'I like green tea.', type: 'preference', agentId: id });
    await api('POST', '/api/memory', { content: 'i like green tea', type: 'preference', agentId: id });
    await p.waitFor('Nova');
    await openBot();
  });

  afterAll(async () => {
    await L?.done();
  });

  it('shows recalled-notes pill in chat and expands with e', async () => {
    await p.type('When is my tooth crown cavity appointment?');
    await p.keys(KEYS.enter);
    await p.waitFor('Recalled 1 note', 10_000);
    // Focus chat, select user bubble, expand with e
    await p.keys(KEYS.esc, KEYS.tab);
    await p.keys('[');
    await p.keys('[');
    await p.keys('e');
    await p.waitFor('[semantic] [journal] Booked the dentist', 10_000);
  });

  it('shows budget gauge on 4 Memory at 80x24 and 120x36, runs upkeep + undo journal rollback, and guards cloud embeddings in 7 Settings', async () => {
    await p.keys('4');
    await p.waitFor('Prompt ');
    await p.waitFor('/8k');
    await p.waitFor('OVER'); // 6 journal notes -> 1 omitted from prompt

    // Check 80x24 rendering stays clean (wait for TUI redraw after SIGWINCH)
    p.resize(80, 24);
    let screen80: string[] = [];
    const deadline80 = Date.now() + 5_000;
    for (;;) {
      screen80 = p.screen().split('\n');
      if (
        screen80.length <= 24
        && screen80.every((ln) => ln.length <= 80)
        && screen80.join('\n').includes('Prompt ')
      ) {
        break;
      }
      if (Date.now() >= deadline80) break;
      await sleep(100);
    }
    expect(screen80.length).toBeLessThanOrEqual(24);
    for (const ln of screen80) expect(ln.length).toBeLessThanOrEqual(80);
    expect(screen80.join('\n')).toContain('Prompt ');
    p.resize(120, 36);
    await sleep(250);
    await p.waitFor('Prompt ');

    // Upkeep -> R run -> a apply -> z undo journal
    const beforeMem = await api<{ id: string }[]>('GET', `/api/memory?agentId=${id}`);
    await p.keys('u');
    await p.waitFor('Memory upkeep · Nova');
    await p.waitFor('Helper model:');
    await p.keys('R');
    await p.waitFor('merge', 15_000);
    await p.keys('a');
    await p.waitFor('Apply 1 memory op(s)?');
    await p.keys('y');
    await p.waitFor('Applied 1 op(s).', 10_000);
    await p.waitFor('Journal:');

    const afterApply = await api<{ id: string }[]>('GET', `/api/memory?agentId=${id}`);
    expect(afterApply.length).toBeLessThan(beforeMem.length);

    // Move down to Journal row and undo with z
    for (let i = 0; i < 6; i++) await p.keys(KEYS.down);
    await p.waitFor('z undo');
    await p.keys('z');
    await p.waitFor('Undo upkeep batch?');
    await p.keys('y');
    await p.waitFor('Undone: restored', 10_000);
    const afterUndo = await api<{ id: string }[]>('GET', `/api/memory?agentId=${id}`);
    expect(afterUndo.length).toBe(beforeMem.length);
    await p.keys(KEYS.esc);

    // 7 Settings shows Memory embeddings & Upkeep helper (below global providers fold)
    await p.keys('7');
    await p.waitFor('Global providers & keys');
    for (let i = 0; i < 30; i++) await p.keys(KEYS.down);
    await p.waitFor('Memory embeddings');
    await p.waitFor('Upkeep helper');
    // Move up from :upd-channel -> :upd-auto -> :mem-helper -> :mem-embeddings
    await p.keys(KEYS.up, KEYS.up, KEYS.up, KEYS.enter);
    await p.waitFor('OpenAI (cloud)');
    await p.keys(KEYS.down, KEYS.down, KEYS.enter);
    await p.waitFor('Enable OpenAI embeddings?');
    await p.waitFor('private notes leave this machine');
    await p.keys('n');
    const settingsAfterDecline = await api<{ embeddings?: { mode?: string } }>('GET', '/api/memory/settings');
    expect(settingsAfterDecline.embeddings?.mode).toBe('local');
    void DAY;
  });
});
