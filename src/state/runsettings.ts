/**
 * Per-bot run settings: model, context window and reasoning effort.
 *
 * Capabilities are read from the server, never assumed:
 * - model: `GET/PUT /api/agents/:id/llm` ({ override, effective }). 404 → model picker disabled.
 * - context window: `GET /api/context?agentId=` (effective window + source). Set per bot when the
 *   llm endpoint advertises it (`supports.contextWindow` or a `contextWindow` field), otherwise per
 *   model with `PUT /api/context { model, contextWindow }` (labelled "all bots on this model").
 * - effort: only when the llm endpoint advertises it (`supports.effort` / `efforts` / an `effort` field).
 *   Otherwise the control is shown disabled with "needs a newer Maestro".
 *
 * Layered servers (Maestro with CLI providers) are detected by `GET /api/llm/capabilities`:
 * then settings live in chat → agent → global layers (`/api/threads/:threadId/llm`,
 * `/api/agents/:id/llm`), the effective values say which layer they came from, and effort levels are
 * reported per model (`effortLevels: null` = this model has no effort setting).
 */
import { ApiError } from '../api/client.js';
import type { Model } from './model.js';

export const DEFAULT_EFFORTS = ['low', 'medium', 'high'];
export const CONTEXT_CHOICES = [8_000, 16_000, 32_000, 64_000, 128_000, 256_000, 1_000_000];

export type Scope = 'agent' | 'chat';
export type LlmOverride = { provider?: string; model?: string; effort?: string; contextWindow?: number };

export interface RunInfo {
  loaded: boolean;
  threadId?: string;
  saving?: boolean;
  /** Server has chat/agent/global layering (feat: CLI providers). */
  layered: boolean;
  /** Which layer the pickers write to. */
  scope: Scope;
  agentOverride: LlmOverride;
  chatOverride: LlmOverride;
  /** Layer each effective value came from (chat, agent, global, cli-config, cli-default, default). */
  sources: Record<string, string>;
  /** Config file or env var when a CLI default came from local CLI config (e.g. ~/.claude/settings.json). */
  cliConfigSource?: string;
  /** Why effort is off when the server supports it but the model doesn't. */
  effortNote?: string;
  requestedEffort?: string;
  agentic: boolean;
  error?: string;
  provider: string;
  model: string;
  /** Resolved concrete model observed from the provider/CLI, when known. */
  resolvedModel?: string;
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

export const emptyRun = (): RunInfo => ({ loaded: false, layered: false, scope: 'agent', agentOverride: {}, chatOverride: {}, sources: {}, agentic: false, provider: '', model: '', overrideModel: '', overrideProvider: '', modelSupported: false, window: null, windowSource: null, contextSupported: false, contextPerBot: false, contextOverride: null, effort: null, effortSupported: false, efforts: [] });

const notFound = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 405);

const PLACEHOLDER_MODELS = new Set(['', 'default', 'cli-default', 'cli default', 'auto']);

export const isPlaceholderModel = (model: string | null | undefined): boolean =>
  !model || PLACEHOLDER_MODELS.has(model.trim().toLowerCase());

export function isUnreportedWindow(window: number | null | undefined, source: string | null | undefined): boolean {
  if (source === 'fallback' || source === 'unknown' || source === 'unreported') return true;
  return !(typeof window === 'number' && Number.isFinite(window) && window > 0);
}

function readResolvedModel(...candidates: unknown[]): string | undefined {
  for (const c of candidates) {
    if (typeof c === 'string') {
      const s = c.trim();
      if (s && !isPlaceholderModel(s)) return s;
    }
  }
  return undefined;
}

export function displayModel(r: RunInfo | undefined, fallbackModel?: string): string {
  const resolved = r?.resolvedModel && !isPlaceholderModel(r.resolvedModel) ? r.resolvedModel.trim() : '';
  const configured = r?.model && !isPlaceholderModel(r.model) ? r.model.trim() : '';
  if (resolved && (!configured || r?.sources.model === 'cli-default')) return resolved;
  if (configured) return configured;
  if (resolved) return resolved;
  if (fallbackModel && !isPlaceholderModel(fallbackModel)) return fallbackModel.trim();
  return r?.model || fallbackModel || '';
}

export function modelSourceLabel(r: RunInfo): string {
  const resolved = r.resolvedModel && !isPlaceholderModel(r.resolvedModel);
  if (r.layered) {
    const src = r.sources.model || r.sources.provider;
    if (resolved && (src === 'cli-default' || isPlaceholderModel(r.model))) return 'resolved';
    return sourceLabel(src, r.cliConfigSource);
  }
  if (resolved && isPlaceholderModel(r.model)) return 'resolved';
  return r.overrideModel ? 'this bot' : 'server default';
}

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
  const resolved = readResolvedModel(eff.resolvedModel, body?.resolvedModel, eff.lastResolvedModel, eff.observedModel);
  if (resolved) r.resolvedModel = resolved;
  if (typeof eff.cliConfigSource === 'string' && eff.cliConfigSource) r.cliConfigSource = eff.cliConfigSource;
  const effortList = Array.isArray(sup.effort) ? sup.effort : Array.isArray(body?.efforts) ? body.efforts : null;
  r.effortSupported = !!(effortList || sup.effort === true || 'effort' in o || 'effort' in eff);
  r.efforts = (effortList ?? DEFAULT_EFFORTS).map(String);
  if (r.effortSupported) r.effort = (eff.effort ?? o.effort ?? null) as string | null;
  r.contextPerBot = !!(sup.contextWindow || 'contextWindow' in o || 'contextWindow' in eff);
  if (r.contextPerBot) { r.contextOverride = typeof o.contextWindow === 'number' ? o.contextWindow : null; if (typeof eff.contextWindow === 'number') r.window = eff.contextWindow; }
}

const cleanO = (o: any): LlmOverride => {
  const r: LlmOverride = {};
  if (o && typeof o === 'object') {
    if (typeof o.provider === 'string' && o.provider) r.provider = o.provider;
    if (typeof o.model === 'string' && o.model) r.model = o.model;
    if (typeof o.effort === 'string' && o.effort) r.effort = o.effort;
    if (typeof o.contextWindow === 'number' && o.contextWindow > 0) r.contextWindow = o.contextWindow;
  }
  return r;
};

/** Interpret GET/PUT /api/threads/:threadId/llm on a layered server. */
export function readLayered(r: RunInfo, body: any) {
  r.layered = true;
  r.chatOverride = cleanO(body?.override);
  r.agentOverride = cleanO(body?.agentOverride);
  const eff = body?.effective ?? {};
  r.provider = String(eff.providerId ?? '');
  r.model = String(eff.model ?? '');
  const resolved = readResolvedModel(eff.resolvedModel, body?.resolvedModel, eff.lastResolvedModel, eff.observedModel);
  if (resolved) r.resolvedModel = resolved;
  r.sources = eff.sources && typeof eff.sources === 'object' ? { ...eff.sources } : {};
  r.cliConfigSource = typeof eff.cliConfigSource === 'string' && eff.cliConfigSource ? eff.cliConfigSource : undefined;
  r.overrideProvider = r.agentOverride.provider ?? '';
  r.overrideModel = r.chatOverride.model ?? r.agentOverride.model ?? '';
  r.modelSupported = true;
  const levels = Array.isArray(eff.effortLevels) ? eff.effortLevels.map(String) : null;
  r.effortSupported = !!levels?.length;
  r.efforts = levels ?? [];
  r.effort = typeof eff.effort === 'string' ? eff.effort : null;
  r.requestedEffort = typeof eff.requestedEffort === 'string' ? eff.requestedEffort : undefined;
  r.effortNote = levels?.length ? (r.requestedEffort && r.requestedEffort !== r.effort ? `${r.requestedEffort} isn't supported by ${r.model}` : undefined) : `${r.model || 'this model'} has no effort setting`;
  r.contextSupported = true;
  r.contextPerBot = true;
  const w = eff.window ?? {};
  r.window = typeof w.tokens === 'number' && w.tokens > 0 ? w.tokens : null;
  r.windowSource = typeof w.source === 'string' ? w.source : null;
  r.contextOverride = typeof eff.contextWindow === 'number' ? eff.contextWindow : null;
  r.agentic = !!eff.agentic;
}

/** The override object of the layer the pickers write to. */
export const layerOf = (r: RunInfo): LlmOverride => (r.scope === 'chat' ? r.chatOverride : r.agentOverride);

export function readContext(r: RunInfo, body: any) {
  r.contextSupported = true;
  if (typeof body?.window === 'number' && body.window > 0) r.window = body.window;
  else if (body?.window === null || body?.window === 0) r.window = null;
  r.windowSource = typeof body?.source === 'string' ? body.source : null;
  if (!r.contextPerBot) r.contextOverride = typeof body?.overrides?.model === 'number' ? body.overrides.model : null;
  if (!r.provider && body?.provider) r.provider = String(body.provider);
  if (!r.model && body?.model) r.model = String(body.model);
  const resolved = readResolvedModel(body?.resolvedModel, body?.usage?.resolvedModel);
  if (resolved) r.resolvedModel = resolved;
}

/** Human-readable source label for Model settings & 8 Settings rows. */
export function sourceLabel(src: string | null | undefined, cliConfigSource?: string): string {
  if (!src) return '';
  switch (src) {
    case 'chat': return 'this chat';
    case 'agent': return 'this bot';
    case 'global': return 'server default';
    case 'cli-config': return cliConfigSource ? `from ${cliConfigSource}` : 'CLI config';
    case 'cli-default': return 'CLI default';
    case 'table': return 'table est.';
    case 'known': return 'provider';
    case 'provider': return 'provider';
    case 'fallback': return 'default est.';
    case 'unknown':
    case 'unreported': return 'unknown';
    case 'override': return 'override';
    case 'default': return 'default';
    default: return src;
  }
}

function compactSource(src: string | undefined): string {
  if (!src) return '';
  if (src === 'cli-config' || src === 'cli-default') return ' (cli)';
  if (src === 'agent') return ' (bot)';
  if (src === 'chat') return ' (chat)';
  return '';
}

/** Header text, e.g. "claude-code · opus (cli) · 200k ctx est · effort default". */
export function runLabel(r: RunInfo | undefined, fallback?: { provider: string; model: string }): string {
  const provider = r?.provider || fallback?.provider || '';
  const model = displayModel(r, fallback?.model);
  const modelText = [provider, model && model !== provider ? model : ''].filter(Boolean).join(' · ');
  const parts: string[] = [];
  if (modelText) {
    const src = r?.sources.model || r?.sources.provider;
    const isResolvedCli = src === 'cli-default' && !!r?.resolvedModel && !isPlaceholderModel(r.resolvedModel);
    const modelSrc = r?.layered && !isResolvedCli ? compactSource(src) : '';
    parts.push(`${modelText}${modelSrc}`);
  }
  if (r) {
    if (!isUnreportedWindow(r.window, r.windowSource)) {
      const est = r.windowSource === 'table' ? ' est' : '';
      const ctxSrc = r.layered && (r.sources.contextWindow === 'chat' || r.windowSource === 'chat') ? ' (chat)' : '';
      parts.push(`${tokens(r.window!)} ctx${est}${ctxSrc}`);
    } else if (r.windowSource === 'fallback' || r.windowSource === 'unknown' || r.windowSource === 'unreported' || (r.loaded && (r.contextSupported || r.contextPerBot))) {
      parts.push('ctx unknown');
    }
  }
  if (r?.effortSupported) {
    const effSrc = r.layered ? compactSource(r.sources.effort) : '';
    parts.push(`effort ${r.effort ?? 'default'}${effSrc}`);
  }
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

export const threadLlmPath = (agentId: string, threadId?: string) => `/api/threads/${encodeURIComponent(threadId ?? `agent:${agentId}`)}/llm`;

export async function fetchRun(api: RunApi, agentId: string, scope: Scope = 'agent', threadId?: string): Promise<RunInfo> {
  const r = emptyRun();
  r.scope = scope;
  r.threadId = threadId ?? `agent:${agentId}`;
  const id = encodeURIComponent(agentId);
  let layered = true;
  try {
    await api.get('/api/llm/capabilities');
  } catch (e) { if (!notFound(e)) throw e; layered = false; }
  if (layered) {
    const body = await api.get<{ effective?: unknown }>(threadLlmPath(agentId, threadId));
    if (!body?.effective || typeof body.effective !== 'object') throw new Error('Model settings unavailable for this chat.');
    readLayered(r, body);
    r.loaded = true;
    return r;
  }
  const ctxQuery = threadId ? `agentId=${id}&threadId=${encodeURIComponent(threadId)}` : `agentId=${id}`;
  const [llm, ctx] = await Promise.allSettled([api.get(`/api/agents/${id}/llm`), api.get(`/api/context?${ctxQuery}`)]);
  if (llm.status === 'fulfilled') readLlm(r, llm.value);
  else if (!notFound(llm.reason)) throw llm.reason;
  if (ctx.status === 'fulfilled') readContext(r, ctx.value);
  else if (!notFound(ctx.reason)) throw ctx.reason;
  r.loaded = true;
  return r;
}

export function runOf(m: Model, id: string): RunInfo | undefined { return m.runSettings[id]; }
