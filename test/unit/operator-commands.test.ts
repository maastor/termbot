import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { OperatorItem } from '../../src/api/operator.js';
import { switchChat } from '../../src/state/chats.js';
import { activeThread } from '../../src/state/model.js';
import { onHello, onReset, reconcile, update } from '../../src/state/update.js';
import { InputParser } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, NOW, onlineModel, settle } from '../helpers/fixtures.js';

const ava = agent('Ava'), bob = agent('Bob');
const chatId = '123456789abc';
const item: OperatorItem = {
  kind: 'message', key: 'message:report', id: 'report', lane: 'matches', status: 'assistant', at: NOW,
  agentId: bob.id, agentName: 'Bob', chatId, threadId: `chat:${chatId}`, context: 'Build',
  title: 'Result', text: 'artifact ready',
};
const image = { name: 'draft.png', size: 1, dataUrl: 'data:image/png;base64,AA==' };

function session(overrides: Record<string, unknown> = {}) {
  const m = onlineModel([ava, bob], { cols: 80, rows: 24, open: ava.id });
  m.conn.health!.features = ['operator-workspace', 'multiple-chats'];
  m.features.multipleChats = true;
  m.local.selectedChat[bob.id] = chatId;
  const ctx = fakeCtx(() => m, {
    agents: [ava, bob], chatTasks: [], repositoryOptions: { repositories: ['demo'], blocked: null },
    get: (url: string) => url === '/api/operator' ? { items: [item] } : { item, message: 'Full build report', receipt: 'Build receipt' },
    post: { items: [item] }, ...overrides,
  });
  const parser = new InputParser();
  const type = (text: string) => {
    for (const event of parser.feed(text)) update(m, event, ctx);
    reconcile(m);
  };
  return { m, ctx, type, screen: () => view(m).toText() };
}

describe('/btw composer ownership', () => {
  const threadId = `agent:${ava.id}`;
  const accepted = { kind: 'side', agentId: ava.id, threadId, key: 'turn:receipt', status: 'running', duplicate: false };

  it('completes and opens the matching receipt, keeping the question out of history', async () => {
    const { m, ctx, type, screen } = session({ post: accepted, get: {
      item: { ...item, agentId: ava.id, threadId, chatId: 'main', kind: 'turn', status: 'done', key: accepted.key },
      receipt: 'Side question', message: 'Standalone answer',
    } });
    type('/bt');
    expect(screen()).toContain('/btw');
    type('\t');
    expect(m.input.text).toBe('/btw ');
    type('#2 ask @Bob\r\r');
    await settle(ctx);
    expect(screen()).toContain('Standalone answer');
    expect(ctx.calls).toEqual([
      { name: 'post', args: [`/api/agents/${ava.id}/chats/main/side-questions`, { content: '#2 ask @Bob' }] },
      { name: 'get', args: ['/api/operator/turn%3Areceipt'] },
    ]);
    expect(m.local.threadHistory ?? []).toEqual([]);
    expect(m.input.text).toBe('');
    expect(m.sending.size).toBe(0);
  });

  it('routes only to the open chat, never the highlighted bot or a normal message on failure', async () => {
    await fc.assert(fc.asyncProperty(fc.boolean(), fc.constantFrom('/btw ', ' /BTW\t', '\n/bTw\n'), fc.nat(), async (named, cmd, n) => {
      const { m, ctx, type } = session({ post: new ApiError(404, 'not_found', 'no route') });
      m.botCursor = bob.id;
      if (named) m.local.selectedChat[ava.id] = chatId;
      const question = `#${n} /steer #3 $literal`;
      type(`\x1b[200~${cmd}${question}\x1b[201~\r`);
      await settle(ctx);
      expect(ctx.calls).toEqual([{ name: 'post', args: [
        `/api/agents/${ava.id}/chats/${named ? chatId : 'main'}/side-questions`, { content: question },
      ] }]);
      expect(m.input.text.trim()).toContain(question);
      expect(m.toast?.text).toContain('Update Maestro');
    }), { numRuns: 24 });
  });

  it('refuses unsupported servers, empty questions, and pending or attached images without sending', async () => {
    const { m, ctx, type } = session();
    type('/btw\r');
    expect(m.toast?.text).toContain('Use /btw');
    m.conn.health!.features = [];
    type(' why\r');
    expect(m.toast?.text).toContain('Update Maestro');
    m.conn.health!.features = ['operator-workspace'];
    const file = Promise.withResolvers<typeof image>();
    ctx.readImage = () => file.promise;
    type('\x15/attach photo.png\r/btw photo\r');
    expect(m.toast?.text).toContain('images');
    file.resolve(image);
    await settle(ctx);
    type('\r');
    expect(m.attachments).toEqual([image]);
    expect(m.input.text).toBe('/btw photo');
    expect(ctx.calls).toEqual([]);
  });

  it.each(['switch', 'edit', 'wrong receipt'])('does not clear a new draft or open a stale answer on %s', async mode => {
    const reply = Promise.withResolvers<typeof accepted>();
    const { m, ctx, type } = session({ post: reply.promise });
    type('/btw what?\r');
    if (mode === 'switch') switchChat(m, bob.id, chatId, ctx);
    if (mode !== 'wrong receipt') type('new');
    reply.resolve(mode === 'wrong receipt' ? { ...accepted, agentId: bob.id } : accepted);
    await settle(ctx);
    expect(m.input.text).toBe(mode === 'switch' ? 'new' : mode === 'edit' ? '/btw what?new' : '/btw what?');
    expect(m.overlays).toEqual([]);
    expect(m.sending.size).toBe(0);
    expect(ctx.calls.some(c => c.name === 'send' || String(c.args[0]).startsWith('/api/operator'))).toBe(false);
  });
});

describe('operator and repository command registration at 80x24', () => {
  it('offers both operator commands in the palette and opens a read-only receipt over the same draft', async () => {
    const { m, ctx, type, screen } = session();
    m.attachments.push(image);
    type('draft\x0boperator');
    expect(screen()).toContain('Operator workspace');
    expect(screen()).toContain('/search');
    type('\r');
    await settle(ctx);
    expect(screen()).toContain('artifact ready');
    type('i');
    await settle(ctx);
    expect(screen()).toContain('Build receipt');
    type('qy');
    await settle(ctx);
    expect(ctx.copied).toEqual(['Build receipt\nhttp://127.0.0.1:7777/#operator=message:report']);
    expect(ctx.calls.map(c => [c.name, ...c.args])).toEqual([
      ['get', '/api/operator'], ['get', '/api/operator/message%3Areport'], ['get', '/api/operator/message%3Areport'],
    ]);
    type('q\x0bsearch\r');
    expect(screen()).toContain('Search all chat transcripts');
    expect(m.input.text).toBe('draft');
    expect(m.attachments).toEqual([image]);
  });

  it.each([
    ['/oper', '/operator', 'Operator workspace'],
    ['/sea', '/search ', 'Search all chat transcripts'],
    ['/rep', '/repo', 'Repository tasks'],
  ])('completes %s with Tab and opens it on Enter without sending images', async (prefix, completion, title) => {
    const { m, ctx, type, screen } = session();
    m.attachments.push(image);
    type(prefix);
    expect(screen()).toContain(completion.trim());
    type('\t');
    expect(m.input.text).toBe(completion);
    type('\r');
    await settle(ctx);
    expect(screen()).toContain(title);
    expect(m.input.text).toBe('');
    expect(m.attachments).toEqual([image]);
    expect(ctx.calls.some(c => c.name === 'send')).toBe(false);
  });

  it('opens bare search immediately and keeps the query and image out of chat when following a hit', async () => {
    const { m, ctx, type, screen } = session();
    m.attachments.push(image);
    type('/search\r');
    expect(screen()).toContain('Search all chat transcripts');
    type('\x1b\x1b[200~/search artifact  ready\x1b[201~\r');
    await settle(ctx);
    expect(ctx.calls).toEqual([{ name: 'post', args: ['/api/operator/search', { q: 'artifact  ready' }] }]);
    expect(screen()).toContain('Bob');
    type('\r');
    await settle(ctx);
    expect(screen()).toContain('Full build report');
    expect(activeThread(m)).toBe(item.threadId);
    expect(m.openId).toBe(bob.id);
    expect(m.attachments).toEqual([]);
    expect(m.draftAttachments[`agent:${ava.id}`]).toEqual([image]);
    expect(ctx.calls.some(c => c.name === 'send')).toBe(false);
  });

  it('leaves overlong queries editable and searches literal mentions at the limit', async () => {
    const { m, ctx, type, screen } = session();
    const query = 'x'.repeat(195) + ' @Bob';
    type(`/search ${query}!\r`);
    expect(screen()).toContain('Use up to 200 characters.');
    expect(m.input.text).toBe(`/search ${query}!`);
    expect(ctx.calls).toEqual([]);
    type('\x7f\r');
    await settle(ctx);
    expect(ctx.calls).toEqual([{ name: 'post', args: ['/api/operator/search', { q: query }] }]);
  });

  it('uses the sidebar bot for the palette, but the open chat for /repo', async () => {
    const { m, ctx, type, screen } = session();
    m.cols = 120;
    m.focus = 'bots';
    type('j:repo\r');
    await settle(ctx);
    expect(screen()).toContain(`Repository tasks · Bob / ${chatId}`);
    type('q\t\t/repo\r');
    await settle(ctx);
    expect(screen()).toContain('Repository tasks · Ava / main');
    expect(ctx.calls.map(c => [c.name, ...c.args])).toEqual([
      ['repositoryOptions', bob.id, chatId], ['chatTasks', bob.id, chatId],
      ['repositoryOptions', ava.id, 'main'], ['chatTasks', ava.id, 'main'],
    ]);
  });

  it('keeps old-server commands local and never guesses that an operator endpoint exists', async () => {
    const { m, ctx, type, screen } = session({ repositoryOptions: new ApiError(404, 'not_found', 'no route') });
    m.conn.health!.features = [];
    m.attachments.push(image);
    type('\x0boperator');
    expect(screen()).toContain('Nothing matches');
    type('\x03');
    for (const cmd of ['/operator', '/search', '/search build', '/Search @Bob']) {
      m.toast = null;
      type(`${cmd}\r`);
      expect(screen()).toContain('Update Maestro');
      expect(m.input.text).toBe('');
    }
    expect(ctx.calls).toEqual([]);
    type('/repo\r');
    await settle(ctx);
    expect(screen()).toContain('Repository tasks unavailable');
    expect(ctx.calls.map(c => c.name)).toEqual(['repositoryOptions', 'chatTasks']);
    expect(m.attachments).toEqual([image]);
  });

  it('keeps Ctrl+P and Enter on the exact pending request while slash suggestions are visible', () => {
    const { m, ctx, type } = session();
    m.approvals = ['first', 'second'].map(id => ({
      id, agentId: ava.id, threadId: `agent:${ava.id}`, tool: 'read_file', args: {}, reason: 'review', createdAt: NOW, expiresAt: NOW + 60_000,
    }));
    type('/oper\x10\x1b[B\r');
    expect(m.requestFocus).toMatchObject({ kind: 'approval', id: 'second' });
    expect(m.input.text).toBe('/oper');
    expect(ctx.calls.some(c => c.name.startsWith('decide') || c.name === 'send')).toBe(false);
  });

  it.each(['exact', 'catchup', 'reset'] as const)('refreshes an open queue once on %s and leaves a closed queue alone', async replay => {
    let revision = 0;
    const { m, ctx, type, screen } = session({ get: (url: string) => url === '/api/operator'
      ? { items: [{ ...item, text: `revision ${++revision}` }] } : {} });
    m.focus = 'chat';
    type('O');
    await settle(ctx);
    expect(screen()).toContain('revision 1');
    const reconnect = () => replay === 'reset' ? onReset(m, ctx)
      : onHello(m, { replay, bootId: 'same', lastEventId: '4', running: [], approvals: [] }, true, ctx);
    reconnect();
    await settle(ctx);
    expect(screen()).toContain('revision 2');
    type('q');
    reconnect();
    await settle(ctx);
    expect(revision).toBe(2);
  });
});
