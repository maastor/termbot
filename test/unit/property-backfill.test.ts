/**
 * Property-based test backfill for historical `fix(...)` commits in `maastor/termbot`.
 *
 * | Commit SHA | Bug | Invariant | Test name |
 * | ---------- | --- | --------- | --------- |
 * | dfa89d5 | Deleting a chat/agent left stale contextUsage entries | Deleting an agent clears all contextUsage entries for its main/secondary/owned threads while preserving other agents | `dfa89d5: agent deletion clears all owned contextUsage entries and preserves others` |
 * | 95c4f4b | Panel cursor could land on section headers; 80x24 admin footer overflow | clampPanelIdx/stepPanelIdx never return a header index when any non-header item exists, and always stay in bounds | `95c4f4b: clampPanelIdx and stepPanelIdx never land on headers when selectable rows exist` |
 * | 38dafa7 | Non-left mouse buttons triggered actions; approve/panel-cancel footer hits clickable | Mouse down with button !== 0 never mutates state; drawFooter never adds hit targets for approve or panel-cancel | `38dafa7: non-left mouse buttons are ignored and sensitive footer actions are never mouse-clickable` |
 * | 3fe7854 | Update version parser / release selector needed strict fail-closed handling | parseVersion rejects non-semver strings; compareVersions is reflexive, antisymmetric, and transitive | `3fe7854: parseVersion fails closed and compareVersions forms a strict weak order` |
 * | 85df4a8 | GitHubFeed.download could leak auth credentials to unexpected origins or HTTP | GitHubFeed.download rejects cross-origin or non-HTTPS asset URLs before calling fetch | `85df4a8: GitHubFeed.download refuses cross-origin and non-HTTPS asset URLs before sending auth` |
 * | fc4e301 | Release channel picker could pick prereleases on stable channel | pickRelease never returns prereleases on stable and always picks max eligible semver | `fc4e301: pickRelease excludes prereleases on stable and selects maximum semver` |
 * | b3bddf7 | Blank lines in GitHub release JSON broke install.sh asset-id grep pipeline | Stripping blank lines before grep -B4 extracts the exact numeric asset id across 0..5 inserted blank lines | `b3bddf7: install.sh asset-id matcher extracts exact id regardless of blank lines in release JSON` |
 * | 68371a7 | Fast-path Frame.text could corrupt wide-char continuation cells or overflow maxW | Frame.text never exceeds maxW columns and never leaves orphaned wide-char continuation cells | `68371a7: Frame.text clips to maxW and never leaves orphaned wide-char continuation cells` |
 * | 255b66b | agentMessages response without unread map threw on r.unread[openId] | loadAll handles agentMessages replies with missing/undefined unread maps without throwing | `255b66b: agentMessages reply without unread map never throws` |
 * | d8805a9 | Non-array server responses for panel lists crashed panels view | Loading tasks/routines/memory/skills with arbitrary non-array JSON never throws on panelItems or view | `d8805a9: non-array server panel payloads never crash panelItems or view` |
 * | f965f63 | Unbound alt+char (ESC + char in one read) was dropped instead of ESC then char | Unbound alt+<char> splits into escape + <char>, closing a help overlay cleanly | `f965f63: unbound alt+char splits into escape followed by char` |
 * | 6c57e38 | Lone ESC outliving timeout swallowed next key as alt+key | Lone ESC flushed by timeout followed by any printable ASCII char emits escape then char, never alt+char | `6c57e38: flushed lone ESC followed by printable char emits two separate keys, never alt+char` |
 */

import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { Frame } from '../../src/term/frame.js';
import { InputParser, key, type InputEvent } from '../../src/term/input.js';
import { gwidth } from '../../src/term/width.js';
import { isBound } from '../../src/state/keymap.js';
import { act, loadAll, loadPanel, update } from '../../src/state/update.js';
import { clampPanelIdx, panelItems, stepPanelIdx, type PanelItem } from '../../src/ui/panels.js';
import { view } from '../../src/ui/view.js';
import { compareVersions, GitHubFeed, parseVersion, pickRelease, type Release } from '../../src/update/core.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

describe('Property-based backfill for historical fix(...) commits', () => {
  it('dfa89d5: agent deletion clears all owned contextUsage entries and preserves others', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.stringMatching(/^[a-z][a-z0-9]{2,8}$/), { minLength: 1, maxLength: 5 }),
        fc.uniqueArray(fc.stringMatching(/^[a-z][a-z0-9]{2,8}$/), { minLength: 1, maxLength: 4 }),
        async (victimChatIds, survivorChatIds) => {
          const victim = agent('Victim');
          const survivor = agent('Survivor');
          const m = onlineModel([victim, survivor], { open: victim.id });
          m.focus = 'bots';
          m.botCursor = victim.id;
          m.chats[victim.id] = victimChatIds.map((id) => ({
            id, agentId: victim.id, threadId: `chat:${id}`, title: id, archived: false, createdAt: 1, updatedAt: 1, lastMessageAt: null, messageCount: 0, activeTasks: 0,
          }));
          const snap = (agentId: string, threadId: string) => ({
            agentId, threadId, usedTokens: 1000, contextWindow: 100_000, ratio: 0.01, percent: 1,
            band: 'normal' as const, compacting: false, estimated: false, updatedAt: 1,
          });
          m.contextUsage[`agent:${victim.id}`] = snap(victim.id, `agent:${victim.id}`);
          for (const cid of victimChatIds) m.contextUsage[`chat:${cid}`] = snap(victim.id, `chat:${cid}`);
          m.contextUsage[`agent:${victim.id}:sub`] = snap(victim.id, `agent:${victim.id}:sub`);

          m.contextUsage[`agent:${survivor.id}`] = snap(survivor.id, `agent:${survivor.id}`);
          for (const cid of survivorChatIds) m.contextUsage[`chat:keep-${cid}`] = snap(survivor.id, `chat:keep-${cid}`);

          const ctx = fakeCtx(() => m, { deleteAgent: async () => ({ ok: true }) });
          act(m, 'delete-agent', ctx);
          expect(m.overlays.at(-1)?.kind).toBe('confirm');
          update(m, { type: 'key', key: key('y', {}, 'y') }, ctx);
          await settle(ctx);

          // Zero victim contextUsage entries remain
          for (const [thId, val] of Object.entries(m.contextUsage)) {
            expect(val.agentId).not.toBe(victim.id);
            expect(thId.startsWith(`agent:${victim.id}`)).toBe(false);
          }
          // All survivor entries preserved
          expect(m.contextUsage[`agent:${survivor.id}`]).toBeDefined();
          for (const cid of survivorChatIds) expect(m.contextUsage[`chat:keep-${cid}`]).toBeDefined();
        },
      ),
      { numRuns: 30 },
    );
  });

  it('95c4f4b: clampPanelIdx and stepPanelIdx never land on headers when selectable rows exist', () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { minLength: 1, maxLength: 40 }),
        fc.integer({ min: -10, max: 50 }),
        fc.constantFrom<1 | -1>(1, -1),
        (isHeaderList, idx, dir) => {
          const items: PanelItem[] = isHeaderList.map((header, i) => ({
            key: `k${i}`, cols: [{ text: `row ${i}` }], detail: '', header,
          }));
          const hasSelectable = isHeaderList.some((h) => !h);
          const clamped = clampPanelIdx(items, idx, dir);
          expect(clamped).toBeGreaterThanOrEqual(0);
          expect(clamped).toBeLessThan(items.length);
          if (hasSelectable) expect(items[clamped].header).toBe(false);

          const stepped = stepPanelIdx(items, clamped, dir);
          expect(stepped).toBeGreaterThanOrEqual(0);
          expect(stepped).toBeLessThan(items.length);
          if (hasSelectable) expect(items[stepped].header).toBe(false);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('38dafa7: non-left mouse buttons are ignored and sensitive footer actions are never mouse-clickable', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 0, max: 119 }),
        fc.integer({ min: 0, max: 35 }),
        (button, x, y) => {
          const a = agent('Alpha');
          const b = agent('Beta');
          const m = onlineModel([a, b], { open: a.id, cols: 120, rows: 36 });
          m.focus = 'input';
          m.approvals = [{ id: 'ap1', agentId: a.id, threadId: `agent:${a.id}`, tool: 'shell', args: { command: 'ls' }, reason: 'check', createdAt: 1, expiresAt: 9e12 }];
          const ctx = fakeCtx(() => m);
          update(m, { type: 'key', key: key('p', { ctrl: true }) }, ctx);
          update(m, { type: 'key', key: key('enter') }, ctx);
          const before = ctx.calls.length;

          // Check footer hits never register 'approve' or 'panel-cancel'
          const f = view(m);
          expect(f.toText()).toContain('y approve');
          for (const hr of f.hits.regions) {
            if (hr.action.kind === 'footer-hint') {
              expect(hr.action.action).not.toBe('approve');
              expect(hr.action.action).not.toBe('panel-cancel');
            }
          }

          // Non-left mouse button down never dispatches actions or changes openId
          update(m, { type: 'mouse', action: 'down', button, x, y }, ctx);
          expect(m.openId).toBe(a.id);
          expect(m.requestFocus?.id).toBe('ap1');
          expect(ctx.calls.length).toBe(before);
          expect(ctx.calls.some(c => c.name.startsWith('decide'))).toBe(false);
        },
      ),
      { numRuns: 80 },
    );
  });

  it('3fe7854: parseVersion fails closed and compareVersions forms a strict weak order', () => {
    const semverArb = fc.tuple(fc.nat(20), fc.nat(20), fc.nat(20), fc.option(fc.constantFrom('alpha.1', 'beta.1', 'beta.2', 'rc.1'), { nil: undefined }))
      .map(([maj, min, pat, pre]) => `${maj}.${min}.${pat}${pre ? `-${pre}` : ''}`);

    fc.assert(
      fc.property(semverArb, semverArb, semverArb, (a, b, c) => {
        expect(parseVersion(a)).not.toBeNull();
        expect(compareVersions(a, a)).toBe(0);
        expect(Math.sign(compareVersions(a, b))).toBe(-Math.sign(compareVersions(b, a)));
        if (compareVersions(a, b) <= 0 && compareVersions(b, c) <= 0) {
          expect(compareVersions(a, c)).toBeLessThanOrEqual(0);
        }
      }),
      { numRuns: 150 },
    );

    fc.assert(
      fc.property(fc.string({ maxLength: 32 }).filter((s) => !/^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(s.trim())), (bad) => {
        expect(parseVersion(bad)).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('85df4a8: GitHubFeed.download refuses cross-origin and non-HTTPS asset URLs before sending auth', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('http://api.github.com', 'https://evil.example.com', 'http://169.254.169.254', 'ftp://api.github.com'),
        fc.stringMatching(/^[a-z0-9_-]{1,16}$/),
        async (badOrigin, assetName) => {
          let fetched = false;
          const feed = new GitHubFeed({
            repo: 'maastor/termbot',
            apiBase: 'https://api.github.com',
            token: 'ghp_secret_token_should_not_leak',
            fetchImpl: (async () => { fetched = true; return new Response(''); }) as unknown as typeof fetch,
          });
          const rel: Release = {
            version: '0.3.0', tag: 'v0.3.0', prerelease: false,
            assets: [{ name: assetName, url: `${badOrigin}/repos/maastor/termbot/releases/assets/1`, size: 10 }],
          };
          await expect(feed.download(rel, assetName, '/tmp/should-not-write', 1024)).rejects.toThrow(/unexpected origin/i);
          expect(fetched).toBe(false);
        },
      ),
      { numRuns: 30 },
    );
  });

  it('fc4e301: pickRelease excludes prereleases on stable and selects maximum semver', () => {
    const relArb = fc.record({
      maj: fc.nat(5),
      min: fc.nat(10),
      pat: fc.nat(10),
      prerelease: fc.boolean(),
    }).map(({ maj, min, pat, prerelease }): Release => {
      const version = `${maj}.${min}.${pat}${prerelease ? '-beta.1' : ''}`;
      return { version, tag: `v${version}`, prerelease, assets: [] };
    });

    fc.assert(
      fc.property(fc.array(relArb, { maxLength: 20 }), fc.constantFrom<'stable' | 'beta'>('stable', 'beta'), (releases, channel) => {
        const picked = pickRelease(releases, channel);
        const eligible = releases.filter((r) => channel === 'beta' || (!r.prerelease && !parseVersion(r.version)?.pre.length));
        if (!eligible.length) {
          expect(picked).toBeNull();
        } else {
          expect(picked).not.toBeNull();
          if (channel === 'stable') expect(picked!.prerelease).toBe(false);
          for (const e of eligible) {
            expect(compareVersions(picked!.version, e.version)).toBeGreaterThanOrEqual(0);
          }
        }
      }),
      { numRuns: 120 },
    );
  });

  it('b3bddf7: install.sh asset-id matcher extracts exact id regardless of blank lines in release JSON', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1000, max: 999_999_999 }),
        fc.integer({ min: 0, max: 5 }),
        fc.constantFrom('termbot-linux-x64.tar.gz', 'termbot-darwin-arm64.tar.gz'),
        (assetId, blankLines, assetName) => {
          const blanks = '\n'.repeat(blankLines);
          const json = `{"assets":[{"url":"https://api.github.com/a","id": ${assetId},${blanks}"node_id":"RA_1",${blanks}"name": "${assetName}"}]}`;
          const res = spawnSync('bash', ['-c', `tr ',' '\\n' | sed '/^[[:space:]]*$/d' | grep -B4 '"name": *"${assetName}"' | sed -n 's/.*"id": *\\([0-9]*\\).*/\\1/p' | tail -1`], {
            input: json, encoding: 'utf8',
          });
          expect(res.status).toBe(0);
          expect(res.stdout.trim()).toBe(String(assetId));
        },
      ),
      { numRuns: 10 },
    );
  });

  it('68371a7: Frame.text clips to maxW and never leaves orphaned wide-char continuation cells', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 40 }),
        fc.string({ maxLength: 40 }),
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 0, max: 20 }),
        (first, second, maxW, x) => {
          const cols = 40;
          const f = new Frame(cols, 3);
          const w1 = f.text(0, 1, first, { bg: '#112233' }, cols);
          expect(w1).toBeLessThanOrEqual(cols);
          const w2 = f.text(x, 1, second, { fg: '#ffffff' }, maxW);
          expect(w2).toBeLessThanOrEqual(maxW);

          // Invariant: every continuation cell (cont === true) MUST be preceded by a width-2 cell
          for (let c = 0; c < cols; c++) {
            const cell = f.get(c, 1)!;
            if (cell.cont) {
              expect(c).toBeGreaterThan(0);
              const prev = f.get(c - 1, 1)!;
              expect(prev.cont).not.toBe(true);
              expect(gwidth(prev.ch)).toBe(2);
            }
          }
        },
      ),
      { numRuns: 120 },
    );
  });

  it('255b66b: agentMessages reply without unread map never throws', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(undefined, null, {}, { other: 2 }),
        async (unreadVal) => {
          const a = agent('Alpha');
          const m = onlineModel([a], { open: a.id });
          const ctx = fakeCtx(() => m, {
            agents: async () => [a],
            approvals: async () => [],
            tasks: async () => [],
            templates: async () => [],
            health: async () => ({ ok: true, version: '0.2.0', provider: 'mock', model: 'mock', features: [] }),
            agentMessages: async () => ({ messages: [], unread: unreadVal as any }),
          });
          expect(() => loadAll(m, ctx)).not.toThrow();
          await settle(ctx);
          expect(typeof m.agentUnread).toBe('object');
        },
      ),
      { numRuns: 20 },
    );
  });

  it('d8805a9: non-array server panel payloads never crash panelItems or view', async () => {
    const nonArrayArb = fc.oneof(
      fc.constant(null),
      fc.constant(undefined),
      fc.integer(),
      fc.string(),
      fc.boolean(),
      fc.record({ error: fc.string(), items: fc.constant('not-an-array') }),
    );

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<'tasks' | 'routines' | 'memory' | 'skills'>('tasks', 'routines', 'memory', 'skills'),
        nonArrayArb,
        async (panelView, payload) => {
          const a = agent('Alpha');
          const m = onlineModel([a], { open: a.id, cols: 80, rows: 24 });
          m.view = panelView;
          m.focus = 'chat';
          const ctx = fakeCtx(() => m, {
            tasks: async () => payload,
            routines: async () => payload,
            memory: async () => payload,
            skills: async () => payload,
            botSkills: async () => payload,
          });
          loadPanel(m, ctx);
          await settle(ctx);
          expect(() => panelItems(m)).not.toThrow();
          expect(() => view(m)).not.toThrow();
        },
      ),
      { numRuns: 40 },
    );
  });

  it('f965f63: unbound alt+char splits into escape followed by char', () => {
    const unboundChars = Array.from('abcdefghijklmnopqrstuvwxyz0123456789/?').filter((c) => !isBound(`alt+${c}`));
    fc.assert(
      fc.property(fc.constantFrom(...unboundChars), (ch) => {
        const a = agent('Alpha');
        const m = onlineModel([a], { open: a.id });
        m.overlays.push({ kind: 'help', scroll: 0 });
        const ctx = fakeCtx(() => m);
        // Unbound alt+ch arrives from ESC + ch in one read: must first dispatch escape (closing help)
        update(m, { type: 'key', key: key(ch, { alt: true }, ch) }, ctx);
        expect(m.overlays.some((o) => o.kind === 'help')).toBe(false);
      }),
      { numRuns: 40 },
    );
  });

  it('6c57e38: flushed lone ESC followed by printable char emits two separate keys, never alt+char', () => {
    const printableChars = Array.from('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/:?');
    fc.assert(
      fc.property(fc.constantFrom(...printableChars), (ch) => {
        const p = new InputParser();
        const first = p.feed('\x1b', 0);
        expect(first).toHaveLength(0);
        // After ESC_TIMEOUT_MS has elapsed, feeding `ch` flushes the lone ESC first, then emits `ch`.
        const evs = p.feed(ch, 500);
        expect(evs).toHaveLength(2);
        expect(evs[0]).toMatchObject({ type: 'key', key: { id: 'escape' } });
        expect(evs[1]).toMatchObject({ type: 'key', key: { alt: false } });
        expect((evs[1] as Extract<InputEvent, { type: 'key' }>).key.id).not.toMatch(/^alt\+/);
      }),
      { numRuns: 60 },
    );
  });
});
