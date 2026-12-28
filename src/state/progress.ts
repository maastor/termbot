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

const PROGRESS_SEP_RE = /(?::\s+|\s+[·|]\s*|\s*[·|]\s+|\s+[-–—]\s+)/;
const LEADING_VERB_RE = /^(?:running|finished|starting|calling|executing|using|completing|completed)\s+/i;
const TRAILING_DONE_RE = /\s+(?:done|finished|complete|completed)$/i;

function normalizeTokens(s: string): string[] {
  const cleaned = s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .toLowerCase()
    .trim();
  return cleaned ? cleaned.split(' ').filter(Boolean) : [];
}

function stripEllipsis(s: string): { text: string; truncated: boolean } {
  const trimmed = s.trim();
  const stripped = trimmed.replace(/(?:\u2026|\.{2,})+$/, '');
  return { text: stripped.trim(), truncated: stripped !== trimmed };
}

function matchesCompactTokens(
  lTokens: string[],
  tCompact: string,
  lTruncated: boolean,
  tTruncated: boolean,
  allowTruncated: boolean,
): boolean {
  for (let i = 0; i < lTokens.length; i++) {
    let acc = '';
    for (let j = i; j < lTokens.length; j++) {
      acc += lTokens[j];
      if (acc === tCompact) return true;
      if (acc.length >= tCompact.length) break;
    }
  }
  if (!allowTruncated) return false;
  for (let i = 0; i < lTokens.length; i++) {
    const lSuffix = lTokens.slice(i).join('');
    if (
      tTruncated
      && tCompact.length >= 4
      && (lSuffix.startsWith(tCompact) || (lTruncated && lSuffix.length >= 4 && tCompact.startsWith(lSuffix)))
    ) {
      return true;
    }
    if (lTruncated && lSuffix.length >= 4 && tCompact.startsWith(lSuffix)) {
      return true;
    }
    if (
      (lSuffix.length >= 8 && lSuffix.length >= Math.ceil(tCompact.length * 0.6) && tCompact.startsWith(lSuffix))
      || (tCompact.length >= 8 && tCompact.length >= Math.ceil(lSuffix.length * 0.6) && lSuffix.startsWith(tCompact))
    ) {
      return true;
    }
  }
  return false;
}

function labelMentionsTool(label: string, tool: string): boolean {
  const lInfo = stripEllipsis(label);
  const tInfo = stripEllipsis(tool);
  const lTokens = normalizeTokens(lInfo.text);
  const tTokens = normalizeTokens(tInfo.text);
  if (!lTokens.length || !tTokens.length) return false;
  const tCompact = tTokens.join('');
  if (matchesCompactTokens(lTokens, tCompact, lInfo.truncated, tInfo.truncated, true)) return true;
  if (!/\s/.test(tInfo.text)) {
    const segments = tInfo.text.split(/[/:.]/).filter(Boolean);
    if (segments.length > 1) {
      const leafCompact = normalizeTokens(segments[segments.length - 1]).join('');
      if (
        leafCompact.length >= 3
        && matchesCompactTokens(lTokens, leafCompact, lInfo.truncated, tInfo.truncated, leafCompact.length >= 4)
      ) {
        return true;
      }
    }
  }
  return false;
}

function isToolLikeToken(token: string, tool?: string): boolean {
  if (/[_\-/:.\u2026]/.test(token)) return true;
  if (/[a-z0-9][A-Z]|[A-Z]{2,}[a-z]/.test(token)) return true;
  return Boolean(tool && labelMentionsTool(token, tool));
}

function splitProgressSeparator(s: string): [string, string] | null {
  const m = PROGRESS_SEP_RE.exec(s);
  if (m && m.index > 0) {
    const head = s.slice(0, m.index).trim();
    const tail = s.slice(m.index + m[0].length).trim();
    if (head && tail) return [head, tail];
  }
  if (!/\s/.test(s)) {
    for (let idx = s.indexOf(':'); idx !== -1; idx = s.indexOf(':', idx + 1)) {
      if (idx === 0 || idx === s.length - 1) continue;
      const head = s.slice(0, idx);
      const tail = s.slice(idx + 1);
      if (labelMentionsTool(tail, head) && labelMentionsTool(head, tail)) {
        return [head, tail];
      }
    }
  }
  return null;
}

function chunksMatchAsTool(prevChunk: string, tailChunk: string, prevLen: number, tailLen: number): boolean {
  const pInfo = stripEllipsis(prevChunk);
  const qInfo = stripEllipsis(tailChunk);
  const pCompact = normalizeTokens(pInfo.text).join('');
  const qCompact = normalizeTokens(qInfo.text).join('');
  if (!pCompact || !qCompact) return false;
  if (pCompact === qCompact) return true;
  if (prevLen === 1 && tailLen === 1 && labelMentionsTool(prevChunk, tailChunk) && labelMentionsTool(tailChunk, prevChunk)) {
    return true;
  }
  if (qInfo.truncated && qCompact.length >= 4 && pCompact.startsWith(qCompact)) return true;
  if (pInfo.truncated && pCompact.length >= 4 && qCompact.startsWith(pCompact)) return true;
  return false;
}

function dedupProgressLabel(rawLabel: string, tool?: string): string {
  let current = rawLabel.trim();
  if (!current) return '';
  for (let pass = 0; pass < 4; pass++) {
    const prev = current;
    const split = splitProgressSeparator(current);
    if (split) {
      const [head, tail] = split;
      const headCore = head.replace(LEADING_VERB_RE, '').replace(TRAILING_DONE_RE, '').trim();
      if (headCore && headCore !== head && labelMentionsTool(headCore, tail) && labelMentionsTool(tail, headCore)) {
        current = head;
        continue;
      }
      if (labelMentionsTool(tail, head)) {
        if (!stripEllipsis(head).truncated && stripEllipsis(tail).truncated && labelMentionsTool(head, tail)) {
          current = head;
        } else {
          current = tail;
        }
        continue;
      }
      const redundantTail = Boolean(tool && labelMentionsTool(tail, tool) && labelMentionsTool(head, tail))
        || Boolean(headCore && labelMentionsTool(headCore, tail) && labelMentionsTool(tail, headCore));
      if (redundantTail) {
        current = head;
        continue;
      }
    }

    const words = current.split(/\s+/).filter(Boolean);
    if (words.length >= 2 && words.length % 2 === 0) {
      const half = words.length / 2;
      const first = words.slice(0, half).join(' ');
      const second = words.slice(half).join(' ');
      const fInfo = stripEllipsis(first);
      const sInfo = stripEllipsis(second);
      const fCompact = normalizeTokens(fInfo.text).join('');
      const sCompact = normalizeTokens(sInfo.text).join('');
      if (
        (fCompact.length > 0 && fCompact === sCompact)
        || (labelMentionsTool(first, second) && labelMentionsTool(second, first))
      ) {
        if (fInfo.truncated !== sInfo.truncated) {
          current = fInfo.truncated ? second : first;
        } else {
          current = second.length > first.length ? second : first;
        }
        continue;
      }
    }

    if (words.length >= 2) {
      const firstWord = words[0];
      const remainder = words.slice(1).join(' ');
      if (isToolLikeToken(firstWord, tool) && labelMentionsTool(remainder, firstWord)) {
        current = remainder;
        continue;
      }

      let dropped = false;
      for (let tailLen = 1; tailLen <= words.length - 1 && !dropped; tailLen++) {
        const tailChunk = words.slice(words.length - tailLen).join(' ');
        for (let prevLen = 1; prevLen <= words.length - tailLen; prevLen++) {
          const prevChunk = words.slice(words.length - tailLen - prevLen, words.length - tailLen).join(' ');
          if (/[:·|–—-]$/.test(prevChunk)) continue;
          if (!chunksMatchAsTool(prevChunk, tailChunk, prevLen, tailLen)) continue;
          const isToolRepeat = (prevLen === 1 && isToolLikeToken(prevChunk, tool))
            || (tailLen === 1 && isToolLikeToken(tailChunk, tool))
            || Boolean(tool && labelMentionsTool(tailChunk, tool) && labelMentionsTool(prevChunk, tool));
          if (isToolRepeat) {
            if (stripEllipsis(prevChunk).truncated && !stripEllipsis(tailChunk).truncated) {
              current = [...words.slice(0, words.length - tailLen - prevLen), ...words.slice(words.length - tailLen)].join(' ');
            } else {
              current = words.slice(0, words.length - tailLen).join(' ');
            }
            dropped = true;
            break;
          }
        }
      }
      if (dropped) continue;
    }

    if (current === prev) break;
  }
  return current;
}

export function progressSummaryText(p: RunProgressState): string {
  const tool = p.tool?.trim() || '';
  const rawLabel = p.label?.trim() || '';
  const label = rawLabel ? dedupProgressLabel(rawLabel, tool || undefined) : '';
  if (label && tool) {
    return labelMentionsTool(label, tool) ? label : `${tool}: ${label}`;
  }
  if (label) return label;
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
