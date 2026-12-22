import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';

const checker = path.resolve(import.meta.dirname, '../../scripts/release/check-build.mjs');
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function installed() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-template-check-'));
  roots.push(root);
  const write = (name: string, value: object | string) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const version = '0.4.0';
  write('install.json', { kind: 'binary', version, appDir: 'app-123', noServer: false });
  write('app-123/build.json', {
    termbot: version, server: version, appRevision: 'client', serverRevision: 'server', target: 'windows-x64', multicall: true,
  });
  write('server/package.json', { name: 'maestro', version, termbotMulticall: true });
  for (const id of ['assistant', 'coder', 'researcher', 'trading-journal', 'writer']) {
    write(`server/templates/${id}/bot.json`, { format: 'maestro-bot', formatVersion: 1, template: { id }, agent: { name: id } });
    write(`server/templates/${id}/SOUL.md`, 'Soul');
    write(`server/templates/${id}/AGENTS.md`, 'Rules');
  }
  write('server/templates/coder/skills/code-review/SKILL.md', 'Review');
  write('server/templates/researcher/skills/source-check/SKILL.md', 'Sources');
  const check = () => spawnSync(process.execPath, [checker, 'windows-x64'], {
    cwd: root, encoding: 'utf8',
    env: {
      TERMBOT_ROOT: root, VERSION: version, GITHUB_SHA: 'client', TERMBOT_SERVER_REVISION: 'server',
      TERMBOT_REQUIRE_SIGNATURE: '1',
    },
  });
  return { root, write, check };
}

it('checks templates in the installed server, not the build checkout or an old version', () => {
  const { root, check } = installed();
  const complete = check();
  expect(complete.status, complete.stderr).toBe(0);
  fs.renameSync(path.join(root, 'server/templates'), path.join(root, 'app-123/templates'));
  const missing = check();
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain('templates');
});

it('does not accept a revision-only record in the signed release gate', () => {
  const { write, check } = installed();
  write('install.json', { version: '0.4.0', appDir: 'app-123' });
  write('server/package.json', { version: '0.4.0' });
  const missing = check();
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain('binary');
});

it.each([
  ['assistant/bot.json', '{"format":"maestro-bot","formatVersion":1,"template":{"id":"other"}}'],
  ['writer/SOUL.md', ''],
  ['researcher/skills/source-check/SKILL.md', ' '],
  ['coder/USER.md', 'local settings'],
])('rejects incomplete or unexpected installed template assets: %s', (file, content) => {
  const { write, check } = installed();
  write(`server/templates/${file}`, content);
  const invalid = check();
  expect(invalid.status).toBe(1);
  expect(invalid.stderr).toContain(path.basename(file));
});
