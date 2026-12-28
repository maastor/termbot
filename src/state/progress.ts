import type { RunProgressEvent, RunProgressPhase } from '../api/types.js';
import { sanitizeInline, truncate, width } from '../term/width.js';
import { selectedChatId, thread, threadForChat, type Model } from './model.js';

export const RUN_PROGRESS_PHASES = new Set<RunProgressPhase>(['started', 'tool', 'tool_done', 'finished', 'failed']);
export const RUN_PROGRESS_ORPHAN_MS = 15_000;
export const RUN_PROGRESS_STALE_MS = 120_000;
export const MAX_PROGRESS_TOOL_WIDTH = 32;
export const MAX_PROGRESS_LABEL_WIDTH = 48;
const MAX_PROGRESS_WATERMARKS = 256;

export interface RunProgressState {
  agentId: string;
  threadId: string;
  phase: 'started' | 'tool' | 'tool_done';
  tool?: string;
  label?: string;
  elapsedMs: number;
  at: number;
  receivedAt: number;
}

export interface RunProgressWatermark {
  at: number;
  terminal: boolean;
}

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*/gi,
  /\bsk-[A-Za-z0-9_-]{12,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{12,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[A-Za-z0-9_-]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password)\s*[:=]\s*\S+/gi,
];

function ensureProgressMaps(m: Model): { runProgress: Record<string, RunProgressState>; runProgressAt: Record<string, RunProgressWatermark> } {
  if (!m.runProgress) m.runProgress = {};
  if (!m.runProgressAt) m.runProgressAt = {};
  return { runProgress: m.runProgress, runProgressAt: m.runProgressAt };
}

function truncateSafe(text: string, maxWidth: number, asciiMode = false): string {
  const cap = Math.max(0, Math.floor(maxWidth));
  if (cap === 0 || !text) return '';
  if (width(text) <= cap) return text;
  if (asciiMode) {
    if (cap <= 3) return truncate(text, cap).replace(/…/g, '.');
    const cut = truncate(text, cap - 2).replace(/…$/, '');
    const base = width(cut) <= cap - 3 ? cut : truncate(cut, cap - 3).replace(/…/g, '');
    return `${base}...`.slice(0, cap + 0);
  }
  return truncate(text, cap);
}

/** Sanitize a progress tool/label string for single-line terminal display. */
export function sanitizeProgressText(raw: unknown, maxWidth: number): string {
  if (typeof raw !== 'string') return '';
  let clean = sanitizeInline(raw).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  for (const pat of SECRET_PATTERNS) {
    pat.lastIndex = 0;
    clean = clean.replace(pat, '[redacted]');
  }
  clean = clean.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return truncate(clean, maxWidth);
}

/** Ingest a `run.progress` SSE event with strict field whitelisting and monotonic `at` safety. */
export function ingestRunProgress(m: Model, e: RunProgressEvent): boolean {
  if (!e || typeof e !== 'object') return false;
  const phase = e.phase;
  if (!RUN_PROGRESS_PHASES.has(phase)) return false;
  const at = e.at;
  if (typeof at !== 'number' || !Number.isFinite(at)) return false;
  const rawAgent = typeof e.agentId === 'string' ? e.agentId.trim() : '';
  const rawThread = typeof e.threadId === 'string' ? e.threadId.trim() : '';
  const thId = rawThread || (rawAgent ? thread(rawAgent) : '');
  if (!thId) return false;

  const { runProgress, runProgressAt } = ensureProgressMaps(m);
  const isTerminal = phase === 'finished' || phase === 'failed';
  const prev = runProgressAt[thId];
  if (prev && at < prev.at) return false;
  if (prev && at === prev.at && prev.terminal && !isTerminal) return false;

  if (!prev) {
    const keys = Object.keys(runProgressAt);
    if (keys.length >= MAX_PROGRESS_WATERMARKS) {
      let oldestKey: string | null = null;
      let oldestAt = Infinity;
      for (const k of keys) {
        if (runProgress[k]) continue;
        const wm = runProgressAt[k];
        if (wm && wm.at < oldestAt) {
          oldestAt = wm.at;
          oldestKey = k;
        }
      }
      if (oldestKey) delete runProgressAt[oldestKey];
    }
  }

  runProgressAt[thId] = { at, terminal: isTerminal };
  if (isTerminal) {
    delete runProgress[thId];
    return true;
  }

  const tool = sanitizeProgressText(e.tool, MAX_PROGRESS_TOOL_WIDTH);
  const label = sanitizeProgressText(e.label, MAX_PROGRESS_LABEL_WIDTH);
  const elapsedMs = typeof e.elapsedMs === 'number' && Number.isFinite(e.elapsedMs)
    ? Math.max(0, Math.round(e.elapsedMs))
    : 0;

  const next: RunProgressState = {
    agentId: rawAgent,
    threadId: thId,
    phase,
    ...(tool ? { tool } : {}),
    ...(label ? { label } : {}),
    elapsedMs,
    at,
    receivedAt: m.now,
  };
  runProgress[thId] = next;
  return true;
}

export function clearRunProgress(m: Model, threadId: string) {
  if (!threadId) return;
  const { runProgress, runProgressAt } = ensureProgressMaps(m);
  delete runProgress[threadId];
  const prev = runProgressAt[threadId];
  if (prev) runProgressAt[threadId] = { at: prev.at, terminal: true };
}

export function clearRunProgressForAgent(m: Model, agentId: string) {
  if (!agentId) return;
  clearRunProgress(m, thread(agentId));
  const { runProgress } = ensureProgressMaps(m);
  for (const [thId, p] of Object.entries(runProgress)) {
    if (p.agentId === agentId) clearRunProgress(m, thId);
  }
}

export function clearAllRunProgress(m: Model) {
  m.runProgress = {};
  m.runProgressAt = {};
}

export function forgetRunProgress(m: Model, threadId: string) {
  if (!threadId) return;
  if (m.runProgress) delete m.runProgress[threadId];
  if (m.runProgressAt) delete m.runProgressAt[threadId];
}

export function pruneRunProgressOnHello(m: Model) {
  const { runProgress } = ensureProgressMaps(m);
  for (const thId of Object.keys(runProgress)) {
    if (!m.running.has(thId)) clearRunProgress(m, thId);
  }
}

export function isRunProgressStale(m: Model, p: RunProgressState, now = m.now): boolean {
  if (!Number.isFinite(now) || !Number.isFinite(p.receivedAt)) return true;
  const age = now - p.receivedAt;
  const limit = m.running.has(p.threadId) ? RUN_PROGRESS_STALE_MS : RUN_PROGRESS_ORPHAN_MS;
  return age > limit;
}

export function pruneStaleRunProgress(m: Model, now = m.now) {
  const { runProgress } = ensureProgressMaps(m);
  for (const [thId, p] of Object.entries(runProgress)) {
    if (isRunProgressStale(m, p, now)) clearRunProgress(m, thId);
  }
}

export function activeRunProgress(m: Model, threadId: string): RunProgressState | null {
  const p = m.runProgress?.[threadId];
  if (!p) return null;
  if (isRunProgressStale(m, p, m.now)) return null;
  return p;
}

export function activeRunProgressForAgent(m: Model, agentId: string): RunProgressState | null {
  if (!agentId || !m.runProgress) return null;
  const activeTh = threadForChat(agentId, selectedChatId(m, agentId));
  const onActive = activeRunProgress(m, activeTh);
  if (onActive) return onActive;
  const mainTh = thread(agentId);
  if (mainTh !== activeTh) {
    const onMain = activeRunProgress(m, mainTh);
    if (onMain) return onMain;
  }
  let best: RunProgressState | null = null;
  for (const p of Object.values(m.runProgress)) {
    if (p.agentId !== agentId || isRunProgressStale(m, p, m.now)) continue;
    if (!best || p.at > best.at) best = p;
  }
  return best;
}

export function liveElapsedMs(p: RunProgressState, now: number): number {
  const base = Number.isFinite(p.elapsedMs) ? Math.max(0, p.elapsedMs) : 0;
  const delta = Number.isFinite(now) && Number.isFinite(p.receivedAt) ? Math.max(0, now - p.receivedAt) : 0;
  return base + delta;
}

export function formatElapsedMs(ms: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '0s';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  if (totalSec < 3600) {
    const mins = Math.floor(totalSec / 60);
    const secs = String(totalSec % 60).padStart(2, '0');
    return `${mins}m${secs}s`;
  }
  const hrs = Math.floor(totalSec / 3600);
  const mins = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
  return `${hrs}h${mins}m`;
}

const TRAILING_ELLIPSIS_RE = /(?:…|\.\.\.)$/;
const ELLIPSIS_RE = /…|\.\.\./g;
const LABEL_PREFIX_SEP_RE = /^(.+?)(?::\s+|\s+[-—–·]\s+)(.+)$/;

function tokenizeToolText(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .match(/[a-z0-9]+/g) ?? [];
}

function isTruncatedPrefix(prefixCompact: string, fullCompact: string, rawPrefix: string, fullTokens: string[]): boolean {
  if (!prefixCompact || prefixCompact.length >= fullCompact.length || !fullCompact.startsWith(prefixCompact)) {
    return false;
  }
  if (prefixCompact.length >= 4) return true;
  if (prefixCompact.length >= 3) {
    return prefixCompact.length * 2 >= fullCompact.length
      || (/[_-]$/.test(rawPrefix) && fullTokens.length > 1 && prefixCompact === fullTokens[0]);
  }
  return false;
}

function tokensContainCompact(tokens: string[], targetCompact: string, allowPrefixOfTarget: boolean): boolean {
  for (let i = 0; i < tokens.length; i++) {
    let acc = '';
    for (let j = i; j < tokens.length; j++) {
      acc += tokens[j];
      if (acc === targetCompact || (allowPrefixOfTarget && acc.startsWith(targetCompact))) return true;
      if (acc.length >= targetCompact.length) break;
    }
  }
  return false;
}

function labelMentionsTool(label: string, tool: string): boolean {
  const cleanLabel = label.trim();
  const cleanTool = tool.trim();
  if (!cleanLabel || !cleanTool) return false;

  const toolTruncated = TRAILING_ELLIPSIS_RE.test(cleanTool);
  const toolBase = toolTruncated ? cleanTool.replace(TRAILING_ELLIPSIS_RE, '') : cleanTool;
  const toolTokens = tokenizeToolText(toolBase);
  const toolCompact = toolTokens.join('');
  if (!toolCompact) return cleanLabel.toLowerCase().includes(cleanTool.toLowerCase());

  const labelTokens = tokenizeToolText(cleanLabel);
  const allowToolPrefixMatch = toolTruncated && toolCompact.length >= 4;
  if (tokensContainCompact(labelTokens, toolCompact, allowToolPrefixMatch)) return true;

  ELLIPSIS_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ELLIPSIS_RE.exec(cleanLabel)) !== null) {
    const idx = match.index;
    if (idx === 0 || /\s/.test(cleanLabel[idx - 1])) continue;
    const before = cleanLabel.slice(0, idx);
    const beforeTokens = tokenizeToolText(before);
    let suffixAcc = '';
    for (let i = beforeTokens.length - 1; i >= 0; i--) {
      suffixAcc = beforeTokens[i] + suffixAcc;
      if (isTruncatedPrefix(suffixAcc, toolCompact, before, toolTokens)) return true;
      if (allowToolPrefixMatch && suffixAcc.startsWith(toolCompact)) return true;
      if (suffixAcc.length >= toolCompact.length) break;
    }
  }

  return false;
}

function prefixMatchesTool(prefix: string, tool: string): boolean {
  const cleanPrefix = prefix.trim();
  const cleanTool = tool.trim();
  if (!cleanPrefix || !cleanTool) return false;

  const prefixTruncated = TRAILING_ELLIPSIS_RE.test(cleanPrefix);
  const toolTruncated = TRAILING_ELLIPSIS_RE.test(cleanTool);
  const prefixBase = prefixTruncated ? cleanPrefix.replace(TRAILING_ELLIPSIS_RE, '') : cleanPrefix;
  const toolBase = toolTruncated ? cleanTool.replace(TRAILING_ELLIPSIS_RE, '') : cleanTool;
  const prefixTokens = tokenizeToolText(prefixBase);
  const toolTokens = tokenizeToolText(toolBase);
  const prefixCompact = prefixTokens.join('');
  const toolCompact = toolTokens.join('');
  if (!prefixCompact || !toolCompact) return cleanPrefix.toLowerCase() === cleanTool.toLowerCase();

  return prefixCompact === toolCompact
    || (prefixTruncated && isTruncatedPrefix(prefixCompact, toolCompact, prefixBase, toolTokens))
    || (toolTruncated && isTruncatedPrefix(toolCompact, prefixCompact, toolBase, prefixTokens));
}

function dedupeSelfPrefixedLabel(label: string, tool?: string): string {
  let current = label.trim();
  for (let i = 0; i < 4; i++) {
    const m = LABEL_PREFIX_SEP_RE.exec(current);
    if (!m) break;
    const prefix = m[1].trim();
    const rest = m[2].trim();
    if (!prefix || !rest) break;
    if (tool) {
      if (prefixMatchesTool(prefix, tool) && labelMentionsTool(rest, tool)) {
        current = rest;
        continue;
      }
      break;
    }
    const prefixTokens = tokenizeToolText(prefix);
    const prefixCompact = prefixTokens.join('');
    if (prefixTokens.length >= 1 && prefixTokens.length <= 4 && prefixCompact.length >= 2 && labelMentionsTool(rest, prefix)) {
      current = rest;
      continue;
    }
    break;
  }
  return current;
}

export function progressSummaryText(p: RunProgressState): string {
  const rawLabel = p.label?.trim() ?? '';
  const tool = p.tool?.trim() ?? '';
  if (rawLabel && tool) {
    const label = dedupeSelfPrefixedLabel(rawLabel, tool);
    if (labelMentionsTool(label, tool)) return label;
    return `${tool}: ${label}`;
  }
  if (rawLabel) return dedupeSelfPrefixedLabel(rawLabel);
  if (tool) return p.phase === 'tool_done' ? `${tool} done` : tool;
  if (p.phase === 'started') return 'starting';
  if (p.phase === 'tool_done') return 'step done';
  return 'working';
}

export function formatRunProgress(p: RunProgressState, now: number, maxWidth: number, asciiMode = false): string {
  const cap = Math.max(4, Math.floor(maxWidth));
  const sep = asciiMode ? ' - ' : ' · ';
  const elapsed = formatElapsedMs(liveElapsedMs(p, now));
  const suffix = `${sep}${elapsed}`;
  const rawSummary = progressSummaryText(p);
  const summary = asciiMode ? rawSummary.replace(/…/g, '...').replace(/[^\x20-\x7e]/g, '?') : rawSummary;
  const full = `${summary}${suffix}`;
  if (width(full) <= cap) return full;
  const suffixW = width(suffix);
  if (cap > suffixW + 3) {
    const body = truncateSafe(summary, cap - suffixW, asciiMode);
    const candidate = `${body}${suffix}`;
    if (width(candidate) <= cap) return candidate;
  }
  return truncateSafe(full, cap, asciiMode);
}
