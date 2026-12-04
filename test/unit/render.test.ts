import { describe, expect, it } from 'vitest';
import { view } from '../../src/ui/view.js';
import type { Model } from '../../src/state/model.js';
import { agent, msg, onlineModel, NOW } from '../helpers/fixtures.js';
import { lineWidth } from '../../src/ui/wrap.js';
import type { AgentMessage } from '../../src/api/types.js';

const shop = agent('Shopping', { avatar: '🛍️', color: '#f472b6', title: 'Finds the best price' });
const res = agent('Research', { avatar: '🔭' });
const cal = agent('Calendar', { avatar: '📅' });
const conv = () => [
  msg(shop, 'user', 'Find me an espresso machine under £400', { createdAt: NOW - 600_000 }),
  msg(shop, 'tool', 'results…', { name: 'web_search', createdAt: NOW - 590_000, meta: { status: 'ok', args: { query: 'espresso under 400' }, durationMs: 1200 } }),
  msg(shop, 'assistant', 'Here are **three**:\n\n- [Sage Bambino Plus](https://example.com/sage) · £299\n- De\'Longhi Dedica · £199\n\n```bash\necho clean\n```', { createdAt: NOW - 580_000, meta: { model: 'grok-4' } }),
  msg(shop, 'user', 'Which is easiest to clean? 👋', { createdAt: NOW - 120_000 }),
];
function base(o: Parameters<typeof onlineModel>[1] = {}) {
  const m = onlineModel([shop, res, cal], { messages: { [shop.id]: conv() }, ...o });
  m.local.pins = [shop.id, res.id];
  m.local.primary = shop.id;
  m.local.sections = { [cal.id]: 'Personal Organization' };
  m.previews = { [cal.id]: { text: 'Dentist moved to 14:30', at: NOW - 3_600_000, role: 'assistant' } };
  m.unread = { [cal.id]: 2 };
  return m;
}
const snap = (m: Model) => {
  const f = view(m);
  const t = f.toText();
  for (const l of t.split('\n')) expect(lineWidth([{ text: l }])).toBeLessThanOrEqual(m.cols);
  return t;
};

describe('render snapshots', () => {
  it('main view with grid, sections, unread and an open chat', () => {
    const m = base({ open: shop.id });
    const t = snap(m);
    // Regression: a reply that follows a tool card lost its "name · time · model" header.
    expect(t).toMatch(/Shopping\s+\d+:\d+ [AP]M · grok-4/);
    // Regression: "mock · mock" when the model id equals the provider.
    expect(t).not.toContain('mock · mock');
    expect(t).toMatchSnapshot();
  });
  it('bot list only (nothing open)', () => expect(snap(base())).toMatchSnapshot());
  it('help overlay', () => { const m = base({ open: shop.id }); m.overlays.push({ kind: 'help', scroll: 0 } as never); expect(snap(m)).toMatchSnapshot(); });
  it('command palette', () => { const m = base(); m.overlays.push({ kind: 'palette', query: { text: 'res', cursor: 3 }, sel: 0 } as never); expect(snap(m)).toMatchSnapshot(); });
  it('approval overlay and inline approval bar', () => {
    const m = base({ open: shop.id });
    m.approvals = [{ id: 'a1', agentId: shop.id, threadId: `agent:${shop.id}`, tool: 'shell', args: { command: 'ls -la /' }, reason: 'Command touches an absolute path', createdAt: NOW - 5000, expiresAt: NOW + 595_000 }];
    expect(snap(m)).toContain('Approval needed');
    m.overlays.push({ kind: 'approvals', sel: 0 } as never);
    expect(snap(m)).toMatchSnapshot();
  });
  it('bot-to-bot cards: outgoing, incoming and reply', () => {
    const tool = msg(res, 'tool', 'Sent to Shopping', { name: 'send_to_agent', meta: { status: 'ok', args: { target_id: 'Shopping', message: 'cheapest Bambino?' } } });
    const rec: AgentMessage = { id: 'am1', chainId: 'c1', hop: 1, path: [res.id], fromAgentId: res.id, toAgentId: shop.id, fromThreadId: `agent:${res.id}`, senderMessageId: tool.id, targetMessageId: null, replyMessageId: 'r', message: 'cheapest Bambino?', reply: '£279 at Currys', error: null, note: null, status: 'replied', delivery: 'async', createdAt: NOW - 50_000, updatedAt: NOW, finishedAt: NOW, readAt: null, replyReadAt: null };
    const reply = msg(res, 'user', '[Reply from agent…]', { meta: { kind: 'agent_reply', agentMessageId: 'am1', fromAgentId: shop.id, fromAgentName: 'Shopping', chainId: 'c1', hop: 1, status: 'replied', text: '£279 at Currys' } });
    const m = base({ open: res.id, messages: { [res.id]: [msg(res, 'user', 'ask Shopping: cheapest Bambino?'), tool, reply] } });
    m.agentMessages = [rec];
    const t = snap(m);
    expect(t).toContain('Research → Shopping');
    expect(t).toContain('✓ replied');
    expect(t).toContain('Reply from Shopping');
    expect(t).not.toContain('[Reply from agent');
    expect(t).toMatchSnapshot();
    const inbound = base({ open: shop.id, messages: { [shop.id]: [msg(shop, 'user', '[Message from agent…]', { meta: { kind: 'agent_message', agentMessageId: 'am1', fromAgentId: res.id, fromAgentName: 'Research', chainId: 'c1', hop: 1, text: 'cheapest Bambino?' } })] } });
    expect(snap(inbound)).toContain('Research → Shopping');
  });
  it('narrow terminal shows one pane', () => {
    const m = base({ open: shop.id, cols: 70, rows: 24 });
    const t = snap(m);
    expect(t).not.toContain('PERSONAL ORGANIZATION');
    expect(t).toMatchSnapshot();
  });
  it('too-small terminal asks to resize', () => expect(snap(base({ cols: 40, rows: 10 }))).toMatch(/too small/i));
  it('can\'t-reach and first-run screens', () => {
    const m = base();
    m.conn = { state: 'retrying', attempt: 3, error: 'connection refused', everOnline: false, url: 'http://127.0.0.1:7777', nextRetryAt: NOW + 4000 };
    expect(snap(m)).toMatchSnapshot();
    m.firstRun = true;
    expect(snap(m)).toMatch(/local-grokbot/);
  });
  it('ascii + no colour keeps the layout and uses no box or block glyphs', () => {
    const m = base({ open: shop.id, caps: { color: 0, unicode: false } });
    const t = snap(m);
    expect(t).not.toMatch(/[╭│▀▄█]/);
    expect(t).toMatchSnapshot();
  });
  it('panels: tasks, memory and settings', () => {
    const m = base({ open: shop.id });
    m.panels = { ...m.panels, tasks: [{ id: 't1', agentId: shop.id, parentThreadId: null, title: 'Price watch', prompt: 'watch', status: 'done', result: 'Down to £279', createdAt: NOW - 60_000, finishedAt: NOW }], memory: [{ id: 'mm', agentId: null, content: 'Max prefers flat whites', createdAt: NOW }] } as never;
    m.view = 'tasks'; m.focus = 'chat';
    expect(snap(m)).toContain('Price watch');
    m.view = 'memory';
    expect(snap(m)).toContain('flat whites');
  });
});

describe('transcript memo (regression: 10k-message chats cost ~0.5 s per frame)', () => {
  it('reuses the built transcript but still reflects edits anywhere in the thread', () => {
    const many = Array.from({ length: 3000 }, (_, i) => msg(shop, i % 2 ? 'assistant' : 'user', `m ${i}`));
    const tool = msg(shop, 'tool', 'x', { name: 'shell', meta: { status: 'running', args: { command: 'ls' } } });
    many.splice(1500, 0, tool);
    const m = base({ open: shop.id, messages: { [shop.id]: many } });
    view(m);
    const t0 = performance.now();
    for (let i = 0; i < 5; i++) view(m);
    expect((performance.now() - t0) / 5).toBeLessThan(40);
    tool.meta!.status = 'ok';
    many[many.length - 1] = { ...many[many.length - 1], content: 'edited last' };
    expect(view(m).toText()).toContain('edited last');
  });
});
