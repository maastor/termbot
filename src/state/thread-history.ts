import { HISTORY_MAX } from '../localstate.js';

export interface ThreadHistoryEntry { threadId: string; text: string }

/** Record an accepted chat send before its network reply can race with the next keypress. */
export function recordThreadHistory(history: ThreadHistoryEntry[] | undefined, threadId: string, text: string): ThreadHistoryEntry[] {
  const next = history ?? [];
  if (text && (next.at(-1)?.threadId !== threadId || next.at(-1)?.text !== text)) {
    next.push({ threadId, text });
    if (next.length > HISTORY_MAX) next.splice(0, next.length - HISTORY_MAX);
  }
  return next;
}
