/**
 * A fake of the newer Maestro APIs for tests: proxies everything to a real Maestro and adds
 *  - bot messaging v2 (docs/BOT-MESSAGING.md): `bot-messaging-v2` in /api/health, chains, chain tree, cancel (cascading),
 *    mailbox/peer status, work-thread messages, SSE `agent_message.*`
 *  - approvals v2 (docs/APPROVALS.md): `approval-policy` in /api/health, policy level, decide with remember, bulk, digest
 * It records what the client sent so tests can assert on it.
 */
import http from 'node:http';
import type net from 'node:net';
import { freePort } from './server.js';

export interface FakeRec { id: string; chainId: string; hop: number; path: string[]; parentId: string | null; replyTo: string | null; fromAgentId: string; toAgentId: string; fromThreadId: string; workThreadId: string | null; senderMessageId: string | null; targetMessageId: string | null; replyMessageId: string | null; intent: string; priority: string; address: string | null; message: string; reply: string | null; error: string | null; note: string | null; status: string; delivery: string; attempts: number; createdAt: number; updatedAt: number; finishedAt: number | null; readAt: number | null; replyReadAt: number | null }
export interface FakeApproval { id: string; agentId: string; threadId: string; tool: string; args: Record<string, unknown>; reason: string; createdAt: number; expiresAt: number; risk?: string; kinds?: string[]; target?: string; rememberTool?: string }

export class FakeMaestro {
  url = '';
  private server: http.Server | null = null;
  private sse = new Set<http.ServerResponse>();
  private sockets = new Set<net.Socket>();
  features: string[];
  recs: FakeRec[] = [];
  approvals: FakeApproval[] = [];
  peers: Record<string, { status: string; queued: number }> = {};
  threads: Record<string, unknown[]> = {};
  policyLabel = 'Balanced (set for this bot)';
  /** What the client sent. */
  cancelled: string[] = [];
  decisions: { id: string; approved: boolean; remember?: string }[] = [];
  bulks: { ids: string[]; approved: boolean }[] = [];
  oldRoute: { id: string; approved: boolean }[] = [];
  private n = 0;

  constructor(private upstream: string, o: { messaging?: boolean; approvals?: boolean } = {}) {
    this.features = [...(o.messaging === false ? [] : ['bot-messaging-v2']), ...(o.approvals === false ? [] : ['approval-policy'])];
  }
  async start() {
    const port = await freePort();
    this.url = `http://127.0.0.1:${port}`;
    this.server = http.createServer((req, res) => void this.handle(req, res));
    this.server.on('connection', (s) => { s.on('error', () => {}); this.sockets.add(s); s.on('close', () => this.sockets.delete(s)); });
    await new Promise<void>((r) => this.server!.listen(port, '127.0.0.1', r));
    return this;
  }
  async stop() { for (const r of this.sse) r.end(); for (const s of this.sockets) s.destroy(); await new Promise((r) => this.server?.close(r)); }

  emit(e: unknown) { for (const r of this.sse) r.write(`data: ${JSON.stringify(e)}\n\n`); }
  rec(o: Partial<FakeRec> & { fromAgentId: string; toAgentId: string }): FakeRec {
    const id = `am-${++this.n}`;
    const r: FakeRec = { id, chainId: 'chain-1', hop: 1, path: [o.fromAgentId], parentId: null, replyTo: null, fromThreadId: `agent:${o.fromAgentId}`, workThreadId: `agentmsg:chain-1:${o.toAgentId}`, senderMessageId: null, targetMessageId: null, replyMessageId: null, intent: 'request', priority: 'normal', address: null, message: 'Please check the numbers', reply: null, error: null, note: null, status: 'running', delivery: 'async', attempts: 1, createdAt: Date.now() + this.n, updatedAt: Date.now() + this.n, finishedAt: null, readAt: null, replyReadAt: null, ...o };
    this.recs.push(r);
    this.emit({ type: 'agent_message.created', agentMessage: r });
    return r;
  }
  update(id: string, patch: Partial<FakeRec>) { const r = this.recs.find((x) => x.id === id)!; Object.assign(r, patch, { updatedAt: Date.now() }); this.emit({ type: 'agent_message.updated', agentMessage: r }); return r; }
  request(a: Partial<FakeApproval> & { agentId: string }): FakeApproval {
    const ap: FakeApproval = { id: `ap-${++this.n}`, threadId: `agent:${a.agentId}`, tool: 'run_shell', args: { command: 'npm test' }, reason: 'run the tests', createdAt: Date.now(), expiresAt: Date.now() + 3_600_000, ...a };
    this.approvals.push(ap);
    this.emit({ type: 'approval_request', approval: ap });
    return ap;
  }
  digest() {
    const byAgent: Record<string, number> = {}, byTool: Record<string, number> = {};
    for (const a of this.approvals) { byAgent[a.agentId] = (byAgent[a.agentId] ?? 0) + 1; byTool[a.tool] = (byTool[a.tool] ?? 0) + 1; }
    this.emit({ type: 'approval_digest', count: this.approvals.length, byAgent, byTool, ids: this.approvals.map((a) => a.id) });
  }

  private json(res: http.ServerResponse, code: number, body: unknown) { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); }
  private descendants(id: string): FakeRec[] { const kids = this.recs.filter((r) => r.parentId === id); return kids.flatMap((k) => [k, ...this.descendants(k.id)]); }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const u = new URL(req.url ?? '/', this.url);
    const p = u.pathname;
    const body = await new Promise<Buffer>((r) => { const c: Buffer[] = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
    const input = (): any => { try { return JSON.parse(body.toString() || '{}'); } catch { return {}; } };
    const msg = this.features.includes('bot-messaging-v2'), apr = this.features.includes('approval-policy');
    if (msg) {
      if (p === '/api/agent-messages/chains') {
        const ids = [...new Set(this.recs.map((r) => r.chainId))];
        return this.json(res, 200, { chains: ids.map((cid) => { const rs = this.recs.filter((r) => r.chainId === cid); return { chainId: cid, startedAt: rs[0].createdAt, updatedAt: Math.max(...rs.map((r) => r.updatedAt)), messages: rs.length, active: rs.some((r) => r.status === 'queued' || r.status === 'running'), problems: rs.filter((r) => ['failed', 'rejected', 'cancelled', 'expired'].includes(r.status)).length, agents: [...new Set(rs.flatMap((r) => [r.fromAgentId, r.toAgentId]))], root: rs[0] }; }) });
      }
      const ch = /^\/api\/agent-messages\/chains\/([^/]+)$/.exec(p);
      if (ch) { const rs = this.recs.filter((r) => r.chainId === decodeURIComponent(ch[1])); return rs.length ? this.json(res, 200, { chainId: decodeURIComponent(ch[1]), messages: rs }) : this.json(res, 404, { error: 'No such chain' }); }
      const cancel = /^\/api\/agent-messages\/([^/]+)\/cancel$/.exec(p);
      if (cancel && req.method === 'POST') {
        const r = this.recs.find((x) => x.id === decodeURIComponent(cancel[1]));
        if (!r) return this.json(res, 404, { error: 'No such message' });
        this.cancelled.push(r.id);
        for (const x of [r, ...this.descendants(r.id)]) if (x.status === 'queued' || x.status === 'running') this.update(x.id, { status: 'cancelled', finishedAt: Date.now() });
        return this.json(res, 200, r);
      }
      const mb = /^\/api\/agents\/([^/]+)\/mailbox$/.exec(p);
      if (mb) { const id = decodeURIComponent(mb[1]); const pr = this.peers[id] ?? { status: 'available', queued: 0 }; return this.json(res, 200, { agentId: id, status: pr.status, messages: Array.from({ length: pr.queued }, () => ({ status: 'queued' })) }); }
      const th = /^\/api\/threads\/([^/]+)\/messages$/.exec(p);
      if (th && this.threads[decodeURIComponent(th[1])]) return this.json(res, 200, { messages: this.threads[decodeURIComponent(th[1])] });
    }
    if (apr) {
      if (p === '/api/approvals/policy') return this.json(res, 200, { effective: { level: 'balanced', source: 'agent', label: this.policyLabel } });
      if (p === '/api/approvals' && req.method === 'GET') return this.json(res, 200, this.approvals);
      const d = /^\/api\/approvals\/([^/]+)\/decide$/.exec(p);
      if (d && req.method === 'POST') {
        const id = decodeURIComponent(d[1]); const a = this.approvals.find((x) => x.id === id);
        if (!a) return this.json(res, 404, { error: 'No such approval' });
        const b = input();
        if (b.remember && b.approved && a.kinds?.length) return this.json(res, 400, { error: `"${a.kinds[0]}" always asks` });
        this.decisions.push({ id, approved: !!b.approved, ...(b.remember ? { remember: b.remember } : {}) });
        this.approvals = this.approvals.filter((x) => x.id !== id);
        return this.json(res, 200, { ok: true });
      }
      if (p === '/api/approvals/bulk' && req.method === 'POST') {
        const b = input(); const ids: string[] = (b.ids ?? []).filter((i: string) => this.approvals.some((a) => a.id === i));
        this.bulks.push({ ids, approved: !!b.approved });
        this.approvals = this.approvals.filter((a) => !ids.includes(a.id));
        return this.json(res, 200, { ok: true, resolved: ids });
      }
    }
    const old = /^\/api\/approvals\/([^/]+)$/.exec(p);
    if (old && req.method === 'POST' && this.approvals.some((a) => a.id === decodeURIComponent(old[1]))) {
      const id = decodeURIComponent(old[1]); this.oldRoute.push({ id, approved: !!input().approved }); this.approvals = this.approvals.filter((a) => a.id !== id);
      return this.json(res, 200, { ok: true });
    }
    // A disabled feature must look like an older server: no flag, and 404 on its endpoints (so probes fail too)
    if (!msg && (/^\/api\/agent-messages\/(chains|[^/]+\/cancel)/.test(p) || /^\/api\/agents\/[^/]+\/mailbox$/.test(p))) return this.json(res, 404, { error: 'Not found' });
    if (!apr && (p === '/api/approvals/policy' || p === '/api/approvals/bulk' || /^\/api\/approvals\/[^/]+\/decide$/.test(p))) return this.json(res, 404, { error: 'Not found' });
    if (p === '/api/capabilities') return this.json(res, 404, { error: 'Not found' });
    // proxy the rest
    const up = await fetch(this.upstream + req.url, { method: req.method, headers: Object.fromEntries(Object.entries(req.headers).filter(([k]) => !['host', 'connection', 'content-length'].includes(k)) as [string, string][]), body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body }).catch(() => null);
    if (!up) { res.writeHead(502); res.end(); return; }
    if (p === '/api/health' && up.ok) { const j: any = await up.json(); return this.json(res, 200, { ...j, features: [...(j.features ?? []).filter((x: string) => x !== 'bot-messaging-v2' && x !== 'approval-policy'), ...this.features] }); }
    const headers: Record<string, string> = {};
    up.headers.forEach((v, k) => { if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)) headers[k] = v; });
    res.writeHead(up.status, headers);
    if (p === '/api/events') {
      this.sse.add(res);
      res.on('close', () => this.sse.delete(res));
      const reader = up.body!.getReader();
      void (async () => { try { for (;;) { const { done, value } = await reader.read(); if (done) break; res.write(Buffer.from(value)); } } catch { /* closed */ } res.end(); })();
      return;
    }
    res.end(Buffer.from(await up.arrayBuffer()));
  }
}
