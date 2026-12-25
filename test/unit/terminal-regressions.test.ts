import { describe, expect, it } from 'vitest';
import { wrapStyledInput } from '../../src/state/composer.js';
import { backspace, ed, insert, vertical } from '../../src/state/editor.js';
import { DEFAULT_CHAT } from '../../src/state/model.js';
import { act, confirm, currentChatGeom, reconcile, update } from '../../src/state/update.js';
import { InputParser, key, printable } from '../../src/term/input.js';
import type { Line } from '../../src/term/style.js';
import { renderMarkdown } from '../../src/ui/markdown.js';
import { helpLines } from '../../src/ui/overlays.js';
import { panelItems } from '../../src/ui/panels.js';
import { THEMES } from '../../src/ui/theme.js';
import { transcriptOf, view } from '../../src/ui/view.js';
import { lineWidth, wrap } from '../../src/ui/wrap.js';
import { agent, fakeCtx, msg, onlineModel, settle } from '../helpers/fixtures.js';

const bot = agent('Atlas');
const plain = (lines: Line[]) => lines.map((l) => l.map((s) => s.text).join(''));

const sizes = [{ cols: 80, rows: 24 }, { cols: 120, rows: 36 }, { cols: 50, rows: 14 }];
function session(size: typeof sizes[number]) {
  const m = onlineModel([bot], { open: bot.id, ...size });
  const ctx = fakeCtx(() => m, { mcpServers: [] });
  const press = (...ids: string[]) => {
    for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx);
  };
  const wheel = (action: 'wheelup' | 'wheeldown') => update(m, { type: 'mouse', action, x: m.cols - 6, y: 6, button: 0 }, ctx);
  return { m, ctx, press, wheel, screen: () => view(m).toText() };
}

describe.each(sizes)('overlay navigation at $cols x $rows', size => {
  it('keeps every MCP field, hint, cursor and validation feedback visible in both directions', async () => {
    const { m, ctx, press, screen } = session(size);
    act(m, 'mcp', ctx);
    await settle(ctx);
    press('n');
    const o = m.overlays.at(-1);
    if (o?.kind !== 'form') throw Error('expected MCP form');
    expect(o.fields).toHaveLength(16);
    for (const direction of ['tab', 'shift+tab']) {
      for (let i = 0; i < o.fields.length; i++) {
        const f = view(m);
        const active = o.fields[o.idx];
        const lines = f.toText().split('\n');
        expect(lines.slice(1, f.cursor!.y).join('\n')).toContain(active.label);
        expect(f.cursor!.y).toBeLessThan(lines.findIndex(l => l.includes('esc cancel')));
        expect(screen()).toContain('enter add');
        if (active.key === 'env') expect(screen()).toContain('write-only');
        press(direction);
      }
    }
    press('shift+tab', 'enter');
    expect(screen()).toContain('Timeout (s)');
    expect(screen()).toContain('A name is needed.');
    press('tab');
    update(m, { type: 'paste', text: '👩‍💻界e\u0301'.repeat(30) + 'Q' }, ctx);
    press('left');
    const f = view(m);
    expect(f.get(f.cursor!.x, f.cursor!.y)?.ch).toBe('Q');
  });

  it('flags hidden confirmation lines and suppresses the composer cursor', () => {
    const { m, screen } = session(size);
    m.overlays.push({ kind: 'confirm', danger: true, title: 'Apply changes?', body: 'details\n'.repeat(50), yes() {}, inspect() {} });
    expect(screen()).toContain('more lines · i inspect full details');
    expect(screen()).toContain('y yes · n no · esc cancel');
    expect(view(m).cursor).toBeNull();
  });

  it('inspects a long generic confirmation without acting, then returns to the same choice', () => {
    const { m, press, wheel, screen } = session(size);
    let accepted = false;
    confirm(m, 'Apply changes?', `First\n${'details\n'.repeat(50)}Final change`, () => { accepted = true; }, true);
    expect(screen()).toContain('i inspect full details');
    press('i');
    expect(screen()).toContain('First');
    press('end', 'pagedown', 'down');
    expect(screen()).toContain('Final change');
    press('up');
    expect(screen()).not.toContain('Final change');
    press('G');
    wheel('wheeldown');
    wheel('wheelup');
    expect(screen()).not.toContain('Final change');
    press('home', 'pageup');
    expect(screen()).toContain('First');
    press('escape', 'enter');
    expect(screen()).toContain('y yes · n no · esc cancel');
    press('n');
    expect(accepted).toBe(false);
    expect(m.overlays).toEqual([]);
  });

  it('scrolls immediately back from the end of Help, including after a resize', () => {
    const { m, press, wheel, screen } = session(size);
    m.cfg.mouse = false;
    press('f1', 'end');
    expect(screen()).toContain('termbot server logs');
    press('pagedown', 'up');
    expect(screen()).not.toContain('termbot server logs');
    press('G');
    m.rows += 4;
    wheel('wheelup');
    expect(screen()).not.toContain('termbot server logs');
    press('pageup', 'home');
    expect(screen()).toContain('Main screen');
  });

  it('keeps the failure, diagnostics and recovery keys visible even on the first connection', () => {
    const { m, screen } = session(size);
    m.firstRun = true;
    m.conn = { state: 'offline', error: 'Connection refused. '.repeat(20), attempt: 2, everOnline: false, url: 'https://example.test' };
    const text = screen();
    for (const value of ['Welcome to termBot', 'https://example.test', 'Connection refused', 'termbot doctor', 'termbot server logs', 'r retry now · s server URL · q quit']) {
      expect(text).toContain(value);
    }
    expect(text).not.toContain('npm install');
  });

  it('labels the two memory limits separately and keeps selected text legible', () => {
    const { m, screen } = session(size);
    m.view = 'memory'; m.focus = 'chat'; m.theme = THEMES.contrast;
    m.panels.memory = [{ id: 'note', content: 'Legible', agentId: bot.id, createdAt: m.now }];
    m.panels.memBudget = {
      agentId: bot.id, entries: 1, promptChars: 200, promptCap: 1000, promptPercent: 20, omittedCount: 1,
      mdLines: 91, mdLineCap: 100, mdBytes: 200, mdByteCap: 1000, mdPercent: 91, status: 'warn',
    };
    expect(screen()).toContain('Prompt 20%');
    expect(screen()).toContain('MEMORY.md 91%');
    const selected = view(m).cells.filter(c => c.style.bg === m.theme.selBg && c.style.fg === m.theme.selFg);
    expect(selected.map(c => c.ch).join('')).toContain('Legible');
  });

  it('does not advertise unsupported shortcuts or assume unreported embeddings are local', () => {
    const { m } = session(size);
    m.view = 'settings'; m.focus = 'chat';
    m.panels.memSettings = { recall: true };
    expect(panelItems(m).some(row => row.key.startsWith(':mem-'))).toBe(false);
    const help = () => helpLines(m, Math.min(86, size.cols - 8));
    expect(plain(help()).join(' ')).not.toMatch(/Usage and caps|Undo a selected|Shared tables|1–9/);
    Object.assign(m.features, { hybridMemory: true, identity: true, sharedTables: true, usage: true });
    expect(plain(help()).join(' ')).toContain('Undo a selected');
    expect(help().every(l => lineWidth(l) <= size.cols - 8)).toBe(true);
    expect(plain(help()).join('')).not.toContain('…');
  });

  it('keeps composing while paused and distinguishes the global switch', () => {
    const { m, press, screen } = session(size);
    m.features.usage = true;
    m.pause = { all: false, bots: [bot.id] };
    expect(screen()).toContain('paused · esc then P');
    press('P');
    expect(m.input.text).toBe('P');
    m.pause.all = true;
    expect(screen()).toContain('U then P');
    expect(screen()).not.toContain('P resumes');
  });

  it('does not cover the last visible row when paging, and follows new output after End', () => {
    const lines = Array.from({ length: 90 }, (_, i) => `row-${i}`);
    const user = msg(bot, 'user', lines.join('\n'));
    const m = onlineModel([bot], { ...size, open: bot.id, messages: { [bot.id]: [user] } });
    const ctx = fakeCtx(() => m);
    reconcile(m);
    update(m, { type: 'key', key: key('pageup') }, ctx);
    const body = currentChatGeom(m)!.body;
    const page = view(m).toText().split('\n');
    expect(page.slice(body.y, body.y + body.h).filter(l => l.includes('row-'))).toHaveLength(body.h);
    expect(page.join('\n')).toContain('end to jump down');
    update(m, { type: 'key', key: key('end') }, ctx);
    user.content += '\nrow-90';
    reconcile(m);
    expect(view(m).toText()).toContain('row-90');
    expect(view(m).toText()).not.toContain('end to jump down');
  });
});

it.each(sizes.slice(0, 2))('Ctrl+G opens and closes the advertised tool pane at $cols x $rows', size => {
  const { m, press, screen } = session(size);
  expect(screen()).toContain('F1 help');
  expect(screen()).toContain('^k commands');
  expect(screen()).toContain('^g attach pane');
  press('ctrl+g');
  expect(screen()).toContain('Attach pane');
  expect(screen()).toContain('Message Atlas');
  expect(screen()).not.toContain('wider terminal');
  press('ctrl+g');
  expect(screen()).not.toContain('Attach pane');
  m.focus = 'chat';
  expect(screen()).toContain('? help');
  expect(screen()).toContain('^g attach pane');
  press('?');
  expect(screen()).toContain('Keyboard shortcuts');
  press('end');
  expect(screen()).toContain('termbot doctor');
  press('escape');
  m.cols = 50;
  expect(screen()).not.toContain('^g attach pane');
  press('ctrl+g');
  expect(screen()).toContain('70 chat columns');
  expect(screen()).not.toContain('130 columns');
});

it('shows the full-output shortcut only for the selected tool in transcript focus', () => {
  const content = 'many lines\n'.repeat(50) + 'final result';
  const tool = msg(bot, 'tool', content, { name: 'build' });
  const m = onlineModel([bot], { ...sizes[0], open: bot.id, messages: { [bot.id]: [tool] } });
  const ctx = fakeCtx(() => m);
  const pages: string[] = [];
  ctx.page = async text => { pages.push(text); };
  const parser = new InputParser();
  const type = (s: string) => { for (const e of parser.feed(s)) update(m, e, ctx); };
  type('\x07');
  expect(view(m).toText()).toContain('transcript: [ ] then ^o');
  expect(view(m).toText()).not.toContain('^o full output');
  type('\x1b[Z[');
  expect(view(m).toText()).toContain('^o full output');
  type('\x0f');
  expect(pages).toEqual([content]);
  type('\t');
  expect(view(m).toText()).not.toContain('^o full output');
  tool.meta = { fullOutput: 'build.log' };
  type('\x1b[Z');
  expect(view(m).toText()).toContain('full output: 7 Files');
  expect(view(m).toText()).not.toContain('^o full output');
});

it('opens MCP logs at the bottom and scrolls back on the first wheel tick', async () => {
  const m = onlineModel([bot], { ...sizes[0], open: bot.id });
  const ctx = fakeCtx(() => m, {
    mcpServers: [{ id: 'local', name: 'Demo', enabled: true, tools: [] }],
    mcpLogs: { log: 'early\n'.repeat(50) + 'latest line' },
  });
  act(m, 'mcp', ctx);
  await settle(ctx);
  update(m, { type: 'key', key: printable('l') }, ctx);
  await settle(ctx);
  expect(view(m).toText()).toContain('latest line');
  update(m, { type: 'mouse', action: 'wheelup', button: 64, x: 8, y: 8 }, ctx);
  expect(view(m).toText()).not.toContain('latest line');
});

it('keeps the sidebar scrolled through repaint without switching the open chat', () => {
  const agents = Array.from({ length: 30 }, (_, i) => agent(`Worker-${String(i).padStart(2, '0')}`));
  const m = onlineModel(agents, { ...sizes[1], open: agents[0].id });
  const ctx = fakeCtx(() => m);
  for (const focus of ['input', 'bots'] as const) {
    m.focus = focus;
    m.botScroll = 0;
    reconcile(m);
    const sidebar = () => view(m).toText().split('\n').map(l => l.slice(0, 38)).join('\n');
    expect(sidebar()).toContain('Worker-00');
    update(m, { type: 'mouse', action: 'wheeldown', x: 4, y: 6, button: 65 }, ctx);
    reconcile(m);
    reconcile(m);
    expect(sidebar()).not.toContain('Worker-00');
    expect(m.openId).toBe(agents[0].id);
    expect(m.focus).toBe(focus);
    if (focus === 'input') expect(m.botCursor).toBe(agents[0].id);
    else expect(sidebar()).toContain(agents.find(a => a.id === m.botCursor)!.name);
    update(m, { type: 'mouse', action: 'wheelup', x: 4, y: 6, button: 64 }, ctx);
    reconcile(m);
    expect(sidebar()).toContain('Worker-00');
  }
  expect(ctx.calls).toEqual([]);
});

it('follows a new bot selection after manually scrolling an unfocused sidebar', () => {
  const agents = Array.from({ length: 30 }, (_, i) => agent(`Worker-${i}`));
  const m = onlineModel(agents, { ...sizes[1], open: agents[0].id });
  const ctx = fakeCtx(() => m);
  update(m, { type: 'mouse', action: 'wheeldown', x: 4, y: 6, button: 65 }, ctx);
  reconcile(m);
  expect(view(m).toText()).not.toContain('Worker-29');
  act(m, `open:${agents[29].id}`, ctx);
  reconcile(m);
  const sidebar = view(m).toText().split('\n').map(l => l.slice(0, 38)).join('\n');
  expect(sidebar).toContain('Worker-29');
});

it('scrolls the open file with wheel and keyboard and reverses immediately at the end', () => {
  const { m, press, wheel, screen } = session(sizes[0]);
  m.view = 'files'; m.focus = 'chat';
  const content = 'file start\n' + 'long line '.repeat(180) + '\nfile end';
  m.panels.files = { type: 'file', path: 'notes.md', size: content.length, content, truncated: false, binary: false };
  expect(screen()).toContain('file start');
  wheel('wheeldown');
  expect(screen()).not.toContain('file start');
  for (let i = 0; i < 15; i++) wheel('wheeldown');
  expect(screen()).toContain('file end');
  press('up');
  expect(screen()).not.toContain('file end');
  press('down', 'down');
  expect(screen()).toContain('file end');
  wheel('wheelup');
  expect(screen()).not.toContain('file end');
});

it('moves by word with Alt+B/F in the composer, palette and form without interpreting Escape', () => {
  const { m, ctx, screen } = session(sizes[0]);
  const parser = new InputParser();
  const type = (s: string) => { for (const e of parser.feed(s)) update(m, e, ctx); };
  type('red blue\x1bb!\x1bf?');
  expect(m.input.text).toBe('red !blue?');
  expect(m.focus).toBe('input');
  type('\x0bgo to files\x1bb!\x1bf?');
  expect(screen()).toContain('go to !files?');
  type('\x03\x18pick image\x1bb!\x1bf?');
  expect(screen()).toContain('pick !image?');
  expect(ctx.calls).toEqual([]);
});

it('shows a link without claiming a copy when opening over SSH', async () => {
  const { m, ctx, press, screen } = session(sizes[0]);
  ctx.host = { display: false, ssh: true };
  m.features.takeover = true;
  m.takeovers = [{ id: 'one', agentId: bot.id, status: 'pending', reason: 'Preview', url: '', createdAt: m.now, liveUrl: '/takeover/one' }];
  press('ctrl+p', 'enter', 'o');
  await settle(ctx);
  expect(screen()).toContain('y copy');
  expect(screen()).not.toMatch(/Copied|Copy requested/);
  expect(ctx.copied).toEqual([]);
  press('y');
  expect(ctx.copied).toEqual(['http://127.0.0.1:7777/takeover/one']);
});

describe('settled transcripts', () => {
  it('refreshes same-id edits and late recalled notes, including edits during a prepend', () => {
    const user = msg(bot, 'user', 'Blue');
    const reply = msg(bot, 'assistant', 'Blue', { meta: { replyTo: { preview: 'first' } } });
    const m = onlineModel([bot], { open: bot.id, messages: { [bot.id]: [user, reply] } });
    const th = m.threads[user.threadId];
    m.chat[user.threadId] = DEFAULT_CHAT();
    m.chat[user.threadId].expanded[user.id] = true;
    const screen = () => view(m).toText();
    expect(screen()).toContain('Blue');
    user.content = 'Lime';
    th.messages[1] = { ...reply, content: 'Mint' };
    expect(screen()).toContain('Lime');
    expect(screen()).not.toContain('Blue');
    expect(transcriptOf(m, bot.id, 70).blocks.map(b => b.text)).toEqual(['Lime', 'Mint']);
    expect(screen()).not.toContain('Recalled');
    const note = { id: 'n', content: 'azure', matchKind: 'semantic' };
    user.meta = { recalled: [note] };
    expect(screen()).toContain('Recalled 1 note');
    expect(screen()).toContain('azure');
    note.content = 'green';
    expect(screen()).toContain('green');
    reply.meta!.replyTo.preview = 'other';
    th.messages = [msg(bot, 'user', 'Before'), ...th.messages];
    expect(screen()).toContain('other');
    expect(screen()).not.toContain('"first"');
  });
});

describe('bracketed paste across terminal reads', () => {
  const start = '\x1b[200~', end = '\x1b[201~';
  for (let split = 1; split < end.length; split++) {
    it(`retains ${split} bytes of the closing delimiter through an ESC timeout`, () => {
      const p = new InputParser();
      expect(p.feed(start.slice(0, split), 0)).toEqual([]);
      expect(p.feed(start.slice(split) + 'a\r', 1)).toEqual([]);
      expect(p.feed('\nb' + end.slice(0, split), 2)).toEqual([]);
      expect(p.pending).toBe(false);
      expect(p.flush()).toEqual([]);
      expect(p.feed(end.slice(split) + 'x\r', 500)).toEqual([
        { type: 'paste', text: 'a\nb' }, { type: 'key', key: printable('x') }, { type: 'key', key: key('enter') },
      ]);
      expect(p.feed('\x1b[A')).toEqual([{ type: 'key', key: key('up') }]);
    });
  }

  it('keeps false delimiter prefixes in the payload and handles consecutive pastes one character at a time', () => {
    const p = new InputParser();
    const text = 'a\x1b[20X👩‍💻\x1b';
    const input = start + text + end + start + end + 'q';
    expect([...input].flatMap((ch, i) => p.feed(ch, i))).toEqual([
      { type: 'paste', text }, { type: 'paste', text: '' }, { type: 'key', key: printable('q') },
    ]);
  });
});

describe('editor and composer columns', () => {
  it('moves by cells, stopping before a split cluster and editing a whole grapheme', () => {
    for (const g of ['👋', '👩‍💻', '🇬🇧', '界']) {
      const text = `${g}x\na`;
      expect(insert(vertical(ed(text), -1)!, '!').text).toBe(`!${text}`);
      const down = vertical({ text: `ab\n${g}x`, cursor: 2 }, 1)!;
      expect(down.cursor).toBe(3 + g.length);
      expect(backspace(down).text).toBe('ab\nx');
    }
    expect(vertical(ed('abcdef\n👩‍💻e\u0301'), -1)?.cursor).toBe(3);
    expect(vertical(ed('abcdef\n\t'), -1)?.cursor).toBe(4);
    expect(vertical(ed('\na'), -1)?.cursor).toBe(0);
    expect(vertical({ text: '\na', cursor: 0 }, 1)?.cursor).toBe(1);
    expect(backspace(ed('X' + 'a' + '\u0301'.repeat(40))).text).toBe('X');
  });

  it('wraps ZWJ, combining marks and tabs using the same columns as the cursor', () => {
    const text = 'a👩‍💻e\u0301!\n\tQ';
    const styled = wrapStyledInput(text, text.length, 4, [], THEMES.navy);
    expect(plain(styled.lines)).toEqual(['a👩‍💻e\u0301', '!', '    ', 'Q']);
    expect(styled.cursor).toEqual({ x: 1, y: 3 });
    const m = onlineModel([bot], { open: bot.id, cols: 50, rows: 14 });
    m.input = { text, cursor: text.indexOf('!') };
    const f = view(m);
    expect(f.get(f.cursor!.x, f.cursor!.y)?.ch).toBe('!');
  });
});

describe('indentation on hard lines', () => {
  it('keeps indentation in highlighted fences and does not leak it to soft wraps or prefixes', () => {
    const md = renderMarkdown('```python\nif ready:\n\tprint(42)\n```', 40, { theme: THEMES.navy });
    expect(plain(md.lines).map((s) => s.trimEnd())).toContain('     print(42)');
    const prefix = [{ text: '> ' }];
    const lines = wrap([{ text: '  child\n\tindented text' }], 12, prefix);
    expect(plain(lines)).toEqual(['>   child', '      indent', '  ed text']);
    expect(prefix).toEqual([{ text: '> ' }]);
    expect(lines.every((l) => lineWidth(l) <= 12)).toBe(true);
  });

  it('shows YAML nesting at the same relative columns in a user bubble and a file', () => {
    const content = 'root:\n  child:\n\tleaf';
    const m = onlineModel([bot], { open: bot.id, messages: { [bot.id]: [msg(bot, 'user', content)] } });
    const check = () => {
      const rows = view(m).toText().split('\n');
      const x = (s: string) => rows.find((r) => r.includes(s))!.indexOf(s);
      expect(x('child:') - x('root:')).toBe(2);
      expect(x('leaf') - x('root:')).toBe(4);
    };
    check();
    m.view = 'files'; m.focus = 'chat';
    m.panels.files = { type: 'file', path: 'sample.yaml', content, size: content.length, truncated: false, binary: false };
    check();
  });
});
