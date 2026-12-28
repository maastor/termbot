/** Client-side redaction & normalization for State Summary payloads and display text. */
import { redactEvidenceText } from './evidence.js';
import type { StateCompactionTrigger, StateSummary, StateSummaryCompaction } from './types.js';

export const redactStateSummaryText = redactEvidenceText;

/** Return a shallow copy of a State-like payload with `summary`, `next`, and `blockers[]` redacted. Never mutates input. */
export function redactStateSummary<
  T extends { summary?: string; next?: string | null; blockers?: readonly string[] },
>(st: T): T {
  const next: T = { ...st };
  if (typeof next.summary === 'string') next.summary = redactStateSummaryText(next.summary);
  if (typeof next.next === 'string') next.next = redactStateSummaryText(next.next);
  if (Array.isArray(next.blockers)) {
    next.blockers = next.blockers.map((b) => (typeof b === 'string' ? redactStateSummaryText(b) : b));
  }
  return next;
}

function normalizeCompaction(raw: StateSummaryCompaction | null | undefined): StateSummaryCompaction {
  const trigger: StateCompactionTrigger =
    raw && (raw.trigger === 'none' || raw.trigger === 'manual' || raw.trigger === 'auto')
      ? raw.trigger
      : 'none';
  const out: StateSummaryCompaction = { trigger };
  if (raw && raw.beforeTokens !== undefined) out.beforeTokens = raw.beforeTokens;
  if (raw && raw.afterTokens !== undefined) out.afterTokens = raw.afterTokens;
  if (raw && raw.compactedAt !== undefined) out.compactedAt = raw.compactedAt;
  return out;
}

/** Normalize arrays & compaction metadata and redact sensitive text in a StateSummary without mutating input. */
export function normalizeStateSummary(st: StateSummary): StateSummary {
  const clean = redactStateSummary(st);
  return {
    ...clean,
    blockers: Array.isArray(clean.blockers) ? [...clean.blockers] : [],
    evidenceIds: Array.isArray(clean.evidenceIds) ? [...clean.evidenceIds] : [],
    compaction: normalizeCompaction(clean.compaction),
  };
}
