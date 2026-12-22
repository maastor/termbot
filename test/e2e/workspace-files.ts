// node --import tsx test/e2e/workspace-files.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pageJpeg } from '../helpers/frames.js';
import { KEYS, Pty } from '../harness/pty.js';
import { TestServer } from '../harness/server.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-files-'));
const server = new TestServer(0, path.join(tmp, 'server'), { LLM_PROVIDER: 'mock', HOME: tmp });
let p: Pty | undefined;
try {
  await server.start();
  const bot = await server.api<{ id: string }>('POST', '/api/agents', { name: 'Lumen' });
  const { root } = await server.api<{ root: string }>('GET', `/api/workspace?agentId=${bot.id}&path=.`);
  assert.equal(root, path.join(server.dataDir, 'workspace', 'bots', bot.id));
  const folder = path.join(root, 'specimens');
  fs.mkdirSync(folder);
  const file = 'payload #1.bin';
  const source = path.join(tmp, file);
  const payload = Buffer.from([0, 255, 0x80, 0xc0, 0x1b, 13, 10, 0, 1]);
  const downloaded = path.join(tmp, 'result.bin');
  const existing = path.join(tmp, 'existing.bin');
  const sentinel = Buffer.from([0, 32, 128]);
  fs.writeFileSync(source, payload);
  fs.writeFileSync(existing, sentinel);
  const image = pageJpeg(64, 32);
  await server.api('POST', `/api/agents/${bot.id}/messages`, {
    content: 'sample', attachments: [{ type: 'image', name: 'fixture.jpg', dataUrl: `data:image/jpeg;base64,${image.toString('base64')}` }],
  });

  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ version: 1, server: server.url, updateCheck: false }));
  p = new Pty({
    cols: 80, rows: 24, env: { HOME: tmp, TERMBOT_HOME: tmp },
    cmd: [process.execPath, '--import', 'tsx', '--input-type=module', '-e', "import { main } from './src/cli.ts'; process.exit(await main([]));"],
  });
  await p.waitFor('Lumen');
  await p.keys('/', 'Lumen', KEYS.enter);
  await p.waitFor('Message Lumen');
  await p.keys(KEYS.esc, '6');
  await p.waitFor('specimens/');
  await p.keys(KEYS.enter);
  await p.waitFor('This folder is empty');
  await p.keys('u');
  await p.waitFor('Upload to specimens');
  await p.keys(KEYS.paste(source), KEYS.enter);
  await p.waitFor('d download');
  assert.deepEqual(fs.readFileSync(path.join(folder, file)), payload);
  await p.keys('u', KEYS.paste(existing), KEYS.tab, KEYS.paste(file), KEYS.enter);
  await p.waitFor('Replace workspace file?');
  await p.keys('n');
  await p.waitFor('Upload to specimens');
  assert.deepEqual(fs.readFileSync(path.join(folder, file)), payload);
  await p.keys(KEYS.esc, KEYS.enter);
  await p.waitFor('Binary file');
  await p.keys('d');
  await p.waitFor('Save to local file');
  await p.keys(KEYS.paste(existing), KEYS.enter);
  await p.waitFor('Local file exists');
  assert.deepEqual(fs.readFileSync(existing), sentinel);
  await p.keys(KEYS.esc, 'd', KEYS.paste(downloaded), KEYS.enter);
  await p.waitFor(`Saved ${payload.length} bytes`);
  assert.deepEqual(fs.readFileSync(downloaded), payload);

  await p.keys('1', 'g');
  await p.waitFor('fixture.jpg');
  await p.keys('[', '[', 'v');
  await p.waitFor('64x32');
  assert.ok(p.screen().includes('▀'.repeat(24)));
  const saved = path.join(tmp, 'saved.jpg');
  await p.keys('s');
  await p.waitFor('Save image');
  await p.keys(KEYS.paste(saved), KEYS.enter);
  await p.waitFor(`Saved ${image.length} bytes`);
  assert.deepEqual(fs.readFileSync(saved), image);
  console.log('PASS: bot folder upload, no-clobber download, selected message JPEG preview and original image save.');
} finally {
  await p?.kill();
  await server.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
