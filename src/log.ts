import fs from 'node:fs';
import path from 'node:path';

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 } as const;
export type Level = keyof typeof LEVELS;
const MAX = 1024 * 1024;

const SECRETISH = /(api[_-]?key|token|secret|password|authorization)/i;

/**
 * Append-only JSON-lines log. Never pass message text or keys: fields named like secrets are
 * redacted and long strings are cut, as a second line of defence.
 */
export class Logger {
  private fd: number | null = null;
  constructor(readonly file: string | null, private level: Level = 'info') {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      if (fs.existsSync(file) && fs.statSync(file).size > MAX) fs.renameSync(file, `${file}.1`);
      this.fd = fs.openSync(file, 'a', 0o600);
    } catch { this.fd = null; }
  }
  private write(l: Level, msg: string, fields?: Record<string, unknown>) {
    if (this.fd === null || LEVELS[l] > LEVELS[this.level]) return;
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields ?? {})) {
      if (SECRETISH.test(k)) clean[k] = '[redacted]';
      else if (typeof v === 'string') clean[k] = v.length > 200 ? `${v.slice(0, 200)}…` : v;
      else if (v instanceof Error) clean[k] = { name: v.name, message: v.message.slice(0, 300), stack: v.stack?.split('\n').slice(0, 6).join('\n') };
      else clean[k] = v;
    }
    try { fs.writeSync(this.fd, JSON.stringify({ t: new Date().toISOString(), l, msg, ...clean }) + '\n'); } catch { /* disk full: drop */ }
  }
  error = (m: string, f?: Record<string, unknown>) => this.write('error', m, f);
  warn = (m: string, f?: Record<string, unknown>) => this.write('warn', m, f);
  info = (m: string, f?: Record<string, unknown>) => this.write('info', m, f);
  debug = (m: string, f?: Record<string, unknown>) => this.write('debug', m, f);
  close() { if (this.fd !== null) try { fs.closeSync(this.fd); } catch { /* ignore */ } this.fd = null; }
}
