/**
 * Browser takeover and the live browser view (client side). Server contract: docs/BROWSER-CLIENT.md, which
 * follows Maestro docs/BROWSER.md "Takeover". Everything here is feature-detected: off unless the server
 * advertises 'browser-takeover' (GET /api/health `features`, or GET /api/capabilities), or TERMBOT_TAKEOVER=1.
 */
import { ApiError } from '../api/client.js';
import type { Health, Takeover } from '../api/types.js';
import { ESCAPE_KEY_ID, keyEvents, normaliseUrl, toPage, type ClientMsg } from '../browser/protocol.js';
import { wsUrl } from '../browser/session.js';
import type { InputEvent, Key } from '../term/input.js';
import { viewerGeom } from '../ui/browser.js';
import { ed, editKey, insert } from './editor.js';
import type { BrowserView, Model } from './model.js';
import { agentById, errText, run, toast, type Ctx } from './update.js';

export const FEATURE = 'browser-takeover';

/** Does this server advertise takeover? Accepts `features: [...]` or `capabilities: {browserTakeover: true}` shapes. */
export function advertises(x: Partial<Health> | Record<string, unknown> | null | undefined): boolean {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, any>;
  if (Array.isArray(o.features) && o.features.includes(FEATURE)) return true;
  const c = o.capabilities && typeof o.capabilities === 'object' ? o.capabilities : o;
  return c.browserTakeover === true || c[FEATURE] === true || (!!c.browser && typeof c.browser === 'object' && c.browser.takeover === true);
}

/** TERMBOT_TAKEOVER=1 forces it on (servers that haven't advertised yet), =0 off. */
export function override(env: NodeJS.ProcessEnv = process.env): boolean | null {
  const v = env.TERMBOT_TAKEOVER;
  return v === '1' || v === 'true' ? true : v === '0' || v === 'false' ? false : null;
}

const asTakeovers = (v: unknown): Takeover[] => {
  const list = Array.isArray(v) ? v : v && typeof v === 'object' && Array.isArray((v as any).takeovers) ? (v as any).takeovers : [];
  return list.filter((t: any) => t && typeof t.id === 'string' && typeof t.agentId === 'string').map(normalise);
};
function normalise(t: any): Takeover {
  return { ...t, reason: String(t.reason ?? ''), url: String(t.url ?? ''), liveUrl: String(t.liveUrl ?? t.link ?? `/takeover/${encodeURIComponent(t.id)}`), status: t.status ?? 'pending', createdAt: Number(t.createdAt) || Date.now() };
}
export const isOpen = (t: Takeover) => t.status === 'pending' || t.status === 'active';

/** After connecting: decide the feature, then load the open takeovers and browser sessions. */
export function detect(m: Model, ctx: Ctx, env: NodeJS.ProcessEnv = process.env) {
  const forced = override(env);
  const enable = (m: Model) => { m.features.takeover = true; loadTakeovers(m, ctx); };
  if (forced === false) { m.features.takeover = false; return; }
  if (forced === true || advertises(m.conn.health)) return enable(m);
  run(ctx, ctx.api.capabilities(), (m, c) => { if (advertises(c)) enable(m); else m.features.takeover = false; }, (m) => { m.features.takeover = false; });
}

export function loadTakeovers(_m: Model, ctx: Ctx) {
  run(ctx, ctx.api.takeovers(), (m, v) => { m.takeovers = asTakeovers(v).filter(isOpen); }, () => {});
  run(ctx, ctx.api.browserSessions(), (m, v) => {
    const list = Array.isArray(v) ? v : (v as any)?.sessions ?? [];
    m.browserSessions = Object.fromEntries(list.filter((s: any) => s && typeof s.agentId === 'string').map((s: any) => [s.agentId, { url: s.url, title: s.title }]));
  }, () => {});
}

/** SSE events. Returns true when handled. */
export function onTakeoverEvent(m: Model, e: { type: string; [k: string]: any }, ctx: Ctx): boolean {
  if (e.type === 'takeover_request' || e.type === 'takeover_update') {
    if (!e.takeover || typeof e.takeover.id !== 'string') return true;
    m.features.takeover = true;
    const t = normalise(e.takeover);
    const i = m.takeovers.findIndex((x) => x.id === t.id);
    if (!isOpen(t)) { if (i >= 0) m.takeovers.splice(i, 1); return true; }
    if (i >= 0) m.takeovers[i] = t; else {
      m.takeovers.push(t);
      const a = agentById(m, t.agentId);
      // A takeover blocks the bot until you act, so it rings even when notifications are off.
      ctx.notify(`${a?.name ?? 'A bot'} needs you in the browser`, t.reason, true);
    }
    const b = m.browser;
    if (b && b.takeoverId === t.id) { b.url = t.url || b.url; if (t.title) b.title = t.title; }
    return true;
  }
  if (e.type === 'takeover_resolved') {
    m.takeovers = m.takeovers.filter((x) => x.id !== e.id);
    m.dismissedTakeovers.delete(e.id);
    const b = m.browser;
    if (b && b.takeoverId === e.id) { b.takeoverId = null; watchBrowser(b); toast(m, `Takeover ${e.status ?? 'finished'}: the bot has the browser again.`, 'info'); }
    return true;
  }
  if (e.type === 'browser_session') {
    if (typeof e.agentId !== 'string') return true;
    if (e.active === false) delete m.browserSessions[e.agentId];
    else m.browserSessions[e.agentId] = { url: e.url, title: e.title };
    return true;
  }
  return false;
}

export function takeoverForOpen(m: Model): Takeover | null {
  if (!m.openId || m.view !== 'chat' || !m.features.takeover) return null;
  return m.takeovers.find((t) => t.agentId === m.openId && !m.dismissedTakeovers.has(t.id)) ?? null;
}

// ---- links -----------------------------------------------------------------------------------------------
const serverUrl = (m: Model) => m.conn.url || 'http://127.0.0.1:7777';
export const liveLink = (m: Model, t: Takeover) => { try { return new URL(t.liveUrl, serverUrl(m) + '/').toString(); } catch { return t.liveUrl; } };
/** The link for another device: the server's share link when it has one, else the live link. */
export const shareLink = (m: Model, t: Takeover) => (t.shareUrl ? (() => { try { return new URL(t.shareUrl!, serverUrl(m) + '/').toString(); } catch { return t.shareUrl!; } })() : liveLink(m, t));
export function isLoopback(url: string) { try { return /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|::1)$/.test(new URL(url).hostname); } catch { return false; } }

/** A headed window opens on the server's machine: only useful when that is this machine and it has a display. */
export function headedAvailable(m: Model, ctx: Ctx, t: Takeover): string | null {
  if (t.headed === false) return 'The server can\'t open a window for this browser (it runs headless or on another computer).';
  if (!isLoopback(serverUrl(m))) return 'The server is on another machine: a window would open there, not here.';
  if (!ctx.host.display) return ctx.host.ssh ? 'No display here (SSH session).' : 'No display on this machine.';
  return null;
}

// ---- actions -----------------------------------------------------------------------------------------------
export type TakeoverAction = 'open' | 'headed' | 'copy' | 'done' | 'cancel' | 'view' | 'later';

export function takeoverAction(m: Model, t: Takeover, a: TakeoverAction, ctx: Ctx) {
  switch (a) {
    case 'open': {
      if (ctx.host.ssh && !ctx.host.display) { withLink(m, t, ctx, (m, l) => { qr(m, t, l); toast(m, 'Over SSH there\'s no browser here: scan the code or copy the link.', 'info'); }); return; }
      withLink(m, t, ctx, (_m, l) => {
        ctx.openUrl(l.url).then(() => ctx.dispatch((m) => toast(m, 'Opened the takeover page in your browser.', 'ok')), (e) => ctx.dispatch((m) => { qr(m, t, l); toast(m, `Couldn't open a browser (${errText(e)}). Here is the link.`, 'error'); }));
      });
      return;
    }
    case 'headed': {
      const why = headedAvailable(m, ctx, t);
      if (why) { toast(m, `${why} Use o, v or c.`, 'info'); return; }
      run(ctx, ctx.api.takeoverHeaded(t.id), (m) => toast(m, 'Opened a browser window on this machine. Press d here when you\'re done.', 'ok'), (m, e) => toast(m, e instanceof ApiError && (e.status === 409 || e.status === 501) ? `No window: ${e.message}` : `Couldn't open a window: ${errText(e)}`, 'error'));
      return;
    }
    case 'copy': withLink(m, t, ctx, (m, l) => { ctx.copy(l.url); qr(m, t, l, true); }); return;
    case 'view': openViewer(m, ctx, t.agentId, t); return;
    case 'later': m.dismissedTakeovers.add(t.id); toast(m, 'Left waiting. ^p shows it with the approvals.', 'info'); return;
    case 'done': case 'cancel': {
      m.takeovers = m.takeovers.filter((x) => x.id !== t.id);
      if (m.browser?.takeoverId === t.id) closeViewer(m, ctx);
      run(ctx, a === 'done' ? ctx.api.takeoverDone(t.id) : ctx.api.takeoverCancel(t.id), (m) => toast(m, a === 'done' ? 'Done: the bot carries on.' : 'Cancelled: the bot is told you didn\'t finish.', 'ok'), (m, e) => {
        if (e instanceof ApiError && e.status === 404) toast(m, 'That takeover had already ended.', 'info');
        else { toast(m, `Couldn't tell the server: ${errText(e)}`, 'error'); loadTakeovers(m, ctx); }
      });
      return;
    }
    default: {
      const unknown: never = a;
      return unknown;
    }
  }
}

export interface TakeoverLink { url: string; loopbackOnly: boolean; singleUse: boolean }

/**
 * The link to hand to a person. Servers that keep `liveUrl` credential-free issue a fresh single-use link with
 * POST …/link (the token is in the URL fragment); older ones put a usable link in liveUrl/shareUrl.
 */
function withLink(m: Model, t: Takeover, ctx: Ctx, then: (m: Model, l: TakeoverLink) => void) {
  const fallback: TakeoverLink = { url: shareLink(m, t), loopbackOnly: false, singleUse: false };
  run(ctx, ctx.api.takeoverLink(t.id), (m, r) => then(m, r?.url ? { url: r.url, loopbackOnly: !!r.loopbackOnly, singleUse: true } : fallback), (m, e) => {
    if (e instanceof ApiError && (e.status === 404 || e.status === 405) && (e.status === 405 || /^Route /.test(errText(e)))) then(m, fallback); // an older server: no /link route
    else if (e instanceof ApiError && e.status === 404) { m.takeovers = m.takeovers.filter((x) => x.id !== t.id); toast(m, 'That takeover had already ended.', 'info'); }
    else toast(m, `Couldn't get a link: ${errText(e)}`, 'error');
  });
}

function qr(m: Model, t: Takeover, l: TakeoverLink, copyRequested = false) {
  const here = l.loopbackOnly || isLoopback(l.url);
  const note = (copyRequested ? 'Copy requested. ' : '') + (l.singleUse ? 'One use, 15 minutes. ' : '')
    + (here ? 'This link points at the server itself. A phone needs a reachable share link instead.' : 'Scan it with your phone if it can reach the server.');
  m.overlays.push({ kind: 'qr', title: `Take over ${agentById(m, t.agentId)?.name ?? 'the browser'}`, url: l.url, note });
}

/** Key on the takeover card under the chat. */
export const CARD_KEYS: Record<string, TakeoverAction> = { o: 'open', h: 'headed', c: 'copy', d: 'done', x: 'cancel', v: 'view', escape: 'later' };

// ---- live viewer ---------------------------------------------------------------------------------------------
export function watchBrowser(v: BrowserView) {
  v.mode = 'watch';
  v.input = 'termbot';
  v.urlBar = null;
  v.press = null;
}

export function openViewer(m: Model, ctx: Ctx, agentId: string, t?: Takeover | null) {
  if (!m.features.takeover) { toast(m, 'This server has no live browser view. Update Maestro.', 'info'); return; }
  const take = t ?? m.takeovers.find((x) => x.agentId === agentId) ?? null;
  const sess = m.browserSessions[agentId];
  if (!take && !sess) { toast(m, `${agentById(m, agentId)?.name ?? 'This bot'} has no browser open.`, 'info'); return; }
  const path = take ? (take as any).wsUrl ?? `/api/browser/takeovers/${encodeURIComponent(take.id)}/ws` : `/api/agents/${encodeURIComponent(agentId)}/browser/ws`;
  const v: BrowserView = {
    agentId, takeoverId: take?.id ?? null, mode: take ? 'control' : 'watch', input: take ? 'page' : 'termbot',
    url: take?.url ?? sess?.url ?? '', title: take?.title ?? sess?.title ?? '', secure: null, state: 'connecting', urlBar: null,
    gfx: 'halfblock', page: null, frame: null, frameSeq: 0, pixelMouse: false, press: null,
  };
  m.browser = v;
  ctx.browser.open({ agentId, takeoverId: v.takeoverId, mode: v.mode, url: wsUrl(serverUrl(m), path) });
  toast(m, take ? 'Connecting. ^] gives the keys back to termBot.' : 'Watching (read-only). i requests control.', 'info');
}

export function closeViewer(m: Model, ctx: Ctx) {
  if (!m.browser) return;
  m.browser = null;
  ctx.browser.close();
}

/** Keys while the viewer is open. */
export function viewerKey(m: Model, k: Key, ctx: Ctx) {
  const v = m.browser!;
  if (v.state === 'closed') {
    if (['q', 'escape', 'ctrl+c'].includes(k.id)) closeViewer(m, ctx);
    return;
  }
  if (v.urlBar) {
    if (k.id === 'escape') { v.urlBar = null; return; }
    if (k.id === 'enter') {
      const url = normaliseUrl(v.urlBar.text);
      v.urlBar = null;
      if (url) { ctx.browser.send({ type: 'navigate', url }); v.url = url; }
      return;
    }
    const e = editKey(v.urlBar, k.id, k.text);
    if (e) v.urlBar = e;
    return;
  }
  if (v.input === 'page') {
    if (k.id === ESCAPE_KEY_ID) { v.input = 'termbot'; toast(m, 'termBot has the keys. i or enter: back to the page.', 'info'); return; }
    for (const ev of keyEvents(k)) ctx.browser.send(ev);
    return;
  }
  const t = v.takeoverId ? m.takeovers.find((x) => x.id === v.takeoverId) : undefined;
  const control = v.mode === 'control';
  const needControl = () => { toast(m, v.error ?? 'Read-only: press i to request control.', 'info'); };
  switch (k.id) {
    case 'q': case 'escape': case 'ctrl+c': return closeViewer(m, ctx);
    case 'i': case 'enter':
      if (!control && v.error) return needControl();
      if (!control) { v.mode = 'control'; ctx.browser.send({ type: 'control', mode: 'control' }); }
      v.input = 'page';
      toast(m, 'You have the page. ^] gives the keys back to termBot.', 'info');
      return;
    case 'ctrl+l': if (!control) return needControl(); v.urlBar = ed(v.url); return;
    case '[': case 'alt+left': if (!control) return needControl(); ctx.browser.send({ type: 'back' }); return;
    case ']': case 'alt+right': if (!control) return needControl(); ctx.browser.send({ type: 'forward' }); return;
    case 'r': case 'f5': if (!control) return needControl(); ctx.browser.send({ type: 'reload' }); return;
    case 'w':
      if (control && !t) { watchBrowser(v); ctx.browser.send({ type: 'control', mode: 'watch' }); toast(m, 'Watching again: the bot has the page.', 'info'); }
      return;
    case 'd': if (t) takeoverAction(m, t, 'done', ctx); return;
    case 'x': if (t) takeoverAction(m, t, 'cancel', ctx); return;
    case 'c': if (t) takeoverAction(m, t, 'copy', ctx); else { ctx.copy(v.url); toast(m, 'Copied the page URL.', 'ok'); } return;
    case 'o': if (t) takeoverAction(m, t, 'open', ctx); return;
  }
}

export function viewerPaste(m: Model, text: string, ctx: Ctx) {
  const v = m.browser!;
  if (v.urlBar) { v.urlBar = insert(v.urlBar, text.replace(/\s+/g, ' ')); return; }
  if (v.input === 'page') ctx.browser.send({ type: 'text', text });
}

const BUTTON = ['left', 'middle', 'right'] as const;
/** Mouse while the viewer is open: cell or pixel position → page CSS pixels. */
export function viewerMouse(m: Model, ev: Extract<InputEvent, { type: 'mouse' }>, ctx: Ctx) {
  const v = m.browser!;
  const g = viewerGeom(m);
  if (!g.image || !v.page) return;
  const p = toPage({ x: ev.x, y: ev.y, pixels: ev.pixels }, g.placement!, v.page);
  if (v.input !== 'page') {
    if (ev.action === 'down' && p && v.mode === 'control') { v.input = 'page'; toast(m, 'You have the page. ^] gives the keys back to termBot.', 'info'); }
    return;
  }
  const mods = (ev.mods ?? 0);
  const modifiers = (mods & 2 ? 1 : 0) | (mods & 4 ? 2 : 0) | (mods & 1 ? 8 : 0);
  if (!p) return;
  const send = (msg: ClientMsg) => ctx.browser.send(msg);
  if (ev.action === 'wheelup' || ev.action === 'wheeldown') {
    send({ type: 'mouse', event: 'mouseWheel', x: p.x, y: p.y, button: 'none', buttons: 0, clickCount: 0, deltaX: 0, deltaY: ev.action === 'wheeldown' ? 100 : -100, modifiers });
    return;
  }
  const button = BUTTON[ev.button] ?? 'left';
  const bit = ev.button === 0 ? 1 : ev.button === 1 ? 4 : 2;
  if (ev.action === 'down') {
    const prev = v.press;
    const count = prev && m.now - prev.at < 400 && Math.abs(prev.x - p.x) < 6 && Math.abs(prev.y - p.y) < 6 && prev.button === ev.button ? Math.min(3, prev.count + 1) : 1;
    v.press = { at: m.now, x: p.x, y: p.y, count, button: ev.button };
    send({ type: 'mouse', event: 'mousePressed', x: p.x, y: p.y, button, buttons: bit, clickCount: count, modifiers });
  } else if (ev.action === 'up') {
    send({ type: 'mouse', event: 'mouseReleased', x: p.x, y: p.y, button, buttons: 0, clickCount: v.press?.count ?? 1, modifiers });
  } else if (ev.action === 'drag') {
    send({ type: 'mouse', event: 'mouseMoved', x: p.x, y: p.y, button, buttons: bit, clickCount: 0, modifiers });
  }
}
