import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { HISTORY_MAX } from '../../src/localstate.js';
import { recordThreadHistory, type ThreadHistoryEntry } from '../../src/state/thread-history.js';

describe('thread history', () => {
  it('records accepted non-empty sends once at the tail and preserves the cap', () => {
    fc.assert(fc.property(
      fc.array(fc.record({ threadId: fc.string({ minLength: 1 }), text: fc.string() }), { maxLength: HISTORY_MAX + 20 }),
      fc.string({ minLength: 1 }),
      fc.string(),
      (seed, threadId, text) => {
        const history: ThreadHistoryEntry[] = [...seed];
        const result = recordThreadHistory(history, threadId, text);
        const expected = [...seed];
        if (text && (expected.at(-1)?.threadId !== threadId || expected.at(-1)?.text !== text)) {
          expected.push({ threadId, text });
          if (expected.length > HISTORY_MAX) expected.splice(0, expected.length - HISTORY_MAX);
        }
        expect(result).toEqual(expected);
        expect(result.length).toBeLessThanOrEqual(HISTORY_MAX);
      },
    ), { numRuns: 200 });
  });
});
