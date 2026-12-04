/**
 * A fake browser-takeover server for tests and screenshots: proxies everything to a real Maestro and adds
 * the takeover API from docs/BROWSER-CLIENT.md (advertised in /api/health, takeover list, done/cancel/headed,
 * SSE events) plus the screencast websocket, which streams JPEG frames and records what the client sends.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type net from 'node:net';
import { freePort } from './server.js';

export interface FakeTakeover { id: string; agentId: string; reason: string; url: string; title?: string; liveUrl: string; createdAt: number; expiresAt?: number; status: string; headed?: boolean; shareUrl?: string }

export class FakeBrowserServer {
  url = '';
  private server: http.Server | null = null;
  private sse = new Set<http.ServerResponse>();
  private sockets = new Set<net.Socket>();
  takeovers: FakeTakeover[] = [];
  sessions: { agentId: string; url: string; title?: string }[] = [];
  /** Messages the client sent over the websocket (parsed). */
  received: any[] = [];
  resolved: { id: string; status: string }[] = [];
  /** Takeover ids a link was issued for. */
  links: string[] = [];
  frameTimer: NodeJS.Timeout | null = null;
  sentFrames = 0;

  constructor(private upstream: string, private frames: () => Buffer, private o: { fps?: number; page?: { url: string; title: string; secure: boolean }; device?: { width: number; height: number } } = {}) {}

  async start() {
    const port = await freePort();
    this.url = `http://127.0.0.1:${port}`;
    this.server = http.createServer((req, res) => void this.handle(req, res));
    this.server.on('upgrade', (req, sock: net.Socket) => this.upgrade(req, sock));
    this.server.on('connection', (s) => { s.on('error', () => {}); this.sockets.add(s); s.on('close', () => this.sockets.delete(s)); });
    await new Promise<void>((r) => this.server!.listen(port, '127.0.0.1', r));
    return this;
  }
  async stop() {
    if (this.frameTimer) clearInterval(this.frameTimer);
    for (const r of this.sse) r.end();
    for (const s of this.sockets) s.destroy();
    await new Promise((r) => this.server?.close(r));
  }

  /** Push a takeover request to connected clients (SSE). */
  request(t: Partial<FakeTakeover> & { agentId: string }) {
    const tk: FakeTakeover = { id: `tk-${this.takeovers.length + 1}`, reason: 'Log in to continue', url: 'https://www.tesco.com/account/login', title: 'Sign in | Tesco', liveUrl: '', createdAt: Date.now(), expiresAt: Date.now() + 10 * 60_000, status: 'pending', headed: false, ...t };
    if (!tk.liveUrl) tk.liveUrl = `/takeover/${tk.id}?token=fake`;
    this.takeovers.push(tk);
    this.emit({ type: 'takeover_request', takeover: tk });
    return tk;
  }
  emit(e: unknown) { for (const r of this.sse) r.write(`data: ${JSON.stringify(e)}\n\n`); }

  private json(res: http.ServerResponse, code: number, body: unknown) { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const u = new URL(req.url ?? '/', this.url);
    const p = u.pathname;
    if (p === '/api/capabilities') return this.json(res, 200, { features: ['browser-takeover'] });
    if (p === '/api/browser/takeovers' && req.method === 'GET') return this.json(res, 200, this.takeovers.filter((t) => t.status === 'pending'));
    if (p === '/api/browser/sessions') return this.json(res, 200, this.sessions);
    const lk = /^\/api\/browser\/takeovers\/([^/]+)\/link$/.exec(p);
    if (lk && req.method === 'POST') {
      const t = this.takeovers.find((x) => x.id === decodeURIComponent(lk[1]) && x.status === 'pending');
      if (!t) return this.json(res, 404, { error: 'Takeover not found' });
      this.links.push(t.id);
      return this.json(res, 200, { path: t.liveUrl, url: `${this.url}${t.liveUrl}#single-use-${this.links.length}`, expiresAt: Date.now() + 900_000, loopbackOnly: true });
    }
    const m = /^\/api\/browser\/takeovers\/([^/]+)\/(done|cancel|headed)$/.exec(p);
    if (m && req.method === 'POST') {
      const t = this.takeovers.find((x) => x.id === decodeURIComponent(m[1]) && x.status === 'pending');
      if (!t) return this.json(res, 404, { error: 'No such takeover' });
      if (m[2] === 'headed') return this.json(res, 409, { error: 'the browser runs headless here' });
      t.status = m[2] === 'done' ? 'done' : 'cancelled';
      this.resolved.push({ id: t.id, status: t.status });
      this.json(res, 200, { ok: true });
      this.emit({ type: 'takeover_resolved', id: t.id, status: t.status });
      return;
    }
    // proxy
    const body = await new Promise<Buffer>((r) => { const c: Buffer[] = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
    const up = await fetch(this.upstream + req.url, { method: req.method, headers: Object.fromEntries(Object.entries(req.headers).filter(([k]) => !['host', 'connection', 'content-length'].includes(k)).map(([k, v]) => [k, String(v)])), body: body.length ? body : undefined, redirect: 'manual' }).catch(() => null);
    if (!up) { res.writeHead(502); res.end(); return; }
    if (p === '/api/health' && up.ok) { const j: any = await up.json(); return this.json(res, 200, { ...j, features: [...(j.features ?? []), 'browser-takeover'] }); }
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

  // ---- a minimal RFC 6455 server: text frames out, masked text frames in ----
  private upgrade(req: http.IncomingMessage, sock: net.Socket) {
    const p = new URL(req.url ?? '/', this.url).pathname;
    if (!/^\/api\/(browser\/takeovers\/[^/]+|agents\/[^/]+\/browser)\/ws$/.test(p)) { sock.end('HTTP/1.1 404 Not Found\r\n\r\n'); return; }
    // like the real server: an owner API client (x-maestro, or x-grokbot before the rename) with no Origin
    if ((req.headers['x-maestro'] ?? req.headers['x-grokbot']) !== '1' || req.headers.origin) { sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const accept = crypto.createHash('sha1').update(String(req.headers['sec-websocket-key']) + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    this.sockets.add(sock);
    sock.on('error', () => {});
    let buf = Buffer.alloc(0);
    const send = (text: string) => {
      const data = Buffer.from(text);
      const head = data.length < 126 ? Buffer.from([0x81, data.length]) : data.length < 65536 ? Buffer.from([0x81, 126, data.length >> 8, data.length & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x81; b[1] = 127; b.writeBigUInt64BE(BigInt(data.length), 2); return b; })();
      if (!sock.destroyed) sock.write(Buffer.concat([head, data]));
    };
    let seq = 0;
    const page = this.o.page ?? { url: 'https://www.tesco.com/account/login', title: 'Sign in | Tesco', secure: true };
    const device = this.o.device ?? { width: 1280, height: 800 };
    const startFrames = () => {
      send(JSON.stringify({ type: 'page', ...page }));
      const tick = () => { seq++; this.sentFrames++; send(JSON.stringify({ type: 'frame', seq, data: this.frames().toString('base64'), metadata: { deviceWidth: device.width, deviceHeight: device.height, pageScaleFactor: 1, offsetTop: 0, scrollOffsetX: 0, scrollOffsetY: 0, timestamp: Date.now() / 1000 } })); };
      tick();
      if (this.frameTimer) clearInterval(this.frameTimer);
      this.frameTimer = setInterval(tick, 1000 / (this.o.fps ?? 20));
    };
    sock.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 2) {
        const op = buf[0] & 15; let len = buf[1] & 127; let off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; } else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        const masked = buf[1] & 128;
        if (buf.length < off + (masked ? 4 : 0) + len) return;
        const mask = masked ? buf.subarray(off, off + 4) : null; off += masked ? 4 : 0;
        const payload = Buffer.from(buf.subarray(off, off + len));
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        buf = buf.subarray(off + len);
        if (op === 8) { if (this.frameTimer) clearInterval(this.frameTimer); this.frameTimer = null; sock.end(Buffer.from([0x88, 0])); return; }
        if (op === 9) { sock.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload])); continue; }
        if (op !== 1) continue;
        let msg: any; try { msg = JSON.parse(payload.toString()); } catch { continue; }
        this.received.push(msg);
        if (msg.type === 'hello') startFrames();
        if (msg.type === 'navigate') { page.url = msg.url; send(JSON.stringify({ type: 'page', ...page })); }
      }
    });
    sock.on('close', () => { if (this.frameTimer) clearInterval(this.frameTimer); this.frameTimer = null; });
  }
}
