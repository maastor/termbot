import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { McpServerView, Room, SidebarInput, SidebarState, Skill, Template } from '../../src/api/types.js';
import { DEFAULT_SECTION } from '../../src/localstate.js';
import { key as mkKey } from '../../src/term/input.js';
import { width } from '../../src/term/width.js';
import {
  applyComposerCompletion,
  buildComposerPopupItems,
  computePopupRect,
  detectComposerTrigger,
  termbotSlashCommands,
  tokenizeMentions,
  wrapStyledInput,
} from '../../src/state/composer.js';
import { ed } from '../../src/state/editor.js';
import { roomsKey } from '../../src/state/rooms.js';
import { activeComposerPopup, act, loadAll, onEvent, onHealth, syncSidebarOnConnect, update } from '../../src/state/update.js';
import { THEMES } from '../../src/ui/theme.js';
import { chatGeom, view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

function unstyledWrap(text: string, cursor: number, innerW: number): { lines: string[]; cursor: { x: number; y: number } } {
  const inner = Math.max(4, innerW);
  const lines: string[] = [];
  let cur = { x: 0, y: 0 };
  let idx = 0;
  for (const raw of text.split('\n')) {
    let row = '';
    let col = 0;
    const chars = Array.from(raw);
    if (!chars.length && cursor === idx) cur = { x: 0, y: lines.length };
    for (const ch of chars) {
      const cw = width(ch) || 1;
      if (col + cw > inner) { lines.push(row); row = ''; col = 0; }
      if (idx === cursor) cur = { x: col, y: lines.length };
      row += ch; col += cw; idx += ch.length;
    }
    if (idx === cursor) cur = { x: col, y: lines.length };
    lines.push(row);
    idx += 1;
  }
  return { lines, cursor: cur };
}

describe('MT-28 & MT-27 termBot composer tokenization, cursor preservation, ANSI safety, triggers & bounds', () => {
  const coder = agent('Coder', { color: '#10b981', title: 'Writes code' });
  const ann = agent('Ann', { color: '#f59e0b', title: 'Helper' });
  const annLee = agent('Ann Lee', { color: '#6366f1', title: 'Lead' });
  const bots = [coder, ann, annLee];

  it('property: tokenizeMentions is lossless, contiguous, longest-match, and excludes emails/code fences', () => {
    const pieceArb = fc.oneof(
      fc.string({ maxLength: 14 }),
      fc.constantFrom('@Coder', '@Ann', '@Ann Lee', '@all', '@mcp:fs/read', 'a@Coder.com', '```\n@Ann\n```'),
    );
    fc.assert(
      fc.property(fc.array(pieceArb, { maxLength: 10 }).map((xs) => xs.join('')), fc.boolean(), (text, allowAll) => {
        const toks = tokenizeMentions(text, bots, { allowAll, highlightMcp: true });
        expect(toks.map((t) => t.text).join('')).toBe(text);
        let pos = 0;
        for (const t of toks) {
          expect(t.start).toBe(pos);
          expect(t.end).toBeGreaterThan(t.start);
          expect(t.text).toBe(text.slice(t.start, t.end));
          pos = t.end;
        }
        expect(pos).toBe(text.length);
      }),
      { numRuns: 150 },
    );

    expect(tokenizeMentions('@Ann Lee and @Ann', bots).filter((t) => t.kind === 'mention').map((t) => t.agentId)).toEqual([annLee.id, ann.id]);
    expect(tokenizeMentions('mail foo@Coder.com', bots).every((t) => t.kind === 'text')).toBe(true);
    expect(tokenizeMentions('```\n@Coder\n```\n@Ann', bots).filter((t) => t.kind === 'mention').map((t) => t.text)).toEqual(['@Ann']);
  });

  it('property: wrapStyledInput preserves exact cursor (x, y) and plain-text characters across widths 20..160', () => {
    const strArb = fc.array(
      fc.oneof(
        fc.stringMatching(/^[a-zA-Z0-9 .,!?-]{1,10}$/),
        fc.constantFrom('@Coder ', '@Ann Lee ', '@mcp:fs/read ', '\n', '👋 '),
      ),
      { minLength: 1, maxLength: 12 },
    ).map((xs) => xs.join(''));

    fc.assert(
      fc.property(
        strArb,
        fc.integer({ min: 0, max: 200 }),
        fc.integer({ min: 20, max: 160 }),
        fc.constantFrom('navy', 'light', 'contrast', 'mono') as fc.Arbitrary<'navy' | 'light' | 'contrast' | 'mono'>,
        (text, rawCursor, w, themeName) => {
          const cursor = rawCursor % (text.length + 1);
          const styled = wrapStyledInput(text, cursor, w, bots, THEMES[themeName], { allowAll: true, highlightMcp: true });
          const plain = unstyledWrap(text, cursor, w);
          expect(styled.cursor).toEqual(plain.cursor);
          expect(styled.lines.map((l) => l.map((s) => s.text).join(''))).toEqual(plain.lines);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('property: computePopupRect stays strictly inside chat body across sizes 50x14..200x60', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 50, max: 200 }),
        fc.integer({ min: 14, max: 60 }),
        fc.integer({ min: 0, max: 20 }),
        (cols, rows, itemCount) => {
          const m = onlineModel(bots, { cols, rows, open: coder.id });
          const r = { x: 1, y: 1, w: cols - 2, h: rows - 3 };
          const g = chatGeom(m, r);
          const anchorY = g.taskStrip ? g.taskStrip.y : g.input.y;
          const pop = computePopupRect(g.body, anchorY, itemCount);
          if (!pop) return;
          expect(pop.y).toBeGreaterThanOrEqual(g.body.y);
          expect(pop.y + pop.h).toBeLessThanOrEqual(anchorY);
          expect(pop.x).toBeGreaterThanOrEqual(g.body.x);
          expect(pop.x + pop.w).toBeLessThanOrEqual(g.body.x + g.body.w);
        },
      ),
      { numRuns: 120 },
    );
  });

  it('property: detectComposerTrigger is total and completion round-trip preserves prefix and suffix', () => {
    const textArb = fc.oneof(
      fc.string({ maxLength: 50 }),
      fc.constantFrom('/task', '/mcp:fs', 'path /usr/bin', 'cost $42.50', 'use $review', 'hi @Cod'),
    );
    fc.assert(
      fc.property(textArb, fc.integer({ min: -3, max: 65 }), (text, rawCursor) => {
        const trig = detectComposerTrigger(text, rawCursor, bots);
        if (!trig) return;
        const clamped = Math.max(0, Math.min(text.length, rawCursor));
        expect(trig.end).toBe(clamped);
        expect(trig.start).toBeGreaterThanOrEqual(0);
        expect(trig.start).toBeLessThan(trig.end);
        const ins = '@Coder ';
        const applied = applyComposerCompletion(text, trig, ins);
        expect(applied.text.slice(0, trig.start)).toBe(text.slice(0, trig.start));
        expect(applied.text.slice(applied.cursor)).toBe(text.slice(trig.end));
        expect(applied.cursor).toBe(trig.start + ins.length);
      }),
      { numRuns: 150 },
    );
    expect(detectComposerTrigger('open /usr/bin', 13, bots)).toBeNull();
    expect(detectComposerTrigger('total $42.50', 12, bots)).toBeNull();
  });

  it('property: malicious ANSI/bidi control chars in bot, skill, and MCP names never leak ESC bytes into 80x24 or 120x36 frames', () => {
    const evilArb = fc.constantFrom(
      '\x1b[31mRED\x1b[0m',
      '\x1b]52;c;YWJj\x07evil',
      'bad\u202Ename\x00\nline2',
      'ok\x9b32mname',
    );
    fc.assert(
      fc.property(evilArb, fc.constantFrom([80, 24] as const, [120, 36] as const), (evil, [cols, rows]) => {
        const evilBot = agent(`Bot-${evil}`, { title: `desc ${evil}`, color: 'red;bad' });
        const m = onlineModel([evilBot, coder], { cols, rows, open: evilBot.id });
        m.local.sections[evilBot.id] = `Sec-${evil}`;
        m.composerSkills[evilBot.id] = [{ name: `sk-${evil}`, description: `d ${evil}`, body: '', scope: 'bot', enabled: true }];
        m.composerMcp[evilBot.id] = [{ id: 'm1', name: `mcp-${evil}`, enabled: true, status: { state: 'ready' }, tools: [{ name: `t-${evil}`, description: `td ${evil}`, enabled: true, present: true }] }];
        m.input = ed('/');
        const rendered = view(m).toText();
        expect(rendered).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202E]/);
      }),
      { numRuns: 24 },
    );
  });

  it('handles keyboard navigation in 1-on-1 Chat and Rooms popups without premature submit or room exit', () => {
    const skills: Skill[] = [{ name: 'deploy-check', description: 'Verify deploy', body: '', scope: 'bot', enabled: true }];
    const mcp: McpServerView[] = [{ id: 'm1', name: 'fs', enabled: true, status: { state: 'ready' }, defaultPolicy: 'ask', tools: [{ name: 'read', description: 'Read file', enabled: true, present: true, effectivePolicy: 'auto' }] }];

    const m = onlineModel(bots, { cols: 80, rows: 24, open: coder.id });
    m.features.parallelTasks = true;
    m.composerSkills[coder.id] = skills;
    m.composerMcp[coder.id] = mcp;
    const ctx = fakeCtx(() => m);

    m.input = ed('ask @');
    expect(activeComposerPopup(m)?.items.length).toBe(3);
    // ArrowDown moves selection, Enter accepts without sending
    update(m, { type: 'key', key: mkKey('down') }, ctx);
    update(m, { type: 'key', key: mkKey('enter') }, ctx);
    expect(ctx.calls.some((c) => c.name === 'send')).toBe(false);
    expect(m.input.text).toMatch(/^ask @.+ $/);

    // / popup shows commands + skills + MCP; Esc dismisses without leaving input
    m.input = ed('/');
    const slashPop = activeComposerPopup(m);
    expect(slashPop?.items.some((x) => x.label === '/task')).toBe(true);
    expect(slashPop?.items.some((x) => x.label === '/deploy-check')).toBe(true);
    expect(slashPop?.items.some((x) => x.label === '@mcp:fs/read')).toBe(true);
    const frame80 = view(m).toText();
    expect(frame80).toContain('Use:');
    update(m, { type: 'key', key: mkKey('escape') }, ctx);
    expect(m.focus).toBe('input');
    expect(m.input.text).toBe('/');
    expect(activeComposerPopup(m)).toBeNull();

    // Verify slash commands list uses features
    expect(termbotSlashCommands({ parallelTasks: false }).some((c) => c.name === 'task')).toBe(false);
    expect(termbotSlashCommands({ parallelTasks: true }).some((c) => c.name === 'task')).toBe(true);

    // Rooms popup: Esc dismisses popup instead of exiting room; Tab accepts @all
    const rm: Room = { id: 'r1', name: 'Core', leadAgentId: coder.id, maxHops: 2, memberIds: [coder.id, ann.id], createdAt: 1, updatedAt: 1 };
    const overlay: Extract<typeof m.overlays[number], { kind: 'rooms' }> = {
      kind: 'rooms',
      idx: 0,
      rooms: [rm],
      room: { view: { room: rm, messages: [], typing: [] }, input: ed('@'), scroll: 0 },
    };
    m.overlays = [overlay];
    roomsKey(m, overlay, mkKey('escape'), ctx, () => {});
    expect(overlay.room).not.toBeNull();
    overlay.room!.input = ed('@a');
    overlay.room!.popup = { idx: 0, dismissed: null };
    roomsKey(m, overlay, mkKey('tab'), ctx, () => {});
    expect(overlay.room!.input.text).toBe('@all ');
    expect(buildComposerPopupItems({ kind: 'mention', start: 0, end: 1, query: '' }, { agents: bots, roomMemberIds: [coder.id] })[0].label).toBe('@all');
  });
});

describe('MT-40 termBot sidebar sync, migration, conflict handling & legacy fallback', () => {
  const coder = agent('Coder');
  const ann = agent('Ann');

  it('migrates local prefs once when server revision === 0 and never clobbers revision > 0', async () => {
    // Case 1: server revision === 0 -> migrates once
    const m1 = onlineModel([coder, ann]);
    m1.local.pins = [coder.id];
    m1.local.primary = coder.id;
    m1.local.sections = { [ann.id]: 'Ops' };
    m1.local.sectionOrder = ['Ops'];
    const migratedState: SidebarState = { pins: [coder.id], primary: coder.id, sections: { [ann.id]: 'Ops' }, sectionOrder: ['Ops'], revision: 1, updatedAt: 100 };
    const ctx1 = fakeCtx(() => m1, {
      sidebar: { pins: [], primary: null, sections: {}, sectionOrder: [], revision: 0, updatedAt: 0 },
      migrateSidebar: { migrated: true, sidebar: migratedState },
    });
    expect(onHealth(m1, { ok: true, version: '0.4.0', apiVersion: 1, schemaVersion: 3, uptimeSec: 1, provider: 'mock', model: 'mock', checks: {}, features: ['sidebar-sync'] }, ctx1)).toBe(true);
    expect(m1.features.sidebarSync).toBe(true);
    syncSidebarOnConnect(m1, ctx1);
    await settle(ctx1);
    expect(ctx1.calls.some((c) => c.name === 'migrateSidebar')).toBe(true);
    expect(m1.local.sidebarMigrated).toBe(true);
    expect(m1.sidebarRevision).toBe(1);

    // Case 2: server revision > 0 -> adopts server state without migrating/clobbering
    const m2 = onlineModel([coder, ann]);
    m2.local.pins = [coder.id];
    const serverState: SidebarState = { pins: [ann.id], primary: ann.id, sections: { [coder.id]: 'Build' }, sectionOrder: ['Build'], revision: 4, updatedAt: 200 };
    const ctx2 = fakeCtx(() => m2, { sidebar: serverState });
    onHealth(m2, { ok: true, version: '0.4.0', apiVersion: 1, schemaVersion: 3, uptimeSec: 1, provider: 'mock', model: 'mock', checks: {}, features: ['sidebar-sync'] }, ctx2);
    syncSidebarOnConnect(m2, ctx2);
    await settle(ctx2);
    expect(ctx2.calls.some((c) => c.name === 'migrateSidebar')).toBe(false);
    expect(m2.local.pins).toEqual([ann.id]);
    expect(m2.local.primary).toBe(ann.id);
    expect(m2.local.sections).toEqual({ [coder.id]: 'Build' });
    expect(m2.sidebarRevision).toBe(4);
  });

  it('handles optimistic PUT, 409 conflict adopt, non-409 rollback, SSE sidebar_changed, and legacy server fallback', async () => {
    const m = onlineModel([coder, ann]);
    m.focus = 'bots';
    m.botCursor = coder.id;
    m.features.sidebarSync = true;
    m.sidebarRevision = 2;

    // 409 conflict adopts server sidebar
    const conflictState: SidebarState = { pins: [ann.id], primary: ann.id, sections: {}, sectionOrder: [], revision: 5, updatedAt: 300 };
    const ctxConflict = fakeCtx(() => m, {
      putSidebar: () => new ApiError(409, 'conflict', 'Sidebar changed', { code: 'conflict', sidebar: conflictState }),
    });
    act(m, 'pin', ctxConflict);
    await settle(ctxConflict);
    expect(m.local.pins).toEqual([ann.id]);
    expect(m.sidebarRevision).toBe(5);

    // Non-409 error rolls back local state
    const ctxErr = fakeCtx(() => m, {
      putSidebar: () => new ApiError(500, 'internal', 'db down'),
    });
    m.botCursor = coder.id;
    act(m, 'pin', ctxErr);
    await settle(ctxErr);
    expect(m.local.pins).toEqual([ann.id]);
    expect(m.sidebarRevision).toBe(5);

    // SSE sidebar_changed updates state live
    const sseState: SidebarState = { pins: [coder.id], primary: coder.id, sections: { [ann.id]: 'Ops' }, sectionOrder: ['Ops'], revision: 6, updatedAt: 400 };
    onEvent(m, { type: 'sidebar_changed', sidebar: sseState }, ctxErr);
    expect(m.local.pins).toEqual([coder.id]);
    expect(m.local.sections).toEqual({ [ann.id]: 'Ops' });
    expect(m.sidebarRevision).toBe(6);

    // Legacy server without 'sidebar-sync' stays local without calling /api/sidebar
    const mLegacy = onlineModel([coder, ann]);
    mLegacy.focus = 'bots';
    mLegacy.botCursor = coder.id;
    const ctxLegacy = fakeCtx(() => mLegacy);
    onHealth(mLegacy, { ok: true, version: '0.3.0', apiVersion: 1, schemaVersion: 2, uptimeSec: 1, provider: 'mock', model: 'mock', checks: {}, features: [] }, ctxLegacy);
    expect(mLegacy.features.sidebarSync).toBe(false);
    act(mLegacy, 'pin', ctxLegacy);
    await settle(ctxLegacy);
    expect(ctxLegacy.calls.some((c) => c.name === 'putSidebar')).toBe(false);
    expect(mLegacy.local.pins).toEqual([coder.id]);
  });

  it('property: loadAll loads bot-scoped skills regardless of templates() resolution order and falls back on legacy 404', async () => {
    const skillNameArb = fc.stringMatching(/^[a-z][a-z0-9-]{1,12}$/);
    const deferred = <T,>() => {
      let resolve!: (v: T) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
      promise.catch(() => {});
      return { promise, resolve, reject };
    };
    const tick = () => new Promise<void>((r) => setTimeout(r, 0));

    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(skillNameArb, { minLength: 1, maxLength: 4 }),
        fc.uniqueArray(skillNameArb, { minLength: 1, maxLength: 3 }),
        fc.constantFrom('templates-first', 'botSkills-first', 'templates-404', 'templates-empty'),
        fc.constantFrom('pre-open', 'restore-lastOpen'),
        fc.boolean(),
        async (botNames, sharedNames, resolveOrder, openMode, legacy404) => {
          const botList: Skill[] = botNames.map((name, i) => ({
            name,
            description: `bot ${name}`,
            body: '',
            scope: i === 0 ? 'bot' : 'shared',
            enabled: i !== 2,
            overridden: i === 1 && botNames.length > 2,
          }));
          const sharedList: Skill[] = sharedNames.map((name) => ({
            name: `sh-${name}`,
            description: `shared ${name}`,
            body: '',
            scope: 'shared',
            enabled: true,
          }));
          const tpls: Template[] = [{ id: 'tpl-1', name: 'Ops', title: 'Ops', description: '', avatar: '🤖' }];

          const m = openMode === 'pre-open'
            ? onlineModel([coder, ann], { cols: 120, rows: 36, open: coder.id })
            : onlineModel([coder, ann], { cols: 120, rows: 36 });
          if (openMode === 'restore-lastOpen') m.local.lastOpen = coder.id;
          m.features.identity = false;

          const tplDef = deferred<Template[]>();
          const botDef = deferred<Skill[]>();
          const ctx = fakeCtx(() => m, {
            agents: [coder, ann],
            approvals: [],
            tasks: [],
            agentMessages: { messages: [], unread: {} },
            health: { ok: true, version: '0.4.0', apiVersion: 1, schemaVersion: 3, uptimeSec: 1, provider: 'mock', model: 'mock', checks: {}, features: [] },
            templates: () => tplDef.promise,
            botSkills: () => botDef.promise,
            skills: () => sharedList,
          });

          loadAll(m, ctx);

          const settleTemplates = () => {
            if (resolveOrder === 'templates-404') tplDef.reject(new ApiError(404, 'http_404', 'Not found'));
            else if (resolveOrder === 'templates-empty') tplDef.resolve([]);
            else tplDef.resolve(tpls);
          };
          const settleBotSkills = () => {
            if (legacy404) botDef.reject(new ApiError(404, 'http_404', 'Not found'));
            else botDef.resolve(botList);
          };

          if (resolveOrder === 'templates-first' || resolveOrder === 'templates-404' || resolveOrder === 'templates-empty') {
            settleTemplates();
            await tick();
            settleBotSkills();
          } else {
            settleBotSkills();
            await tick();
            settleTemplates();
          }
          await settle(ctx);

          const botCalls = ctx.calls.filter((c) => c.name === 'botSkills');
          const sharedCalls = ctx.calls.filter((c) => c.name === 'skills');
          expect(botCalls.some((c) => c.args[0] === coder.id)).toBe(true);

          if (!legacy404) {
            expect(sharedCalls).toHaveLength(0);
            expect(m.composerSkills[coder.id]).toEqual(botList);
            m.focus = 'input';
            m.input = ed('$');
            const labels = (activeComposerPopup(m)?.items ?? []).map((x) => x.label);
            for (const sk of botList) {
              if (sk.enabled !== false && !sk.overridden) expect(labels).toContain(`$${sk.name}`);
              else expect(labels).not.toContain(`$${sk.name}`);
            }
          } else {
            expect(sharedCalls.length).toBeGreaterThanOrEqual(1);
            expect(m.composerSkills[coder.id]).toEqual(sharedList);
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  it('property: creating a bot from template with a Section persists via putSidebar and survives agents_changed', async () => {
    const labelArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 -]{1,14}$/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s !== DEFAULT_SECTION);

    await fc.assert(
      fc.asyncProperty(
        labelArb,
        labelArb,
        fc.uniqueArray(labelArb, { maxLength: 3 }),
        fc.subarray([coder.id, ann.id]),
        fc.integer({ min: 1, max: 20 }),
        fc.boolean(),
        async (botName, section, existingSections, existingPins, initialRev, alreadyInOrder) => {
          const tpl: Template = { id: 'tpl-ops', name: 'Ops', title: 'Ops bot', description: 'ops', avatar: '🛠️' };
          const seedOrder = alreadyInOrder && !existingSections.includes(section)
            ? [...existingSections, section]
            : [...existingSections];
          const seedSections: Record<string, string> = {};
          if (existingSections.length > 0) seedSections[ann.id] = existingSections[0];
          const seedPrimary = existingPins.length > 0 ? existingPins[0] : null;

          const m = onlineModel([coder, ann], { cols: 120, rows: 36, open: coder.id });
          m.features.identity = true;
          m.features.sidebarSync = true;
          m.sidebarRevision = initialRev;
          m.local.sidebarMigrated = true;
          m.local.pins = [...existingPins];
          m.local.primary = seedPrimary;
          m.local.sections = { ...seedSections };
          m.local.sectionOrder = [...seedOrder];
          m.templates = [tpl];

          const serverAgents = [coder, ann];
          const serverSidebar: SidebarState = {
            pins: [...existingPins],
            primary: seedPrimary,
            sections: { ...seedSections },
            sectionOrder: [...seedOrder],
            revision: initialRev,
            updatedAt: 100,
          };
          const saved = agent(botName);

          const ctx = fakeCtx(() => m, {
            agents: () => [...serverAgents],
            createFromTemplate: () => {
              if (!serverAgents.some((a) => a.id === saved.id)) serverAgents.push(saved);
              return saved;
            },
            putSidebar: (body: SidebarInput & { baseRevision: number }) => {
              expect(body.baseRevision).toBe(serverSidebar.revision);
              serverSidebar.pins = [...body.pins];
              serverSidebar.primary = body.primary;
              serverSidebar.sections = { ...body.sections };
              serverSidebar.sectionOrder = [...body.sectionOrder];
              serverSidebar.revision += 1;
              return { ...serverSidebar, pins: [...serverSidebar.pins], sections: { ...serverSidebar.sections }, sectionOrder: [...serverSidebar.sectionOrder] };
            },
            sidebar: () => ({ ...serverSidebar, pins: [...serverSidebar.pins], sections: { ...serverSidebar.sections }, sectionOrder: [...serverSidebar.sectionOrder] }),
          });

          act(m, 'new-agent', ctx);
          const picker = m.overlays.pop() as { kind: 'picker'; pick: (v: string) => void };
          expect(picker.kind).toBe('picker');
          picker.pick(tpl.id);
          const f = m.overlays[m.overlays.length - 1] as { kind: 'form'; submit: (v: Record<string, string>) => void };
          expect(f.kind).toBe('form');
          f.submit({ name: botName, section });
          await settle(ctx);

          const putCalls = ctx.calls.filter((c) => c.name === 'putSidebar');
          expect(putCalls).toHaveLength(1);
          const payload = putCalls[0].args[0] as SidebarInput & { baseRevision: number };
          expect(payload.baseRevision).toBe(initialRev);
          expect(payload.sections[saved.id]).toBe(section);
          for (const [k, v] of Object.entries(seedSections)) expect(payload.sections[k]).toBe(v);
          expect(payload.sectionOrder.filter((s) => s === section)).toHaveLength(1);
          expect(payload.pins).toEqual(existingPins);
          expect(payload.primary).toBe(seedPrimary);

          onEvent(m, { type: 'agents_changed' }, ctx);
          await settle(ctx);

          expect(m.local.sections[saved.id]).toBe(section);
          expect(m.local.sectionOrder.filter((s) => s === section)).toHaveLength(1);
          expect(m.sidebarRevision).toBe(initialRev + 1);
          expect(m.local.pins).toEqual(existingPins);
        },
      ),
      { numRuns: 30 },
    );

    for (const emptySec of ['', DEFAULT_SECTION]) {
      const m = onlineModel([coder, ann], { cols: 120, rows: 36, open: coder.id });
      m.features.identity = true;
      m.features.sidebarSync = true;
      m.sidebarRevision = 3;
      m.local.sidebarMigrated = true;
      const tpl: Template = { id: 'tpl-ops', name: 'Ops', title: 'Ops bot', description: 'ops', avatar: '🛠️' };
      m.templates = [tpl];
      const saved = agent(`Empty-${emptySec || 'blank'}`);
      const ctx = fakeCtx(() => m, {
        createFromTemplate: () => saved,
        putSidebar: () => { throw new Error('should not be called'); },
      });
      act(m, 'new-agent', ctx);
      const picker = m.overlays.pop() as { kind: 'picker'; pick: (v: string) => void };
      picker.pick(tpl.id);
      const f = m.overlays[m.overlays.length - 1] as { kind: 'form'; submit: (v: Record<string, string>) => void };
      f.submit({ name: saved.name, section: emptySec });
      await settle(ctx);
      expect(ctx.calls.filter((c) => c.name === 'putSidebar')).toHaveLength(0);
      expect(m.local.sections[saved.id]).toBeUndefined();
    }
  });

  it('property: buildComposerPopupItems strips control and bidi chars from insertText across all triggers', () => {
    const ctrlRe = /[\x00-\x1f\x7f-\x9f\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
    const evilArb = fc.constantFrom(
      '\x1b[31mRED\x1b[0m',
      '\x1b]52;c;YWJj\x07evil',
      'bad\u202Ename\x00\nline2',
      'ok\x9b32m\u2066name',
    );
    const triggers = [
      { kind: 'mention' as const, start: 0, end: 1, query: '' },
      { kind: 'slash' as const, start: 0, end: 1, query: '' },
      { kind: 'skill' as const, start: 0, end: 1, query: '' },
      { kind: 'mcp' as const, start: 0, end: 5, query: '' },
    ];
    fc.assert(
      fc.property(evilArb, (evil) => {
        const evilBot = agent(`Bot-${evil}`, { title: `desc ${evil}` });
        const skills: Skill[] = [{ name: `sk-${evil}`, description: `d ${evil}`, body: '', scope: 'bot', enabled: true }];
        const mcpServers: McpServerView[] = [{
          id: 'm1',
          name: `srv-${evil}`,
          enabled: true,
          status: { state: 'ready' },
          tools: [{ name: `tool-${evil}`, description: `td ${evil}`, enabled: true, present: true }],
        }];
        for (const trig of triggers) {
          const items = buildComposerPopupItems(trig, {
            agents: [evilBot],
            roomMemberIds: [evilBot.id],
            skills,
            mcpServers,
            commands: termbotSlashCommands({ parallelTasks: true, multipleChats: true }),
          });
          expect(items.length).toBeGreaterThan(0);
          for (const item of items) {
            expect(item.insertText).not.toMatch(ctrlRe);
            if (item.kind !== 'cmd') expect(item.insertText).toBe(`${item.label} `);
            const applied = applyComposerCompletion(trig.kind === 'mcp' ? '@mcp:' : 'x', trig, item.insertText);
            expect(applied.text).not.toMatch(ctrlRe);
          }
        }
      }),
      { numRuns: 60 },
    );
  });
});
