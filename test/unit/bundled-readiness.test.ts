import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { start, status } from '../../src/server.js';
import { readInstallRecord } from '../../src/update/install.js';
import { platformTarget } from '../../src/update/service.js';
import { readUpdateState } from '../../src/update/state.js';
import { activate } from '../../src/update/transaction.js';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const ready = { version: '0.4.0', schemaVersion: 1, apiVersion: 1, ok: true, checks: { database: 'ok', provider: 'warn' } };
const broken = { ...ready, ok: false, checks: { database: 'fail' } };

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-readiness-'));
  roots.push(root);
  const env = { TERMBOT_ROOT: root, HOME: root };
  const url = 'http://127.0.0.1:7777';
  const stage = path.join(root, 'candidate');
  function pair(dir: string, version: string) {
    fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'server/dist/server'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'server/dist/server/index.js'), '');
    fs.writeFileSync(path.join(dir, 'server/package.json'), JSON.stringify({ name: 'maestro', version }));
    return { kind: 'binary', version, server: { version } };
  }
  const install = pair(root, '0.4.0');
  const next = pair(stage, '0.4.1');
  fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify(install));
  fs.mkdirSync(path.join(root, 'run'));
  fs.writeFileSync(path.join(root, 'run/server.json'), JSON.stringify({ pid: process.pid, port: 7777, url }));
  return { root, stage, install, next, env, url };
}

it.each([
  ['server and database failed', broken],
  ['server failed', { ...ready, ok: false }],
  ['database failed', { ...ready, checks: { database: 'fail' } }],
  ['missing database result', { ...ready, checks: {} }],
  ['missing readiness flag', { ...ready, ok: undefined }],
] as const)('rejects HTTP 200 when bundled readiness is not confirmed (%s)', async (_name, payload) => {
  const { env } = fixture();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(payload));
  expect(await status(env)).toMatchObject({ running: true, healthy: false, compatible: false });
  await expect(start(env)).rejects.toThrow();
});

it('accepts a healthy offline server with a provider warning', async () => {
  const { env, url } = fixture();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(ready));
  expect(await status(env)).toMatchObject({ running: true, healthy: true, compatible: true });
  expect(await start(env)).toBe(url);
});

it('rolls back a replacement reporting a failed database over HTTP 200', async () => {
  const f = fixture();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json(readInstallRecord(f.root)?.version === f.next.version ? broken : ready));
  fs.writeFileSync(path.join(f.root, 'app/marker'), 'original');
  await expect(activate({
    ...f, target: platformTarget('linux', 'x64'), now: Date.now(), probe: async () => ({ ok: true }),
    server: { status, start: async () => f.url, stop: async () => true },
  })).rejects.toMatchObject({ recovered: true, restarted: true });
  expect(fs.readFileSync(path.join(f.root, 'app/marker'), 'utf8')).toBe('original');
  expect(readInstallRecord(f.root)).toMatchObject(f.install);
  expect(readUpdateState(f.root)).toMatchObject({ failedVersion: f.next.version, lastRollback: { from: f.install.version } });
  expect(await status(f.env)).toMatchObject({ running: true, healthy: true, compatible: true });
});
