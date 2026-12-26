import { describe, expect, it } from 'vitest';
import type { Skill } from '../../src/api/types.js';
import { reconcile, update } from '../../src/state/update.js';
import { InputParser } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const ava = agent('Ava');

function session() {
  const m = onlineModel([ava], { cols: 100, rows: 24, open: ava.id });
  m.conn.health!.features = ['operator-workspace', 'multiple-chats', 'parallel-tasks'];
  m.features.multipleChats = true;
  m.features.parallelTasks = true;
  const ctx = fakeCtx(() => m, {
    agents: [ava],
    chatTasks: [],
    createChat: { id: 'side-1', title: 'Topic', updatedAt: 1, unread: 0 },
  });
  const parser = new InputParser();
  const type = (text: string) => {
    for (const event of parser.feed(text)) update(m, event, ctx);
    reconcile(m);
  };
  return { m, ctx, type, screen: () => view(m).toText() };
}

describe('MT-68/MT-75 unknown slash command handling', () => {
  it('rejects unknown single-token /word locally with parity error toast, clears composer, and never sends', async () => {
    const { m, ctx, type, screen } = session();
    type('/zzzunknown\r');
    await settle(ctx);
    expect(ctx.calls.some((c) => c.name === 'send')).toBe(false);
    expect(m.toast?.kind).toBe('error');
    expect(m.toast?.text).toBe('Unknown command: /zzzunknown. Type /help for commands.');
    expect(screen()).toContain('Unknown command: /zzzunknown. Type /help for commands.');
    expect(m.input.text).toBe('');
    expect(m.drafts[`${ava.id}:main`] ?? '').toBe('');
    expect(m.focus).toBe('input');
    expect(m.sending.size).toBe(0);

    // Subsequent message composes cleanly without stale unknown command prefix
    type('hello\r');
    await settle(ctx);
    expect(ctx.calls.filter((c) => c.name === 'send').map((c) => c.args[1])).toEqual(['hello']);
  });

  it('rejects hyphenated, underscored, and whitespace-padded unknown single-token commands and clears composer', async () => {
    for (const [raw, expected] of [
      ['/not-a-cmd', '/not-a-cmd'],
      ['/bad_cmd', '/bad_cmd'],
      ['/UnknownCmd2', '/UnknownCmd2'],
      ['  /ZZZ_bad-1  ', '/ZZZ_bad-1'],
    ] as const) {
      const { m, ctx, type } = session();
      type(`${raw}\r`);
      await settle(ctx);
      expect(ctx.calls.some((c) => c.name === 'send')).toBe(false);
      expect(m.toast?.kind).toBe('error');
      expect(m.toast?.text).toBe(`Unknown command: ${expected}. Type /help for commands.`);
      expect(m.input.text).toBe('');
      expect(m.drafts[`${ava.id}:main`] ?? '').toBe('');
    }
  });

  it('keeps known commands, aliases, and /side with args working', async () => {
    const s1 = session();
    s1.type('/help\r');
    await settle(s1.ctx);
    expect(s1.m.overlays.at(-1)?.kind).toBe('help');
    expect(s1.ctx.calls.some((c) => c.name === 'send')).toBe(false);

    const s2 = session();
    s2.type('/chat\r');
    await settle(s2.ctx);
    expect(s2.m.overlays.at(-1)?.kind).toBe('chats');
    expect(s2.ctx.calls.some((c) => c.name === 'send')).toBe(false);

    const s3 = session();
    s3.type('/side Topic\r');
    await settle(s3.ctx);
    expect(s3.ctx.calls.some((c) => c.name === 'createChat')).toBe(true);
    expect(s3.ctx.calls.some((c) => c.name === 'send')).toBe(false);
  });

  it('still sends file paths starting with / and multi-token slash messages as chat text', async () => {
    const paths = ['/usr/bin', '/etc/hosts', '/var/log/app.log', '/foo.txt', '/.env', '/usr/bin is a path', '/zzzunknown with args'];
    for (const text of paths) {
      const { m, ctx, type } = session();
      type(`${text}\r`);
      await settle(ctx);
      expect(ctx.calls.filter((c) => c.name === 'send').map((c) => c.args[1])).toEqual([text]);
      expect(m.toast).toBeNull();
    }
  });

  it('still sends enabled composer skills invoked as /skill-name, but rejects disabled ones', async () => {
    const skills: Skill[] = [
      { name: 'deploy-check', description: 'Verify deploy', body: '', scope: 'bot', enabled: true },
      { name: 'old-skill', description: 'Disabled', body: '', scope: 'bot', enabled: false },
    ];
    const s1 = session();
    s1.m.composerSkills[ava.id] = skills;
    s1.m.input = { text: '/deploy-check', cursor: '/deploy-check'.length };
    s1.m.composerPopup = { idx: 0, dismissed: { start: 0, kind: 'slash' } };
    s1.type('\r');
    await settle(s1.ctx);
    expect(s1.ctx.calls.filter((c) => c.name === 'send').map((c) => c.args[1])).toEqual(['/deploy-check']);

    const s2 = session();
    s2.m.composerSkills[ava.id] = skills;
    s2.type('/old-skill\r');
    await settle(s2.ctx);
    expect(s2.ctx.calls.some((c) => c.name === 'send')).toBe(false);
    expect(s2.m.toast?.text).toBe('Unknown command: /old-skill. Type /help for commands.');
    expect(s2.m.input.text).toBe('');
  });
});
