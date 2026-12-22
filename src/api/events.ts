import type { AppEvent, Hello } from './types.js';
import { OWNER_HEADERS } from './client.js';

export type StreamStatus = { state: 'connecting' | 'open' | 'retrying'; attempt: number; error?: string; nextRetryMs?: number };

export interface StreamHandlers {
  hello(h: Hello, reconnect: boolean): void;
  event(e: AppEvent): void;
  reset(): void;
  status(s: StreamStatus): void;
}

/**
 * SSE client for /api/events over fetch (Node has no EventSource). Keeps the last event id and
 * reconnects with backoff, sending Last-Event-ID so the server replays what was missed (or answers
 * `reset`, after which the app refetches). A silent connection (no ping for 50 s) is treated as dead.
 */
export class EventStream {
  private ctrl: AbortController | null = null;
  private lastId: string | null = null;
  private closed = false;
  private attempt = 0;
  private everOpened = false;
  private timer: NodeJS.Timeout | null = null;
  constructor(private baseUrl: string, private h: StreamHandlers, private opts: { fetchImpl?: typeof fetch; staleMs?: number; maxBackoffMs?: number } = {}) {}

  start() { this.closed = false; if (!this.timer) void this.loop(); }
  close() {
    this.closed = true;
    this.ctrl?.abort();
    this.ctrl = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  /** Retry now (user pressed r on the offline screen). */
  kick() { if (this.timer) { clearTimeout(this.timer); this.timer = null; void this.loop(); } }
  get lastEventId() { return this.lastId; }

  private async loop() {
    if (this.closed || this.ctrl) return;
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    this.h.status({ state: this.attempt ? 'retrying' : 'connecting', attempt: this.attempt });
    const stale = setTimeout(() => ctrl.abort(), this.opts.staleMs ?? 50_000);
    let err: string | undefined;
    try {
      const url = `${this.baseUrl.replace(/\/+$/, '')}/api/events${this.lastId ? `?lastEventId=${encodeURIComponent(this.lastId)}` : ''}`;
      const res = await (this.opts.fetchImpl ?? fetch)(url, { headers: { accept: 'text/event-stream', ...OWNER_HEADERS, ...(this.lastId ? { 'last-event-id': this.lastId } : {}) }, signal: ctrl.signal });
      if (this.ctrl !== ctrl || ctrl.signal.aborted) throw new Error('stalled');
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      await this.read(res.body, ctrl, stale);
      err = 'stream ended';
    } catch (e: any) {
      err = e?.name === 'AbortError' ? 'stalled' : e?.cause?.code ?? e?.message ?? String(e);
    } finally { clearTimeout(stale); }
    if (this.closed || this.ctrl !== ctrl) return;
    this.ctrl = null;
    this.attempt++;
    const delay = Math.min(this.opts.maxBackoffMs ?? 8000, 500 * 2 ** Math.min(this.attempt - 1, 5));
    this.timer = setTimeout(() => { this.timer = null; void this.loop(); }, delay);
    this.h.status({ state: 'retrying', attempt: this.attempt, error: err, nextRetryMs: delay });
  }

  private async read(body: ReadableStream<Uint8Array>, ctrl: AbortController, stale: NodeJS.Timeout) {
    const dec = new TextDecoder();
    let buf = '';
    for await (const chunk of body as any as AsyncIterable<Uint8Array>) {
      if (ctrl.signal.aborted) return;
      stale.refresh();
      buf += dec.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const raw = buf.slice(0, i);
        buf = buf.slice(i + (buf[i] === '\r' ? 4 : 2));
        this.dispatch(raw);
        if (ctrl.signal.aborted) return;
      }
    }
  }

  private dispatch(raw: string) {
    let event = 'message', data = '', id: string | null = null;
    for (const line of raw.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) continue;
      const c = line.indexOf(':');
      const field = c < 0 ? line : line.slice(0, c);
      const value = c < 0 ? '' : line.slice(c + 1).replace(/^ /, '');
      if (field === 'event') event = value;
      else if (field === 'data') data += (data ? '\n' : '') + value;
      else if (field === 'id') id = value;
    }
    if (id) this.lastId = id;
    if (!data) return;
    let parsed: any;
    try { parsed = JSON.parse(data); } catch { return; }
    if (event === 'hello') {
      const reconnect = this.everOpened;
      this.everOpened = true;
      this.attempt = 0;
      this.h.status({ state: 'open', attempt: 0 });
      if (!this.closed) this.h.hello(parsed as Hello, reconnect);
    } else if (event === 'reset') this.h.reset();
    else if (event === 'message' && parsed && typeof parsed.type === 'string') this.h.event(parsed as AppEvent);
  }
}
