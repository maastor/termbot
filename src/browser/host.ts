/**
 * Runs the live browser view for the app: the websocket session, JPEG decoding, the image protocol writes and
 * the terminal modes (mouse, SGR-pixel). Frames and keystrokes are never logged.
 */
import { envVar } from '../env.js';
import type { Caps } from '../term/caps.js';
import type { Model } from '../state/model.js';
import { viewerGeom } from '../ui/browser.js';
import type { ClientMsg } from './protocol.js';
import { decodeJpeg, detectGfx, isImageGfx, itermImage, kittyDelete, kittyImage, scale, sixelImage } from './render.js';
import { BrowserSession, type IncomingFrame, type WsFactory } from './session.js';
import { watchBrowser } from '../state/takeover.js';

const KITTY_ID = 7331;
const ENDED = new Set(['done', 'cancelled', 'canceled', 'expired', 'closed', 'ended', 'error']);

export interface HostIO {
  write(s: string, flushed?: () => void): void;
  dispatch(fn: (m: Model) => void): void;
  model(): Model;
  /** Forget the previous frame so the next render repaints everything (clears sixel/iTerm pictures). */
  resetOutput(): void;
  setPixelMouse(on: boolean): void;
  caps: Caps;
  env: NodeJS.ProcessEnv;
  log: { info(m: string, f?: Record<string, unknown>): void; warn(m: string, f?: Record<string, unknown>): void };
  ws?: WsFactory;
  /** Mouse reporting the app turned on itself (config `mouse`). */
  appMouse: boolean;
}

export class BrowserHost {
  private session: BrowserSession | null = null;
  private jpeg: Uint8Array | null = null;
  private shown: string | null = null;
  private waitingFlush = false;
  private gfx: string | null = null;

  constructor(private io: HostIO) {}

  open(o: { agentId: string; takeoverId: string | null; mode: 'watch' | 'control'; url: string }) {
    this.close(true);
    const m = this.io.model();
    const gfx = detectGfx(this.io.env, this.io.caps, m.termInfo.da1);
    const pixel = !!m.termInfo.pixelMouse && !!m.termInfo.cell && !envVar(this.io.env, 'NO_PIXEL_MOUSE');
    this.gfx = gfx;
    this.io.dispatch((m) => { if (m.browser) { m.browser.gfx = gfx; m.browser.pixelMouse = pixel; } });
    // SGR mouse with drag (1002) on, whatever the config says; SGR-pixel (1016) only where the terminal said it has it.
    this.io.write(`\x1b[?1000h\x1b[?1002h\x1b[?1006h${pixel ? '\x1b[?1016h' : ''}`);
    this.io.setPixelMouse(pixel);
    const cell = m.termInfo.cell ?? { w: 8, h: 16 };
    const maxWidth = Math.min(1920, Math.max(320, m.cols * cell.w)), maxHeight = Math.min(1200, Math.max(200, (m.rows - 2) * cell.h));
    this.io.log.info('browser view open', { agentId: o.agentId, takeover: !!o.takeoverId, mode: o.mode, gfx, pixelMouse: pixel });
    const s = new BrowserSession(o.url, {
      open: () => this.io.dispatch((m) => { if (m.browser) { m.browser.state = 'live'; m.browser.error = undefined; } }),
      frame: (f) => this.frame(f),
      page: (p) => this.io.dispatch((m) => { if (m.browser) { m.browser.url = p.url; if (p.title !== undefined) m.browser.title = p.title; m.browser.secure = p.secure ?? null; } }),
      status: (st) => this.io.dispatch((m) => {
        const b = m.browser;
        if (!b) return;
        if (ENDED.has(st.status)) { watchBrowser(b); b.state = 'closed'; b.error = st.reason ?? `the takeover ${st.status === 'canceled' ? 'cancelled' : st.status}`; }
        else if (st.status === 'watch') watchBrowser(b);
        else if (st.status === 'control') { b.mode = 'control'; b.error = undefined; }
      }),
      notice: (n) => this.io.dispatch((m) => {
        const denied = n.reason === 'watch_only';
        if (denied && m.browser) {
          watchBrowser(m.browser);
          m.browser.error = n.message || 'Watch only';
        }
        m.toast = { text: n.message, kind: denied ? 'info' : 'error', at: m.now };
      }),
      closed: (reason) => {
        this.io.log.info('browser view closed', { reason });
        this.io.dispatch((m) => { if (m.browser) { watchBrowser(m.browser); m.browser.state = 'closed'; m.browser.error = reason; } });
      },
    }, { ws: this.io.ws, hello: { type: 'hello', mode: o.mode, maxWidth, maxHeight, quality: 60, format: 'jpeg' } });
    this.session = s;
    s.start();
  }

  private frame(f: IncomingFrame) {
    let px;
    try { px = decodeJpeg(f.jpeg); } catch { this.session?.ready(); return; } // a bad frame: skip it
    this.jpeg = f.jpeg;
    const w = Number(f.meta.deviceWidth) || px.w, h = Number(f.meta.deviceHeight) || px.h;
    this.io.dispatch((m) => {
      const b = m.browser;
      if (!b) return;
      b.frame = px; b.frameSeq++; b.page = { width: w, height: h };
      if (b.state === 'connecting') b.state = 'live';
    });
    this.waitingFlush = true; // ready() once this frame is on the terminal (afterRender)
  }

  send(msg: ClientMsg) { this.session?.send(msg); }

  /** After each app render: draw the picture with the image protocol, then let the next frame through. */
  afterRender(fullRedraw: boolean) {
    const m = this.io.model();
    const b = m.browser;
    if (!b || !isImageGfx(b.gfx) || !this.session) { if (this.waitingFlush) this.io.write('', () => this.flushed()); return; }
    const g = viewerGeom(m);
    if (m.overlays.length || !g.image || !b.frame) { this.hide(b.gfx); return this.flushed(); }
    const r = g.image;
    const key = `${b.frameSeq}|${r.x},${r.y},${r.w},${r.h}`;
    if (key === this.shown && !fullRedraw) return this.flushed();
    const cell = m.termInfo.cell ?? { w: 8, h: 16 };
    let out = '';
    if (b.gfx === 'kitty') out = kittyImage(scale(b.frame, r.w * cell.w, r.h * cell.h), KITTY_ID, r);
    else if (b.gfx === 'iterm' && this.jpeg) out = itermImage(this.jpeg, r);
    else if (b.gfx === 'sixel') out = sixelImage(scale(b.frame, r.w * cell.w, r.h * cell.h), r);
    this.shown = key;
    this.io.write(out, () => this.flushed(true));
  }

  private flushed(force = false) {
    if (!this.waitingFlush && !force) return;
    this.waitingFlush = false;
    this.session?.ready();
  }

  private hide(gfx: string) {
    if (!this.shown) return;
    this.shown = null;
    if (gfx === 'kitty') this.io.write(kittyDelete(KITTY_ID));
    else this.io.resetOutput();
  }

  close(reopening = false) {
    if (!this.session) return;
    this.session.close();
    this.session = null;
    if (this.gfx === 'kitty') this.io.write(kittyDelete(KITTY_ID));
    this.shown = null; this.jpeg = null; this.waitingFlush = false;
    this.io.write(`\x1b[?1016l${this.io.appMouse ? '' : '\x1b[?1000l\x1b[?1002l\x1b[?1006l'}`);
    this.io.setPixelMouse(false);
    if (!reopening || this.gfx === 'iterm' || this.gfx === 'sixel') this.io.resetOutput();
  }
}
