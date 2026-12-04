import { envVar } from './env.js';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { Api, cmpVersion, MIN_SERVER } from './api/client.js';
import { runApp } from './app.js';
import { DEFAULT_CONFIG, loadConfig, type Config } from './config.js';
import { DEFAULT_URL, discover, isGrokbotHealth } from './discover.js';
import { Logger } from './log.js';
import { migrateLegacyDirs, paths } from './paths.js';
import { detectCaps, type Caps } from './term/caps.js';
import { VERSION } from './version.js';

export const HELP = `termBot ${VERSION} — terminal client for local-grokbot

Usage
  termbot [options]              open the app
  termbot doctor [options]       check the terminal, config and server; exit 1 on problems
  termbot --help | --version

Options
  -s, --server <url>     server URL (default: discover on 127.0.0.1:7777–7787)
  -t, --theme <name>     navy (default), light or contrast
      --no-color         no colours (also NO_COLOR=1)
      --color <depth>    force 16, 256 or truecolor
      --ascii            ASCII only: no box drawing, half blocks or emoji
      --no-mouse         don't capture the mouse (lets the terminal select text)
      --notify[=mode]    notify on replies/approvals when you're elsewhere: bell, osc, all (default all)
      --no-links         don't emit OSC 8 hyperlinks
      --no-update-check  don't check for a newer release
      --config <file>    use this config file
      --log-level <lvl>  error, warn, info (default) or debug
  -h, --help             show this help
  -v, --version          print the version

Environment
  TERMBOT_URL            server URL (same as --server)
  NO_COLOR, COLORTERM    colour detection
  TERMBOT_HOME           keep config, state and log in this one folder
  TERMBOT_NO_UPDATE_CHECK=1, CI   disable the update check
  VISUAL / EDITOR, PAGER used by ^o

Files
  config   ${paths().config}
  state    ${paths().state}   (pins, sections, read marks, input history)
  log      ${paths().log}     (no message text, no keys)

Keys (press ? in the app for all)
  enter open/send · ^j new line · esc back to bots · / filter · ^k commands · ^p approvals
  ^g attach pane · ^r run code · ^o editor/pager · y copy · ^c stop, twice to quit
`;

interface Parsed { cfg: Config; configFile: string; caps: Caps; url: string | null; firstRun: boolean; warnings: string[]; cmd: 'run' | 'doctor' | 'help' | 'version'; logLevel: Config['logLevel'] }

export function parse(argv: string[], env: NodeJS.ProcessEnv = process.env): Parsed {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, strict: true,
    options: {
      server: { type: 'string', short: 's' }, theme: { type: 'string', short: 't' }, 'no-color': { type: 'boolean' }, color: { type: 'string' },
      ascii: { type: 'boolean' }, 'no-mouse': { type: 'boolean' }, notify: { type: 'string' }, 'no-links': { type: 'boolean' }, 'no-update-check': { type: 'boolean' },
      config: { type: 'string' }, 'log-level': { type: 'string' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' }, perf: { type: 'boolean' },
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
  const cmd = values.help ? 'help' : values.version ? 'version' : positionals[0] === 'doctor' ? 'doctor' : positionals[0] === 'help' ? 'help' : positionals[0] === 'version' ? 'version' : 'run';
  if (positionals.length && !['doctor', 'help', 'version'].includes(positionals[0])) throw new UsageError(`Unknown command "${positionals[0]}".`);
  return { cfg, configFile, caps, url, firstRun: !loaded.exists, warnings, cmd, logLevel };
}

export class UsageError extends Error {}

export async function doctor(p: Parsed, out: (s: string) => void = (s) => process.stdout.write(s + '\n')): Promise<number> {
  let fail = 0, warn = 0;
  const line = (status: 'ok' | 'warn' | 'fail', name: string, detail: string, fix?: string) => {
    if (status === 'fail') fail++; if (status === 'warn') warn++;
    out(`${status === 'ok' ? '✓' : status === 'warn' ? '!' : '✗'} ${name.padEnd(10)} ${detail}${fix ? `\n             → ${fix}` : ''}`);
  };
  out(`termBot ${VERSION} doctor\n`);
  const major = Number(process.versions.node.split('.')[0]);
  line(major >= 22 ? 'ok' : 'fail', 'node', `v${process.versions.node}`, major >= 22 ? undefined : 'Install Node.js 22.13 or newer.');
  const tty = process.stdout.isTTY;
  line(tty ? 'ok' : 'warn', 'terminal', tty ? `${process.stdout.columns}×${process.stdout.rows}, TERM=${process.env.TERM ?? '(unset)'}` : 'stdout is not a terminal (fine for this check)');
  const c = p.caps;
  line(c.color ? 'ok' : 'warn', 'colour', c.color === 24 ? 'truecolor' : c.color === 256 ? '256 colours' : c.color === 16 ? '16 colours' : 'none (NO_COLOR)', c.color && c.color < 24 ? 'Set COLORTERM=truecolor if your terminal supports it, for the best avatars.' : undefined);
  line(c.unicode ? 'ok' : 'warn', 'unicode', c.unicode ? 'UTF-8' : 'no UTF-8 locale: ASCII mode', c.unicode ? undefined : 'Set LANG=en_US.UTF-8 (or similar).');
  if (c.tmux) line('ok', 'tmux', 'detected: links off unless TERMBOT_LINKS=1; copy/notify use passthrough', 'In tmux ≥ 3.3: set -g allow-passthrough on; set -g set-clipboard on; set -ga terminal-features "*:hyperlinks"');
  const pp = paths();
  line(fs.existsSync(p.configFile) ? 'ok' : 'ok', 'config', fs.existsSync(p.configFile) ? `${p.configFile}` : `${p.configFile} (not created yet; defaults)`);
  for (const w of p.warnings) line('warn', 'config', w);
  try { fs.mkdirSync(pp.stateDir, { recursive: true }); fs.accessSync(pp.stateDir, fs.constants.W_OK); line('ok', 'state', pp.stateDir); }
  catch { line('fail', 'state', `${pp.stateDir} is not writable`, 'Fix the folder permissions or set TERMBOT_HOME.'); }
  let url = p.url;
  if (!url) { url = await discover(); if (url) line('ok', 'discover', `found ${url}`); else { line('fail', 'server', `no server on 127.0.0.1:7777–7787`, 'Start it: cd local-grokbot && npm start (or pass --server URL).'); url = null; } }
  if (url) {
    const api = new Api({ baseUrl: url });
    try {
      const h = await api.health(4000);
      if (!isGrokbotHealth(h)) line('fail', 'server', `${url} is not a local-grokbot server`);
      else {
        const old = cmpVersion(h.version, MIN_SERVER) < 0;
        line(old ? 'fail' : 'ok', 'server', `${url} · local-grokbot ${h.version} (schema ${h.schemaVersion}) · up ${h.uptimeSec}s`, old ? `Update the server to ${MIN_SERVER}+.` : undefined);
        const prov = h.checks?.provider;
        line(prov === 'ok' ? 'ok' : 'warn', 'provider', `${h.provider}${h.model ? ` · ${h.model}` : ''}${prov !== 'ok' ? ' (not ready: add a key in Settings)' : ''}`);
        const agents = await api.agents();
        const ap = await api.approvals();
        line('ok', 'data', `${agents.length} bots, ${ap.length} pending approvals`);
        const am = await api.agentMessages({ limit: 1 }).catch(() => null);
        line('ok', 'features', `bot-to-bot messaging: ${am ? 'yes' : 'no (older server)'}`);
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
      line('fail', 'server', e.message ?? String(e), e.status === 403 ? "Add this host name to the server's ALLOWED_HOSTS." : 'Start it: cd local-grokbot && npm start');
    }
  }
  line('ok', 'log', pp.log);
  out(`\n${fail ? `${fail} problem${fail > 1 ? 's' : ''}` : 'All good'}${warn ? `, ${warn} warning${warn > 1 ? 's' : ''}` : ''}.`);
  return fail ? 1 : 0;
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  let p: Parsed;
  try { p = parse(argv); }
  catch (e: any) {
    if (e instanceof UsageError || e?.code?.startsWith?.('ERR_PARSE_ARGS')) { process.stderr.write(`termbot: ${e.message}\nTry termbot --help\n`); return 2; }
    throw e;
  }
  if (p.cmd === 'help') { process.stdout.write(HELP); return 0; }
  if (p.cmd === 'version') { process.stdout.write(`${VERSION}\n`); return 0; }
  if (p.cmd === 'doctor') return doctor(p);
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
  const code = await runApp({ cfg: p.cfg, configFile: p.configFile, stateFile: pp.state, caps: p.caps, log, url: p.url, firstRun: p.firstRun, perf: argv.includes('--perf') });
  log.close();
  return code;
}

export { DEFAULT_CONFIG, DEFAULT_URL };
