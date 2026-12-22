import { isDeepStrictEqual } from 'node:util';
import { Api } from '../../../src/api/client.js';
import { onEvent, reconcile, update } from '../../../src/state/update.js';
import { key, printable } from '../../../src/term/input.js';
import { agent, fakeCtx, NOW, onlineModel } from '../../../test/helpers/fixtures.js';

const bots = ['A', 'B'];
const ids = ['A1', 'B1', 'A2'];
const counts = { pause: 0, typing: 0, review: 0, steps: 0, puts: 0, blockedPauses: 0, posts: 0 };
const reached = new Set<string>();
const probe = process.argv[2];

// A fresh replay preserves the real confirmation closures. No state hashing or prefix merging.
function start(open: string, cols: number, paused = '') {
  const m = onlineModel(bots.map(id => agent(id, { id })), { open, cols });
  m.features.usage = m.features.approvalPolicy = true;
  m.pause.bots = paused ? [paused] : [];
  const writes: unknown[] = [];
  const api = new Api({
    baseUrl: 'https://offline.invalid',
    fetchImpl: (url, options) => {
      if (options?.method !== 'GET') {
        writes.push([options?.method, String(url).replace('https://offline.invalid', ''), JSON.parse(String(options?.body ?? 'null'))]);
      }
      return new Promise<Response>(() => {});
    },
  });
  const ctx = { ...fakeCtx(() => m), api };

  const trace: string[] = [];
  function expect(property: string, actual: unknown, expected: unknown) {
    if (isDeepStrictEqual(actual, expected)) return;
    console.log(JSON.stringify({ property, open, cols, paused, trace, expected, actual }));
    process.exit(1);
  }

  function step(event: string, property: string, expected: unknown[] = []) {
    trace.push(event);
    counts.steps++;
    writes.length = 0;
    if (event === 'resize') {
      m.cols = m.cols === 40 ? cols : 40;
      reconcile(m);
    } else if (event.startsWith('+')) {
      const id = event.slice(1), agentId = id[0];
      onEvent(m, { type: 'approval_request', approval: {
        id, agentId, threadId: `agent:${agentId}`, tool: 'read', args: {}, reason: id,
        createdAt: NOW, expiresAt: NOW + 60_000,
      } }, ctx);
    } else if (event.startsWith('-')) {
      onEvent(m, { type: 'approval_resolved', id: event.slice(1), approved: false }, ctx);
    } else {
      const k = event === 'ctrl+p' ? key('p', { ctrl: true })
        : event === 'shift+tab' ? key('tab', { shift: true })
        : event.length === 1 ? printable(event) : key(event);
      update(m, { type: 'key', key: k }, ctx);
    }
    expect(property, writes, expected);
  }
  return { m, step, expect };
}

function* words(alphabet: string[], length: number): Generator<string[]> {
  if (!length) return yield [];
  for (const head of alphabet) {
    for (const tail of words(alphabet, length - 1)) yield [head, ...tail];
  }
}

function* shuffle(keys: string[], events: string[]): Generator<string[]> {
  if (!keys.length || !events.length) return yield [...keys, ...events];
  for (const rest of shuffle(keys.slice(1), events)) yield [keys[0], ...rest];
  for (const rest of shuffle(keys, events.slice(1))) yield [events[0], ...rest];
}

// External events are enabled by request lifetime, not the implementation's selected row.
function* schedules(keys: string[], pending: string[], unseen: string[], budget = 2, events: string[] = []): Generator<string[]> {
  yield* shuffle(keys, events);
  if (!budget) return;
  for (const id of unseen) {
    yield* schedules(keys, [...pending, id], unseen.filter(x => x !== id), budget - 1, [...events, `+${id}`]);
  }
  for (const id of pending) {
    yield* schedules(keys, pending.filter(x => x !== id), unseen, budget - 1, [...events, `-${id}`]);
  }
  yield* schedules(keys, pending, unseen, budget - 1, [...events, 'resize']);
}

function pause(open: string, cols: number, paused: string, keys: string[]) {
  const { m, step, expect } = start(open, cols, paused);
  counts.pause++;
  // The fake transport never settles. Derive the pending owner from the first eligible key, not m.mutations.
  let pendingOwner: string | null = null;
  for (const k of keys) {
    const before = m.input.text;
    const owner = m.focus === 'bots' ? m.botCursor : open;
    if (k === 'P' && m.cols !== 40 && m.focus !== 'input') {
      if (pendingOwner !== null) {
        step(k, 'pause-pending');
        counts.blockedPauses++;
        reached.add(pendingOwner === owner ? 'pending-same' : 'pending-other');
        continue;
      }
      step(k, 'pause-owner', [['PUT', `/api/agents/${owner}/pause`, { paused: paused !== owner }]]);
      pendingOwner = owner;
      counts.puts++;
      if (m.botCursor !== open) reached.add(`${cols}/${open}/${m.focus}`);
    } else {
      step(k, m.cols === 40 ? 'hidden' : 'pause-owner');
      if (k === 'P' && m.focus === 'input') expect('typing', m.input.text, before + k);
    }
  }
}

function typing(open: string, events: string[]) {
  const { m, step, expect } = start(open, 120);
  counts.typing++;
  let draft = '';
  for (const event of events) {
    if (event.length === 1) draft += event;
    step(event, 'typing');
    expect('typing', m.input.text, draft);
  }
}

function review(open: string, pair: string[], row: number, events: string[]) {
  const { m, step, expect } = start(open, 120);
  counts.review++;
  const target = pair[row];
  for (const k of [`+${pair[0]}`, `+${pair[1]}`, 'ctrl+p', ...(row ? ['down'] : [])]) step(k, 'selection');

  // One explicit selection grants at most one decision. No later event can grant another.
  let live = true, confirming = false, spent = false;
  let shifted = false, inline = false;
  for (const event of events) {
    if (event === `-${target}`) live = false;
    if (row && event === `-${pair[0]}`) shifted = true;
    if (event === 'resize' && !confirming) live = false;
    if (event === 'resize' || m.cols === 40) {
      step(event, 'hidden');
      if (confirming && event === 'y') reached.add('hidden-confirm');
      continue;
    }
    if (event === 'enter' && live && !confirming) {
      step(event, 'selection');
      expect('selection', [m.openId, m.requestFocus?.id, m.overlays.length], [target[0], target, 0]);
      inline = true;
    } else if (live && !spent && (event === 'y' || (event === 'n' && !confirming))) {
      const body = confirming ? { approved: true, remember: 'agent' } : { approved: event === 'y' };
      step(event, confirming ? 'confirm' : 'selection', [['POST', `/api/approvals/${target}/decide`, body]]);
      counts.posts++;
      reached.add(`${inline ? 'card' : 'list'}/${confirming ? 'A' : event}`);
      if (shifted) reached.add('shifted');
      if (target[0] !== open) reached.add('other-bot');
      spent = true;
      confirming = false;
    } else {
      step(event, spent ? 'repeat' : confirming ? 'confirm' : 'selection');
      if (live && !spent && event === 'A') confirming = true;
      if (event === 'y' && !live && confirming) reached.add('stale-confirm');
      if (event === 'y' && spent) reached.add('repeat');
    }
  }
}

// Controls replay members of the same bounded languages, stopping at the first bad prefix.
if (probe === 'pause-owner') pause('A', 80, 'A', ['escape', 'down', 'P', 'P']);
else if (probe === 'pause-pending') pause('A', 80, 'A', ['escape', 'P', 'down', 'P']);
else if (probe === 'typing') typing('A', ['+A1', 'y', 'y']);
else if (probe === 'selection') review('A', ['A1', 'B1'], 0, ['-A1', 'y', 'y']);
else if (probe === 'repeat') review('A', ['A1', 'B1'], 0, ['y', 'y']);
else if (probe === 'confirm') review('A', ['A1', 'B1'], 0, ['A', '-A1', 'y', 'y']);
else if (probe === 'hidden') review('A', ['A1', 'B1'], 0, ['A', 'resize', 'y', 'y']);
else if (probe) throw new Error(`Unknown probe ${probe}`);
else {
  for (const open of bots) {
    for (const cols of [80, 120]) {
      for (const paused of bots) {
        for (const keys of words(['escape', 'down', 'up', 'tab', 'shift+tab', 'P', 'resize'], 4)) {
          pause(open, cols, paused, keys);
        }
      }
      for (const focus of ['bots', 'chat']) {
        if (!reached.has(`${cols}/${open}/${focus}`)) throw new Error(`No conflicting ${focus} pause for ${open} at ${cols}`);
      }
    }
    for (const keys of words([...'yandAgYNBDP'], 2)) {
      for (const events of schedules(keys, [], ['A1', 'B1'])) typing(open, events);
    }
    for (const pair of words(ids, 2)) {
      if (pair[0] === pair[1]) continue;
      for (const row of [0, 1]) {
        for (const focus of [[], ['enter']]) {
          const decisions = [['y', 'y'], ['n', 'n'], ['A', 'y', 'y'], ['A', 'A', 'y', 'y'], ['A', 'n']];
          if (!focus.length) decisions.push(['A', 'enter', 'y', 'y']);
          for (const keys of decisions) {
            for (const events of schedules([...focus, ...keys], pair, ids.filter(id => !pair.includes(id)))) {
              review(open, pair, row, events);
            }
          }
        }
      }
    }
  }
  for (const witness of ['pending-same', 'pending-other', 'card/y', 'card/n', 'card/A', 'list/y', 'list/n', 'list/A', 'shifted', 'other-bot', 'repeat', 'hidden-confirm', 'stale-confirm']) {
    if (!reached.has(witness)) throw new Error(`Missing witness: ${witness}`);
  }
  if (counts.pause !== 19208 || counts.typing !== 15488 || counts.review !== 46344) {
    throw new Error(`Schedule count changed. Recheck the bounds: ${JSON.stringify(counts)}`);
  }
}
console.log(JSON.stringify({ counts, reached: [...reached] }));
