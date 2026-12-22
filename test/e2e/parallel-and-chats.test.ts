/**
 * Real-server PTY & contract tests for Phase 1 Slice 5 (Multiple Chats + Smart Parallel Tasks)
 * against the live built Maestro server.
 */
import { describe, expect, it } from 'vitest';
import { KEYS, Pty } from '../harness/pty.js';
import { freePort, serverAvailable, TestServer } from '../harness/server.js';
import { home, sleep } from './env.js';

const run = serverAvailable() ? describe : describe.skip;

async function boot(cols = 120, rows = 36) {
  const srv = await new TestServer(await freePort()).start();
  const ana = (await srv.api<{ id: string }>('POST', '/api/agents', { name: 'Ana', title: 'Research assistant' })).id;
  const p = new Pty({ cols, rows, env: { TERMBOT_HOME: home(srv.url) } });
  await p.waitFor('Ana', 10_000);
  await p.keys('/');
  await p.type('Ana');
  await p.keys(KEYS.enter);
  await p.waitFor('Message Ana', 10_000);
  await sleep(400);
  const say = async (t: string) => {
    await p.type(t);
    await p.keys(KEYS.enter);
  };
  return {
    srv,
    p,
    ana,
    say,
    done: async () => {
      await p.kill();
      await srv.stop();
      srv.cleanup();
    },
  };
}

run('e2e (real Maestro): Multiple Chats + Smart Parallel Tasks', () => {
  it('health advertises multiple-chats and parallel-tasks', async () => {
    const srv = await new TestServer(await freePort()).start();
    try {
      const h = await srv.api<{ features?: string[] }>('GET', '/api/health');
      expect(h.features).toEqual(expect.arrayContaining(['multiple-chats', 'parallel-tasks']));
    } finally {
      await srv.stop();
      srv.cleanup();
    }
  });

  it('Multiple Chats CRUD via real PTY: create, switch, rename, archive/unarchive, delete, Main chat protected', async () => {
    const t = await boot(120, 36);
    try {
      await t.p.waitFor('Main chat', 10_000);

      // Open Chats overlay via /chat
      await t.say('/chat');
      await t.p.waitFor('Chats · Ana', 10_000);
      expect(t.p.screen()).toContain('Main chat');

      // Main chat is protected from rename & delete
      await t.p.type('r');
      await t.p.waitFor(/Main chat cannot be renamed/, 5_000);
      await t.p.type('d');
      await t.p.waitFor(/Main chat cannot be deleted/, 5_000);

      // Create new chat "Trip planning"
      await t.p.type('n');
      await t.p.waitFor('New chat with Ana', 5_000);
      await t.p.type('Trip planning');
      await t.p.keys(KEYS.enter);
      await t.p.waitFor('Ana · Trip planning', 10_000);
      await sleep(150);

      // Send a message inside Trip planning and wait for reply to finish before archiving
      await t.say('hello from trip chat');
      await t.p.waitFor('hello from trip chat', 10_000);
      await t.p.waitFor('Mock provider', 15_000);
      await t.p.waitGone(/replying · type anytime|working · \^c/, 10_000);
      const chats = await t.srv.api<any[]>('GET', `/api/agents/${t.ana}/chats`);
      const trip = chats.find((c) => c.title === 'Trip planning');
      expect(trip).toBeTruthy();

      // Re-open Chats overlay with c (in bots focus), rename, archive, show archived, unarchive, delete
      await t.p.keys(KEYS.esc);
      await t.p.type('c');
      await t.p.waitFor('Chats · Ana', 10_000);
      await t.p.keys(KEYS.down);
      await t.p.type('r');
      await t.p.waitFor('Rename', 5_000);
      // Clear existing text with ctrl+u then type new title
      await t.p.keys(KEYS.ctrl('u'));
      await t.p.type('Lisbon 2026');
      await t.p.keys(KEYS.enter);
      await t.p.waitFor('Renamed to "Lisbon 2026"', 10_000);
      await t.p.waitFor(/● Lisbon 2026/, 10_000);

      // Archive, toggle A to show archived, then unarchive
      await t.p.type('a');
      await t.p.waitFor(/Archived "Lisbon 2026"/, 10_000);
      await t.p.type('A');
      await t.p.waitFor('[archived]', 10_000);
      await t.p.keys(KEYS.down);
      await t.p.type('a');
      await t.p.waitFor(/Unarchived "Lisbon 2026"/, 10_000);

      // Delete with confirmation
      await t.p.type('d');
      await t.p.waitFor(/Delete chat/, 5_000);
      await t.p.type('y');
      await t.p.waitFor(/Deleted "Lisbon 2026"/, 10_000);
      const remaining = await t.srv.api<any[]>('GET', `/api/agents/${t.ana}/chats?archived=yes`);
      expect(remaining.map((c) => c.id)).toEqual(['main']);
    } finally {
      await t.done();
    }
  }, 90_000);

  it('Parallel flow at 80x24: unlocked composer, 1-line Task Strip, steer, cancel, quick question, Tasks overlay, reply header', async () => {
    const t = await boot(80, 24);
    try {
      // Spawn two parallel tasks back-to-back without waiting (composer unlocked!)
      await t.say('/task run: sleep 2 && echo alpha-ok');
      await sleep(250);
      await t.say('/task run: sleep 3 && echo beta-ok');

      // Verify 1-line Task Strip appears and stays within 80 cols
      await t.p.waitFor(/Tasks:.*#1/, 10_000);
      await t.p.waitFor(/#2/, 10_000);
      for (const line of t.p.screen().split('\n')) {
        expect(line.length).toBeLessThanOrEqual(80);
      }

      // Mid-run: steer #1, cancel #2, and ask a quick question
      await t.say('/steer #1 include final summary');
      await sleep(200);
      await t.say('/stop #2');
      await sleep(200);
      await t.say('what is 2+2?');
      await t.p.waitFor('what is 2+2?', 10_000);

      // Open Chat Tasks overlay (t) from chat focus (tab twice: input -> bots -> chat) so 80x24 stays on chat pane
      await t.p.keys(KEYS.tab, KEYS.tab);
      await t.p.type('t');
      await t.p.waitFor('Parallel tasks · Ana', 10_000);
      await t.p.keys(KEYS.enter);
      await t.p.waitFor(/Folder:.*tasks\//, 10_000);
      expect(t.p.screen()).toContain('include final summary');
      await t.p.keys(KEYS.esc, KEYS.esc);

      // Wait for #1 to complete (`#1 ✓` in Task Strip) AND parent wake-up reply to persist, then scroll up at 80x24 to inspect `↩ #1`
      await t.p.waitFor(/#1 ✓/, 25_000);
      for (let i = 0; i < 60; i++) {
        const msgs = await t.srv.api<any[]>('GET', `/api/agents/${t.ana}/messages`);
        if (msgs.some((m) => m.role === 'assistant' && m.meta?.replyTo?.taskNumber === 1 && !m.meta?.streaming)) break;
        await sleep(250);
      }
      await sleep(400);
      await t.p.keys(KEYS.pgup);
      for (let i = 0; i < 6 && !t.p.screen().includes('↩ #1'); i++) {
        await t.p.keys('k', 'k');
        await sleep(100);
      }
      expect(t.p.screen()).toContain('↩ #1');
      const finalScreen = t.p.screen();
      expect(finalScreen).not.toContain('<task_result>');

      // Verify server-side task states: #1 done, #2 cancelled
      const tasks = await t.srv.api<any[]>('GET', `/api/agents/${t.ana}/chats/main/tasks`);
      const tk1 = tasks.find((x) => x.taskNumber === 1);
      const tk2 = tasks.find((x) => x.taskNumber === 2);
      expect(tk1?.status).toBe('done');
      expect(tk2?.status).toBe('cancelled');
    } finally {
      await t.done();
    }
  }, 90_000);

  it('Rapid burst & Security Finding #7 approval context on Task #1', async () => {
    const t = await boot(120, 36);
    try {
      await t.srv.api('PUT', '/api/settings', { shellApproval: 'always' });

      // Task #1 triggers shell approval with explicit Chat + Task #1 context
      await t.say('/task run: ls -la /');
      await t.p.waitFor('Approval needed', 15_000);
      await t.p.keys(KEYS.ctrl('p'), KEYS.enter);
      await t.p.waitFor('n deny');
      const apScreen = t.p.screen();
      expect(apScreen).toContain('Main chat');
      expect(apScreen).toContain('Task #1');

      // Approve with y
      await t.p.type('y');
      await t.p.waitGone('Approval needed', 10_000);
      await t.p.waitFor(/↩ #1/, 25_000);

      // Rapid 5-message burst: zero 409 errors, all persisted
      await t.srv.api('PUT', '/api/settings', { shellApproval: 'never' });
      for (const m of ['/task run: echo burst-1', '/task run: echo burst-2', 'quick ping 1?', 'quick ping 2?', '/stop all']) {
        await t.say(m);
        await sleep(60);
      }
      await sleep(1500);
      expect(t.p.screen()).not.toMatch(/Not sent:|409|busy/i);
      const msgs = await t.srv.api<any[]>('GET', `/api/agents/${t.ana}/messages`);
      expect(msgs.some((m) => m.content === 'quick ping 1?')).toBe(true);
      expect(msgs.some((m) => m.content === 'quick ping 2?')).toBe(true);
    } finally {
      await t.done();
    }
  }, 90_000);

  it('Server restart resync: reconnects across new bootId and refreshes state cleanly', async () => {
    const t = await boot(120, 36);
    try {
      await t.say('/task run: sleep 1 && echo after-restart');
      await t.p.waitFor(/Tasks:.*#1/, 10_000);

      // Hard restart the real Maestro server (SIGKILL + fresh process on same DATA_DIR)
      await t.srv.restart();

      // Client reconnects with new bootId and recovers state cleanly
      await t.p.waitFor(/Reconnected|connected/, 20_000);
      await t.p.waitFor(/● connected/, 20_000);

      // Create a chat on server after restart and verify SSE syncs live
      await t.srv.api('POST', `/api/agents/${t.ana}/chats`, { title: 'Post-restart chat' });
      await t.p.keys(KEYS.esc);
      await t.p.type('c');
      await t.p.waitFor('Post-restart chat', 10_000);
    } finally {
      await t.done();
    }
  }, 90_000);
});
