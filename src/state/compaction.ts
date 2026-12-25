import { sanitizeInline, truncate, width } from '../term/width.js';

export type CompactionState =
  | { phase: 'idle' }
  | { phase: 'running'; startedAt: number }
  | { phase: 'queued'; agentId: string; chatId: string; queuedAt: number }
  | {
      phase: 'done';
      beforeTokens: number;
      afterTokens: number;
      summary: string;
      coveredMessages?: number;
      completedAt: number;
    }
  | { phase: 'error'; message: string; at: number };

export function formatCompactedHeadline(beforeTokens: number, afterTokens: number): string {
  const before = Number.isFinite(beforeTokens) ? Math.max(0, Math.round(beforeTokens)) : 0;
  const after = Number.isFinite(afterTokens) ? Math.max(0, Math.round(afterTokens)) : 0;
  return `Compacted: ${before} -> ${after} tokens`;
}

export function formatCompactionSummaryLine(summary: string | undefined, maxWidth: number): string {
  if (!summary || !Number.isFinite(maxWidth) || maxWidth <= 0) return '';
  const clean = sanitizeInline(summary).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const cap = Math.floor(maxWidth);
  return width(clean) <= cap ? clean : truncate(clean, cap);
}
