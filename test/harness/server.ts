import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/** Where the real Maestro checkout is (integration and e2e tests start it). */
export const SERVER_DIR = path.resolve(process.env.TERMBOT_SERVER_DIR ?? process.env.MAESTRO_SERVER_DIR ?? process.env.GROKBOT_SERVER_DIR ?? (() => { const up = path.join(path.dirname(new URL(import.meta.url).pathname), '../../..'); return fs.existsSync(path.join(up, 'maestro')) ? path.join(up, 'maestro') : path.join(up, 'local-grokbot'); })());
export const serverAvailable = () => fs.existsSync(path.join(SERVER_DIR, 'dist/server/index.js'));

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); }); s.on('error', reject); });
}

// Maestro also searches common install directories outside PATH.
export function noHostClis(home: string) {
  const missing = path.join(home, 'no-cli');
  return {
    CLAUDE_CODE_BIN: missing, CURSOR_AGENT_BIN: missing, GEMINI_CLI_BIN: missing,
    CODEX_BIN: missing, GROK_BIN: missing, ANTIGRAVITY_BIN: missing,
  };
}

// Auto-start must never discover or configure an unrelated local Maestro.
export async function reserveDiscoveryPorts(ports?: readonly number[]) {
  const targetPorts = ports ?? Array.from({ length: 11 }, (_, i) => 7777 + i);
  const listeners: net.Server[] = [];
  const close = () => { for (const server of listeners) server.close(); };
  try {
    for (const port of targetPorts) {
      const server = net.createServer(socket => socket.destroy());
      const bound = await new Promise<boolean>((resolve, reject) => {
        server.once('error', (err: NodeJS.ErrnoException) => {
          if (err.code === 'EADDRINUSE') resolve(false);
          else reject(err);
        }).listen(port, '127.0.0.1', () => resolve(true));
      });
      if (bound) listeners.push(server);
    }
    return close;
  } catch (error) {
    close();
    throw error;
  }
}

export async function reserveEphemeralPort(): Promise<{ port: number; close: () => void }> {
  const server = net.createServer(socket => socket.destroy());
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', () => {
      resolve((server.address() as net.AddressInfo).port);
    });
  });
  return { port, close: () => { server.close(); } };
}

/**
 * A real Maestro server with the mock provider in a temp DATA_DIR. `restart()` keeps the data
 * (for reconnect tests); `stop()` kills it.
 */
export class TestServer {
  proc: ChildProcess | null = null;
  readonly dataDir: string;
  url = '';
  log = '';
  constructor(public port = 0, dataDir?: string, private env: Record<string, string> = {}) {
    this.dataDir = dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-srv-'));
  }
  async start() {
    if (!this.port) this.port = await freePort();
    this.url = `http://127.0.0.1:${this.port}`;
    const env: Record<string, string> = { ...process.env as Record<string, string>, DATA_DIR: this.dataDir, PORT: String(this.port), HOST: '127.0.0.1', LOG_LEVEL: 'warn', MAESTRO_ONBOARDING: 'off', SHELL_SANDBOX: 'off', ...this.env };
    for (const k of Object.keys(env)) if (/_API_KEY$/.test(k) || k === 'LLM_PROVIDER' || k === 'LLM_MODEL' || k === 'XAI_MODEL' || k === 'OPENAI_BASE_URL') delete env[k];
    Object.assign(env, this.env);
    this.proc = spawn(process.execPath, [path.join(SERVER_DIR, 'dist/server/index.js')], { cwd: SERVER_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc.stdout!.on('data', (d) => { this.log += d; });
    this.proc.stderr!.on('data', (d) => { this.log += d; });
    const t0 = Date.now();
    for (;;) {
      try { const r = await fetch(`${this.url}/api/health`); if (r.ok) return this; } catch { /* not yet */ }
      if (this.proc.exitCode !== null) throw new Error(`server exited: ${this.log}`);
      if (Date.now() - t0 > 15000) throw new Error(`server did not start: ${this.log}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  async stop() {
    const p = this.proc;
    if (!p || p.exitCode !== null) return;
    const gone = new Promise((r) => p.once('exit', r));
    p.kill('SIGKILL');
    await gone;
    this.proc = null;
  }
  async restart() { await this.stop(); await this.start(); }
  cleanup() { try { fs.rmSync(this.dataDir, { recursive: true, force: true }); } catch { /* ignore */ } }
  async api<T = any>(method: string, p: string, body?: unknown): Promise<T> {
    const r = await fetch(this.url + p, { method, headers: { 'x-maestro': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const t = await r.text();
    if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${t}`);
    return (t ? JSON.parse(t) : undefined) as T;
  }
}
