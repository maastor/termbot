/** 100+ bots and a 10k-message transcript, with render times measured by the app itself (--perf). */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KEYS } from '../harness/pty.js';
import { SERVER_DIR, serverAvailable } from '../harness/server.js';
import { launch, sleep } from './env.js';

const run = serverAvailable() ? describe : describe.skip;
const RESULTS = path.join(import.meta.dirname, '..', '..', '.tmp', 'perf.json');

function perf(home: string) {
  const lines = fs.readFileSync(path.join(home, 'termbot.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.msg === 'render');
  return lines.at(-1);
}
function save(key: string, v: unknown) {
  fs.mkdirSync(path.dirname(RESULTS), { recursive: true });
  const all = fs.existsSync(RESULTS) ? JSON.parse(fs.readFileSync(RESULTS, 'utf8')) : {};
  all[key] = v;
  fs.writeFileSync(RESULTS, JSON.stringify(all, null, 2));
}

run('e2e: scale', () => {
  it('120 bots: list renders, filter and navigation stay fast', async () => {
    const agents = Array.from({ length: 120 }, (_, i) => ({ name: `Bot ${String(i).padStart(3, '0')}`, title: `Helper number ${i}` }));
    const t0 = Date.now();
    const L = await launch({ agents, pty: { args: ['--perf'] } });
    const p = L.pty;
    try {
      await p.waitFor('Bot 000', 20_000);
      const firstPaintMs = Date.now() - t0;
      for (let i = 0; i < 60; i++) p.send(KEYS.down);
      await sleep(800);
      await p.keys('G'); await p.waitFor('Bot 119');
      await p.keys('g', '/'); await p.type('Bot 07'); await p.waitFor('Bot 079');
      await p.keys(KEYS.esc);
      for (let i = 0; i < 30; i++) { p.send(KEYS.pgdn); p.send(KEYS.up); }
      await sleep(800);
      const s = perf(L.home);
      save('agents120', { ...s, firstPaintMs });
      expect(s.agents).toBeGreaterThanOrEqual(120);
      expect(s.p95Ms).toBeLessThan(50);
    } finally { await L.done(); }
  });

  it('10,000-message transcript: opens, pages older history, scrolls smoothly', async () => {
    let id = '';
    const L = await launch({
      pty: { args: ['--perf'] },
      before: async (srv) => {
        const { Store } = await import(pathToFileURL(path.join(SERVER_DIR, 'dist/server/db.js')).href);
        const store = new Store(srv.dataDir);
        const a = store.createAgent({ name: 'Archive', title: '10k messages' });
        id = a.id;
        const t = Date.now() - 10_000 * 60_000;
        for (let i = 0; i < 10_000; i++) store.addMessage({ threadId: `agent:${a.id}`, agentId: a.id, role: i % 2 ? 'assistant' : 'user', content: i % 2 ? `Reply **${i}** with a [link](https://example.com/${i}) and some text to wrap across the transcript width for realism.\n\n- item one\n- item two` : `Question number ${i}?`, createdAt: t + i * 60_000 });
        store.close?.();
      },
    });
    const p = L.pty;
    try {
      await p.waitFor('Archive', 20_000);
      const t0 = Date.now();
      await p.keys('/'); await p.type('Archive'); await p.keys(KEYS.enter);
      await p.waitFor('Question number 9998?', 20_000);
      const openMs = Date.now() - t0;
      await p.keys(KEYS.tab, KEYS.tab);
      for (let i = 0; i < 40; i++) p.send(KEYS.pgup);
      await sleep(1000);
      // g at the top loads the next older page (200 messages); keep going until all 10k are in memory.
      for (let i = 0; i < 80 && (perf(L.home)?.threadMessages ?? 0) < 10_000; i++) { await p.keys('g'); await sleep(120); }
      expect(perf(L.home).threadMessages).toBeGreaterThanOrEqual(10_000);
      const before = perf(L.home).frames;
      for (let i = 0; i < 40; i++) { p.send(KEYS.pgdn); await sleep(20); }
      await p.keys('G');
      await sleep(800);
      for (let i = 0; i < 20; i++) { p.send(KEYS.up); await sleep(20); }
      await sleep(800);
      const s = perf(L.home);
      expect(s.frames - before).toBeGreaterThan(10);
      const page = await L.api<{ messages: unknown[] }>('GET', `/api/agents/${id}/messages/page?limit=1`);
      expect(page.messages.length).toBe(1);
      save('messages10k', { ...s, openMs });
      expect(s.p95Ms).toBeLessThan(50);
      expect(openMs).toBeLessThan(5000);
    } finally { await L.done(); }
  });
});
