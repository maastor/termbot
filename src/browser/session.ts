/**
 * The screencast websocket. Frames come in as fast as the server sends them; only the newest is kept and
 * handed over at most every `intervalMs` (≈10 fps), and only when the consumer is ready, so a slow terminal
 * drops stale frames instead of queueing them. Frames and input are never logged.
 */
import { parseServerMsg, type ClientMsg, type FrameMeta, type ServerMsg } from './protocol.js';
import { OWNER_HEADERS } from '../api/client.js';

export interface WsLike {
  readyState: number;
  binaryType?: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export type WsFactory = (url: string) => WsLike;

export interface IncomingFrame { jpeg: Uint8Array; meta: Partial<FrameMeta>; seq?: number }
export interface SessionHandlers {
  open(): void;
  /** Called with the newest frame when the consumer is ready; return true once it's drawn (the frame is acked). */
  frame(f: IncomingFrame): void;
  page(p: Extract<ServerMsg, { type: 'page' }>): void;
  status(s: Extract<ServerMsg, { type: 'status' }>): void;
  /** An informational message from the server (a refused navigation, watch-only). */
  notice?(n: Extract<ServerMsg, { type: 'notice' }>): void;
  closed(reason: string, clean: boolean): void;
}

export const defaultWs: WsFactory = (url) => {
  const W = (globalThis as any).WebSocket;
  if (!W) throw new Error('This runtime has no WebSocket (needs Node 22+).');
  // The server's owner marker, as on every API call (undici's WebSocket takes headers; it sends no Origin).
  return new W(url, { headers: OWNER_HEADERS }) as WsLike;
};

export class BrowserSession {
  private ws: WsLike | null = null;
  private latest: IncomingFrame | null = null;
  private meta: Partial<FrameMeta> = {};
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private closedByUs = false;
  /** Frames replaced before they were drawn (the terminal or decoder couldn't keep up). */
  dropped = 0;
  delivered = 0;

  constructor(readonly url: string, private h: SessionHandlers, private o: { ws?: WsFactory; intervalMs?: number; hello: Extract<ClientMsg, { type: 'hello' }> }) {}

  start() {
    let ws: WsLike;
    try { ws = (this.o.ws ?? defaultWs)(this.url); } catch (e) { this.h.closed((e as Error).message, false); return; }
    this.ws = ws;
    try { ws.binaryType = 'arraybuffer'; } catch { /* fake */ }
    ws.onopen = () => { if (this.ws === ws) { this.send(this.o.hello); this.h.open(); } };
    ws.onmessage = (ev) => { if (this.ws === ws) this.onMessage(ev.data); };
    ws.onerror = () => { /* onclose follows with the reason */ };
    ws.onclose = (ev) => { this.stopPump(); this.ws = null; if (!this.closedByUs) this.h.closed(ev?.reason || (ev?.code === 1000 ? 'closed' : `connection lost${ev?.code ? ` (${ev.code})` : ''}`), ev?.code === 1000); };
    this.timer = setInterval(() => this.pump(), this.o.intervalMs ?? 100);
  }

  private onMessage(data: unknown) {
    if (typeof data === 'string') {
      const msg = parseServerMsg(data);
      if (!msg) return;
      if (msg.type === 'frame') this.offer({ jpeg: Buffer.from(msg.data, 'base64'), meta: { ...this.meta, ...msg.metadata }, seq: msg.seq });
      else if (msg.type === 'meta') this.meta = { ...this.meta, ...msg.metadata };
      else if (msg.type === 'page') this.h.page(msg);
      else if (msg.type === 'status') this.h.status(msg);
      else if (msg.type === 'notice') this.h.notice?.(msg);
      return;
    }
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null;
    if (bytes) this.offer({ jpeg: bytes, meta: { ...this.meta } });
  }

  private offer(f: IncomingFrame) {
    if (this.latest) this.dropped++;
    this.latest = f;
  }

  /** Hand the newest frame over, unless the consumer is still drawing the previous one. */
  pump() {
    if (this.busy || !this.latest) return;
    const f = this.latest;
    this.latest = null;
    this.busy = true;
    this.delivered++;
    try { this.h.frame(f); } finally { if (f.seq !== undefined) this.send({ type: 'ack', seq: f.seq }); }
  }
  /** The consumer finished drawing (e.g. the terminal drained its output). */
  ready() { this.busy = false; }

  send(msg: ClientMsg) {
    if (this.ws && this.ws.readyState === 1) { try { this.ws.send(JSON.stringify(msg)); } catch { /* closing */ } }
  }
  get open() { return !!this.ws && this.ws.readyState === 1; }

  close() {
    this.closedByUs = true;
    this.stopPump();
    this.latest = null;
    try { this.ws?.close(1000, 'viewer closed'); } catch { /* gone */ }
    this.ws = null;
  }
  private stopPump() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

/** http(s)://host/path → ws(s)://host/path, resolving relative paths against the server. */
export function wsUrl(server: string, pathOrUrl: string): string {
  const u = new URL(pathOrUrl, server.replace(/\/*$/, '/'));
  if (u.protocol === 'http:') u.protocol = 'ws:';
  else if (u.protocol === 'https:') u.protocol = 'wss:';
  return u.toString();
}
