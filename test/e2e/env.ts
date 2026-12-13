import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Pty, sleep, type PtyOpts } from '../harness/pty.js';
import { TestServer, freePort } from '../harness/server.js';

export interface Launch { srv: TestServer; pty: Pty; home: string; url: string; api: TestServer['api']; done(): Promise<void> }

/** A home dir with config pointing at `url` (so first-run onboarding is skipped unless asked). */
export function home(url?: string, extra: Record<string, unknown> = {}) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'gbt-e2e-home-'));
  if (url) fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify({ version: 1, server: url, updateCheck: false, ...extra }));
  return h;
}

/** Real server (mock provider) + the TUI in a pty pointed at it. `agents` are created before the TUI starts. */
export async function launch(o: { agents?: { name: string; avatar?: string; title?: string }[]; pty?: PtyOpts; serverEnv?: Record<string, string>; before?: (srv: TestServer) => Promise<void>; seedState?: (ids: Record<string, string>) => unknown } = {}): Promise<Launch> {
  const srv = new TestServer(await freePort(), undefined, o.serverEnv);
  if (o.before) await o.before(srv);
  await srv.start();
  const ids: Record<string, string> = {};
  for (const a of o.agents ?? []) ids[a.name] = (await srv.api<{ id: string }>('POST', '/api/agents', a)).id;
  const h = home(srv.url);
  if (o.seedState) fs.writeFileSync(path.join(h, 'state.json'), JSON.stringify(o.seedState(ids)));
  const pty = new Pty({ ...o.pty, env: { TERMBOT_HOME: h, ...(o.pty?.env ?? {}) } });
  return {
    srv, pty, home: h, url: srv.url, api: srv.api.bind(srv),
    async done() { await pty.kill(); await srv.stop(); srv.cleanup(); fs.rmSync(h, { recursive: true, force: true }); },
  };
}

export const tick = (ms = 250) => sleep(ms);
export { sleep };
