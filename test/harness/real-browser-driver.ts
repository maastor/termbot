/**
 * Runs a REAL local-grokbot (one that has the browser takeover API) in-process, with a fake login site, and lets a test
 * start a takeover over stdin. Run it with the server checkout as cwd so its own node_modules resolve:
 *
 *   cd <local-grokbot checkout> && npx tsx <termbot>/test/harness/real-browser-driver.ts
 *
 * stdout: one JSON line {ready:true,url,agentId,agentName,site} then {takeover:{...}} / {finished:'…'} lines.
 * stdin:  one JSON line per command: {cmd:'takeover',reason,path?} | {cmd:'stop'}.
 * Not used by the default test run (it needs the server checkout and Chrome); see test/e2e/browser-real.test.ts.
 */
import { createInterface } from 'node:readline';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

const root = process.cwd();
const imp = (p: string) => import(path.join(root, p));
const { createApp } = await imp('server/app.ts');
const { startSite } = await imp('test/browser/site.ts');
const { requestTakeoverTool } = await imp('server/browser/tool.ts');
const { tempDirs } = await imp('test/e2e/harness.ts');

const dirs = tempDirs('termbot-real-');
const ctx = await createApp({ env: { dataDir: dirs.dataDir, skillsDir: dirs.skillsDir, host: '127.0.0.1', port: 0 } });
ctx.store.setSettings({ provider: 'mock', shellApproval: 'risky' });
await ctx.app.listen({ port: 0, host: '127.0.0.1' });
const url = `http://127.0.0.1:${(ctx.app.server.address() as AddressInfo).port}`;
const site = await startSite();
const agents = await (await fetch(url + '/api/agents', { headers: { 'x-grokbot': '1' } })).json() as { id: string; name: string }[];
const agent = agents[0];
const put = await fetch(`${url}/api/agents/${agent.id}/browser`, { method: 'PUT', headers: { 'x-grokbot': '1', 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true, allowlist: ['127.0.0.1'] }) });
if (!put.ok) throw new Error(`enabling the browser failed: ${put.status}`);
const say = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\n');
say({ ready: true, url, agentId: agent.id, agentName: agent.name, site: site.url('/') });

const stop = async () => { await ctx.close(); await site.close(); dirs.rm(); process.exit(0); };
createInterface({ input: process.stdin }).on('line', (line) => {
  let c: any; try { c = JSON.parse(line); } catch { return; }
  if (c.cmd === 'stop') void stop();
  if (c.cmd === 'page') {
    const page = ctx.services.browser?.get(agent.id)?.page();
    void Promise.resolve(page ? Promise.all([page.title(), Promise.resolve(page.url())]) : ['', '']).then(([title, u]: string[]) => say({ page: { title, url: u } }));
  }
  if (c.cmd === 'takeover') {
    const run = requestTakeoverTool.run({ reason: c.reason, url: site.url(c.path ?? '/login') }, { app: ctx.services, agentId: agent.id, threadId: `agent:${agent.id}`, depth: 0, signal: new AbortController().signal, card: {} });
    void Promise.resolve(run).then((r: unknown) => say({ finished: String(r) }));
  }
});
process.on('SIGTERM', () => void stop());
