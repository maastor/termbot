import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { home } from '../../../test/e2e/env.js';
import { pairedJourney, until } from '../../../test/harness/journey.js';
import { KEYS, Pty, ROOT } from '../../../test/harness/pty.js';

// One disposable server; relaunch a separate terminal profile while the observer stays open.
await pairedJourney(async ({ server, terminal, web, grok, action, capture, save }) => {
  const { enter, esc, ctrl } = KEYS;
  const profile = home(server.url);
  const messages = () => server.api('GET', `/api/agents/${grok}/messages`);
  const composer = web.getByRole('combobox', { name: 'Message Grok', exact: true });
  const recovery = web.getByRole('checkbox', { name: 'Recover text drafts in this tab' });
  const settings = web.getByRole('dialog', { name: 'Settings', exact: true });
  async function toggleWeb(enable: boolean) {
    await web.locator('aside button', { hasText: 'Settings' }).click();
    assert.equal(await recovery.isChecked(), !enable);
    await recovery.click();
    assert.equal(await recovery.isChecked(), enable);
    await settings.getByRole('button', { name: 'Close dialog' }).click();
  }
  async function toggleTerminal(p: Pty, enable: boolean) {
    await p.keys(esc, '7');
    await p.waitFor('Providers');
    const row = await until('local draft setting', async () => {
      const cell = p.cellAt('Recover text drafts');
      if (!cell) await p.type('jjjj');
      return cell ?? undefined;
    });
    await p.waitFor(enable ? /Recover text drafts\s+off/ : /Recover text drafts\s+on/);
    await p.keys(KEYS.click(row.x, row.y));
    await p.waitFor(enable ? 'Recover text drafts on this terminal?' : 'Turn off and erase saved drafts?');
    await p.keys('y');
    await p.waitFor(enable ? /Recover text drafts\s+on/ : /Recover text drafts\s+off/);
    await p.keys(esc);
    await p.waitFor('esc bots');
  }
  const exits: number[] = [];
  async function launch(drive: (p: Pty) => Promise<void>) {
    const p = new Pty({
      cmd: [process.execPath, path.join(ROOT, 'bin/termbot.js'), '--server', server.url, '--no-autostart', '--no-update-check'],
      env: { TERMBOT_HOME: profile },
    });
    try {
      await p.waitFor('enter open');
      await p.keys(enter);
      await p.waitFor('esc bots');
      await drive(p);
      await p.keys(ctrl('c'), ctrl('c'));
      const code = await until('normal terminal exit', async () => p.exitCode ?? undefined);
      assert.equal(code, 0);
      exits.push(code);
    } catch (error) {
      save('profile-failure.txt', p.screen());
      throw error;
    } finally {
      await p.kill();
    }
  }

  action('Opt in separately on Web and termBot. Reload the tab and relaunch the terminal.');
  await toggleWeb(true);
  await composer.fill('Web draft');
  await launch(async p => {
    await toggleTerminal(p, true);
    await p.type('Terminal draft');
    save('typed.txt', await p.waitFor('Terminal draft'));
  });
  await web.reload();
  assert.equal(await composer.inputValue(), 'Web draft');
  await launch(async p => {
    save('restored.txt', await p.waitFor('Terminal draft'));
    await toggleTerminal(p, false);
    await p.waitFor('Terminal draft');
  });
  await capture('restored');
  await toggleWeb(false);
  assert.equal(await composer.inputValue(), 'Web draft');
  await web.reload();
  assert.equal(await composer.inputValue(), '');
  await launch(async p => {
    await p.waitFor('Message Grok');
    assert(!p.screen().includes('Terminal draft'));
  });
  assert.deepEqual(await messages(), []);

  action('Upload binary bytes in Web and download the same file in both clients.');
  const name = 'payload #1.bin';
  const buffer = Buffer.from([0, 255, 128, 192, 27, 13, 10, 0, 1]);
  await web.locator('header nav button[aria-label="Files"]').click();
  await web.getByRole('button', { name: 'Upload', exact: true }).waitFor();
  await web.getByLabel('Choose files to upload').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  const link = web.getByLabel(`Download ${name}`, { exact: true });
  const [download] = await Promise.all([web.waitForEvent('download'), link.click()]);
  assert.deepEqual(fs.readFileSync((await download.path())!), buffer);
  await terminal.keys(esc, '6');
  await terminal.waitFor(name);
  const local = path.join(profile, 'result.bin');
  await terminal.keys('d');
  await terminal.waitFor('Save to local file');
  await terminal.keys(KEYS.paste(local), enter);
  await terminal.waitFor(`Saved ${buffer.length} bytes`);
  assert.deepEqual(fs.readFileSync(local), buffer);
  await capture('download');
  const stored = await messages();
  assert.deepEqual(stored, []);
  save('stored.json', { grok, name, bytes: buffer.toString('hex'), exits, messages: stored });
});
