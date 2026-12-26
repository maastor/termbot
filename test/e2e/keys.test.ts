/** Every keymap action, every screen and overlay, driven with real keystrokes in a pty. */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEYS, type Pty } from '../harness/pty.js';
import { serverAvailable } from '../harness/server.js';
import { launch, sleep, type Launch } from './env.js';

const run = serverAvailable() ? describe : describe.skip;

run('e2e: keymap and screens', () => {
  let L: Launch; let p: Pty;
  const open = async (name: string) => {
    await p.keys(KEYS.esc, KEYS.esc);
    await p.keys('/'); await p.type(name); await p.keys(KEYS.enter);
    await p.waitFor(`Message ${name}`);
  };
  const idle = (name: string) => p.waitGone(new RegExp(`${name} is thinking|working · \\^c`), 15_000);
  beforeAll(async () => {
    L = await launch({ agents: [{ name: 'Shopping', avatar: '🛍️', title: 'Finds the best price' }, { name: 'Research', avatar: '🔭' }, { name: 'Writer' }], pty: { env: { PAGER: 'true', EDITOR: 'true', VISUAL: 'true' } } });
    p = L.pty;
    await p.waitFor('Shopping');
  });
  afterAll(async () => { await L?.done(); });

  it('bots list: j/k, arrows, g/G, enter opens, esc returns', async () => {
    await p.waitFor('Writer');
    await p.keys('G'); await sleep(150);
    await p.keys(KEYS.enter);
    const s = await p.waitFor(/Message \w+/);
    expect(s).toMatch(/Message (Writer|Shopping|Research|Grok)/);
    await p.keys(KEYS.esc);
    await p.waitFor('enter open');
    await p.keys('g', 'j', 'k', KEYS.down, KEYS.up);
  });

  it('/ filter narrows the list and esc clears it', async () => {
    await p.keys('/'); await p.type('resea');
    const s = await p.waitFor('resea');
    const left = s.split('\n').map((l) => l.slice(0, 46)).join('\n');
    expect(left).toContain('Research');
    expect(left).not.toContain('Writer');
    await p.keys(KEYS.esc);
    await p.waitFor('Writer');
  });

  it('send, stream and render markdown; user bubble right-aligned; history with ↑', async () => {
    await open('Shopping');
    await p.type('hello **world**');
    await p.keys(KEYS.enter);
    await p.waitFor(/Shopping\s+\d+:\d+/);
    await idle('Shopping');
    const s = p.screen();
    const line = s.split('\n').find((l) => l.includes('hello **world**'))!;
    expect(line.indexOf('hello')).toBeGreaterThan(60);
    await p.keys(KEYS.up);
    await p.waitFor(/│ hello \*\*world\*\*/);
    await p.keys(KEYS.ctrl('c'));
  });

  it('^j and alt+enter insert new lines; bracketed paste stays text', async () => {
    await p.type('line one'); await p.keys(KEYS.ctrl('j')); await p.type('line two');
    await p.keys(KEYS.alt('\r')); await p.type('three');
    const s = await p.waitFor('three');
    expect(s).toMatch(/line one[\s\S]*line two[\s\S]*three/);
    await p.keys(KEYS.paste(' pasted ? text'));
    await p.waitFor('pasted ? text');
    expect(p.screen()).not.toContain('Keyboard shortcuts');
    await p.keys(KEYS.ctrl('c'));
    await p.waitGone('pasted ? text');
  });

  it('stop: ^c stops a running reply and says so', async () => {
    await p.type('run: sleep 5'); await p.keys(KEYS.enter);
    await p.waitFor(/working · \^c/);
    await p.keys(KEYS.ctrl('c'));
    await p.waitFor('Stopped');
    await idle('Shopping');
  });

  it('approvals: ^p lists pending; Enter focuses the card for y or n', async () => {
    const { shellApproval } = await L.api('GET', '/api/settings');
    await L.api('PUT', '/api/settings', { shellApproval: 'always' });
    try {
      await p.type('run: echo approve-me'); await p.keys(KEYS.enter);
      await p.waitFor('Approval needed', 15_000);
      await p.keys(KEYS.ctrl('p'));
      await p.waitFor('wants to use');
      expect(p.screen()).toContain('echo approve-me');
      await p.keys(KEYS.enter);
      await p.waitFor('n deny');
      await p.keys('y');
      await p.waitGone('Approval needed');
      await p.waitFor('exit_code: 0', 15_000);
      await idle('Shopping');
      await p.type('run: echo decline-me'); await p.keys(KEYS.enter);
      await p.waitFor('Approval needed', 15_000);
      await p.keys(KEYS.ctrl('p'), KEYS.enter);
      await p.waitFor('n deny');
      await p.keys('n');
      await p.waitFor(/denied/i, 15_000);
      await idle('Shopping');
    } finally {
      await L.api('PUT', '/api/settings', { shellApproval });
    }
  });

  it('chat focus: [ ] select blocks, enter expands a tool card, y copies (OSC 52), Y copies last reply', async () => {
    await p.keys(KEYS.tab, KEYS.tab); // input → bots → chat
    await sleep(200);
    await p.keys('[');
    await sleep(150);
    await p.keys('[', '[');
    const before = p.raw.length;
    await p.keys('y');
    await sleep(200);
    expect(p.raw.slice(before)).toContain('\x1b]52;c;');
    await p.keys(KEYS.enter);
    await sleep(200);
    const b2 = p.raw.length;
    await p.keys('Y');
    await sleep(200);
    expect(p.raw.slice(b2)).toContain('\x1b]52;c;');
  });

  it('chat scrolling: pgup shows the more-lines indicator; end jumps down; ^u ^d g G', async () => {
    for (let i = 0; i < 3; i++) { await p.keys('i'); await p.type(`filler message number ${i} `.repeat(6)); await p.keys(KEYS.enter); await idle('Shopping'); }
    await p.keys(KEYS.tab, KEYS.tab);
    await p.keys(KEYS.pgup);
    await p.waitFor(/more lines? · end to jump down/);
    await p.keys(KEYS.end);
    await p.waitGone(/more lines? · end to jump down/);
    await p.keys(KEYS.ctrl('u'));
    await p.waitFor(/more lines?/);
    await p.keys(KEYS.ctrl('d'), 'G');
    await p.waitGone(/more lines?/);
    await p.keys('g');
    await sleep(200);
    await p.keys('G', 'k', 'j', ' ');
  });

  it('R retries the last message; i focuses the composer', async () => {
    await p.keys('R');
    await p.waitFor(/thinking|working/);
    await idle('Shopping');
    await p.keys('i');
    await p.type('x');
    await p.waitFor('│ x');
    await p.keys(KEYS.backspace);
  });

  it('^r fills the composer with a run: command for the selected code block', async () => {
    await p.type('run: echo hi'); // the mock replies with the tool output in a fenced block
    await p.keys(KEYS.enter);
    await p.waitFor('exit_code: 0', 15_000);
    await idle('Shopping');
    await p.keys(KEYS.ctrl('r'));
    await p.waitFor('Review the command');
    await p.waitFor(/│ run: exit_code: 0/);
    await p.keys(KEYS.ctrl('c'));
    await p.waitGone(/│ run: exit_code/);
  });

  it('^o opens the pager / editor and returns cleanly', async () => {
    await p.keys(KEYS.ctrl('o'));
    await sleep(500);
    await p.waitFor('Message Shopping');
    await p.keys(KEYS.tab, KEYS.tab, KEYS.ctrl('o'));
    await sleep(500);
    await p.waitFor('Message Shopping');
    await p.keys('i');
  });

  it('^x attach image: asks for a path, attaches a PNG, rejects a non-image', async () => {
    const png = path.join(L.home, 'shot.png');
    fs.writeFileSync(png, Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex'));
    await p.keys(KEYS.ctrl('x'));
    await p.waitFor(/image|path/i);
    await p.type(png); await p.keys(KEYS.enter);
    await p.waitFor('Attached shot.png');
    await p.keys(KEYS.ctrl('x'));
    await p.type(path.join(L.home, 'config.json')); await p.keys(KEYS.enter);
    await p.waitFor(/not an image|PNG|JPEG/i);
    await p.keys(KEYS.esc);
  });

  it('? help, : and ^k palette (fuzzy, runs a command), esc closes', async () => {
    await p.keys(KEYS.esc, '?');
    await p.waitFor('Keyboard shortcuts');
    await p.keys(KEYS.down, KEYS.pgdn);
    await p.keys(KEYS.esc);
    await p.waitGone('Keyboard shortcuts');
    await p.keys(':');
    await p.waitFor('Commands');
    await p.keys(KEYS.esc, KEYS.ctrl('k'));
    await p.type('go to mem');
    await p.waitFor('Go to Memory');
    await p.keys(KEYS.enter);
    await p.waitFor(/Memory/);
    await p.keys(KEYS.esc);
  });

  it('^k palette "res" ranks prefix and substring ahead of scattered subsequences and runs top match', async () => {
    await p.keys(KEYS.esc, KEYS.esc, KEYS.ctrl('k'));
    await p.waitFor('Commands');
    await p.type('res');
    const s = await p.waitFor('Backups & restore');
    const lines = s.split('\n');
    const lineOf = (needle: string) => lines.findIndex((l) => l.includes(needle));
    const researchRow = lineOf('Research');
    const backupsRow = lineOf('Backups & restore');
    const tracesRow = lineOf('Run traces');
    const scatteredRow = lineOf('Remember something');
    expect(researchRow).toBeGreaterThan(-1);
    expect(backupsRow).toBeGreaterThan(researchRow);
    expect(tracesRow).toBeGreaterThan(backupsRow);
    if (scatteredRow !== -1) expect(scatteredRow).toBeGreaterThan(tracesRow);
    await p.keys(KEYS.enter);
    await p.waitFor('Message Research');
    await p.keys(KEYS.esc);
  });

  it('1–9 switch views: chat, side chats, tasks, routines, memory (add), skills, files, settings, identity', async () => {
    await open('Shopping');
    await p.keys(KEYS.esc);
    await p.keys('2'); await p.waitFor(/Side chats/);
    await p.keys('3'); await p.waitFor(/Tasks/);
    await p.keys('4'); await p.waitFor(/Routines/);
    await p.keys('5'); await p.waitFor(/Memory/);
    await p.keys('n'); await p.waitFor(/Remember|memory/i);
    await p.type('Max likes flat whites'); await p.keys(KEYS.enter);
    await p.waitFor('flat whites');
    await p.keys('6'); await p.waitFor(/Skills/);
    await p.keys('7'); await p.waitFor(/Files/);
    await p.keys('8'); await p.waitFor(/mock/);
    await p.keys('9'); await p.waitFor(/Identity/);
    await p.keys('1'); await p.waitFor('Message Shopping');
  });

  it('m opens model settings: model, context window and effort (disabled on this server)', async () => {
    await open('Shopping');
    await p.keys(KEYS.alt('m')); // global; `m` in chat focus is covered by the unit tests
    await sleep(250); // a cold run-settings fetch shows a loading toast; press again once it completes
    if (!p.screen().includes('Shopping: model settings')) await p.keys(KEYS.alt('m'));
    await p.waitFor('Shopping: model settings');
    const s = p.screen();
    expect(s).toMatch(/Model\s+mock/);
    expect(s).toMatch(/Context\s+\d+k/);
    // older servers: "needs a newer Maestro"; layered servers: the mock model has no effort levels
    expect(s).toMatch(/needs a newer Maestro|mock has no effort setting/);
    await p.keys(KEYS.down, KEYS.enter); // Context
    const picker = await p.waitFor('Context window for');
    const perBot = picker.includes('Context window for Shopping');
    const agents = await L.api<{ id: string; name: string }[]>('GET', '/api/agents');
    const shopping = agents.find((a) => a.name === 'Shopping')!;
    const settings = () => L.api('GET', `/api/agents/${shopping.id}/llm`);
    await p.keys(KEYS.down, KEYS.down, KEYS.down, KEYS.enter); // 32k
    await p.waitFor(perBot ? 'Saved for Shopping: context 32k' : '(all bots): context 32k tokens');
    await p.waitFor(/Context\s+32k/);
    if (perBot) expect((await settings()).override.contextWindow).toBe(32_000);
    // Saving returns to the model menu with Context still selected.
    await p.keys(KEYS.enter);
    await p.waitFor(/32k tokens\s+current/);
    await p.keys(KEYS.home, KEYS.enter);
    await p.waitFor(perBot ? 'Saved for Shopping: context auto' : '(all bots): context automatic');
    if (perBot) expect((await settings()).override.contextWindow).toBeUndefined();
    await p.keys(KEYS.esc);
  });

  it('pin, primary, section, new, edit, rename and delete a bot', async () => {
    await p.keys(KEYS.esc, KEYS.esc, '/'); await p.type('Writer'); await p.keys(KEYS.enter, KEYS.esc);
    await p.keys('p'); await p.waitFor('Pinned Writer');
    await p.keys('*'); await p.waitFor('★');
    await p.keys('s'); await p.waitFor('Move Writer to');
    await p.keys('G', KEYS.enter); await p.waitFor('Section name');
    await p.type('Writing'); await p.keys(KEYS.enter);
    await p.waitFor('WRITING');
    await p.keys('n'); await p.waitFor('New bot');
    // servers with bot identity offer templates first: Blank bot is the first row
    if (p.screen().includes('start from a template')) { await p.keys(KEYS.enter); await p.waitGone('start from a template'); await p.waitFor('New bot'); }
    await p.type('Temp Bot'); await p.keys(KEYS.enter);
    await p.waitFor('Temp Bot');
    await p.keys(KEYS.esc, '/'); await p.type('Temp Bot'); await p.keys(KEYS.enter, KEYS.esc);
    await p.keys('r'); await p.waitFor(/Rename/);
    await p.keys(KEYS.ctrl('u')); await p.type('Gone Soon'); await p.keys(KEYS.enter);
    await p.waitFor('Gone Soon');
    await p.keys('e'); await p.waitFor(/Edit/); await p.keys(KEYS.esc);
    await p.keys('x'); await p.waitFor(/Delete Gone Soon/);
    await p.keys('y');
    await p.waitFor(/Deleted|deleted/);
    const left = () => p.screen().split('\n').slice(1).map((l) => l.slice(0, 46)).join('\n');
    for (let i = 0; i < 40 && left().includes('Gone Soon'); i++) await sleep(100);
    expect(left()).not.toContain('Gone Soon');
  });

  it('tab / shift-tab cycle panes, ^t cycles themes, ^g toggles the attach pane', async () => {
    await p.keys(KEYS.tab, KEYS.shiftTab);
    await p.keys(KEYS.ctrl('t')); await p.waitFor(/light|Theme/i);
    await p.keys(KEYS.ctrl('t')); await p.keys(KEYS.ctrl('t'));
    await p.keys(KEYS.esc, '/'); await p.type('Shopping'); await p.keys(KEYS.enter);
    await p.keys(KEYS.ctrl('g'));
    await p.waitFor(/Attach|Tool output|Tasks/);
    await p.keys(KEYS.ctrl('g'));
  });

  it('mouse: click a bot row opens it; wheel scrolls the transcript', async () => {
    await p.keys(KEYS.esc);
    const rows = p.screen().split('\n');
    const y = rows.findIndex((r) => /\bResearch\b/.test(r));
    expect(y).toBeGreaterThan(0);
    p.send(KEYS.click(rows[y].indexOf('Research'), y));
    await p.waitFor('Message Research');
    await p.keys(KEYS.esc, '/'); await p.type('Shopping'); await p.keys(KEYS.enter);
    await p.waitFor('Message Shopping');
    p.send(KEYS.wheelUp(100, 20)); p.send(KEYS.wheelUp(100, 20)); p.send(KEYS.wheelUp(100, 20));
    await p.waitFor(/more lines?/);
  });

  it('^c twice quits and restores the terminal', async () => {
    await p.keys(KEYS.esc, KEYS.esc);
    await p.keys(KEYS.ctrl('c'));
    await p.waitFor(/again to quit/);
    await p.keys(KEYS.ctrl('c'));
    expect(await Promise.race([p.exited, sleep(4000).then(() => -1)])).toBe(0);
    expect(p.term.buffer.active.type).toBe('normal');
    expect(p.term.modes.mouseTrackingMode).toBe('none');
    expect(p.term.modes.bracketedPasteMode).toBe(false);
  });
});
