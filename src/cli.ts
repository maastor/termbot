import { envVar } from './env.js';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Api } from './api/client.js';
import { negotiateCapabilities } from './api/capabilities.js';
import { runApp } from './app.js';
import { DEFAULT_CONFIG, loadConfig, saveConfig, type AutoUpdateMode, type Config } from './config.js';
import { DEFAULT_URL, discover, discoveryPorts, formatDiscoveryPorts, isMaestroHealth } from './discover.js';
import { Logger } from './log.js';
import { migrateLegacyDirs, paths } from './paths.js';
import type { Model } from './state/model.js';
import { detectCaps, type Caps } from './term/caps.js';
import { formatProviderDefault } from './state/apikeys.js';
import { VERSION } from './version.js';
import { bundledInstalled, rootDir, serverPaths, start as startServer, status as serverStatus, stop as stopServer, tail } from './server.js';
import { isChannel, UpdateError, type Channel } from './update/core.js';
import { applyStagedUpdate, type ApplyStagedResult } from './update/apply.js';
import { readInstallRecord } from './update/install.js';
import { detectInstallKind, resolveUpdatePolicy } from './update/policy.js';
import { runUpdate } from './update/service.js';
import { ActivationError } from './update/transaction.js';

export const HELP = `termBot ${VERSION} — terminal client for Maestro

Usage
  termbot [options]              open the app
  termbot doctor [options]       check the install, terminal, config and server; exit 1 on problems
  termbot server start|stop|status|logs
                                 manage the bundled Maestro (installed by the installer)
  termbot update [options]       verify and install a signed release (or --check / --rollback)
  termbot --help | --version

Options
  -s, --server <url>     server URL (default: discover on 127.0.0.1:7777–7787, then start
                         the bundled server if there is one)
      --no-autostart     never start the bundled server
  -t, --theme <name>     navy (default), light or contrast
      --no-color         no colours (also NO_COLOR=1)
      --color <depth>    force 16, 256 or truecolor
      --ascii            ASCII only: no box drawing, half blocks or emoji
      --no-mouse         don't capture the mouse (terminal does its own selection)
      --notify[=mode]    notify on replies/approvals when you're elsewhere: bell, osc, all (default all)
      --no-links         don't emit OSC 8 hyperlinks
      --no-update-check  disable background update checks, downloads and installation this run
      --no-auto-update   same as --no-update-check
      --config <file>    use this config file
      --log-level <lvl>  error, warn, info (default) or debug
      --perf             log render timings to the log file
  -h, --help             show this help
  -v, --version          print the version

Environment
  TERMBOT_URL            server URL (same as --server)
  NO_COLOR, COLORTERM    colour detection
  TERMBOT_HOME           keep config, state and log in this one folder
  TERMBOT_ROOT           install folder (default ~/.termbot: server, data, logs)
  TERMBOT_SERVER_PORT    port for the bundled server (default: first free of 7777–7787)
  TERMBOT_DISCOVERY_PORTS ports to scan for a server (default: 7777–7787; none disables)
  TERMBOT_NO_AUTOSTART=1 same as --no-autostart
  TERMBOT_NO_UPDATE_CHECK=1, CI   disable the update check
  TERMBOT_AUTO_UPDATE    notify (default for installs), apply (binary only), or off (Git default)
  TERMBOT_UPDATE_REPO    GitHub repo for updates (default maastor/termbot)
  TERMBOT_UPDATE_URL     static mirror URL instead of GitHub Releases
  TERMBOT_UPDATE_CHANNEL default update channel: stable (default) or latest
  TERMBOT_UPDATE_TOKEN   GitHub token for private release feeds (also GH_TOKEN / GITHUB_TOKEN)
  VISUAL / EDITOR, PAGER used by ^o

Files
  config   ${paths().config}
  state    ${paths().state}   (pins, sections, read marks, input history)
  log      ${paths().log}     (no message text, no keys)

Keys (press ? in the app for all)
  enter open/send · ^j new line · esc back to bots · / filter · ^k commands · ^p approvals
  ^g attach pane · ^r run code · ^o editor/pager · y copy · ^c stop, twice to quit
`;

export const UPDATE_HELP = `termBot ${VERSION} update — verify and install signed releases

Usage
  termbot update [options]

Options
      --check                  check for a newer release without installing
      --channel <name>         stable (default) or latest (includes prereleases)
      --auto <mode>            save background mode: notify (install default), off (Git default),
                               or apply (binary only: stage in background, install on next launch)
      --version <tag>          install a specific release version/tag
      --force                  allow reinstalling or downgrading
      --rollback               restore the previous installed version
      --from <dir>             install from a local signed release folder
      --json                   print machine-readable JSON output
  -h, --help                   show this help
`;

export interface UpdateCliOpts {
  checkOnly: boolean;
  channel?: Channel;
  auto?: AutoUpdateMode;
  version?: string;
  force: boolean;
  rollback: boolean;
  from?: string;
  json: boolean;
}

interface Parsed {
  cfg: Config;
  configFile: string;
  caps: Caps;
  url: string | null;
  firstRun: boolean;
  warnings: string[];
  cmd: 'run' | 'doctor' | 'help' | 'version' | 'server' | 'update' | 'update-help';
  sub?: string;
  follow?: boolean;
  autostart: boolean;
  noAutoUpdate: boolean;
  logLevel: Config['logLevel'];
  updateOpts?: UpdateCliOpts;
}

export function parse(argv: string[], env: NodeJS.ProcessEnv = process.env): Parsed {
  if (argv[0] === 'update') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      strict: true,
      options: {
        check: { type: 'boolean' },
        channel: { type: 'string' },
        auto: { type: 'string' },
        version: { type: 'string' },
        force: { type: 'boolean' },
        rollback: { type: 'boolean' },
        from: { type: 'string' },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
    if (positionals.length) throw new UsageError(`termbot update does not take positional arguments ("${positionals[0]}").`);
    if (values.channel !== undefined && !isChannel(values.channel)) {
      throw new UsageError(`--channel must be stable or latest (got "${values.channel}").`);
    }
    if (values.auto !== undefined && !['apply', 'notify', 'off'].includes(values.auto)) {
      throw new UsageError(`--auto must be apply, notify, or off (got "${values.auto}").`);
    }
    if (values.rollback && (values.from || values.version || values.check)) {
      throw new UsageError('--rollback cannot be combined with --from, --version, or --check.');
    }
    const p = paths(env);
    const caps = detectCaps(env);
    return {
      cfg: { ...DEFAULT_CONFIG },
      configFile: p.config,
      caps,
      url: null,
      firstRun: false,
      warnings: [],
      cmd: values.help ? 'update-help' : 'update',
      autostart: false,
      noAutoUpdate: false,
      logLevel: DEFAULT_CONFIG.logLevel,
      updateOpts: {
        checkOnly: !!values.check,
        channel: values.channel,
        auto: values.auto as AutoUpdateMode | undefined,
        version: values.version,
        force: !!values.force,
        rollback: !!values.rollback,
        from: values.from,
        json: !!values.json,
      },
    };
  }

  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, strict: true,
    options: {
      server: { type: 'string', short: 's' }, theme: { type: 'string', short: 't' }, 'no-color': { type: 'boolean' }, color: { type: 'string' },
      ascii: { type: 'boolean' }, 'no-mouse': { type: 'boolean' }, notify: { type: 'string' }, 'no-links': { type: 'boolean' }, 'no-update-check': { type: 'boolean' }, 'no-auto-update': { type: 'boolean' },
      config: { type: 'string' }, 'log-level': { type: 'string' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' }, perf: { type: 'boolean' }, 'no-autostart': { type: 'boolean' }, follow: { type: 'boolean', short: 'f' },
    },
  });
  const legacy = migrateLegacyDirs(env);
  const p = paths(env);
  const configFile = values.config ?? p.config;
  const loaded = loadConfig(configFile);
  const cfg: Config = { ...loaded.config };
  const warnings = [...loaded.warnings, ...legacy.map((f) => `Copied settings from the old grokbot-tui folder to ${f}.`)];
  if (values.theme) { if (['navy', 'light', 'contrast'].includes(values.theme)) cfg.theme = values.theme as Config['theme']; else throw new UsageError(`Unknown theme "${values.theme}" (navy, light or contrast).`); }
  if (values['no-mouse']) cfg.mouse = false;
  if (values['no-update-check']) cfg.updateCheck = false;
  if (values['no-auto-update']) cfg.autoUpdate = 'off';
  if (values['no-links']) cfg.links = 'off';
  if (values.notify !== undefined) { const n = values.notify || 'all'; if (!['off', 'bell', 'osc', 'all'].includes(n)) throw new UsageError(`--notify takes bell, osc, all or off.`); cfg.notify = n as Config['notify']; }
  if (values.ascii) cfg.avatars = 'ascii';
  const logLevel = (values['log-level'] ?? cfg.logLevel) as Config['logLevel'];
  if (!['error', 'warn', 'info', 'debug'].includes(logLevel)) throw new UsageError('--log-level takes error, warn, info or debug.');
  const over: Partial<Caps> = {};
  if (values['no-color']) over.color = 0;
  if (values.color) { const c = values.color === 'truecolor' || values.color === '24' ? 24 : values.color === '256' ? 256 : values.color === '16' ? 16 : null; if (!c) throw new UsageError('--color takes 16, 256 or truecolor.'); over.color = c; }
  if (values.ascii) over.unicode = false;
  if (cfg.links === 'off') over.links = false; else if (cfg.links === 'on') over.links = true;
  const caps = detectCaps(env, over);
  let url = values.server ?? envVar(env, 'URL') ?? (cfg.server || null);
  if (url) {
    if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
    try { new URL(url); } catch { throw new UsageError(`Not a valid server URL: ${url}`); }
    url = url.replace(/\/+$/, '');
  }
  const cmd = values.help ? 'help' : values.version ? 'version' : positionals[0] === 'doctor' ? 'doctor' : positionals[0] === 'help' ? 'help' : positionals[0] === 'version' ? 'version' : positionals[0] === 'server' ? 'server' : 'run';
  if (positionals.length && !['doctor', 'help', 'version', 'server'].includes(positionals[0])) throw new UsageError(`Unknown command "${positionals[0]}".`);
  const sub = cmd === 'server' ? positionals[1] ?? 'status' : undefined;
  if (sub && !['start', 'stop', 'status', 'logs', 'restart'].includes(sub)) throw new UsageError(`termbot server takes start, stop, restart, status or logs.`);
  const autostart = !values['no-autostart'] && envVar(env, 'NO_AUTOSTART') !== '1';
  return { cfg, configFile, caps, url, firstRun: !loaded.exists, warnings, cmd, sub, follow: !!values.follow, autostart, noAutoUpdate: !!values['no-auto-update'], logLevel };
}

export class UsageError extends Error {}

export async function doctor(p: Parsed, out: (s: string) => void = (s) => process.stdout.write(s + '\n'), env: NodeJS.ProcessEnv = process.env): Promise<number> {
  let fail = 0, warn = 0;
  const line = (status: 'ok' | 'warn' | 'fail', name: string, detail: string, fix?: string) => {
    if (status === 'fail') fail++; if (status === 'warn') warn++;
    out(`${status === 'ok' ? '✓' : status === 'warn' ? '!' : '✗'} ${name.padEnd(10)} ${detail}${fix ? `\n             → ${fix}` : ''}`);
  };
  out(`termBot ${VERSION} doctor\n`);
  const major = Number(process.versions.node.split('.')[0]);
  const bun = (process.versions as Record<string, string | undefined>).bun;
  if (bun) line('ok', 'runtime', `self-contained binary (Bun ${bun}); no Node.js needed`);
  else line(major >= 22 ? 'ok' : 'fail', 'node', `v${process.versions.node}`, major >= 22 ? undefined : 'Install Node.js 22.13 or newer.');
  const tty = process.stdout.isTTY;
  line(tty ? 'ok' : 'warn', 'terminal', tty ? `${process.stdout.columns}×${process.stdout.rows}, TERM=${env.TERM ?? '(unset)'}` : 'stdout is not a terminal (fine for this check)');
  const c = p.caps;
  line(c.color ? 'ok' : 'warn', 'colour', c.color === 24 ? 'truecolor' : c.color === 256 ? '256 colours' : c.color === 16 ? '16 colours' : 'none (NO_COLOR)', c.color && c.color < 24 ? 'Set COLORTERM=truecolor if your terminal supports it, for the best avatars.' : undefined);
  line(c.unicode ? 'ok' : 'warn', 'unicode', c.unicode ? 'UTF-8' : 'no UTF-8 locale: ASCII mode', c.unicode ? undefined : 'Set LANG=en_US.UTF-8 (or similar).');
  if (c.tmux) line('ok', 'tmux', 'detected: links off unless TERMBOT_LINKS=1; copy/notify use passthrough', 'In tmux ≥ 3.3: set -g allow-passthrough on; set -g set-clipboard on; set -ga terminal-features "*:hyperlinks"');
  // Installer state (~/.termbot)
  const sp = serverPaths(env);
  const inst = readInstallRecord(sp.root);
  if (inst) {
    line('ok', 'install', `${sp.root} · termbot ${inst.version}${!inst.noServer && inst.server?.ref ? ` · server ${inst.server.ref}` : ''}${inst.installedAt ? ` · ${inst.installedAt.slice(0, 10)}` : ''}`);
    const bin = path.join(sp.root, 'bin');
    const onPath = (env.PATH ?? '').split(path.delimiter).some((d) => path.resolve(d) === bin);
    line(onPath ? 'ok' : 'warn', 'path', onPath ? `${bin} is on PATH` : `${bin} is not on PATH`, onPath ? undefined : 'Open a new terminal, or add it to PATH (the installer edits your shell profile).');
  } else line('ok', 'install', `no installer state in ${sp.root} (installed with npm or run from source)`);
  if (inst?.noServer) {
    line('ok', 'bundled', 'client-only installation (--no-server)');
  } else if (sp.launch.kind !== 'none') {
    const st = await serverStatus(env);
    line(st.running && !st.healthy ? 'fail' : 'ok', 'bundled', st.running ? `server ${st.healthy ? 'running' : 'NOT answering'} at ${st.url} (pid ${st.pid}) · logs ${st.log}` : `server installed, not running (termbot starts it when needed) · ${sp.dir}`, st.running && !st.healthy ? 'termbot server restart, then termbot server logs' : undefined);
  } else if (inst) line('fail', 'bundled', `no built server in ${sp.dir}`, 'Re-run the installer.');
  const pp = paths(env);
  line(fs.existsSync(p.configFile) ? 'ok' : 'ok', 'config', fs.existsSync(p.configFile) ? `${p.configFile}` : `${p.configFile} (not created yet; defaults)`);
  for (const w of p.warnings) line('warn', 'config', w);
  try { fs.mkdirSync(pp.stateDir, { recursive: true }); fs.accessSync(pp.stateDir, fs.constants.W_OK); line('ok', 'state', pp.stateDir); }
  catch { line('fail', 'state', `${pp.stateDir} is not writable`, 'Fix the folder permissions or set TERMBOT_HOME.'); }
  let url = p.url;
  if (!url && sp.launch.kind !== 'none') { const st = await serverStatus(env); if (st.running && st.healthy && st.url) url = st.url; }
  if (!url && inst?.noServer) line('warn', 'server', 'no external server configured', 'Pass --server URL to check your Maestro server.');
  else if (!url) {
    url = await discover(undefined, undefined, env);
    if (url) line('ok', 'discover', `found ${url}`);
    else {
      const formatted = formatDiscoveryPorts(discoveryPorts(env));
      const detail = formatted
        ? `no server on 127.0.0.1:${formatted}`
        : 'no server found (discovery disabled via TERMBOT_DISCOVERY_PORTS)';
      line('fail', 'server', detail, bundledInstalled(env) ? 'termbot server start (or just run termbot: it starts it)' : 'Start it: cd maestro && npm start (or pass --server URL).');
      url = null;
    }
  }
  if (url) {
    const api = new Api({ baseUrl: url });
    try {
      const h = await api.health(4000);
      if (!isMaestroHealth(h)) line('fail', 'server', `${url} is not a Maestro server`);
      else {
        const compat = negotiateCapabilities(h, VERSION);
        const bad = compat.kind === 'client-too-old' || compat.kind === 'server-too-old';
        const apiLabel = compat.kind === 'compatible' ? `api v${compat.apiVersion}` : compat.kind === 'legacy-compatible' ? 'legacy api' : 'incompatible';
        line(bad ? 'fail' : 'ok', 'server', `${url} · Maestro ${h.version} (${apiLabel}, schema ${h.schemaVersion}) · up ${h.uptimeSec}s`, bad ? compat.reason : undefined);
        const prov = h.checks?.provider;
        const provLabel = formatProviderDefault(h.provider, h.model);
        const provMsg = prov === 'ok'
          ? provLabel
          : h.provider === 'mock'
            ? 'mock (offline demo: pick a coding-agent CLI or add an API key in 8 Settings)'
            : `${provLabel} (not ready: pick a coding-agent CLI or add an API key in 8 Settings)`;
        line(prov === 'ok' ? 'ok' : 'warn', 'provider', provMsg);
        const agents = await api.agents();
        const ap = await api.approvals();
        line('ok', 'data', `${agents.length} bots, ${ap.length} pending approvals`);
        const am = await api.agentMessages({ limit: 1 }).catch(() => null);
        const has = (p: string) => api.get(p).then(() => true, () => false);
        const [templates, layered, clis] = await Promise.all([api.templates().catch(() => null), has('/api/llm/capabilities'), has('/api/cli')]);
        const ident = Array.isArray(templates) && templates.length > 0;
        const yn = (b: boolean) => (b ? 'yes' : 'no');
        line('ok', 'features', `bot-to-bot ${yn(!!am)} · identity ${yn(ident)}${Array.isArray(templates) && !ident ? ' (no templates)' : ''} · per-bot model layers ${yn(layered)} · coding-agent CLIs ${yn(clis)}`);
        // SSE handshake
        const ctrl = new AbortController();
        const t0 = Date.now();
        const ok = await (async () => {
          try {
            const r = await fetch(`${url}/api/events`, { headers: { accept: 'text/event-stream' }, signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(4000)]) });
            const reader = r.body!.getReader();
            let buf = '';
            while (!buf.includes('event: hello')) { const { value, done } = await reader.read(); if (done) break; buf += new TextDecoder().decode(value); }
            ctrl.abort();
            return buf.includes('event: hello');
          } catch { return false; }
        })();
        line(ok ? 'ok' : 'fail', 'events', ok ? `live stream connected in ${Date.now() - t0} ms` : 'could not open /api/events', ok ? undefined : 'A proxy may be buffering server-sent events.');
      }
    } catch (e: any) {
      line('fail', 'server', e.message ?? String(e), e.status === 403 ? "Add this host name to the server's ALLOWED_HOSTS." : 'Start it: cd maestro && npm start');
    }
  }
  line('ok', 'log', pp.log);
  out(`\n${fail ? `${fail} problem${fail > 1 ? 's' : ''}` : 'All good'}${warn ? `, ${warn} warning${warn > 1 ? 's' : ''}` : ''}.`);
  return fail ? 1 : 0;
}

export async function serverCmd(sub: string, follow = false, out: (s: string) => void = (s) => process.stdout.write(s + '\n')): Promise<number> {
  const sp = serverPaths();
  if (sub === 'status') {
    const st = await serverStatus();
    if (!st.installed) { out(`No bundled server in ${sp.dir}. Install termBot with the installer, or run Maestro yourself.`); return 1; }
    out(st.running ? `running at ${st.url} (pid ${st.pid})${!st.healthy ? ' but NOT answering' : !st.compatible ? ' but incompatible' : ''}\nlogs: ${st.log}` : `stopped\nlogs: ${st.log}`);
    return st.running && st.healthy && st.compatible ? 0 : 3;
  }
  if (sub === 'stop' || sub === 'restart') {
    const was = await stopServer();
    out(was ? 'stopped' : 'not running');
    if (sub === 'stop') return 0;
  }
  if (sub === 'start' || sub === 'restart') {
    try { const url = await startServer(); out(`running at ${url}\nweb UI: ${url}\nlogs: ${sp.log}`); return 0; }
    catch (e) { out(`couldn't start: ${(e as Error).message}`); return 1; }
  }
  // logs
  out(tail(sp.log) || `(no log yet at ${sp.log})`);
  if (!follow) return 0;
  let size = (() => { try { return fs.statSync(sp.log).size; } catch { return 0; } })();
  await new Promise<void>(() => {
    setInterval(() => {
      try {
        const st = fs.statSync(sp.log);
        if (st.size < size) size = 0;
        if (st.size > size) { const fd = fs.openSync(sp.log, 'r'); const b = Buffer.alloc(st.size - size); fs.readSync(fd, b, 0, b.length, size); fs.closeSync(fd); process.stdout.write(b); size = st.size; }
      } catch { /* rotated */ }
    }, 500);
  });
  return 0;
}

export async function updateCmd(
  opts: UpdateCliOpts,
  env: NodeJS.ProcessEnv = process.env,
  out: (s: string) => void = (s) => process.stdout.write(s + '\n'),
  errOut: (s: string) => void = (s) => process.stderr.write(s + '\n'),
): Promise<number> {
  if (opts.auto && !opts.checkOnly && !opts.from && !opts.version && !opts.rollback) {
    const p = paths(env);
    const loaded = loadConfig(p.config);
    const nextCfg: Config = {
      ...loaded.config,
      autoUpdate: opts.auto,
      ...(opts.channel ? { updateChannel: opts.channel } : {}),
    };
    saveConfig(p.config, nextCfg);
    const res = {
      changed: true,
      autoUpdate: opts.auto,
      updateChannel: nextCfg.updateChannel,
      message: `Saved auto-update preference: ${opts.auto}${opts.channel ? ` (channel: ${opts.channel})` : ''}.${opts.auto === 'apply' ? ' Only binary installs can apply updates.' : ''}`,
    };
    if (opts.json) out(JSON.stringify(res, null, 2));
    else out(res.message);
    return 0;
  }
  try {
    const res = await runUpdate({
      env,
      checkOnly: opts.checkOnly,
      channel: opts.channel,
      version: opts.version,
      force: opts.force,
      rollback: opts.rollback,
      from: opts.from,
      say: opts.json ? undefined : out,
    });
    if (opts.json) out(JSON.stringify(res, null, 2));
    else out(res.message);
    return 0;
  } catch (e) {
    if (e instanceof UpdateError) {
      if (opts.json) out(JSON.stringify({ error: e.message, code: e.code }, null, 2));
      else errOut(`termbot update: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

export async function reexecUpdate(root: string, res: Extract<ApplyStagedResult, { status: 'applied' }>, argv: string[]): Promise<number> {
  const child = spawnSync(res.newBin, argv, {
    stdio: 'inherit', env: { ...process.env, TERMBOT_ROOT: root, TERMBOT_UPDATE_REEXEC: '1' },
  });
  if (!child.error && child.status === 0) return 0;
  if (child.signal === 'SIGINT') return 130;
  if (child.signal === 'SIGTERM') return 143;
  const reason = child.error?.message ?? child.signal ?? `exit ${child.status}`;
  process.stderr.write(`termbot: updated client ${res.to} failed (${reason}).\n`);
  try {
    const restored = await runUpdate({ root, rollback: true, expectedInstall: { version: res.to, installedAt: res.installedAt } });
    process.stderr.write(`${restored.message} Run termbot again.\n`);
  } catch (e) {
    process.stderr.write(`termbot: recovery failed: ${(e as Error).message}\n`);
  }
  return child.status || 1;
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  let p: Parsed;
  try { p = parse(argv); }
  catch (e: any) {
    if (e instanceof UsageError || e?.code?.startsWith?.('ERR_PARSE_ARGS')) { process.stderr.write(`termbot: ${e.message}\nTry termbot --help\n`); return 2; }
    throw e;
  }
  if (p.cmd === 'help') { process.stdout.write(HELP); return 0; }
  if (p.cmd === 'update-help') { process.stdout.write(UPDATE_HELP); return 0; }
  if (p.cmd === 'version') { process.stdout.write(`${VERSION}\n`); return 0; }
  if (p.cmd === 'doctor') return doctor(p);
  if (p.cmd === 'server') return serverCmd(p.sub!, p.follow);
  if (p.cmd === 'update') return updateCmd(p.updateOpts!);
  if (!process.stdin.isTTY || !process.stdout.isTTY) { process.stderr.write('termbot needs an interactive terminal. Try `termbot doctor` to check the setup.\n'); return 2; }
  const pp = paths();
  const log = new Logger(pp.log, p.logLevel);
  log.info('start', { version: VERSION, node: process.versions.node, term: process.env.TERM, color: p.caps.color, unicode: p.caps.unicode, tmux: p.caps.tmux, cols: process.stdout.columns, rows: process.stdout.rows });
  for (const w of p.warnings) log.warn(w);
  const crash = (e: unknown) => {
    // The terminal is restored by the 'exit' handler in runApp; print after it.
    process.stdout.write('\x1b[?1000l\x1b[?1002l\x1b[?1006l\x1b[?1004l\x1b[?2004l\x1b[0m\x1b[?25h\x1b[?1049l');
    try { process.stdin.setRawMode?.(false); } catch { /* closed */ }
    log.error('crash', { err: e as Error });
    process.stderr.write(`\ntermbot crashed: ${(e as Error)?.stack ?? e}\nDetails were written to ${pp.log}. Please report it with that file.\n`);
    process.exit(70);
  };
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
  if (envVar(process.env, 'CRASH_TEST') === '1') setTimeout(() => { throw new Error('crash test (TERMBOT_CRASH_TEST=1)'); }, 800);

  let updateNotice: Model['update'] = null;
  if (process.env.TERMBOT_UPDATE_REEXEC !== '1') {
    const root = rootDir(process.env);
    const installKind = detectInstallKind(root);
    const policy = resolveUpdatePolicy({
      env: process.env,
      cliFlags: { noAutoUpdate: p.noAutoUpdate },
      config: p.cfg,
      installKind,
    });
    if (policy.shouldApply) {
      try {
        const res = await applyStagedUpdate({ root, currentVersion: VERSION, channel: policy.channel, env: process.env });
        if (res.status === 'applied') {
          log.info('applied staged update', { from: res.from, to: res.to, newBin: res.newBin });
          log.close();
          return reexecUpdate(root, res, argv);
        }
        if (res.status === 'rolled-back') {
          log.warn('rolled back failed update', { failedVersion: res.failedVersion, reason: res.reason });
          updateNotice = { status: 'rolled-back', failedVersion: res.failedVersion, reason: res.reason };
        }
      } catch (e) {
        log.warn('next-start update apply failed', { err: e as Error });
        if (e instanceof ActivationError && !e.recovered) {
          process.stderr.write(`termbot: update recovery failed: ${e.message}\n`);
          log.close();
          return 1;
        }
      }
    }
  }

  const code = await runApp({ cfg: p.cfg, configFile: p.configFile, stateFile: pp.state, caps: p.caps, log, url: p.url, firstRun: p.firstRun, perf: argv.includes('--perf'), noAutoUpdate: p.noAutoUpdate, updateNotice, autostart: p.autostart && bundledInstalled() ? () => startServer() : undefined, bundled: async () => { const st = await serverStatus(); return st.running && st.healthy ? st.url ?? null : null; } });
  log.close();
  return code;
}

export { DEFAULT_CONFIG, DEFAULT_URL };
