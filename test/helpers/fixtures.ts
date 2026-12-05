import type { Agent, Message } from '../../src/api/types.js';
import type { Caps } from '../../src/term/caps.js';
import { DEFAULT_CONFIG } from '../../src/config.js';
import { emptyLocal } from '../../src/localstate.js';
import { createModel, type Ctx } from '../../src/state/update.js';
import type { Model } from '../../src/state/model.js';

export const NOW = new Date(2026, 11, 4, 13, 0, 0).getTime();
export const CAPS: Caps = { color: 24, unicode: true, links: true, sync: true, tmux: false } as Caps;

let n = 0;
export function agent(name: string, over: Partial<Agent> = {}): Agent {
  return { id: `id-${name.toLowerCase().replace(/\W+/g, '-')}`, name, title: `${name} bot`, description: '', systemPrompt: '', avatar: '🤖', color: '#6366f1', createdAt: NOW - 86_400_000, ...over };
}
export function msg(a: Agent, role: Message['role'], content: string, over: Partial<Message> = {}): Message {
  n++;
  return { id: `m${n}`, threadId: `agent:${a.id}`, agentId: a.id, role, content, createdAt: NOW - 60_000 * (100 - n), ...over };
}

export interface FakeCtx extends Ctx {
  calls: { name: string; args: unknown[] }[]; copied: string[]; quitCode: number | null; pending: Promise<unknown>[];
  opened: string[]; openFails?: string; notified: { title: string; body: string; urgent: boolean }[];
  /** Live browser: what the viewer opened, sent and closed. */
  browserLog: { opened: unknown[]; sent: import('../../src/browser/protocol.js').ClientMsg[]; closed: number };
}

/** A Ctx whose api records calls and answers from `responses` (path → value or fn). */
export function fakeCtx(m: () => Model, responses: Record<string, unknown> = {}): FakeCtx {
  const calls: FakeCtx['calls'] = [];
  const pending: Promise<unknown>[] = [];
  const api = new Proxy({}, {
    get: (_t, name: string) => (...args: unknown[]) => {
      calls.push({ name, args });
      const r = responses[name];
      const v = typeof r === 'function' ? (r as (...a: unknown[]) => unknown)(...args) : r;
      const p = v instanceof Error ? Promise.reject(v) : Promise.resolve(v ?? (name === 'agents' || name === 'approvals' || name === 'tasks' ? [] : { messages: [], hasMore: false, oldestId: null }));
      pending.push(p.catch(() => {}));
      return p;
    },
  });
  const ctx: FakeCtx = {
    api: api as Ctx['api'], calls, copied: [], quitCode: null, pending,
    dispatch: (fn) => fn(m()), persist: () => {}, saveConfig: () => {},
    copy: (t) => { ctx.copied.push(t); }, edit: async () => null, page: async () => {}, notify: (title, body, urgent) => { ctx.notified.push({ title, body, urgent: !!urgent }); },
    browserLog: { opened: [], sent: [], closed: 0 },
    browser: { open: (o) => { ctx.browserLog.opened.push(o); }, send: (msg) => { ctx.browserLog.sent.push(msg); }, close: () => { ctx.browserLog.closed++; } },
    opened: [], notified: [], host: { display: true, ssh: false }, openUrl: async (u) => { if (ctx.openFails) throw new Error(ctx.openFails); ctx.opened.push(u); },
    quit: (c = 0) => { ctx.quitCode = c; }, connect: () => {}, reconnectNow: () => {},
    readText: async () => { throw new Error('ENOENT'); },
    readBytes: async () => { throw new Error('ENOENT'); },
    writeBytes: async (p) => p,
    readImage: async (p) => ({ name: p, dataUrl: 'data:image/png;base64,AA==', size: 1 }),
    log: { info() {}, warn() {}, error() {} },
  };
  return ctx;
}

export async function settle(ctx: FakeCtx) { for (let i = 0; i < 5; i++) { await Promise.all(ctx.pending.splice(0)); await new Promise((r) => setTimeout(r, 0)); } }

/** An online model with agents and (optionally) an open thread. */
export function onlineModel(agents: Agent[], o: { cols?: number; rows?: number; caps?: Partial<Caps>; messages?: Record<string, Message[]>; open?: string } = {}): Model {
  const m = createModel({ cfg: { ...DEFAULT_CONFIG, updateCheck: false }, caps: { ...CAPS, ...o.caps }, cols: o.cols ?? 120, rows: o.rows ?? 36, local: emptyLocal(), url: 'http://127.0.0.1:7777', firstRun: false, now: NOW });
  m.conn = { state: 'online', attempt: 0, everOnline: true, url: 'http://127.0.0.1:7777', health: { ok: true, version: '0.1.0', uptimeSec: 1, schemaVersion: 1, provider: 'mock', model: 'mock', checks: {} } };
  m.agents = agents;
  m.botCursor = agents[0]?.id ?? null;
  for (const [id, ms] of Object.entries(o.messages ?? {})) {
    const key = id.startsWith('agent:') || id.startsWith('chat:') ? id : `agent:${id}`;
    m.threads[key] = { messages: ms, hasMore: false, oldestId: ms[0]?.id ?? null, loaded: true, loading: false, loadingOlder: false } as Model['threads'][string];
  }
  if (o.open) { m.openId = o.open; m.focus = 'input'; m.botCursor = o.open; }
  return m;
}
