/**
 * Regenerate the README screenshots: seeds a demo server (mock provider, temp DATA_DIR),
 * drives termBot in a pty and renders the terminal to PNG with headless Chrome.
 *
 *   npm run build && npm run screenshots [-- --out docs/screenshots --copy /workspace/ui-review/tui]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KEYS, Pty, ROOT, sleep } from '../test/harness/pty.ts';
import { TestServer, freePort } from '../test/harness/server.ts';
import { seed } from './demo-seed.ts';
import { buildDist } from '../test/harness/build.ts';
import { closeBrowser, shoot } from './lib/term-png.ts';

const arg = (name: string, dflt?: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
const out = path.resolve(ROOT, arg('--out', 'docs/screenshots')!);
const copy = arg('--copy');
buildDist(); // never capture a stale dist/
fs.mkdirSync(out, { recursive: true });
const made: string[] = [];

async function snap(p: Pty, name: string) {
  await sleep(500);
  const file = path.join(out, `${name}.png`);
  await shoot({ ansi: p.raw, cols: p.cols, rows: p.rows }, file);
  made.push(file);
  console.log('saved', path.relative(ROOT, file));
}

async function withDemo(fn: (p: Pty) => Promise<void>, size = { cols: 140, rows: 40 }) {
  const port = await freePort();
  const srv = new TestServer(port);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-shots-'));
  await seed(srv.dataDir, home, `http://127.0.0.1:${port}`);
  await srv.start();
  const p = new Pty({ ...size, env: { TERMBOT_HOME: home, TERMBOT_NO_UPDATE_CHECK: '1' } });
  try {
    await p.waitFor('Shopping');
    await sleep(1200);
    await fn(p);
  } finally {
    await p.kill(); await srv.stop(); srv.cleanup(); fs.rmSync(home, { recursive: true, force: true });
  }
}

const open = async (p: Pty, name: string) => {
  await p.keys(KEYS.esc, KEYS.esc, '/'); await p.type(name); await p.keys(KEYS.enter);
  await p.waitFor(`Message ${name}`);
};

try {
  await withDemo(async (p) => {
    await p.keys(KEYS.esc, KEYS.down, KEYS.down, KEYS.down);
    await snap(p, 'main');
    await open(p, 'Shopping');
    await p.keys(KEYS.tab);
    await snap(p, 'chat');
    await p.keys(KEYS.alt('m'));
    await p.waitFor('model settings');
    await snap(p, 'model-settings');
    await p.keys(KEYS.enter);
    await p.waitFor(/Model for Shopping/);
    await snap(p, 'model-picker');
    await p.keys(KEYS.esc, KEYS.esc, KEYS.esc);
    await p.keys(KEYS.ctrl('k')); await p.type('the');
    await snap(p, 'palette');
    await p.keys(KEYS.esc, KEYS.esc, '?');
    await snap(p, 'help');
    await p.keys(KEYS.esc);
    await open(p, 'DevOps');
    await p.type('run: df -h /'); await p.keys(KEYS.enter);
    await p.waitFor('Approval needed', 15_000);
    await snap(p, 'approval-bar');
    await p.keys(KEYS.ctrl('p'));
    await snap(p, 'approvals');
    await p.keys('n'); // deny from the overlay
    await p.waitGone('Approval needed', 10_000);
    await open(p, 'Deep Research');
    await p.type('ask Shopping: find the cheapest Sage Bambino Plus today'); await p.keys(KEYS.enter);
    await p.waitFor('✓ replied', 15_000);
    await sleep(1500);
    await snap(p, 'bot-to-bot');
  });
  await withDemo(async (p) => {
    await open(p, 'Shopping');
    await snap(p, 'narrow');
  }, { cols: 72, rows: 30 });
  {
    // First run: no server yet, so termBot starts the bundled one, then offers the CLIs it found (fake `claude` and `codex` on PATH).
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-shots-root-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-shots-'));
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-shots-bin-'));
    for (const [n, v] of [['claude', '2.1.0 (Claude Code)'], ['codex', 'codex-cli 0.9.0']]) fs.writeFileSync(path.join(bin, n), `#!/bin/sh\ncase "$*" in *--version*) echo "${v}";; esac\n`, { mode: 0o755 });
    const env: Record<string, string | undefined> = { ...process.env, TERMBOT_HOME: home, TERMBOT_ROOT: root, TERMBOT_BUNDLED_SERVER: path.resolve(process.env.TERMBOT_SERVER_DIR ?? path.join(ROOT, '../local-grokbot')), TERMBOT_SERVER_PORT: String(await freePort()), TERMBOT_NO_UPDATE_CHECK: '1', PATH: `${bin}:${process.env.PATH}` };
    for (const k of Object.keys(env)) if (/_API_KEY$|^LLM_/.test(k)) delete env[k];
    const p = new Pty({ cols: 110, rows: 32, env });
    try {
      await p.waitFor(/pick a brain for your bots/, 60_000);
      await sleep(1500); // let the bot list and avatars load behind the picker
      await snap(p, 'onboarding');
    } finally {
      await p.kill();
      spawnSync(process.execPath, [path.join(ROOT, 'bin/termbot.js'), 'server', 'stop'], { env: env as Record<string, string> });
      for (const d of [root, home, bin]) fs.rmSync(d, { recursive: true, force: true });
    }
  }
  {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-shots-'));
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ version: 1, server: `http://127.0.0.1:${await freePort()}` }));
    const p = new Pty({ cols: 100, rows: 30, env: { TERMBOT_HOME: home, TERMBOT_NO_UPDATE_CHECK: '1' } });
    await p.waitFor(/Can't reach/, 15_000);
    await snap(p, 'cant-reach');
    await p.kill(); fs.rmSync(home, { recursive: true, force: true });
  }
} finally {
  await closeBrowser();
}
if (copy) {
  fs.mkdirSync(copy, { recursive: true });
  for (const f of made) fs.copyFileSync(f, path.join(copy, path.basename(f)));
  console.log(`copied ${made.length} to ${copy}`);
}
