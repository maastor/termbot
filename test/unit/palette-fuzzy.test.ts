import { describe, expect, it } from 'vitest';
import { filteredCommands, fuzzy } from '../../src/state/commands.js';
import { buildComposerPopupItems, matchScore, termbotSlashCommands } from '../../src/state/composer.js';
import { act, update } from '../../src/state/update.js';
import { key } from '../../src/term/input.js';
import { agent, fakeCtx, onlineModel } from '../helpers/fixtures.js';

describe('MT-76 palette fuzzy scoring and ranking', () => {
  it('strictly ranks exact > prefix > word-boundary substring > mid-word substring > subsequence > no-match', () => {
    const exact = fuzzy('res', 'Res');
    const prefix = fuzzy('res', 'Research — Research bot');
    const wordWhole = fuzzy('res', 'Open res panel');
    const wordBoundary = fuzzy('res', 'Backups & restore (schedule, download, restore)');
    const midWord = fuzzy('res', 'Run traces (provider, model, tokens, latency, failures)');
    const tightSubseq = fuzzy('res', 'Repository tasks for the selected bot');
    const scatteredSubseq = fuzzy('res', 'Computers (sandboxed machines)');
    const miss = fuzzy('res', 'Quit');

    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(wordWhole);
    expect(wordWhole).toBeGreaterThan(wordBoundary);
    expect(wordBoundary).toBeGreaterThan(midWord);
    expect(midWord).toBeGreaterThan(tightSubseq);
    expect(tightSubseq).toBeGreaterThan(scatteredSubseq);
    expect(scatteredSubseq).toBeGreaterThan(0);
    expect(miss).toBe(-1);
  });

  it('never inverts tiers on very long labels or long queries', () => {
    const longPrefix = 'Res' + 'x'.repeat(2000);
    const shortMidWord = 'Ares';
    expect(fuzzy('res', longPrefix)).toBeGreaterThan(fuzzy('res', shortMidWord));

    const farSubstring = 'x'.repeat(1500) + 'res';
    const tightSubseq = 'R e s';
    expect(fuzzy('res', farSubstring)).toBeGreaterThan(fuzzy('res', tightSubseq));
    expect(fuzzy('res', farSubstring)).toBeGreaterThan(0);

    const longQuery = 'a'.repeat(400);
    const exactSub = 'zz' + longQuery + 'zz';
    const subseq = 'a '.repeat(400);
    expect(fuzzy(longQuery, exactSub)).toBeGreaterThan(fuzzy(longQuery, subseq));
  });

  it('finds later word-boundary substring even when an earlier mid-word match exists', () => {
    const laterWordBoundary = fuzzy('res', 'Address & restore');
    const midWordOnly = fuzzy('res', 'Address book');
    expect(laterWordBoundary).toBeGreaterThan(midWordOnly);
  });

  it('prefers word-initial and tighter subsequences over scattered mid-word subsequences', () => {
    expect(fuzzy('gtm', 'Go to Memory')).toBeGreaterThan(fuzzy('gtm', 'Toggle automatic memory recall'));
    expect(fuzzy('res', 'Go to Routines')).toBeGreaterThan(fuzzy('res', 'Computers (sandboxed machines)'));
  });

  it('ranks filteredCommands for "res" with exact/prefix/substring ahead of scattered subsequences', () => {
    const exactBot = agent('Res', { title: '' });
    const research = agent('Research', { title: 'Research bot' });
    const m = onlineModel([research, exactBot], { open: research.id });
    m.features.usage = true;
    m.pause.bots = [research.id];

    const labels = filteredCommands(m, 'res').map((c) => c.label);
    const idx = (needle: string) => labels.findIndex((l) => l.includes(needle));

    expect(labels[0]).toBe('Res');
    expect(idx('Resume this bot')).toBeGreaterThan(0);
    expect(idx('Research — Research bot')).toBeGreaterThan(0);
    expect(idx('Backups & restore')).toBeGreaterThan(idx('Research — Research bot'));
    expect(idx('Run traces')).toBeGreaterThan(idx('Backups & restore'));
    expect(idx('Repository tasks')).toBeGreaterThan(idx('Run traces'));
    expect(idx('Computers')).toBeGreaterThan(idx('Repository tasks'));
  });

  it('ranks word-boundary "Go to Memory" ahead of mid-word "Remember something" for "mem"', () => {
    const m = onlineModel([agent('Helper')], { open: 'agent-helper' });
    const labels = filteredCommands(m, 'mem').map((c) => c.label);
    const idx = (needle: string) => labels.findIndex((l) => l.includes(needle));

    expect(idx('Memory upkeep')).toBeGreaterThanOrEqual(0);
    expect(idx('Go to Memory')).toBeGreaterThan(idx('Memory upkeep'));
    expect(idx('Remember something')).toBeGreaterThan(idx('Go to Memory'));
  });

  it('matches Maestro Web parity for composer popup scoring on "res" across slash, mention, skill, and MCP', () => {
    expect(matchScore('res', 'res')).toBeGreaterThan(matchScore('res', 'reset'));
    expect(matchScore('res', 'reset')).toBeGreaterThan(matchScore('res', 'auto-reset'));
    expect(matchScore('res', 'auto-reset')).toBeGreaterThan(matchScore('res', 'compress'));
    expect(matchScore('res', 'compress')).toBeGreaterThan(matchScore('res', 'clear', 'Reset session'));
    expect(matchScore('res', 'clear', 'Reset session')).toBeGreaterThan(matchScore('res', 'workspaces'));

    const slash = buildComposerPopupItems(
      { kind: 'slash', start: 0, end: 4, query: 'res' },
      {
        agents: [],
        commands: termbotSlashCommands(),
        skills: [{ name: 'reset', description: 'Reset context', scope: 'shared', enabled: true }],
      },
    );
    expect(slash.map((x) => x.label)).toEqual(['/reset', '/traces', '/workspaces']);

    const mentions = buildComposerPopupItems(
      { kind: 'mention', start: 0, end: 4, query: 'res' },
      {
        agents: [
          { id: '1', name: 'Arden-S', title: 'Member' },
          { id: '2', name: 'Resetter', title: 'Prefix' },
          { id: '3', name: 'Res', title: 'Exact' },
        ],
        roomMemberIds: ['1'],
      },
    );
    expect(mentions.map((x) => x.label)).toEqual(['@Res', '@Resetter', '@Arden-S']);
  });

  it('toasts instead of silently no-oping when bot-context commands run without a target or open bot', () => {
    const botTargetCmds = ['edit-agent', 'rename-agent', 'delete-agent', 'pin', 'primary', 'section'];
    for (const cmd of botTargetCmds) {
      const m = onlineModel([], { open: null });
      const ctx = fakeCtx(() => m);
      act(m, cmd, ctx);
      expect(m.toast?.text, `expected toast for ${cmd}`).toMatch(/bot/i);
    }

    const openBotCmds = ['clear-chat', 'new-task', 'new-routine', 'retry', 'editor'];
    for (const cmd of openBotCmds) {
      const m = onlineModel([], { open: null });
      const ctx = fakeCtx(() => m);
      act(m, cmd, ctx);
      expect(m.toast?.text, `expected toast for ${cmd}`).toMatch(/bot/i);
    }

    // Palette opened while a bot is open, then botCursor cleared while in bots focus
    const a = agent('Ava');
    const m = onlineModel([a], { open: a.id });
    m.focus = 'bots';
    m.botCursor = null;
    const ctx = fakeCtx(() => m);
    act(m, 'palette', ctx);
    for (const ch of 'Rename bot') update(m, { type: 'key', key: key(ch, {}, ch) }, ctx);
    update(m, { type: 'key', key: key('enter') }, ctx);
    expect(m.overlays).toEqual([]);
    expect(m.toast?.text).toMatch(/select a bot first/i);
  });
});
