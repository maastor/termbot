import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { IdentityFile, IdentityView, Memory, Skill, Template } from '../../src/api/types.js';
import { key, type Key } from '../../src/term/input.js';
import { filteredCommands } from '../../src/state/commands.js';
import { loadAll, onEvent, update } from '../../src/state/update.js';
import type { Model } from '../../src/state/model.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, NOW, onlineModel, settle, type FakeCtx } from '../helpers/fixtures.js';

const A = agent('Shopping'), B = agent('Research');
const K = (id: string): Key => key(id.length > 1 ? id : id, {}, id.length === 1 ? id : undefined);

const file = (name: string, content: string, over: Partial<IdentityFile> = {}): IdentityFile => ({
  file: name, content, hash: `h-${name}-${content.length}`, exists: !!content, source: content ? 'bot' : 'none', path: `/data/agents/x/${name}`,
  title: { 'SOUL.md': 'Soul', 'AGENTS.md': 'Operating rules', 'TOOLS.md': 'Tool notes', 'USER.md': 'User' }[name] ?? name, purpose: `purpose of ${name}`, cap: 12000, required: name === 'SOUL.md', chars: content.length, ...over,
});
const IDENT: IdentityView = {
  agentId: A.id, files: [file('SOUL.md', 'You are a frugal shopper.'), file('AGENTS.md', ''), file('TOOLS.md', 'Use the browser.'), file('USER.md', 'Max, London', { source: 'shared' })],
  config: { workspace: 'own', disabledSharedSkills: [] }, workspaceDir: '/data/workspace/bots/x', prompt: { chars: 1689, truncated: false }, approval: 'soul',
};
const TEMPLATES: Template[] = [
  { id: 'assistant', name: 'Assistant', title: 'Personal assistant', description: 'general helper', avatar: '✨' },
  { id: 'coder', name: 'Coder', title: 'Writes and reviews code', description: 'coding', avatar: '💻' },
];
const mem = (id: string, content: string, type: Memory['type'], agentId: string | null): Memory => ({ id, content, type, agentId, createdAt: NOW - 3600_000, source: 'user' });
const MEMORIES: Memory[] = [
  mem('m1', 'Max prefers window seats', 'preference', null),
  mem('m2', 'Max lives in London', 'fact', null),
  mem('m3', 'Trip to Lisbon in March', 'workstream', A.id),
  mem('m4', 'Booked the dentist', 'journal', A.id),
];
const SKILLS: Skill[] = [
  { name: 'code-review', description: 'Review code', body: '# Code review', scope: 'shared', enabled: true },
  { name: 'web-research', description: 'Research the web', body: '# Research', scope: 'shared', enabled: false },
  { name: 'my-checklist', description: 'Shopping checklist', body: '# Checklist', scope: 'bot', enabled: true },
];

function setup(responses: Record<string, unknown> = {}, o: { identity?: boolean } = {}) {
  let m!: Model;
  m = onlineModel([A, B], { open: A.id, cols: 150 });
  m.focus = 'chat';
  const ctx = fakeCtx(() => m, { agents: [A, B], agentMessages: { messages: [], unread: {} }, identity: IDENT, botSkills: SKILLS, memory: MEMORIES, templates: TEMPLATES, prompt: { text: 'You are Shopping…', chars: 1689 }, ...responses });
  if (o.identity !== false) { m.features.identity = true; m.templates = TEMPLATES; }
  const press = (...ids: string[]) => { for (const id of ids) update(m, { type: 'key', key: K(id) }, ctx); };
  const screen = () => view(m).toText();
  const calls = (name: string) => ctx.calls.filter((c) => c.name === name);
  const top = () => m.overlays.at(-1) as never as { kind: string; title: string; items: { label: string; value: string; hint?: string }[]; pick: (v: string) => void; note?: string; text?: string; fields: { key: string }[]; submit: (v: Record<string, string>) => void; error?: string };
  return { m, ctx, press, screen, calls, top };
}
const open = async (t: ReturnType<typeof setup>, k: string) => { t.press(k); await settle(t.ctx); };

describe('feature detection', () => {
  it('turns identity on when /api/templates answers, and off (tab hidden, key explains) when it does not', async () => {
    const on = setup({}, { identity: false });
    expect(on.m.features.identity).toBe(false);
    loadAll(on.m, on.ctx); await settle(on.ctx);
    expect(on.m.features.identity).toBe(true);
    expect(on.screen()).toContain('8 Identity');
    expect(filteredCommands(on.m, 'identity').map((c) => c.label)).toEqual(expect.arrayContaining([expect.stringContaining('Identity')]));

    const off = setup({ templates: new ApiError(404, 'http_404', 'Not found') }, { identity: false });
    off.m.features.identity = true; // as if a previous server had it
    loadAll(off.m, off.ctx); await settle(off.ctx);
    expect(off.m.features.identity).toBe(false);
    expect(off.screen()).not.toContain('Identity');
    expect(filteredCommands(off.m, 'identity')).toEqual([]);
    off.press('8');
    expect(off.m.view).toBe('chat');
    expect(off.m.toast?.text).toMatch(/no bot identity files/);
    expect(off.calls('identity')).toEqual([]);
  });
});

describe('identity view', () => {
  it('lists the files with source, size, prompt and workspace rows', async () => {
    const t = setup();
    await open(t, '8');
    expect(t.m.view).toBe('identity');
    expect(t.calls('identity')[0].args[0]).toBe(A.id);
    const s = t.screen();
    expect(s).toContain('8 Identity');
    expect(s).toContain('SOUL.md'); expect(s).toContain('25 / 12,000 chars');
    expect(s).toMatch(/AGENTS\.md\s+Operating rules\s+not set/);
    expect(s).toMatch(/USER\.md\s+User\s+shared with every bot/);
    expect(s).toContain('System prompt'); expect(s).toContain('1,689 chars');
    expect(s).toMatch(/Workspace\s+its own folder/);
  });

  it('e edits in $EDITOR and saves with the file hash as baseHash; no change = no request', async () => {
    const t = setup();
    await open(t, '8');
    t.ctx.edit = async (text) => { expect(text).toBe('You are a frugal shopper.'); return 'You are a frugal, friendly shopper.'; };
    t.press('e'); await settle(t.ctx);
    expect(t.calls('putIdentity')[0].args).toEqual([A.id, 'SOUL.md', 'You are a frugal, friendly shopper.', IDENT.files[0].hash]);
    expect(t.m.toast?.text).toBe('SOUL.md saved.');
    t.ctx.edit = async (text) => text; // unchanged
    t.press('e'); await settle(t.ctx);
    expect(t.calls('putIdentity')).toHaveLength(1);
    expect(t.m.toast?.text).toBe('No changes.');
    t.ctx.edit = async () => null; // $EDITOR cancelled
    t.press('e'); await settle(t.ctx);
    expect(t.calls('putIdentity')).toHaveLength(1);
  });

  const conflict = () => new ApiError(409, 'conflict', 'The file changed since you opened it.', { code: 'conflict', current: { hash: 'server-hash', content: 'The bot rewrote this.' } });

  it('on a 409 conflict it never overwrites silently: mine / theirs / merge', async () => {
    let fail = true;
    const t = setup({ putIdentity: (_id: string, f: string) => { if (fail) return conflict(); return file(f, 'ok'); } });
    await open(t, '8');
    t.ctx.edit = async () => 'My version';
    t.press('e'); await settle(t.ctx);
    let o = t.top();
    expect(o.kind).toBe('picker');
    expect(o.title).toMatch(/SOUL\.md changed on the server/);
    expect(o.items.map((i) => i.value)).toEqual(['merge', 'mine', 'theirs']);
    expect(t.ctx.copied).toContain('My version'); // the edit is never lost
    // keep mine: the same text again, now against the server's hash
    fail = false;
    o.pick('mine'); await settle(t.ctx);
    expect(t.calls('putIdentity').at(-1)!.args).toEqual([A.id, 'SOUL.md', 'My version', 'server-hash']);

    // theirs: nothing more is written
    fail = true; t.m.overlays.length = 0;
    t.press('e'); await settle(t.ctx);
    const before = t.calls('putIdentity').length;
    t.top().pick('theirs'); await settle(t.ctx);
    expect(t.calls('putIdentity')).toHaveLength(before);
    expect(t.m.toast?.text).toMatch(/Loaded theirs/);

    // merge: both versions in the editor with markers, saved against the server's hash
    t.m.overlays.length = 0;
    t.press('e'); await settle(t.ctx);
    fail = false;
    let seen = '';
    t.ctx.edit = async (text) => { seen = text; return 'Merged'; };
    t.top().pick('merge'); await settle(t.ctx);
    expect(seen).toBe('<<<<<<< mine\nMy version\n=======\nThe bot rewrote this.\n>>>>>>> theirs\n');
    expect(t.calls('putIdentity').at(-1)!.args).toEqual([A.id, 'SOUL.md', 'Merged', 'server-hash']);
    o = t.top();
  });

  it('reports a 413 (over 64 KB) plainly', async () => {
    const t = setup({ putIdentity: new ApiError(413, 'too_large', 'too big') });
    await open(t, '8');
    t.ctx.edit = async () => 'x';
    t.press('e'); await settle(t.ctx);
    expect(t.m.toast?.text).toMatch(/over the 64 KB limit/);
  });

  it('x removes an optional file after confirming, and refuses SOUL.md and files that do not exist', async () => {
    const t = setup();
    await open(t, '8');
    t.press('x');
    expect(t.m.toast?.text).toMatch(/SOUL\.md can't be deleted/);
    expect(t.m.overlays).toHaveLength(0);
    t.press('down', 'x');
    expect(t.m.toast?.text).toMatch(/doesn't exist yet/);
    t.press('down', 'x'); // TOOLS.md
    expect(t.m.overlays.at(-1)?.kind).toBe('confirm');
    (t.m.overlays.at(-1) as { yes: () => void }).yes(); await settle(t.ctx);
    expect(t.calls('deleteIdentity')[0].args).toEqual([A.id, 'TOOLS.md']);
  });

  it('the prompt row shows the exact system prompt; the workspace row flips own/shared', async () => {
    const t = setup();
    await open(t, '8');
    t.press('p'); await settle(t.ctx);
    let o = t.top();
    expect(o.kind).toBe('detail');
    expect(o.title).toMatch(/System prompt · 1,689 chars/);
    expect(o.text).toBe('You are Shopping…');
    t.m.overlays.length = 0;
    t.press('down', 'down', 'down', 'down', 'down', 'enter'); await settle(t.ctx); // → Workspace row
    expect(t.calls('patchAgentConfig')[0].args).toEqual([A.id, { workspace: 'shared' }]);
    o = t.top();
  });

  it('reloads when the bot edits its own files (identity_changed over SSE)', async () => {
    const t = setup();
    await open(t, '8');
    const n = t.calls('identity').length;
    const { onEvent } = await import('../../src/state/update.js');
    onEvent(t.m, { type: 'identity_changed', agentId: B.id, file: 'SOUL.md' }, t.ctx); // another bot: ignored
    onEvent(t.m, { type: 'identity_changed', agentId: A.id, file: 'SOUL.md' }, t.ctx);
    await settle(t.ctx);
    expect(t.calls('identity')).toHaveLength(n + 1);
  });
});

describe('memory: type badges and filters', () => {
  it('shows a type badge and who sees each memory', async () => {
    const t = setup();
    await open(t, '4');
    const s = t.screen();
    expect(s).toMatch(/preference\s+Max prefers window seats/);
    expect(s).toMatch(/workstream\s+Trip to Lisbon/);
    expect(s).toContain('shared ·');
    expect(s).toContain('Shopping ·');
  });

  it('f cycles the type filter and v cycles who sees it; both show in the title', async () => {
    const t = setup();
    await open(t, '4');
    t.press('f'); // fact
    expect(t.screen()).toContain('Memory · fact');
    expect(t.screen()).toContain('Max lives in London');
    expect(t.screen()).not.toContain('window seats');
    t.press('f', 'f'); // workstream
    expect(t.screen()).toContain('Trip to Lisbon');
    expect(t.screen()).not.toContain('Booked the dentist');
    t.press('f', 'f'); // all
    expect(t.m.panels.memType).toBe('all');
    t.press('v'); // this bot only
    expect(t.screen()).toContain('only Shopping');
    expect(t.screen()).toContain('Booked the dentist');
    expect(t.screen()).not.toContain('Max lives in London');
    t.press('v'); // shared only
    expect(t.screen()).toContain('Max lives in London');
    expect(t.screen()).not.toContain('Booked the dentist');
    t.press('f', 'f', 'f', 'f'); // journal + shared: nothing
    expect(t.screen()).toContain('Nothing matches this filter');
  });

  it('t changes the type and s moves a memory between this bot and shared', async () => {
    const t = setup();
    await open(t, '4');
    t.press('t');
    expect(t.top().items.map((i) => i.value)).toEqual(['fact', 'preference', 'workstream', 'journal']);
    expect(t.top().items[1].hint).toBe('current'); // the first row is the preference
    t.top().pick('journal'); await settle(t.ctx);
    expect(t.calls('patchMemory')[0].args).toEqual(['m1', { type: 'journal' }]);
    t.m.overlays.length = 0;
    t.press('s'); await settle(t.ctx); // shared → this bot (the open one)
    expect(t.calls('patchMemory')[1].args).toEqual(['m1', { agentId: A.id }]);
    t.press('down', 'down'); // m3 belongs to Shopping → shared
    t.press('s'); await settle(t.ctx);
    expect(t.calls('patchMemory')[2].args).toEqual(['m3', { agentId: null }]);
  });

  it.each(['event first', 'response first'])('confirms a saved note even when it leaves the filter (%s)', async order => {
    const write = Promise.withResolvers<Memory>();
    let note = MEMORIES[0];
    const t = setup({ memory: () => [note], patchMemory: () => write.promise });
    await open(t, '4');
    t.press('f', 'f', 't', 'up', 'enter');
    expect(t.calls('patchMemory').map(c => c.args)).toEqual([['m1', { type: 'fact' }]]);
    note = { ...note, type: 'fact' };
    const changed = () => onEvent(t.m, { type: 'memory_changed' }, t.ctx);
    if (order === 'event first') {
      changed();
      await Promise.resolve();
      expect(t.screen()).toContain('Nothing matches this filter');
      expect(t.m.toast).toBeNull();
    }
    write.resolve(note);
    await settle(t.ctx);
    expect(t.screen()).toContain('Now a fact.');
    if (order === 'response first') {
      changed();
      await settle(t.ctx);
    }
    expect(t.screen()).toContain('Nothing matches this filter');
    expect(t.screen()).toContain('Now a fact.');
  });

  it('does not treat a refresh as a successful write or let an old picker write again', async () => {
    const write = Promise.withResolvers<void>();
    const t = setup({ patchMemory: () => write.promise });
    await open(t, '4');
    t.press('s', 'down', 't');
    expect(t.top().title).toBe('Memory type');
    onEvent(t.m, { type: 'memory_changed' }, t.ctx);
    await Promise.resolve();
    t.press('down', 'enter');
    expect(t.calls('patchMemory').map(c => c.args)).toEqual([['m1', { agentId: A.id }]]);
    expect(t.m.toast?.text).toContain('Memory changed.');
    write.reject(new Error('move refused'));
    await settle(t.ctx);
    expect(t.m.toast).toMatchObject({ kind: 'error', text: 'move refused' });
  });

  it.each(['bot', 'server', 'view', 'reopened', 'filter'])('ignores a late memory write after changing context: %s', async change => {
    const write = Promise.withResolvers<void>();
    const t = setup({ deleteMemory: () => write.promise });
    await open(t, '4');
    t.press('x', 'y');
    expect(t.calls('deleteMemory').map(c => c.args)).toEqual([['m1']]);
    onEvent(t.m, { type: 'memory_changed' }, t.ctx);
    await Promise.resolve();
    if (change === 'bot') t.m.openId = B.id;
    if (change === 'server') t.m.conn.url = 'http://127.0.0.1:8888';
    if (change === 'view') t.press('5');
    if (change === 'reopened') t.press('5', '4');
    if (change === 'filter') t.press('v');
    const reads = t.calls('memory').length;
    write.resolve();
    await settle(t.ctx);
    expect(t.m.toast).toBeNull();
    expect(t.calls('memory')).toHaveLength(reads);
  });

  it('adds a memory with a type, and rejects an unknown type', async () => {
    const t = setup();
    await open(t, '4');
    t.press('n');
    const f = t.top();
    expect(f.fields.map((x) => x.key)).toEqual(['content', 'scope', 'type']);
    f.submit({ content: 'x', scope: 'n', type: 'bogus' });
    expect(t.top().error).toMatch(/Type is one of: fact, preference, workstream, journal/);
    expect(t.calls('addMemory')).toEqual([]);
    f.submit({ content: 'Likes tea', scope: 'y', type: ' Preference ' }); await settle(t.ctx);
    expect(t.calls('addMemory')[0].args).toEqual(['Likes tea', A.id, 'preference']);
  });

  it('on a server without typed memory: no badges, no type field, t and s explain', async () => {
    const plain = MEMORIES.map(({ type: _t, source: _s, ...r }) => r as Memory);
    const t = setup({ memory: plain }, { identity: false });
    await open(t, '4');
    expect(t.screen()).toContain('Max prefers window seats');
    expect(t.screen()).not.toMatch(/preference\s/);
    t.press('t');
    expect(t.m.toast?.text).toMatch(/untyped memory/);
    t.press('s');
    expect(t.m.toast?.text).toMatch(/no per-bot memory scope/);
    t.press('n');
    expect(t.top().fields.map((x) => x.key)).toEqual(['content', 'scope']);
    t.top().submit({ content: 'Plain', scope: 'n' }); await settle(t.ctx);
    expect(t.calls('addMemory')[0].args).toEqual(['Plain', null, undefined]);
  });
});

describe('skills: this bot vs shared', () => {
  it('lists the bot\'s skills first-class beside shared ones, with the off switch visible', async () => {
    const t = setup();
    await open(t, '5');
    expect(t.calls('botSkills')[0].args[0]).toBe(A.id);
    expect(t.calls('skills')).toEqual([]);
    const s = t.screen();
    expect(s).toContain('Skills · Shopping');
    expect(s).toMatch(/code-review\s+shared\s+Review code/);
    expect(s).toMatch(/web-research\s+shared · off/);
    expect(s).toMatch(/my-checklist\s+this bot/);
  });

  it('space switches a shared skill on or off for this bot only; the bot\'s own skills are always on', async () => {
    const t = setup();
    await open(t, '5');
    t.press('space'); await settle(t.ctx); // code-review (on) → off
    expect(t.calls('setSharedSkill')[0].args).toEqual([A.id, 'code-review', false]);
    t.press('down', 'space'); await settle(t.ctx); // web-research (off) → on
    expect(t.calls('setSharedSkill')[1].args).toEqual([A.id, 'web-research', true]);
    t.press('down', 'space');
    expect(t.calls('setSharedSkill')).toHaveLength(2);
    expect(t.m.toast?.text).toMatch(/always on/);
  });

  it.each(['event first', 'response first'])('confirms the shared skill toggle after HTTP success (%s)', async order => {
    const write = Promise.withResolvers<void>();
    let enabled = true;
    const t = setup({ setSharedSkill: () => write.promise, botSkills: () => [{ ...SKILLS[0], enabled }] });
    await open(t, '5');
    t.press('space');
    enabled = false;
    const changed = () => onEvent(t.m, { type: 'skills_changed', agentId: A.id }, t.ctx);
    if (order === 'event first') {
      changed();
      await Promise.resolve();
      expect(t.m.panels.skills?.[0].enabled).toBe(false);
      expect(t.m.toast).toBeNull();
    }
    write.resolve();
    await settle(t.ctx);
    expect(t.m.toast).toMatchObject({ kind: 'ok', text: 'code-review is off for this bot.' });
    if (order === 'response first') {
      changed();
      await settle(t.ctx);
    }
    expect(t.screen()).toMatch(/code-review\s+shared · off/);
    expect(t.screen()).toContain('code-review is off for this bot.');
  });

  it('confirms a shared skill deletion after the live list has removed it', async () => {
    const write = Promise.withResolvers<void>();
    let skills = SKILLS;
    const t = setup({ deleteSkill: () => write.promise, botSkills: () => skills });
    await open(t, '5');
    t.press('x', 'y');
    expect(t.calls('deleteSkill').map(c => c.args)).toEqual([['code-review']]);
    skills = SKILLS.slice(1);
    onEvent(t.m, { type: 'skills_changed' }, t.ctx);
    await Promise.resolve();
    expect(t.m.toast).toBeNull();
    write.resolve();
    await settle(t.ctx);
    expect(t.screen()).not.toContain('code-review');
    expect(t.screen()).toContain('Deleted.');
  });

  it('does not mistake a skills event for a successful write or keep a stale editor', async () => {
    const write = Promise.withResolvers<void>();
    const edit = Promise.withResolvers<string>();
    const t = setup({ setSharedSkill: () => write.promise });
    t.ctx.edit = () => edit.promise;
    await open(t, '5');
    t.press('space', 'e');
    onEvent(t.m, { type: 'skills_changed', agentId: A.id }, t.ctx);
    expect(t.m.toast).toBeNull();
    write.reject(new Error('toggle rejected'));
    edit.resolve('changed');
    await settle(t.ctx);
    expect(t.calls('saveSkill')).toEqual([]);
    expect(t.m.toast).toMatchObject({ kind: 'error', text: 'toggle rejected' });
  });

  it.each(['bot', 'view', 'reopened', 'row'])('ignores a late toggle after changing context: %s', async change => {
    const write = Promise.withResolvers<void>();
    const t = setup({ setSharedSkill: () => write.promise });
    await open(t, '5');
    t.press('space');
    onEvent(t.m, { type: 'skills_changed', agentId: A.id }, t.ctx);
    await Promise.resolve();
    if (change === 'bot') t.m.openId = B.id;
    if (change === 'view') t.press('4');
    if (change === 'reopened') t.press('4', '5');
    if (change === 'row') t.press('down');
    const snapshot = t.m.panels.snapshot;
    write.resolve();
    await settle(t.ctx);
    expect(t.m.toast).toBeNull();
    expect(t.m.panels.snapshot).toBe(snapshot);
  });

  it('x deletes the bot\'s own skill, and warns before deleting a shared one for everybody', async () => {
    const t = setup();
    await open(t, '5');
    t.press('down', 'down', 'x');
    (t.m.overlays.at(-1) as { yes: () => void; body: string }).yes(); await settle(t.ctx);
    expect(t.calls('deleteBotSkill')[0].args).toEqual([A.id, 'my-checklist']);
    t.press('escape'); t.press('5'); await settle(t.ctx);
    t.press('x');
    const c = t.m.overlays.at(-1) as { body: string; yes: () => void };
    expect(c.body).toMatch(/every bot loses it/);
    c.yes(); await settle(t.ctx);
    expect(t.calls('deleteSkill')[0].args).toEqual(['code-review']);
  });

  it('n creates a skill for this bot by default, or a shared one when told', async () => {
    const t = setup();
    t.ctx.edit = async () => '# steps';
    await open(t, '5');
    t.press('n');
    expect(t.top().fields.map((x) => x.key)).toEqual(['name', 'description', 'own']);
    t.top().submit({ name: 'bad name', description: '', own: 'y' });
    expect(t.top().error).toMatch(/letters, digits/);
    t.top().submit({ name: 'plan-trip', description: 'Plan trips', own: 'y' }); await settle(t.ctx);
    expect(t.calls('saveBotSkill')[0].args).toEqual([A.id, 'plan-trip', 'Plan trips', '# steps']);
    t.press('n');
    t.top().submit({ name: 'team-style', description: 'House style', own: 'n' }); await settle(t.ctx);
    expect(t.calls('saveSkill')[0].args).toEqual(['team-style', 'House style', '# steps']);
  });

  it('e edits a bot skill through the bot endpoint and a shared skill through the shared one', async () => {
    const t = setup();
    t.ctx.edit = async () => '# new body';
    await open(t, '5');
    t.press('e'); await settle(t.ctx); // code-review (shared)
    expect(t.calls('saveSkill')[0].args).toEqual(['code-review', 'Review code', '# new body']);
    t.press('down', 'down', 'e'); await settle(t.ctx);
    expect(t.calls('saveBotSkill')[0].args).toEqual([A.id, 'my-checklist', 'Shopping checklist', '# new body']);
  });

  it('without identity it is the old shared list', async () => {
    const t = setup({ skills: [{ name: 'a', description: 'd', body: 'b' }] }, { identity: false });
    await open(t, '5');
    expect(t.calls('botSkills')).toEqual([]);
    expect(t.calls('skills')).toHaveLength(1);
    expect(t.screen()).toMatch(/a\s+d/);
    expect(t.screen()).not.toContain('shared');
  });
});

describe('templates in the new-bot form', () => {
  it('n offers Blank plus each template; a template asks for a name and creates from it', async () => {
    const t = setup();
    t.m.focus = 'bots';
    t.press('n');
    let o = t.top();
    expect(o.kind).toBe('picker');
    expect(o.items.map((i) => i.value)).toEqual(['', 'assistant', 'coder']);
    expect(o.items[2].label).toBe('💻 Coder');
    expect(o.items[2].hint).toBe('Writes and reviews code');
    o.pick('coder');
    const f = t.top();
    expect(f.kind).toBe('form');
    expect(f.title).toBe('New Coder');
    f.submit({ name: '  ', section: '' });
    expect(t.top().error).toMatch(/name is needed/);
    const created = agent('Debugger');
    t.ctx.api.createFromTemplate = undefined as never; // (the fake answers by name below)
    const t2 = setup({ createFromTemplate: created });
    t2.m.focus = 'bots'; t2.press('n'); t2.top().pick('coder');
    t2.top().submit({ name: 'Debugger', section: 'Work' }); await settle(t2.ctx);
    expect(t2.calls('createFromTemplate')[0].args).toEqual(['coder', 'Debugger']);
    expect(t2.m.agents.some((a) => a.id === created.id)).toBe(true);
    expect(t2.m.openId).toBe(created.id);
    expect(t2.m.local.sections[created.id]).toBe('Work');
    expect(t2.calls('createAgent')).toEqual([]);
    o = t2.top() ?? o;
  });

  it('Blank goes to the usual form, and a server without templates goes straight to it', async () => {
    const t = setup();
    t.m.focus = 'bots';
    t.press('n'); t.top().pick('');
    expect(t.top().title).toBe('New bot');
    const plain = setup({}, { identity: false });
    plain.m.focus = 'bots';
    plain.press('n');
    expect(plain.top().kind).toBe('form');
    expect(plain.top().title).toBe('New bot');
  });
  it('the bot form says the robot is the default and which emoji pick a creature', () => {
    const t = setup({}, { identity: false });
    t.m.focus = 'bots';
    t.press('e');
    expect(t.top().title).toMatch(/Edit/);
    expect((t.top().fields as never as { key: string; hint?: string }[]).find((f) => f.key === 'avatar')?.hint).toBe('🤖 default robot; 🍄 👻 🐱 🫧 pick a creature');
    expect(t.screen()).toContain('🤖 default robot; 🍄 👻 🐱 🫧 pick a creature');
  });
});
