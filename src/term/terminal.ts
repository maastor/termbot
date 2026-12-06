import fs from 'node:fs';
import { enterSeq, leaveSeq } from './output.js';

/**
 * Owns the TTY: raw mode, alternate screen, mouse/paste/focus reporting. `restore()` is idempotent and
 * synchronous so it can run from exit handlers and crash handlers.
 */
export class Terminal {
  private active = false;
  constructor(readonly stdin: NodeJS.ReadStream, readonly stdout: NodeJS.WriteStream, private mouse: boolean) {}

  enter() {
    if (this.active) return;
    this.active = true;
    if (this.stdin.isTTY) this.stdin.setRawMode(true);
    this.stdin.resume();
    this.stdin.setEncoding('utf8');
    this.write(enterSeq(this.mouse));
  }

  /** Leave the alternate screen and give the terminal back (safe to call many times). */
  restore() {
    if (!this.active) return;
    this.active = false;
    try { this.writeSync(leaveSeq()); } catch { /* closed */ }
    try { if (this.stdin.isTTY) this.stdin.setRawMode(false); } catch { /* closed */ }
  }

  get size() { return { cols: this.stdout.columns || 80, rows: this.stdout.rows || 24 }; }

  write(s: string) { if (s) this.stdout.write(s); }

  writeSync(s: string) {
    const fd = (this.stdout as any).fd;
    if (typeof fd === 'number') { try { fs.writeSync(fd, s); return; } catch { /* fall through */ } }
    this.stdout.write(s);
  }
}


/** Wrap an escape sequence for tmux passthrough (needs `set -g allow-passthrough on` in tmux ≥ 3.3). */
export function passthrough(seq: string, tmux: boolean): string {
  return tmux ? `\x1bPtmux;${seq.replace(/\x1b/g, '\x1b\x1b')}\x1b\\` : seq;
}
export const osc52 = (text: string) => `\x1b]52;c;${Buffer.from(text, 'utf8').toString('base64')}\x07`;
export const osc9 = (text: string) => `\x1b]9;${text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 200)}\x07`;
