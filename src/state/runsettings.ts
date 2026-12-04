/**
 * Per-bot run settings: model, context window and reasoning effort.
 *
 * Capabilities are read from the server, never assumed:
 * - model: `GET/PUT /api/agents/:id/llm` ({ override, effective }). 404 → model picker disabled.
 * - context window: `GET /api/context?agentId=` (effective window + source). Set per bot when the
 *   llm endpoint advertises it (`supports.contextWindow` or a `contextWindow` field), otherwise per
 *   model with `PUT /api/context { model, contextWindow }` (labelled "all bots on this model").
 * - effort: only when the llm endpoint advertises it (`supports.effort` / `efforts` / an `effort` field).
 *   Otherwise the control is shown disabled with "needs a newer local-grokbot".
 * Each bot has one chat, so per-bot and per-chat settings are the same thing in this client.
 */
import { ApiError } from '../api/client.js';
import type { Model } from './model.js';

export const DEFAULT_EFFORTS = ['low', 'medium', 'high'];
export const CONTEXT_CHOICES = [8_000, 16_000, 32_000, 64_000, 128_000, 256_000, 1_000_000];

export interface RunInfo {
  loaded: boolean;
  error?: string;
  provider: string;
  model: string;
  /** Override set for this bot (empty = server default). */
  overrideModel: string;
  overrideProvider: string;
  modelSupported: boolean;
  window: number | null;
  windowSource: string | null;
  contextSupported: boolean;
  contextPerBot: boolean;
  contextOverride: number | null;
  effort: string | null;
  effortSupported: boolean;
  efforts: string[];
}

export const emptyRun = (): RunInfo => ({ loaded: false, provider: '', model: '', overrideModel: '', overrideProvider: '', modelSupported: false, window: null, windowSource: null, contextSupported: false, contextPerBot: false, contextOverride: null, effort: null, effortSupported: false, efforts: [] });

const notFound = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 405);

/** Interpret GET/PUT /api/agents/:id/llm (current and forward-compatible shapes). */
export function readLlm(r: RunInfo, body: any) {
  const o = body?.override ?? {};
  const eff = body?.effective ?? {};
  const sup = body?.supports ?? body?.capabilities ?? {};
  r.modelSupported = true;
  r.overrideModel = typeof o.model === 'string' ? o.model : '';
  r.overrideProvider = typeof o.provider === 'string' ? o.provider : '';
  r.provider = String(eff.providerId ?? eff.provider ?? r.provider ?? '');
  r.model = String(eff.model ?? r.model ?? '');
  const effortList = Array.isArray(sup.effort) ? sup.effort : Array.isArray(body?.efforts) ? body.efforts : null;
  r.effortSupported = !!(effortList || sup.effort === true || 'effort' in o || 'effort' in eff);
  r.efforts = (effortList ?? DEFAULT_EFFORTS).map(String);
  if (r.effortSupported) r.effort = (eff.effort ?? o.effort ?? null) as string | null;
  r.contextPerBot = !!(sup.contextWindow || 'contextWindow' in o || 'contextWindow' in eff);
  if (r.contextPerBot) { r.contextOverride = typeof o.contextWindow === 'number' ? o.contextWindow : null; if (typeof eff.contextWindow === 'number') r.window = eff.contextWindow; }
}

export function readContext(r: RunInfo, body: any) {
  r.contextSupported = true;
  if (typeof body?.window === 'number') r.window = body.window;
  r.windowSource = typeof body?.source === 'string' ? body.source : null;
  if (!r.contextPerBot) r.contextOverride = typeof body?.overrides?.model === 'number' ? body.overrides.model : null;
  if (!r.provider && body?.provider) r.provider = String(body.provider);
  if (!r.model && body?.model) r.model = String(body.model);
}

/** Header text, e.g. "xai · grok-4 · 128k ctx · effort high". */
export function runLabel(r: RunInfo | undefined, fallback?: { provider: string; model: string }): string {
  const provider = r?.provider || fallback?.provider || '';
  const model = r?.model || fallback?.model || '';
  const parts = [provider, model && model !== provider ? model : ''].filter(Boolean);
  if (r?.window) parts.push(`${tokens(r.window)} ctx`);
  if (r?.effortSupported && r.effort) parts.push(`effort ${r.effort}`);
  return parts.join(' · ');
}

export function tokens(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

export type RunApi = {
  get<T>(p: string): Promise<T>;
  put<T>(p: string, b: unknown): Promise<T>;
};

export async function fetchRun(api: RunApi, agentId: string): Promise<RunInfo> {
  const r = emptyRun();
  const id = encodeURIComponent(agentId);
  const [llm, ctx] = await Promise.allSettled([api.get(`/api/agents/${id}/llm`), api.get(`/api/context?agentId=${id}`)]);
  if (llm.status === 'fulfilled') readLlm(r, llm.value);
  else if (!notFound(llm.reason)) throw llm.reason;
  if (ctx.status === 'fulfilled') readContext(r, ctx.value);
  else if (!notFound(ctx.reason)) throw ctx.reason;
  r.loaded = true;
  return r;
}

export function runOf(m: Model, id: string): RunInfo | undefined { return m.runSettings[id]; }
