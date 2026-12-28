import { spawn, spawnSync } from 'node:child_process';
import { BrowserHost } from './browser/host.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Api, ApiError } from './api/client.js';
import { EventStream } from './api/events.js';
import { saveConfig, type Config } from './config.js';
import { DEFAULT_URL, discover, discoveryPorts, formatDiscoveryPorts } from './discover.js';
import { LocalStore } from './localstate.js';
import type { Logger } from './log.js';
import { activeThread, selectedChatId, type Model } from './state/model.js';
import { anyActiveChatTasks } from './state/chats.js';
import { recoverSend, switchDraft } from './state/drafts.js';
import { LocalDrafts } from './state/local-drafts.js';
import { createModel, onEvent, onHealth, onHello, onReset, onStreamStatus, reconcile, tick, update, type Ctx } from './state/update.js';
import type { Caps } from './term/caps.js';
import { ESC_TIMEOUT_MS, InputParser } from "./term/input.js";
import { Output } from './term/output.js';
import { osc52, osc9, passthrough, Terminal } from './term/terminal.js';
import { sanitize, sanitizeInline } from './term/width.js';
import { view } from './ui/view.js';
import { VERSION } from './version.js';
import { rootDir } from './server.js';
import { stageBackgroundUpdate } from './update/background.js';
import { detectInstallKind, resolveUpdatePolicy } from './update/policy.js';
import type { Feed } from './update/core.js';

export interface AppOpts {
  cfg: Config;
  configFile: string;
  stateFile: string;
  caps: Caps;
  log: Logger;
  /** Explicit URL (flag/env/config); null = discover. */
  url: string | null;
  firstRun: boolean;
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  /** Start the bundled server when discovery finds nothing; resolves to its URL. */
  autostart?: () => Promise<string>;
  /** URL of the bundled server if it is already running and healthy (checked before discovery, so its port needn't be 7777–7787). */
  bundled?: () => Promise<string | null>;
  /** Render statistics to the log every N frames (perf tests). */
  perf?: boolean;
  /** Disable background update checks/staging for this run (--no-auto-update). */
  noAutoUpdate?: boolean;
  /** Optional startup update notice (e.g., automatic rollback warning). */
  updateNotice?: Model['update'];
  /** Optional feed override for tests. */
  updateFeed?: Feed;
}

const MAX_IMAGE = 8 * 1024 * 1024;
const MIME: [number[], string][] = [[[0x89, 0x50, 0x4e, 0x47], 'image/png'], [[0xff, 0xd8, 0xff], 'image/jpeg'], [[0x47, 0x49, 0x46, 0x38], 'image/gif'], [[0x52, 0x49, 0x46, 0x46], 'image/webp']];

/** Safe local file read: rejects null bytes, non-regular files (FIFOs/dirs/devices), and files exceeding maxBytes. */
export async function safeReadBytes(p: string, maxBytes = 200 * 1024 * 1024): Promise<Buffer> {
  if (!p || p.includes('\0')) throw new Error('Invalid file path.');
  const file = path.resolve(p);
  let st: fs.Stats;
  try { st = await fs.promises.stat(file); } catch { throw new Error(`No such file: ${p}`); }
  if (!st.isFile()) throw new Error(`Not a regular file: ${p}`);
  if (st.size > maxBytes) {
    const lim = maxBytes >= 1024 * 1024 ? `${(maxBytes / (1024 * 1024)).toFixed(0)} MB` : `${Math.ceil(maxBytes / 1024)} KB`;
    throw new Error(`${path.basename(file)} is too large (${(st.size / (1024 * 1024)).toFixed(1)} MB; limit is ${lim}).`);
  }
  return fs.promises.readFile(file);
}

export async function readImage(p: string) {
  const file = path.resolve(p.replace(/^~(?=$|\/|\\)/, os.homedir()));
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { throw new Error(`No such file: ${p}`); }
  if (!st.isFile()) throw new Error(`Not a file: ${p}`);
  if (st.size > MAX_IMAGE) throw new Error(`${path.basename(file)} is ${(st.size / 1048576).toFixed(1)} MB; the limit is 8 MB.`);
  const buf = fs.readFileSync(file);
  const mime = MIME.find(([sig]) => sig.every((b, i) => buf[i] === b))?.[1];
  if (!mime || (mime === 'image/webp' && buf.subarray(8, 12).toString() !== 'WEBP')) throw new Error(`${path.basename(file)} isn't a PNG, JPEG, GIF or WebP image.`);
  return { name: path.basename(file), dataUrl: `data:${mime};base64,${buf.toString('base64')}`, size: st.size };
}

const QUERY_CELL = '\x1b[16t';
const QUERY_PIXEL_MOUSE = '\x1b[?1016$p';
const QUERY_DA1 = '\x1b[c';

/** Can this machine show a browser window, and are we in an SSH session? */
export function hostEnv(env: NodeJS.ProcessEnv = process.env, platform = process.platform) {
  const ssh = !!(env.SSH_CONNECTION || env.SSH_TTY || env.SSH_CLIENT);
  const x11 = !!(env.DISPLAY || env.WAYLAND_DISPLAY);
  const display = platform === 'darwin' || platform === 'win32' ? !ssh || x11 : x11;
  return { display, ssh };
}

/** Open a URL with the system handler (open / start / xdg-open). Rejects if nothing could. */
export function openUrl(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return Promise.reject(new Error('only http(s) links open'));
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]] : ['xdg-open', [url]];
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(cmd, args as string[], { stdio: 'ignore', detached: true, windowsHide: true }); } catch (e) { reject(e); return; }
    child.once('error', (e: NodeJS.ErrnoException) => reject(new Error(e.code === 'ENOENT' ? `${cmd} not found` : e.message)));
    // xdg-open may keep running (it waits for the browser): no error within 1.5 s counts as opened.
    child.once('spawn', () => { child.unref(); setTimeout(resolve, 1500); });
    child.once('exit', (c) => { if (c) reject(new Error(`${cmd} exited with ${c}`)); else resolve(); });
  });
}

export async function runApp(o: AppOpts): Promise<number> {
  const stdin = o.stdin ?? process.stdin;
  const stdout = o.stdout ?? process.stdout;
  const term = new Terminal(stdin, stdout, o.cfg.mouse);
  const out = new Output(o.caps);
  const parser = new InputParser();
  const store = new LocalStore(o.stateFile);
  const log = o.log;
  let url = o.url ?? '';
  let stopped = false;
  let checking: Ctx | null = null;
  let stream: EventStream | null = null;
  let healthTimer: NodeJS.Timeout | null = null;
  let healthAttempt = 0;
  let autostartTried = false;
  let exitCode = 0;
  let finished: (code: number) => void = () => {};
  const done = new Promise<number>((r) => { finished = r; });

  let m = createModel({ cfg: o.cfg, caps: o.caps, ...term.size, local: store.forServer(url || DEFAULT_URL), url, firstRun: o.firstRun });

  // ---- rendering ----
  let renderQueued = false;
  let lastRender = 0;
  let frames = 0, slowest = 0, totalMs = 0;
  const samples: number[] = [];
  const perfStats = () => {
    const sorted = [...samples].sort((a, b) => a - b);
    const q = (p: number) => +(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0).toFixed(2);
    return { frames, avgMs: +(totalMs / Math.max(1, frames)).toFixed(2), p50Ms: q(0.5), p95Ms: q(0.95), slowestMs: +slowest.toFixed(2), threadMessages: activeThread(m) ? m.threads[activeThread(m)!]?.messages.length ?? 0 : 0, agents: m.agents.length };
  };
  const render = () => {
    if (stopped) return;
    renderQueued = false;
    lastRender = Date.now();
    const t0 = performance.now();
    m.now = Date.now();
    reconcile(m);
    const f = view(m);
    term.write(out.render(f));
    host.afterRender(out.lastFull);
    const dt = performance.now() - t0;
    frames++; totalMs += dt; slowest = Math.max(slowest, dt);
    if (o.perf) { samples.push(dt); if (samples.length > 5000) samples.shift(); log.info('render', perfStats()); }
  };
  const requestRender = () => {
    if (renderQueued) return;
    renderQueued = true;
    const wait = Math.max(0, 16 - (Date.now() - lastRender));
    setTimeout(render, wait);
  };

  const expandHome = (p: string) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);
  const quit = (code = 0) => { exitCode = code; finished(code); };

  const effects: Omit<Ctx, 'api' | 'dispatch' | 'browser'> = {
    persist() { store.save(); },
    saveConfig(c) { try { saveConfig(o.configFile, c); } catch (e) { log.warn('config save failed', { err: e as Error }); } },
    copy(text) {
      if (text.length > 100_000) { m.toast = { text: 'Too long for the terminal clipboard (100 KB); use ^o and copy from the pager.', kind: 'error', at: Date.now() }; return; }
      term.write(passthrough(osc52(text), o.caps.tmux));
    },
    edit: (text, ext = 'md') => suspendFor(() => {
      const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-')), `message.${ext}`);
      fs.writeFileSync(file, text, { mode: 0o600 });
      const editor = process.env.VISUAL || process.env.EDITOR || (process.platform === 'win32' ? 'notepad' : 'vi');
      const r = spawnSync(`${editor} ${JSON.stringify(file)}`, { stdio: 'inherit', shell: true });
      const next = fs.readFileSync(file, 'utf8');
      fs.rmSync(path.dirname(file), { recursive: true, force: true });
      if (r.error || r.status !== 0) return null;
      return next === text ? null : next;
    }),
    page: (text) => suspendFor(() => {
      const pager = process.env.PAGER || (process.platform === 'win32' ? 'more' : 'less -R');
      spawnSync(pager, { stdio: ['pipe', 'inherit', 'inherit'], input: sanitize(text), shell: true });
    }),
    notify(title, body, urgent) {
      const mode = m.cfg.notify;
      if (mode === 'off') { if (urgent) term.write('\x07'); return; }
      if (mode === 'bell' || mode === 'all' || (urgent && mode === 'osc')) term.write('\x07');
      if (mode === 'osc' || mode === 'all') {
        const t = sanitizeInline(title);
        const b = sanitizeInline(body);
        term.write(passthrough(osc9(b ? `${t}: ${b}` : t), o.caps.tmux));
      }
    },
    quit,
    connect(next) { connectTo(next); },
    reconnectNow() {
      if (stream) stream.kick();
      else if (!checking) { if (healthTimer) clearTimeout(healthTimer); healthAttempt = 0; void checkHealth(ctx); }
    },
    readImage,
    readText: async (p, maxBytes = 10 * 1024 * 1024) => (await safeReadBytes(expandHome(p), maxBytes)).toString('utf8'),
    readBytes: (p, maxBytes = 200 * 1024 * 1024) => safeReadBytes(expandHome(p), maxBytes),
    async writeBytes(p, data) {
      const full = path.resolve(expandHome(p));
      await fs.promises.mkdir(path.dirname(full), { recursive: true });
      await fs.promises.writeFile(full, data, { flag: 'wx', mode: 0o600 });
      return full;
    },
    log,
    openUrl,
    host: hostEnv(),
  };

  // A fresh model is the connection epoch, even when reconnecting to the same URL.
  function bindConnection(owner: Model) {
    if (owner.conn.url) owner.localDrafts ??= new LocalDrafts(o.stateFile, owner.conn.url);
    const dispatch: Ctx['dispatch'] = (fn) => {
      if (stopped || owner !== m) return;
      try { fn(owner); } catch (e) { log.error('dispatch failed', { err: e as Error }); }
      if (owner === m) owner.localDrafts?.sync(owner);
      requestRender();
    };
    const host = new BrowserHost({
      write: (s, flushed) => { if (s || flushed) stdout.write(s, flushed ? () => flushed() : undefined); },
      dispatch, model: () => owner,
      resetOutput: () => { out.reset(); requestRender(); },
      setPixelMouse: (on) => { parser.pixelMouse = on; },
      caps: o.caps, env: process.env, log, appMouse: o.cfg.mouse,
    });
    const ctx: Ctx = {
      ...effects, dispatch, browser: host,
      api: new Api({ baseUrl: owner.conn.url || DEFAULT_URL, userAgent: `termbot/${VERSION}` }),
      current: () => !stopped && owner === m,
    };
    return { ctx, host };
  }
  let { ctx, host } = bindConnection(m);

  async function suspendFor<T>(fn: () => T): Promise<T> {
    term.restore();
    try { return fn(); }
    finally { term.enter(); out.reset(); requestRender(); }
  }

  // ---- connection ----
  function connectTo(next: string, restarted = false) {
    m.localDrafts?.sync(m);
    stream?.close(); stream = null;
    host.close(true);
    if (healthTimer) clearTimeout(healthTimer);
    url = next;
    const fresh = createModel({ cfg: m.cfg, caps: o.caps, ...term.size, local: store.forServer(url), url, firstRun: m.firstRun });
    fresh.termInfo = m.termInfo;
    fresh.termFocused = m.termFocused;
    fresh.update = m.update;
    if (restarted && next === m.conn.url) {
      if (m.openId && m.focus === 'input' && m.view === 'chat'
        && !m.requestFocus && !m.overlays.length && !m.browser && !m.filter.active) {
        fresh.initialChat = { agentId: m.openId, chatId: selectedChatId(m, m.openId), agentReady: false };
      }
      switchDraft(m, null);
      fresh.localDrafts = m.localDrafts;
      fresh.drafts = m.drafts;
      fresh.draftAttachments = m.draftAttachments;
      fresh.failedSends = m.failedSends;
      for (const [th, drafts] of m.sending) {
        for (const draft of drafts) recoverSend(fresh, th, draft, true);
      }
    }
    m = fresh;
    ({ ctx, host } = bindConnection(m));
    healthAttempt = 0;
    log.info('connect', { url });
    void checkHealth(ctx);
    requestRender();
  }

  async function checkHealth(owner: Ctx) {
    if (stopped || owner !== ctx || checking === owner) return;
    checking = owner;
    try { await startConnection(owner); }
    catch (e) { if (!stopped && owner === ctx) scheduleHealth(e); }
    finally { if (checking === owner) checking = null; }
  }

  async function startConnection(owner: Ctx) {
    if (!url) {
      m.conn = { ...m.conn, state: 'discovering' };
      requestRender();
      const running = await o.bundled?.().catch(() => null);
      if (stopped || owner !== ctx) return;
      if (running) { log.info('bundled server running', { url: running }); connectTo(running); return; }
      const found = await discover();
      if (stopped || owner !== ctx) return;
      if (found) { log.info('discovered', { url: found }); connectTo(found); return; }
      if (o.autostart && !autostartTried) {
        autostartTried = true;
        m.conn = { ...m.conn, state: 'starting' };
        requestRender();
        try {
          const started = await o.autostart();
          if (stopped || owner !== ctx) return;
          log.info('autostarted server', { url: started });
          connectTo(started);
          return;
        } catch (e) {
          if (stopped || owner !== ctx) return;
          log.error('autostart failed', { err: e as Error });
          m.conn = { ...m.conn, url: DEFAULT_URL };
          return scheduleHealth(new ApiError(0, 'offline', `Couldn't start the bundled server: ${(e as Error).message}`));
        }
      }
      const ports = discoveryPorts();
      const formatted = formatDiscoveryPorts(ports);
      m.conn = { ...m.conn, url: ports.length ? `http://127.0.0.1:${ports[0]}` : '' };
      return scheduleHealth(new ApiError(
        0,
        'offline',
        formatted ? `No server found on 127.0.0.1:${formatted}.` : 'No server found (discovery disabled via TERMBOT_DISCOVERY_PORTS).',
      ));
    }
    const h = await owner.api.health();
    if (stopped || owner !== ctx) return;
    if (!onHealth(m, h, owner)) { requestRender(); return; }
    healthAttempt = 0;
    let resetCovered = false;
    stream = new EventStream(url, {
      hello: (h, reconnect) => owner.dispatch((m) => {
        if (m.lastBootId && h.bootId && m.lastBootId !== h.bootId) return connectTo(url, true);
        resetCovered = h.replay === 'catchup';
        onHello(m, h, reconnect, owner);
      }),
      event: (e) => owner.dispatch((m) => { resetCovered = false; onEvent(m, e, owner); }),
      reset: () => owner.dispatch((m) => { if (!resetCovered) onReset(m, owner); resetCovered = false; }),
      status: (s) => owner.dispatch((m) => { onStreamStatus(m, s); if (s.state === 'retrying') log.warn('stream retry', { attempt: s.attempt, error: s.error }); }),
    });
    stream.start();
  }

  function scheduleHealth(e: unknown) {
    healthAttempt++;
    const delay = Math.min(10_000, 1000 * 2 ** Math.min(healthAttempt - 1, 4));
    const msg = e instanceof ApiError ? (e.status === 403 ? `${e.message} (add this host to the server's ALLOWED_HOSTS)` : e.message) : String(e);
    m.conn = { ...m.conn, state: 'offline', attempt: healthAttempt, error: msg, nextRetryAt: Date.now() + delay };
    log.warn('health failed', { attempt: healthAttempt, error: msg });
    requestRender();
    const owner = ctx;
    healthTimer = setTimeout(() => { healthTimer = null; void checkHealth(owner); }, delay);
  }

  // ---- input ----
  let escTimer: NodeJS.Timeout | null = null;
  const handle = (evs: ReturnType<InputParser['feed']>) => {
    for (const ev of evs) {
      m.now = Date.now();
      if (ev.type === 'key' && ev.key.id === 'ctrl+z' && process.platform !== 'win32') { suspendProcess(); continue; }
      if (ev.type === 'key' && ev.key.id === 'ctrl+l') { out.reset(); }
      try { update(m, ev, ctx); } catch (e) { log.error('update failed', { err: e as Error }); m.toast = { text: `Internal error: ${(e as Error).message}`, kind: 'error', at: Date.now() }; }
    }
    m.localDrafts?.sync(m);
    requestRender();
  };
  const onData = (d: string) => {
    if (escTimer) { clearTimeout(escTimer); escTimer = null; }
    handle(parser.feed(d));
    if (parser.pending) escTimer = setTimeout(() => { escTimer = null; handle(parser.flush()); }, ESC_TIMEOUT_MS);
  };
  const onResize = () => { const s = term.size; m.cols = s.cols; m.rows = s.rows; out.reset(); term.write(QUERY_CELL); render(); };

  function suspendProcess() {
    term.restore();
    process.once('SIGCONT', () => { term.enter(); out.reset(); requestRender(); });
    process.kill(process.pid, 'SIGTSTP');
  }

  // ---- lifecycle ----
  const restore = () => term.restore();
  const onSignal = (sig: NodeJS.Signals) => { log.info('signal', { sig }); quit(sig === 'SIGTERM' ? 143 : 129); };
  process.on('exit', restore);
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal);
  process.on('SIGINT', onSignal);

  term.enter();
  // Ask the terminal about itself (cell size in pixels, SGR-pixel mouse, sixel); replies arrive as input reports.
  if (stdout.isTTY) term.write(QUERY_CELL + QUERY_PIXEL_MOUSE + QUERY_DA1);
  stdin.on('data', onData);
  stdout.on('resize', onResize);
  const ticker = setInterval(() => {
    tick(m, Date.now());
    const animating = m.running.size > 0 || Object.keys(m.runProgress).length > 0 || anyActiveChatTasks(m) || !!m.toast || m.conn.state !== 'online' || m.agentMessages.some((r) => r.status === 'running' || r.status === 'queued');
    if (animating || m.frame % 300 === 0) requestRender();
  }, 100);
  render();
  if (o.updateNotice) {
    m.update = o.updateNotice;
    if (o.updateNotice.status === 'rolled-back') {
      m.toast = {
        text: `Rolled back failed update ${o.updateNotice.failedVersion ?? ''}: ${o.updateNotice.reason ?? 'probe failed'}`.trim(),
        kind: 'error',
        at: Date.now(),
      };
    }
    requestRender();
  }
  void checkHealth(ctx);
  void runBackgroundUpdate(o, (info) => ctx.dispatch((m) => { m.update = info; }), log);

  const code = await done;
  stopped = true;
  host.close(true);
  clearInterval(ticker);
  if (healthTimer) clearTimeout(healthTimer);
  (stream as EventStream | null)?.close();
  stdin.off('data', onData);
  stdout.off('resize', onResize);
  m.localDrafts?.sync(m);
  store.save(true);
  term.restore();
  stdin.pause();
  process.off('SIGTERM', onSignal); process.off('SIGHUP', onSignal); process.off('SIGINT', onSignal);
  log.info('exit', { code, frames, avgMs: frames ? +(totalMs / frames).toFixed(2) : 0, slowestMs: +slowest.toFixed(2) });
  return exitCode || code;
}

/** Non-blocking background update check + signed staging (respects policy, channel, and disable flags). */
async function runBackgroundUpdate(o: AppOpts, found: (info: NonNullable<Model['update']>) => void, log: Logger) {
  const root = rootDir(process.env);
  const installKind = detectInstallKind(root);
  const policy = resolveUpdatePolicy({
    env: process.env,
    cliFlags: { noAutoUpdate: o.noAutoUpdate },
    config: o.cfg,
    installKind,
  });
  if (!policy.shouldCheck) return;
  try {
    const res = await stageBackgroundUpdate({
      root,
      policy,
      currentVersion: VERSION,
      env: process.env,
      feed: o.updateFeed,
    });
    if (res.status === 'staged') {
      found({ latest: res.version, status: 'staged', channel: res.channel });
    } else if (res.status === 'available' || (res.status === 'throttled' && res.latest)) {
      const latest = res.status === 'available' ? res.version : res.latest;
      if (latest) found({ latest, status: 'available', channel: res.channel });
    } else if (res.status === 'failed') {
      log.debug('background update failed', { error: res.error });
    }
  } catch (e) {
    log.debug('update check failed', { err: e as Error });
  }
}
