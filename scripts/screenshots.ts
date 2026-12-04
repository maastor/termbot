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
import { closeBrowser, pageJpegOf, shoot } from './lib/term-png.ts';
import { FakeBrowserServer } from '../test/harness/fake-browser.ts';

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

async function withDemo(fn: (p: Pty, url: string) => Promise<void>, size = { cols: 140, rows: 40 }, front?: (upstream: string) => Promise<{ url: string; stop(): Promise<void> }>, env: Record<string, string> = {}) {
  const port = await freePort();
  const srv = new TestServer(port);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-shots-'));
  await seed(srv.dataDir, home, `http://127.0.0.1:${port}`);
  await srv.start();
  const proxy = front ? await front(srv.url) : null;
  if (proxy) { const cfgFile = path.join(home, 'config.json'); fs.writeFileSync(cfgFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')), server: proxy.url })); }
  const p = new Pty({ ...size, env: { TERMBOT_HOME: home, TERMBOT_NO_UPDATE_CHECK: '1', ...env } });
  try {
    await p.waitFor('Shopping');
    await sleep(1200);
    await fn(p, srv.url);
  } finally {
    await p.kill(); await proxy?.stop(); await srv.stop(); srv.cleanup(); fs.rmSync(home, { recursive: true, force: true });
  }
}

const LOGIN_PAGE = `<!doctype html><html><body style="margin:0;font:16px system-ui,sans-serif;background:#f4f6fa">
<div style="background:#00539f;height:70px;display:flex;align-items:center;padding:0 40px;color:#fff;font:700 30px system-ui">● ShopMart <span style="margin-left:auto;font:16px system-ui">Basket £42.10</span></div>
<div style="background:#ee1c2e;height:12px"></div>
<div style="display:flex;justify-content:center;padding-top:60px">
 <div style="background:#fff;width:480px;padding:40px;border-radius:12px;box-shadow:0 4px 20px #0002">
  <h1 style="margin:0 0 8px;font-size:32px;color:#1a1a1a">Sign in</h1>
  <p style="color:#555;margin:0 0 28px">We sent a 6-digit code to •••• 7123</p>
  <div style="border:2px solid #00539f;border-radius:8px;height:56px;margin-bottom:20px;display:flex;align-items:center;padding:0 16px;font-size:26px;letter-spacing:12px;color:#222">4 8 1 _ _ _</div>
  <div style="background:#00539f;color:#fff;border-radius:28px;height:56px;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:20px">Continue</div>
  <p style="color:#00539f;text-align:center;margin-top:24px">Resend code</p>
 </div></div></body></html>`;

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
    await open(p, 'Shopping');
    await p.keys(KEYS.esc, 'e');
    await p.waitFor('default robot');
    await snap(p, 'edit-bot');
    await p.keys(KEYS.esc);
  });
  // Bot identity (servers that have it): soul and rules, typed memory, this bot's vs shared skills, templates.
  await withDemo(async (p, url) => {
    const call = (method: string, path: string, body?: unknown) => fetch(url + path, { method, headers: { 'x-grokbot': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!(await call('GET', '/api/templates')).ok) { console.log('server has no bot identity: skipping identity shots'); return; }
    const bots = await (await call('GET', '/api/agents')).json() as { id: string; name: string }[];
    const shop = bots.find((b) => b.name === 'Shopping')!.id;
    await call('PUT', `/api/agents/${shop}/identity/SOUL.md`, { content: 'You are Shopping, a frugal and honest buyer.\n\n- Always compare at least three sellers.\n- Say when something is not worth buying.\n' });
    await call('PUT', `/api/agents/${shop}/identity/AGENTS.md`, { content: '1. Prices in GBP, with delivery.\n2. Link every offer.\n3. Ask before buying anything.\n' });
    await call('PUT', `/api/agents/${shop}/skills/price-check`, { description: 'Compare prices across UK shops, delivery included', body: '# Price check\n\n1. Search three shops.\n2. Add delivery.\n3. Table it.' });
    for (const [content, type, agentId] of [['Max lives in London', 'fact', null], ['Max prefers window seats and quiet carriages', 'preference', null], ['Hunting a Sage Bambino Plus under £300', 'workstream', shop], ['Returned the Breville kettle (refund due Friday)', 'journal', shop], ['Never buy refurbished batteries', 'preference', shop]] as const) {
      await call('POST', '/api/memory', { content, type, agentId });
    }
    await open(p, 'Shopping');
    await p.keys(KEYS.esc, KEYS.tab, '8');
    await p.waitFor(/SOUL\.md\s+Soul/);
    await snap(p, 'identity');
    await p.keys('4');
    await p.waitFor(/workstream\s+Hunting/);
    await snap(p, 'memory-types');
    await p.keys('5');
    await p.waitFor(/price-check\s+this bot/);
    await snap(p, 'skills-scoped');
    await p.keys(KEYS.esc, KEYS.esc, KEYS.esc, 'n');
    await p.waitFor('New bot: start from a template');
    await snap(p, 'templates');
    await p.keys(KEYS.esc);
  });
  // Browser takeover (fake takeover server in front of the demo one): the card, then the live view in half blocks.
  {
    const frame = await pageJpegOf(LOGIN_PAGE);
    let fake: FakeBrowserServer | null = null;
    await withDemo(async (p, url) => {
      const bots = await (await fetch(url + '/api/agents', { headers: { 'x-grokbot': '1' } })).json() as { id: string; name: string }[];
      await open(p, 'Shopping');
      await sleep(500);
      fake!.request({ agentId: bots.find((b) => b.name === 'Shopping')!.id, reason: 'ShopMart wants the 2FA code sent to your phone', url: 'https://www.shopmart.co.uk/account/login', title: 'Sign in | ShopMart' });
      await p.waitFor('Needs you in the browser');
      await snap(p, 'takeover-card');
      await p.keys('v');
      await p.waitFor('YOU HAVE THE PAGE');
      await p.waitFor(/▀{20}/);
      await sleep(800);
      await snap(p, 'browser-halfblock');
      await p.keys('\x1d', 'q');
    }, { cols: 120, rows: 40 }, async (up) => (fake = await new FakeBrowserServer(up, () => frame, { fps: 5, page: { url: 'https://www.shopmart.co.uk/account/login', title: 'Sign in | ShopMart', secure: true } }).start()), { TERMBOT_GRAPHICS: 'halfblock' });
  }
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
