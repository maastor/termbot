/** Standalone: node --import tsx test/e2e/setup-messaging.ts. Uses current client source and a built local Maestro. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MessagingLimits, SetupView } from '../../src/api/client.js';
import type { AgentConnection, AgentMessage, MessagingPolicy, OnboardingState, Routine } from '../../src/api/types.js';
import { KEYS, Pty, ROOT } from '../harness/pty.js';
import { freePort, SERVER_DIR, TestServer } from '../harness/server.js';

assert(!fs.existsSync(path.join(SERVER_DIR, '.env')), 'Use a Maestro checkout without .env');
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-peers-')));
process.env = { PATH: '/usr/bin:/bin', HOME: scratch, TMPDIR: scratch, LANG: 'en_US.UTF-8' };
process.chdir(ROOT);
const server = new TestServer(await freePort(), path.join(scratch, 'data'), {
  LLM_PROVIDER: 'mock', MAESTRO_ONBOARDING: 'on', MAESTRO_DISABLE_UPDATE_CHECK: '1',
});
let terminal: Pty | undefined;
try {
  await server.start();
  assert(server.proc?.pid && server.proc.exitCode === null);
  assert(server.log.includes(`maestro running at ${server.url}`) && server.log.includes(`data: ${server.dataDir}`));
  const get = <T>(route: string) => server.api<T>('GET', route);
  assert.equal((await get<{ provider: string }>('/api/health')).provider, 'mock');
  const before = await get<OnboardingState>('/api/onboarding');
  assert(before.needed && before.agents?.length === 1 && before.templates?.length);
  assert.equal(before.templates[0].id, 'assistant');
  const first = before.agents[0];
  const p = terminal = new Pty({
    cols: 80, rows: 24, env: { TERMBOT_HOME: path.join(scratch, 'profile'), TERMBOT_URL: server.url },
    cmd: [process.execPath, '--import', 'tsx', '--input-type=module', '-e',
      "import { main } from './src/cli.ts'; process.exit(await main(['--no-update-check']));"],
  });
  const { enter, tab, esc, down, ctrl } = KEYS;
  const palette = async (name: string, ready: string) => {
    await p.keys(ctrl('k'));
    await p.type(name);
    await p.waitFor(name);
    await p.keys(enter);
    await p.waitFor(ready);
  };
  await p.waitFor('Welcome to termBot');
  await p.keys(KEYS.end, KEYS.up);
  await p.waitFor('Mock (offline demo');
  await p.keys(enter);
  await p.waitFor('Welcome to Maestro');
  await p.keys(enter, tab, ctrl('u'));
  await p.type('UTC');
  await p.keys(tab, tab, tab);
  await p.type('PeerDemo');
  await p.keys(tab);
  await p.waitFor('HH:MM');
  // Keep the routine away from its trigger time, including runs scheduled by CI.
  const hour = new Date().getUTCHours() === 7 ? 19 : 7;
  const time = `${String(hour).padStart(2, '0')}:35`;
  await p.type(time);
  await p.keys(tab);
  await p.type('Mock agenda');
  await p.keys(enter);
  await p.waitFor('Template for PeerDemo');
  await p.keys(enter);
  await p.waitFor(`${time} UTC`);
  assert((await get<OnboardingState>('/api/onboarding')).needed);
  await p.keys('y');
  await p.waitFor('Message PeerDemo');
  const setup = await get<OnboardingState & { status: string }>('/api/onboarding');
  const peer = setup.agents?.find(a => a.name === 'PeerDemo');
  assert(peer && setup.status === 'done' && setup.timezone === 'UTC');
  const all = await get<Routine[]>('/api/routines');
  const imported = all.filter(r => !r.enabled && r.agentId === peer.id && r.name === 'Morning brief');
  assert.equal(imported.length, 1);
  assert.equal(imported[0].cron, '0 8 * * 1-5');
  const routines = all.filter(r => r.enabled);
  assert.equal(routines.length, 1);
  assert.equal(routines[0].name, 'Morning brief');
  assert.equal(routines[0].agentId, peer.id);
  assert.equal(routines[0].cron, `35 ${hour} * * *`);
  assert.equal(routines[0].prompt, 'Mock agenda');
  assert(routines[0].enabled);

  const policy = () => get<MessagingPolicy>(`/api/agents/${peer.id}/messaging`);
  await palette('Bot messaging settings', 'Accept messages');
  await p.keys(enter, KEYS.home, down, enter);
  await p.waitFor('space toggle');
  await p.keys(enter);
  await p.waitFor('y yes');
  assert.equal((await policy()).accept, 'all');
  await p.keys('y');
  await p.waitFor('chosen: none');
  assert.deepEqual(await policy(), { accept: 'chosen', allowFrom: [], read: 'none', readFrom: [] });

  await p.keys(esc, esc, '/');
  await p.type(first.name);
  await p.keys(enter);
  await p.waitFor(`Message ${first.name}`);
  await palette('Peer groups', '@idle');
  await p.keys('n');
  await p.type('reviewers');
  await p.keys(enter);
  const members = await p.waitFor('space toggle');
  assert(members.includes(first.id) && members.includes(peer.id));
  if (members.indexOf(first.id) < members.indexOf(peer.id)) await p.keys(down);
  await p.keys(' ', enter);
  await p.waitFor('Save @reviewers?');
  await p.keys('y');
  await p.waitFor(/@reviewers\s+PeerDemo/);
  assert.deepEqual(await get('/api/agent-messaging/groups'), { reviewers: [peer.id] });
  await p.keys(KEYS.end, enter);
  await p.waitFor('ask @reviewers:');
  const records = async () => (await get<{ messages: AgentMessage[] }>('/api/agent-messages')).messages;
  assert.deepEqual(await records(), []);
  await p.type('Mock check');
  await p.keys(enter);
  await p.waitFor('rejected');
  const connections = async () => (await get<{ connections: AgentConnection[] }>('/api/agent-connections')).connections;
  const [pending] = await connections();
  assert(pending.status === 'pending' && pending.fromAgentId === first.id && pending.toAgentId === peer.id);
  await palette('Bot connections', 'y allow');
  await p.keys('y');
  await p.waitFor('Allow connection?');
  assert.equal((await connections())[0].status, 'pending');
  await p.keys('y');
  await p.waitFor('approved');
  assert.equal((await connections())[0].status, 'approved');
  assert.deepEqual(await policy(), { accept: 'chosen', allowFrom: [first.id], read: 'none', readFrom: [] });
  const sent = await records();
  assert.equal(sent.length, 1);
  assert(sent[0].address === '@reviewers' && sent[0].toAgentId === peer.id && sent[0].status === 'rejected');
  await p.keys(esc);
  await palette('Peer groups', 'enter draft');
  await p.keys(KEYS.home, enter);
  await p.waitFor('ask @all:');
  await p.type('Second mock check');
  await p.keys(enter);
  await p.waitFor('Reply from PeerDemo', 15_000);
  const priorMessages = await records();
  const delivered = priorMessages.filter(r => r.address === '@all');
  assert.equal(delivered.length, 1);
  assert(delivered[0].status === 'replied' && delivered[0].toAgentId === peer.id && delivered[0].fromAgentId === first.id);

  const limits = () => get<MessagingLimits>('/api/agent-messaging/settings');
  const original = await limits();
  const hops = original.maxHops === 3 ? 4 : 3;
  await palette('Global messaging limits', 'Max hops per chain');
  await p.keys(enter, ctrl('u'), String(hops), enter);
  await p.waitFor('Change limit for all bots?');
  assert.deepEqual(await limits(), original);
  await p.keys('y');
  await p.waitFor(new RegExp(`Max hops per chain\\s+${hops}`));
  assert.deepEqual(await limits(), { ...original, maxHops: hops });
  await p.keys(esc);

  await palette('Run setup again', 'Setup: done');
  await p.keys(enter);
  await p.waitFor('Run setup again?');
  assert.equal((await get<SetupView>('/api/onboarding')).status, 'done');
  await p.keys('y');
  await p.waitFor('Set up Maestro');
  const reset = await get<SetupView>('/api/onboarding');
  assert.equal(reset.status, null);
  assert.equal(reset.needed, false);
  await p.keys(enter);
  await p.waitFor('No new bot or routine');
  await p.keys('y');
  await p.waitFor('All set.');
  const finished = await get<SetupView>('/api/onboarding');
  assert.equal(finished.status, 'done');
  assert.deepEqual(finished.agents, setup.agents);
  assert.deepEqual(await get('/api/routines'), all);
  assert.deepEqual((await records()).map(r => r.id), priorMessages.map(r => r.id));
  console.log('Passed: 80x24 Mock setup, daily routine, peer groups, selected bot policy, approval without replay, @all reply, global limit and setup reset without extra routines.');
} finally {
  await terminal?.kill();
  await server.stop();
  fs.rmSync(scratch, { recursive: true, force: true });
}
