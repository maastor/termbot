import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { Takeover } from '../../src/api/types.js';
import { key, printable } from '../../src/term/input.js';
import { loadAll, onEvent, update } from '../../src/state/update.js';
import { advertises, override } from '../../src/state/takeover.js';
import { qrMatrix } from '../../src/ui/browser.js';
import { view } from '../../src/ui/view.js';
import { hostEnv } from '../../src/app.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Shopping'), B = agent('Research');
const TK: Takeover = { id: 'tk1', agentId: A.id, reason: 'Log in to Tesco: it asks for a 2FA code', url: 'https://www.tesco.com/account/login', title: 'Sign in', liveUrl: '/takeover/tk1?t=secret', createdAt: NOW, expiresAt: NOW + 10 * 60_000, status: 'pending' };

function setup(o: { feature?: boolean; responses?: Record<string, unknown>; url?: string } = {}) {
  const m = onlineModel([A, B], { open: A.id, cols: 130, rows: 36 });
  if (o.url) m.conn.url = o.url;
  m.focus = 'input';
  m.features.takeover = o.feature !== false;
  const ctx = fakeCtx(() => m, o.responses ?? {});
  const press = (...ids: string[]) => { for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx); };
  const request = (t: Partial<Takeover> = {}) => onEvent(m, { type: 'takeover_request', takeover: { ...TK, ...t } }, ctx);
  const focusRequest = (t?: Partial<Takeover>) => { request(t); press('ctrl+p', 'enter'); };
  return { m, ctx, press, request, focusRequest, screen: () => view(m).toText() };
}

describe('feature detection', () => {
  it('reads /api/health features, capabilities objects and the env override', () => {
    expect(advertises({ features: ['browser-takeover'] })).toBe(true);
    expect(advertises({ capabilities: { browserTakeover: true } })).toBe(true);
    expect(advertises({ browser: { takeover: true } })).toBe(true);
    expect(advertises({ features: ['identity'] })).toBe(false);
    expect(advertises(undefined)).toBe(false);
    expect(override({ TERMBOT_TAKEOVER: '1' })).toBe(true);
    expect(override({ TERMBOT_TAKEOVER: '0' })).toBe(false);
    expect(override({})).toBeNull();
  });
  it('turns on from /api/capabilities and loads open takeovers; stays off on an older server', async () => {
    const on = setup({ feature: false, responses: { capabilities: { features: ['browser-takeover'] }, takeovers: { takeovers: [TK, { ...TK, id: 'old', status: 'done' }] }, browserSessions: [{ agentId: B.id, url: 'https://x.test/' }] } });
    loadAll(on.m, on.ctx); await settle(on.ctx);
    expect(on.m.features.takeover).toBe(true);
    expect(on.m.takeovers.map((t) => t.id)).toEqual(['tk1']);
    expect(on.m.browserSessions).toEqual({ [B.id]: { url: 'https://x.test/', title: undefined } });
    const off = setup({ feature: false, responses: { agents: [A, B], capabilities: new ApiError(404, 'http_404', 'Not found') } });
    loadAll(off.m, off.ctx); await settle(off.ctx);
    expect(off.m.features.takeover).toBe(false);
    expect(off.ctx.calls.some((c) => c.name === 'takeovers')).toBe(false);
    off.m.focus = 'bots'; off.m.botCursor = A.id;
    off.press('b');
    expect(off.m.browser).toBeNull();
    expect(off.m.toast?.text).toMatch(/no live browser view/);
  });
});

describe('takeover card', () => {
  it('a request rings (even with notifications off), shows the card with reason and URL, and the header waits', () => {
    const t = setup();
    t.request();
    expect(t.ctx.notified).toEqual([{ title: 'Shopping needs you in the browser', body: TK.reason, urgent: true }]);
    const s = t.screen();
    expect(s).toContain('Needs you in the browser');
    expect(s).toContain(TK.reason);
    expect(s).toContain('🔒 https://www.tesco.com/account/login');
    expect(s).toContain('^p review');
    t.press('x');
    expect(t.m.input.text).toBe('x');
    expect(t.ctx.calls).toHaveLength(0);
    t.press('ctrl+p', 'enter');
    expect(t.screen()).toContain('o open · h window · v view here · c link/QR · d done · x cancel · esc later');
    expect(s).toContain('⏸ waiting for you in the browser');
    // an update changes the URL in place, without ringing again
    onEvent(t.m, { type: 'takeover_update', takeover: { ...TK, url: 'https://www.tesco.com/account/2fa' } }, t.ctx);
    expect(t.screen()).toContain('https://www.tesco.com/account/2fa');
    expect(t.ctx.notified).toHaveLength(1);
    onEvent(t.m, { type: 'takeover_resolved', id: 'tk1', status: 'done' }, t.ctx);
    expect(t.screen()).not.toContain('Needs you in the browser');
  });
  it('o opens the live page in the system browser (absolute link)', async () => {
    const t = setup();
    t.focusRequest(); t.press('o');
    await new Promise((r) => setTimeout(r, 0));
    expect(t.ctx.opened).toEqual(['http://127.0.0.1:7777/takeover/tk1?t=secret']);
  });
  it('o asks the server for a fresh single-use link (the live URL carries no credential) and opens that', async () => {
    const link = 'http://127.0.0.1:7777/takeover/tk1#tok-single-use';
    const t = setup({ responses: { takeoverLink: { path: '/takeover/tk1', url: link, expiresAt: NOW + 900_000, loopbackOnly: true } } });
    t.focusRequest({ liveUrl: '/takeover/tk1' }); t.press('o');
    await settle(t.ctx); await new Promise((r) => setTimeout(r, 0));
    expect(t.ctx.calls.find((c) => c.name === 'takeoverLink')?.args).toEqual(['tk1']);
    expect(t.ctx.opened).toEqual([link]);
  });
  it('an older server without /link: the live URL itself is used; an ended takeover says so', async () => {
    const old = setup({ responses: { takeoverLink: new ApiError(404, 'http_404', 'Route POST:/api/browser/takeovers/tk1/link not found') } });
    old.focusRequest(); old.press('o'); await settle(old.ctx); await new Promise((r) => setTimeout(r, 0));
    expect(old.ctx.opened).toEqual(['http://127.0.0.1:7777/takeover/tk1?t=secret']);
    const gone = setup({ responses: { takeoverLink: new ApiError(404, 'not_found', 'Takeover not found') } });
    gone.focusRequest(); gone.press('o'); await settle(gone.ctx);
    expect(gone.ctx.opened).toEqual([]);
    expect(gone.m.toast?.text).toMatch(/already ended/);
    expect(gone.m.takeovers).toEqual([]);
  });
  it('o over SSH (no display) shows the QR code instead; a failed open falls back to it too', async () => {
    const t = setup();
    t.ctx.host = { display: false, ssh: true };
    t.focusRequest(); t.press('o'); await settle(t.ctx);
    expect(t.ctx.opened).toEqual([]);
    expect(t.m.overlays.at(-1)?.kind).toBe('qr');
    const u = setup();
    u.ctx.openFails = 'xdg-open not found';
    u.focusRequest(); u.press('o');
    await settle(u.ctx); await new Promise((r) => setTimeout(r, 0));
    expect(u.m.overlays.at(-1)?.kind).toBe('qr');
    expect(u.m.toast?.text).toMatch(/xdg-open not found/);
  });
  it('h asks the server for a headed window only when it runs here and there is a display', async () => {
    const t = setup();
    t.focusRequest(); t.press('h');
    await settle(t.ctx);
    expect(t.ctx.calls.find((c) => c.name === 'takeoverHeaded')?.args).toEqual(['tk1']);
    const remote = setup({ url: 'http://nas.local:7777' });
    remote.focusRequest(); remote.press('h');
    expect(remote.ctx.calls.some((c) => c.name === 'takeoverHeaded')).toBe(false);
    expect(remote.m.toast?.text).toMatch(/another machine/);
    const headless = setup();
    headless.ctx.host = { display: false, ssh: true };
    headless.focusRequest(); headless.press('h');
    expect(headless.m.toast?.text).toMatch(/No display here/);
    const noWindow = setup();
    noWindow.focusRequest({ headed: false }); noWindow.press('h');
    expect(noWindow.m.toast?.text).toMatch(/can't open a window/);
  });
  it('c copies the share link and draws a QR code with a phone note', async () => {
    const t = setup();
    t.focusRequest({ shareUrl: 'http://192.168.1.20:7777/takeover/tk1?t=secret' });
    t.press('c'); await settle(t.ctx);
    expect(t.ctx.copied).toEqual(['http://192.168.1.20:7777/takeover/tk1?t=secret']);
    const s = t.screen();
    expect(s).toContain('Take over Shopping');
    expect(s).toMatch(/[▀▄█]{7}/);
    expect(s).toContain('Scan it with your phone');
    t.press('escape');
    // without a share link the loopback link warns that a phone can't reach it
    const u = setup(); u.focusRequest(); u.press('c'); await settle(u.ctx);
    expect(u.screen()).toContain('points at the server');
    // a single-use link from the server says so
    const v = setup({ responses: { takeoverLink: { url: 'http://127.0.0.1:7777/takeover/tk1#abc', loopbackOnly: true } } });
    v.focusRequest(); v.press('c'); await settle(v.ctx);
    expect(v.ctx.copied).toEqual(['http://127.0.0.1:7777/takeover/tk1#abc']);
    expect(v.screen()).toContain('One use, 15 minutes');
  });
  it('d and x tell the server; a 404 means it already ended; esc leaves it for ^p', async () => {
    const t = setup();
    t.focusRequest(); t.press('d'); await settle(t.ctx);
    expect(t.ctx.calls.find((c) => c.name === 'takeoverDone')?.args).toEqual(['tk1']);
    expect(t.m.toast?.text).toMatch(/Done/);
    const x = setup({ responses: { takeoverCancel: new ApiError(404, 'not_found', 'gone') } });
    x.focusRequest(); x.press('x'); await settle(x.ctx);
    expect(x.m.toast?.text).toMatch(/already ended/);
    const later = setup();
    later.focusRequest(); later.press('escape');
    expect(later.screen()).not.toContain('Needs you in the browser');
    later.m.focus = 'bots';
    update(later.m, { type: 'key', key: key('p', { ctrl: true }) }, later.ctx);
    const s = later.screen();
    expect(s).toContain('Waiting for you (1)');
    expect(s).toContain('needs you in the browser');
    expect(s).toContain('o open · h window · v view · c link · d done · x cancel');
  });
  it('the ^p overlay lists approvals then takeovers and acts on either', async () => {
    const t = setup();
    t.m.approvals = [{ id: 'ap1', agentId: B.id, threadId: `agent:${B.id}`, tool: 'shell', args: { command: 'ls' }, reason: 'list files', createdAt: NOW, expiresAt: NOW + 60_000 }];
    t.request();
    t.m.focus = 'bots';
    update(t.m, { type: 'key', key: key('p', { ctrl: true }) }, t.ctx);
    t.press('down', 'v');
    expect(t.ctx.browserLog.opened[0]).toMatchObject({ takeoverId: 'tk1', mode: 'control' });
    expect(t.m.browser).not.toBeNull();
  });
  it('v opens the live view; b on a bot with an open browser watches it', () => {
    const t = setup();
    t.focusRequest(); t.press('v');
    expect(t.ctx.browserLog.opened).toEqual([{ agentId: A.id, takeoverId: 'tk1', mode: 'control', url: 'ws://127.0.0.1:7777/api/browser/takeovers/tk1/ws' }]);
    const w = setup();
    w.m.browserSessions = { [A.id]: { url: 'https://x.test/' } };
    w.m.focus = 'bots'; w.m.botCursor = A.id;
    w.press('b');
    expect(w.ctx.browserLog.opened[0]).toMatchObject({ mode: 'watch', takeoverId: null });
    const none = setup();
    none.m.focus = 'bots'; none.m.botCursor = B.id;
    none.press('b');
    expect(none.m.toast?.text).toMatch(/has no browser open/);
  });
  it('an idle composer previews approvals before takeovers', () => {
    const t = setup();
    t.request();
    t.m.approvals = [{ id: 'ap1', agentId: A.id, threadId: `agent:${A.id}`, tool: 'shell', args: { command: 'ls' }, reason: '', createdAt: NOW, expiresAt: NOW + 60_000 }];
    expect(t.screen()).toContain('Approval needed');
    t.m.approvals = [];
    expect(t.screen()).toContain('Needs you in the browser');
  });
});

describe('QR and host checks', () => {
  it('QR codes have the three finder patterns', () => {
    const q = qrMatrix('http://127.0.0.1:7777/takeover/tk1?t=secret');
    const n = q.length;
    expect(n).toBeGreaterThanOrEqual(25);
    for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
      expect(q[r].slice(c, c + 7).every(Boolean)).toBe(true);
      expect(q[r + 1][c + 1]).toBe(false);
      expect(q[r + 3][c + 3]).toBe(true);
    }
  });
  it('display and SSH detection', () => {
    expect(hostEnv({ DISPLAY: ':0' }, 'linux')).toEqual({ display: true, ssh: false });
    expect(hostEnv({ SSH_CONNECTION: '1 2 3 4' }, 'linux')).toEqual({ display: false, ssh: true });
    expect(hostEnv({ SSH_TTY: '/dev/pts/1', DISPLAY: 'localhost:10' }, 'linux')).toEqual({ display: true, ssh: true });
    expect(hostEnv({}, 'darwin')).toEqual({ display: true, ssh: false });
    expect(hostEnv({ SSH_CLIENT: 'x' }, 'darwin')).toEqual({ display: false, ssh: true });
  });
});
