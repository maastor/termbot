import { describe, expect, it } from 'vitest';
import { chatGeom, view } from '../../src/ui/view.js';
import { botsLayout, layout, TILE_H, TILE_W } from '../../src/ui/layout.js';
import { openRequests } from '../../src/state/pending.js';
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
  it('command palette', () => {
    const m = base();
    m.overlays.push({ kind: 'palette', query: { text: 'res', cursor: 3 }, idx: 0 });
    const text = snap(m);
    expect(text).toContain('Research — Research bot');
    expect(text).toMatchSnapshot();
  });
  it('approval overlay and inline approval bar', () => {
    const m = base({ open: shop.id });
    m.approvals = [{ id: 'a1', agentId: shop.id, threadId: `agent:${shop.id}`, tool: 'shell', args: { command: 'ls -la /' }, reason: 'Command touches an absolute path', createdAt: NOW - 5000, expiresAt: NOW + 595_000 }];
    expect(snap(m)).toContain('Approval needed');
    openRequests(m);
    const requests = snap(m);
    expect(requests).toContain('Shopping  wants to use shell');
    expect(requests).toContain('i inspect approval');
    expect(requests).toMatchSnapshot();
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
    expect(snap(m)).toMatch(/Maestro/);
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

describe('Grok Bot visual adaptation layout and styling', () => {
  it('lays out 4 pinned columns at 140×40 with active pill, section hairlines, row-0 unread dot, and unbroken tab strip', () => {
    const bots = ['Zero', 'House Mgr', 'Family Bot', 'Finance', 'Task Mgr', 'Shopping', 'Subs', 'Github'].map((n) => agent(n));
    const m = onlineModel(bots, { open: bots[5].id, cols: 140, rows: 40 });
    m.local.pins = bots.slice(0, 6).map((b) => b.id);
    m.local.primary = bots[0].id;
    m.local.sections = { [bots[6].id]: 'Personal Organization', [bots[7].id]: 'Coding & Development' };
    m.previews = {
      [bots[6].id]: { text: 'Hack The Box Academy update', at: NOW - 300_000, role: 'assistant' },
      [bots[7].id]: { text: 'PR merged cleanly', at: NOW - 60_000, role: 'assistant' },
    };
    m.unread = { [bots[7].id]: 1 };

    const bl = botsLayout(m, 44);
    expect(TILE_W).toBe(11);
    expect(TILE_H).toBe(7);
    expect(bl.gridCols).toBe(4);

    const frame = view(m);
    const text = frame.toText();
    // Primary star prefix on pinned tile
    expect(text).toContain('★ Zero');
    // Section header with trailing hairline
    expect(text).toMatch(/PERSONAL ORGANIZATION ─+/);
    expect(text).toMatch(/CODING & DEVELOPMENT ─+/);
    // Row-0 inline unread dot after timestamp on Github
    expect(text).toMatch(/Github\s+\d+:\d+ [AP]M ●/);
    // Active open pinned tile uses pinActiveBg (#ced6f4) and pinActiveFg (#1e1e2c)
    const pillCells = frame.cells.filter((c) => c.style.bg === '#ced6f4' && c.style.fg === '#1e1e2c');
    expect(pillCells.map((c) => c.ch).join('')).toContain('Shopping');
    // Active composer uses accent border (#84c0fe)
    expect(frame.cells.some((c) => c.ch === '╭' && c.style.fg === '#84c0fe')).toBe(true);
    // No dashes between tabs in the unbroken tab strip
    expect(text).not.toMatch(/1 Chat ─ 2 Tasks/);
  });
});

describe('MT-71: compact avatar header and 120-wide tab labels', () => {
  it('uses a compact 3-row avatar header even on tall terminals (120x36, 140x40)', () => {
    for (const [cols, rows] of [[120, 36], [140, 40]] as const) {
      const m = base({ open: shop.id, cols, rows });
      const L = layout(m);
      const g = chatGeom(m, L.right!);
      expect(g.bigAvatar).toBe(false);
      expect(g.header.h).toBe(3);
      expect(g.tabs).toBe(L.right!.y + 3);
      const t = snap(m);
      expect(t).toContain('Shopping ★');
      expect(t).toContain('● connected');
      expect(t).toContain('Compact');
    }
  });

  it('shows all 8 tabs in full at 120 wide without overflow', () => {
    const m = base({ open: shop.id, cols: 120, rows: 36 });
    const tabLine = snap(m).split('\n')[4];
    expect(tabLine).not.toContain('›');
    expect(tabLine).not.toContain('‹');
    for (const label of ['1 Chat', '2 Side chats', '3 Tasks', '4 Routines', '5 Memory', '6 Skills', '7 Files', '8 Settings']) {
      expect(tabLine).toContain(label);
    }
  });

  it('shows all 9 tabs at 120 wide with Identity enabled and keeps the active tab full', () => {
    const m = base({ open: shop.id, cols: 120, rows: 36 });
    m.features.identity = true;
    const cases: [Model['view'], string][] = [
      ['chat', '1 Chat'],
      ['side-chats', '2 Side chats'],
      ['memory', '5 Memory'],
      ['settings', '8 Settings'],
      ['identity', '9 Identity'],
    ];
    for (const [v, activeLabel] of cases) {
      m.view = v;
      const tabLine = snap(m).split('\n')[4];
      expect(tabLine).not.toContain('›');
      expect(tabLine).not.toContain('‹');
      expect(tabLine).toContain(activeLabel);
      for (let n = 1; n <= 9; n++) expect(tabLine).toContain(`${n} `);
    }
  });
});
