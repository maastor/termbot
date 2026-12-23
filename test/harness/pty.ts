import os from 'node:os';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import xterm from '@xterm/headless';

const { Terminal } = xterm as unknown as { Terminal: typeof import('@xterm/headless').Terminal };
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '../..');

export const KEYS = {
  enter: '\r', esc: '\x1b', tab: '\t', shiftTab: '\x1b[Z', up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D',
  home: '\x1b[H', end: '\x1b[F', pgup: '\x1b[5~', pgdn: '\x1b[6~', backspace: '\x7f', del: '\x1b[3~',
  ctrl: (c: string) => String.fromCharCode(c.toLowerCase().charCodeAt(0) - 96),
  alt: (c: string) => `\x1b${c}`,
  paste: (s: string) => `\x1b[200~${s}\x1b[201~`,
  wheelUp: (x: number, y: number) => `\x1b[<64;${x + 1};${y + 1}M`,
  wheelDown: (x: number, y: number) => `\x1b[<65;${x + 1};${y + 1}M`,
  click: (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`,
  mouseDown: (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}M`,
  mouseDrag: (x: number, y: number) => `\x1b[<32;${x + 1};${y + 1}M`,
  mouseUp: (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}m`,
};

export interface PtyOpts { cols?: number; rows?: number; env?: Record<string, string | undefined>; args?: string[]; cmd?: string[] }

/** The TUI running in a real pseudo-terminal, with its screen emulated by xterm.js. */
export class Pty {
  readonly term: InstanceType<typeof Terminal>;
  readonly proc: ChildProcess;
  raw = '';
  exitCode: number | null = null;
  private processError?: Error;
  readonly exited: Promise<number>;
  cols: number; rows: number;
  constructor(o: PtyOpts = {}) {
    this.cols = o.cols ?? 140; this.rows = o.rows ?? 40;
    this.term = new Terminal({ cols: this.cols, rows: this.rows, allowProposedApi: true, scrollback: 0 });
    this.term.loadAddon(new Unicode11Addon());
    this.term.unicode.activeVersion = '11';
    const cmd = o.cmd ?? ['node', path.join(ROOT, 'bin/termbot.js'), ...(o.args ?? [])];
    const env: Record<string, string> = { ...process.env as Record<string, string>, TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TERMBOT_NO_UPDATE_CHECK: '1', TERMBOT_ROOT: path.join(os.tmpdir(), 'termbot-no-install') };
    delete env.NO_COLOR; delete env.FORCE_COLOR;
    for (const [k, v] of Object.entries(o.env ?? {})) { if (v === undefined) delete env[k]; else env[k] = v; }
    this.proc = spawn('python3', [path.join(HERE, 'ptyhost.py'), String(this.cols), String(this.rows), ...cmd], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    const dec = new TextDecoder('utf-8');
    this.proc.stdout!.on('data', (d: Buffer) => { const s = dec.decode(d, { stream: true }); this.raw += s; this.term.write(s); });
    this.proc.stdin!.on('error', error => { this.processError ??= error; });
    this.exited = new Promise(resolve => {
      this.proc.on('error', error => {
        this.processError ??= error;
        if (!this.proc.pid) {
          this.exitCode = -1;
          resolve(this.exitCode);
        }
      });
      this.proc.once('exit', code => { this.exitCode = code ?? -1; resolve(this.exitCode); });
    });
  }
  send(s: string) { this.proc.stdin!.write(JSON.stringify({ write: s }) + '\n'); }
  async keys(...seq: string[]) { for (const s of seq) { this.send(s); await sleep(60); } }
  async type(s: string) { this.send(s); await sleep(80); }
  resize(cols: number, rows: number) { this.cols = cols; this.rows = rows; this.term.resize(cols, rows); this.proc.stdin!.write(JSON.stringify({ resize: [cols, rows] }) + '\n'); }
  signal(sig: string) { this.proc.stdin!.write(JSON.stringify({ signal: sig }) + '\n'); }
  /** Screen as plain text lines (trailing spaces trimmed). */
  screen(): string {
    const b = this.term.buffer.active;
    const out: string[] = [];
    for (let y = 0; y < this.rows; y++) out.push((b.getLine(b.viewportY + y)?.translateToString(true) ?? '').replace(/\s+$/, ''));
    return out.join('\n');
  }
  /** Wait until the screen matches (string or RegExp). */
  async waitFor(pat: string | RegExp, timeoutMs = 8000): Promise<string> {
    const t0 = Date.now();
    for (;;) {
      await flush(this.term);
      if (this.processError) throw this.processError;
      const s = this.screen();
      if (typeof pat === 'string' ? s.includes(pat) : pat.test(s)) return s;
      if (this.exitCode !== null) throw new Error(`process exited (${this.exitCode}) while waiting for ${pat}\n--- screen ---\n${s}`);
      if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${pat}\n--- screen ---\n${s}`);
      await sleep(50);
    }
  }
  async waitGone(pat: string | RegExp, timeoutMs = 8000) {
    const t0 = Date.now();
    for (;;) {
      await flush(this.term);
      if (this.processError) throw this.processError;
      const s = this.screen();
      if (!(typeof pat === 'string' ? s.includes(pat) : pat.test(s))) return s;
      if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${pat} to disappear\n--- screen ---\n${s}`);
      await sleep(50);
    }
  }
  /** Foreground/background colour of the first cell showing `text`. */
  cellAt(text: string) {
    const b = this.term.buffer.active;
    for (let y = 0; y < this.rows; y++) {
      const l = b.getLine(b.viewportY + y)!.translateToString(false);
      const x = l.indexOf(text);
      if (x >= 0) {
        const c = b.getLine(b.viewportY + y)!.getCell(x)!;
        return { x, y, fgMode: c.getFgColorMode(), fg: c.getFgColor(), bgMode: c.getBgColorMode(), bg: c.getBgColor(), bold: !!c.isBold(), inverse: !!c.isInverse(), underline: !!c.isUnderline() };
      }
    }
    return null;
  }
  async kill() {
    if (this.proc.pid && this.proc.exitCode === null && this.proc.signalCode === null) {
      if (this.proc.stdin!.writable) {
        this.signal('KILL');
        this.proc.stdin!.end();
      }
      await Promise.race([this.exited, sleep(2000)]);
      if (this.exitCode === null && this.proc.kill('SIGKILL')) await this.exited;
    }
    this.term.dispose();
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const flush = (t: InstanceType<typeof Terminal>) => new Promise<void>((r) => t.write('', () => r()));
