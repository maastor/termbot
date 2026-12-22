#!/usr/bin/env ./node_modules/.bin/tsx
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ChatSummary, Message } from '../../../src/api/types.js';
import { envVar } from '../../../src/env.js';
import { KEYS, Pty, ROOT } from '../../../test/harness/pty.js';
import { SERVER_DIR, TestServer, freePort, serverAvailable } from '../../../test/harness/server.js';

const feature = process.argv[2] ?? 'chat';
const features = ['build', 'doctor', 'chat', 'chats', 'chats-slash', 'pause', 'pause-pair', 'pause-pair-wide', 'usage', 'computers'];
assert(features.includes(feature), `Use ${features.join(', ')}`);
const proofRoot = path.join(ROOT, '.tmp', 'verify-termbot');
fs.mkdirSync(proofRoot, { recursive: true });
const receipt = path.join(proofRoot, 'build.json');
const serverReceipt = path.join(SERVER_DIR, 'test-results', 'verify-maestro', 'build.json');

// Use the same file ordering and framing as verify-maestro's build receipt.
function digest(root: string, ...paths: string[]) {
  const hash = createHash('sha256');
  function visit(file: string) {
    const full = path.join(root, file);
    if (fs.statSync(full).isDirectory()) {
      for (const child of fs.readdirSync(full).sort()) visit(path.join(file, child));
    } else {
      hash.update(file).update('\0').update(createHash('sha256').update(fs.readFileSync(full)).digest());
    }
  }
  paths.forEach(visit);
  return hash.digest('hex');
}
const version = (root: string) => JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const source = () => digest(ROOT, 'package.json', 'package-lock.json', 'tsconfig.json', 'src', 'bin/termbot.js');
const clientIdentity = () => ({ version: version(ROOT), sourceSha256: source(), clientSha256: digest(ROOT, 'bin/termbot.js', 'dist') });
const serverIdentity = () => ({ version: version(SERVER_DIR),
  sourceSha256: digest(SERVER_DIR, 'package.json', 'package-lock.json', 'tsconfig.server.json', 'tsconfig.desktop.json',
    'tsconfig.web.json', 'vite.config.ts', 'server', 'desktop/src', 'web'),
  serverSha256: digest(SERVER_DIR, 'dist/server'), webSha256: digest(SERVER_DIR, 'dist/web') });
if (feature === 'build') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-build-'));
  try {
    fs.rmSync(receipt, { force: true });
    const before = source();
    execFileSync('npm', ['--offline', 'run', 'build'], { cwd: ROOT, stdio: 'inherit', env: { PATH: process.env.PATH, HOME: home, TMPDIR: home } });
    const built = clientIdentity();
    assert.equal(built.sourceSha256, before, 'termBot changed during build. Rebuild once edits finish.');
    fs.writeFileSync(receipt, JSON.stringify(built, null, 2) + '\n');
    console.log(`Build receipt: ${receipt}`, built);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
  process.exit(0);
}
assert(serverAvailable(), 'Build Maestro and set TERMBOT_SERVER_DIR to its checkout');
assert(!fs.existsSync(path.join(SERVER_DIR, '.env')), 'Use a clean Maestro checkout without .env');
const proof = fs.mkdtempSync(path.join(proofRoot, `${feature}-`));
const save = (name: string, value: unknown) => fs.writeFileSync(path.join(proof, name),
  typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
console.log(`Evidence: ${proof}`);

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-termbot-'));
const home = path.join(scratch, 'client');
const bin = path.join(ROOT, 'bin/termbot.js');
process.env = { PATH: '/usr/bin:/bin', HOME: scratch, TMPDIR: scratch, LANG: 'en_US.UTF-8' };
const srv = new TestServer(0, path.join(scratch, 'data'), { LLM_PROVIDER: 'mock', SHELL_SANDBOX: 'auto' });
let pty: Pty | undefined;
const actions: string[] = [];
function action(label: string) {
  actions.push(label);
  save('actions.json', actions);
}
async function until<T>(check: () => Promise<T | undefined>, label: string) {
  const deadline = Date.now() + 12_000;
  do {
    const result = await check();
    if (result !== undefined) return result;
    await delay(60);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

async function drive() {
  process.chdir(scratch);
  assert.equal(envVar(process.env, 'URL'), undefined, 'Unexpected server URL override');
  action(`Check python3 on PATH=${process.env.PATH} before starting Maestro`);
  execFileSync('python3', ['-c', 'import fcntl, pty, termios'], { env: process.env });
  const clientVersion = execFileSync(process.execPath, [bin, '--version'], { encoding: 'utf8' }).trim();
  assert.equal(clientVersion, version(ROOT), 'Rebuild termBot');
  // Pick the port first so start() spawns synchronously and we can handle a failed spawn.
  srv.port = await freePort();
  const starting = srv.start();
  srv.proc?.once('error', error => { srv.log += String(error); });
  await starting;
  await until(async () => srv.log.includes(`maestro running at ${srv.url}`) && srv.log.includes(`data: ${srv.dataDir}`) ? true : undefined,
    'the child to announce this port and fresh data folder');
  assert.equal(srv.proc?.exitCode, null);
  assert.equal(srv.proc?.signalCode, null);
  const health = await srv.api('GET', '/api/health');
  assert(health.ok && health.checks.database === 'ok');
  assert.equal(health.version, version(SERVER_DIR), 'Rebuild Maestro');
  assert.equal(health.provider, 'mock');
  const bots = await srv.api<{ id: string; name: string }[]>('GET', '/api/agents');
  assert.equal(bots.length, 1, 'Expected the single fresh-install bot');
  const { name, id } = bots[0];
  assert.equal(name, 'Grok');
  const main = `/api/agents/${id}/messages`;
  assert.deepEqual(await srv.api('GET', main), []);
  let second: { id: string; name: string } | undefined;
  if (feature === 'pause-pair' || feature === 'pause-pair-wide' || feature === 'usage') {
    action('Seed a second idle bot via POST /api/agents before starting the terminal');
    const bot = await srv.api<{ id: string; name: string }>('POST', '/api/agents', { name: 'Nova' });
    assert(bot.id && bot.id !== id && bot.name === 'Nova');
    second = { id: bot.id, name: bot.name };
  }
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ version: 1, server: srv.url, updateCheck: false }));
  const cmd = [process.execPath, bin, '--server', srv.url, '--no-autostart', '--no-update-check'];
  const [cols, rows] = feature === 'pause-pair' ? [80, 24] : [120, 36];
  action(`Start ${cmd.join(' ')} at ${cols}x${rows}`);
  const p = pty = new Pty({ cmd, cols, rows, env: { TERMBOT_HOME: home } });
  await p.waitFor(name);
  if (second) await p.waitFor(second.name);
  const listPrompt = /enter open · \/ filter/;
  save('list.txt', await p.waitFor(listPrompt));
  action(`Open ${name} with Enter`);
  await p.keys(KEYS.enter);
  await p.waitFor('esc bots');
  save('before.txt', await p.waitFor(`Message ${name}`));
  save('doctor.json', { feature, cmd, clientVersion, url: srv.url, pid: srv.proc?.pid, serverVersion: health.version,
    schema: health.schemaVersion, provider: health.provider, bot: { id, name }, second, cols, rows });
  if (feature === 'doctor') return;
  if (feature === 'usage') {
    assert(second);
    const endpoint = '/api/usage?days=30';
    assert.deepEqual((await srv.api('GET', endpoint)).byBot, []);
    for (const [who, turns] of [[{ id, name }, 1], [second, 2]] as const) {
      if (who.id !== id) {
        action(`Esc, Down, Enter to open ${who.name}`);
        await p.keys(KEYS.esc);
        await p.waitFor(listPrompt);
        await p.keys(KEYS.down, KEYS.enter);
      }
      for (let i = 1; i <= turns; i++) {
        await p.waitFor(`Message ${who.name}`);
        const text = `Hello ${who.name} ${i}`;
        action(`Send "${text}" in Message ${who.name} with Enter`);
        await p.type(text);
        await p.waitFor(`│ ${text} `);
        await p.keys(KEYS.enter);
        await p.waitFor(`▎ ${text}`);
        await until(async () => {
          const replies = await srv.api<Message[]>('GET', `/api/agents/${who.id}/messages`);
          return replies.find(m => m.role === 'assistant' && !m.meta?.streaming && m.content.includes(text));
        }, `stored ${who.name} reply ${i}`);
      }
      save(`${who.name}.txt`, p.screen());
    }
    action('Esc, U to open Usage and compare each bot with GET /api/usage?days=30');
    await p.keys(KEYS.esc);
    await p.waitFor(listPrompt);
    await p.keys('U');
    await p.waitFor('Cap for all bots:');
    const usage = await srv.api('GET', endpoint);
    const rows = p.screen().split('\n').filter(line => /(?:Grok|Nova) +Today /.test(line));
    save('stored.json', { path: endpoint, usage, rows });
    assert.equal(usage.byBot.length, 2);
    assert.equal(rows.length, 2);
    for (const who of [{ id, name }, second]) {
      const row = usage.byBot.find((b: { agentId: string }) => b.agentId === who.id);
      assert.equal(row?.name, who.name);
      assert.deepEqual(row.today, row.month);
      const { tokens, calls, usd } = row.today;
      assert(tokens > 0 && tokens < 1e6);
      assert.equal(calls, who.id === id ? 1 : 2);
      assert.equal(usd, 0);
      const count = tokens < 1000 ? tokens : `${(tokens / 1000).toFixed(tokens < 10000 ? 1 : 0)}k`;
      const total = `${count} · $0.00 · ${calls} ${calls === 1 ? 'call' : 'calls'}`;
      assert(rows.some(line => line.includes(`${who.name}  Today ${total}   Month ${total} `)), `Wrong ${who.name} row: ${rows}`);
    }
  } else if (feature === 'pause' || second) {
    const target = second ?? { id, name };
    const initial = await srv.api('GET', '/api/pause');
    assert.equal(initial.all, false);
    assert.deepEqual(initial.bots, []);
    action('Esc to the bot list');
    await p.keys(KEYS.esc);
    await p.waitFor(listPrompt);
    if (second) {
      // At 120 columns the open chat's "Grok · Main chat" precedes the sidebar row.
      const listCell = (bot: string) => p.cellAt(`${bot}  `);
      const focus = listCell(name);
      assert(focus && (focus.bgMode || focus.inverse));
      action(`Down to highlight ${second.name} without opening it`);
      await p.keys(KEYS.down);
      await until(async () => {
        const open = listCell(name);
        const cell = listCell(second.name);
        return open && cell && (open.bg !== focus.bg || open.inverse !== focus.inverse)
          && cell.bg === focus.bg && cell.inverse === focus.inverse ? true : undefined;
      }, `the highlight to move to ${second.name}`);
      save('highlighted.txt', p.screen());
      save('highlight.json', { before: focus, open: listCell(name), selected: listCell(second.name) });
      if (feature === 'pause-pair-wide') assert(p.screen().includes(`${name} · Main chat`));
    }
    action(`P to pause ${target.name}`);
    await p.keys('P');
    const pauseFrame = await p.waitFor(' is paused.');
    save('paused.txt', pauseFrame);
    const paused = await srv.api('GET', '/api/pause');
    save('stored.json', { initial, paused });
    action('P to resume the same bot');
    await p.keys('P');
    const resumeFrame = await p.waitFor(' resumed.');
    save('after.txt', resumeFrame);
    const resumed = await srv.api('GET', '/api/pause');
    save('stored.json', { initial, paused, resumed });
    assert.equal(paused.all, false);
    assert.deepEqual(paused.bots, [target.id], `Only ${target.name} should be paused`);
    assert(pauseFrame.includes(`${target.name} is paused.`));
    assert(resumeFrame.includes(`${target.name} resumed.`));
    assert.deepEqual(resumed.bots, []);
    assert.equal(resumed.all, false);
    return;
  } else if (feature === 'computers') {
    action('Open Computers through Ctrl+K');
    await p.keys(KEYS.esc, KEYS.ctrl('k'));
    await p.type('computers');
    await p.waitFor('Computers');
    await p.keys(KEYS.enter);
    await p.waitFor(/Computers.*(?:disabled|OFF)/i);
    const state = await srv.api('GET', '/api/computers');
    const assignments = await srv.api('GET', '/api/agents-computers');
    assert.equal(state.enabled, false);
    assert.deepEqual(state.computers, []);
    assert.deepEqual(assignments, {});
    save('stored.json', { enabled: state.enabled, computers: state.computers, assignments });
  } else {
    let target = main;
    let threadId = `agent:${id}`;
    if (feature === 'chats' || feature === 'chats-slash') {
      if (feature === 'chats-slash') {
        action(`Type /chat in Message ${name} and press Enter`);
        await p.type('/chat');
        save('slash.txt', await p.waitFor(/│ \/chat +│/));
        await p.keys(KEYS.enter);
      } else {
        action('Esc to the list, then c to open Chats');
        await p.keys(KEYS.esc);
        await p.waitFor('enter open');
        await p.keys('c');
      }
      save('chats.txt', await p.waitFor(`Chats · ${name}`));
      action('Press n, name the new chat Side notes and press Enter');
      await p.keys('n');
      await p.waitFor(`New chat with ${name}`);
      await p.type('Side notes');
      await p.keys(KEYS.enter);
      await p.waitFor(`${name} · Side notes`);
      const chats = await srv.api<ChatSummary[]>('GET', `/api/agents/${id}/chats`);
      const side = chats.find(c => c.title === 'Side notes');
      assert(side && side.id && side.id !== 'main' && !side.main && side.agentId === id && side.threadId);
      threadId = side.threadId;
      target = `/api/agents/${id}/chats/${side.id}/messages`;
    }
    const text = `Hello ${path.basename(proof)}`;
    action(`${feature === 'chat' ? 'Type' : 'Paste'} ${text} into ${target}`);
    if (feature === 'chat') await p.type(text);
    else await p.keys(KEYS.paste(text));
    const draft = await p.waitFor(text);
    save('draft.txt', draft);
    if (target !== main) assert(draft.includes(`${name} · Side notes`));
    assert.deepEqual(await srv.api('GET', target), [], 'Pasting or typing must not send');
    action('Press Enter');
    await p.keys(KEYS.enter);
    await p.waitFor(`▎ ${text}`);
    const messages = await until(async () => {
      const list = await srv.api<Message[]>('GET', target);
      return list.some(m => m.role === 'assistant' && !m.meta?.streaming && m.content.includes(text)) ? list : undefined;
    }, 'the assistant reply to be persisted');
    assert.deepEqual(messages.map(m => m.role), ['user', 'assistant']);
    assert.equal(messages[0].content, text);
    assert(messages.every(m => m.id && m.agentId === id && m.threadId === threadId));
    const mainMessages = target === main ? undefined : await srv.api('GET', main);
    save('stored.json', { target, threadId, messages, mainMessages });
    if (target !== main) assert.deepEqual(mainMessages, []);
    await p.waitFor(`Message ${name}`);
    assert(p.screen().includes(`▎ ${text}`));
  }
  save('after.txt', p.screen());
}

try {
  assert(fs.existsSync(receipt), 'Run ./.cursor/skills/verify-termbot/verify.ts build first');
  assert(fs.existsSync(serverReceipt), 'Run ./.cursor/skills/verify-maestro/verify.ts build in the Maestro checkout first');
  const built = { client: clientIdentity(), maestro: serverIdentity() };
  save('build.json', built);
  assert.deepEqual(built.client, JSON.parse(fs.readFileSync(receipt, 'utf8')), 'Stale termBot. Run verify-termbot/verify.ts build');
  assert.deepEqual(built.maestro, JSON.parse(fs.readFileSync(serverReceipt, 'utf8')), 'Stale Maestro. Run verify-maestro/verify.ts build');
  await drive();
  assert(pty);
  action('Quit with Ctrl+C twice');
  await pty.keys(KEYS.ctrl('c'), KEYS.ctrl('c'));
  await until(async () => pty?.exitCode ?? undefined, 'clean terminal exit');
  assert.equal(pty.exitCode, 0);
  assert.deepEqual({ client: clientIdentity(), maestro: serverIdentity() }, built, 'Build changed during drive; rebuild and retry');
} catch (error) {
  save('failure.txt', `${error}\n${pty?.screen() ?? ''}`);
  throw error;
} finally {
  try {
    await pty?.kill();
  } finally {
    const server = srv.proc;
    try {
      if (server?.pid && server.exitCode === null && server.signalCode === null) await srv.stop();
    } finally {
      process.chdir(ROOT);
      fs.rmSync(scratch, { recursive: true, force: true });
      assert(!fs.existsSync(scratch));
      if (server?.pid) assert(server.exitCode !== null || server.signalCode !== null);
      save('cleanup.json', { scratch, removedProfile: true, terminalExit: pty?.exitCode, serverPid: server?.pid ?? null,
        serverExit: server?.exitCode, serverSignal: server?.signalCode });
    }
  }
}
for (const file of ['build.json', 'doctor.json', 'list.txt', 'before.txt', 'actions.json', 'cleanup.json',
  ...(feature === 'doctor' ? [] : ['stored.json', 'after.txt'])]) assert(fs.statSync(path.join(proof, file)).size);
console.log(`PASS ${feature}. Terminal and server stopped. Evidence retained at ${proof}`);
