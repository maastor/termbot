/**
 * Real-server PTY E2E for Phase 5 Wave 1B (`D-4` / `MT-41`):
 * - Shared Tables inspector (`T`) at 80x24 and 120x36 (rows, filter, confirm delete)
 * - Parallel Rooms overlay (`M`) with `^t` room tasks & `^x` stop
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEYS, sleep, type Pty } from '../harness/pty.js';
import { serverAvailable } from '../harness/server.js';
import { launch, type Launch } from './env.js';

const run = serverAvailable() && process.platform !== 'win32' ? describe : describe.skip;

run('e2e: phase5 wave 1b (parallel rooms task strip & shared tables)', () => {
  let L: Launch;
  let p: Pty;
  let roomId = '';

  const api = <T>(method: string, route: string, body?: unknown) => L.api<T>(method, route, body);

  beforeAll(async () => {
    L = await launch({
      agents: [
        { name: 'Nova', avatar: '✨', title: 'Lead bot' },
        { name: 'Scout', avatar: '🧭', title: 'Peer bot' },
      ],
      pty: { cols: 120, rows: 36 },
    });
    p = L.pty;
    const agents = await api<{ id: string; name: string }[]>('GET', '/api/agents');
    const rm = await api<{ id: string }>('POST', '/api/rooms', {
      name: 'OpsRoom',
      memberIds: agents.map((a) => a.id),
      leadAgentId: agents[0].id,
    });
    roomId = rm.id;
    await api('POST', '/api/tables', {
      name: 'ops_checks',
      description: 'Checklist',
      columns: [
        { name: 'task', type: 'text', required: true },
        { name: 'ok', type: 'boolean' },
      ],
    });
    await api('POST', '/api/tables/ops_checks/rows', { id: 'chk_1', data: { task: 'Verify v5', ok: true } });
    await api('POST', '/api/tables/ops_checks/rows', { id: 'chk_2', data: { task: 'Secret sk-1234567890abcdefghijklmnop', ok: false } });
    await p.waitFor('Nova');
  });

  afterAll(async () => {
    await L?.done();
  });

  it('opens Shared Tables with T at 120x36 and 80x24, filters, and deletes a row with confirm', async () => {
    await p.keys('T');
    await p.waitFor('Shared tables');
    await p.waitFor('ops_checks');

    // Verify 80x24 safe rendering
    p.resize(80, 24);
    await sleep(250);
    const lines80 = p.screen().split('\n');
    expect(lines80.length).toBeLessThanOrEqual(24);
    for (const ln of lines80) expect(ln.length).toBeLessThanOrEqual(80);
    expect(lines80.join('\n')).toContain('ops_checks');

    p.resize(120, 36);
    await sleep(200);
    await p.keys(KEYS.enter);
    await p.waitFor('chk_1');
    expect(p.screen()).not.toContain('sk-1234567890abcdefghijklmnop');

    await p.keys('/');
    await p.waitFor('Filter ops_checks');
    await p.type('Verify');
    await p.keys(KEYS.enter);
    await p.waitFor('1-1 of 1');

    await p.keys('d');
    await p.waitFor('Delete row');
    await p.keys('y');
    await p.waitFor('No rows match.', 10_000);
    await p.keys(KEYS.esc, KEYS.esc);
  });

  it('opens OpsRoom with M, sends @all, and inspects room tasks overlay with ^t', async () => {
    await p.keys('M');
    await p.waitFor('OpsRoom');
    await p.keys(KEYS.enter);
    await p.waitFor('Message the group');
    expect(p.screen()).toContain('OpsRoom');
    expect(p.screen()).toContain('^x stop');
    expect(p.screen()).toContain('^t tasks');
    await p.type('@all quick ping');
    await p.waitFor('^k cut to end');
    await p.keys(KEYS.enter);
    await sleep(800);
    await p.keys(KEYS.ctrl('t'));
    await p.waitFor('Room tasks · OpsRoom');
    await p.waitFor('done', 10_000);
    await p.keys(KEYS.esc, KEYS.esc, KEYS.esc);
    expect(roomId.length).toBeGreaterThan(0);
  });
});
