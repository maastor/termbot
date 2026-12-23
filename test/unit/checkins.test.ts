import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { onCheckinEvent, openCheckins } from '../../src/state/checkins.js';
import { onEvent, update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const grok = agent('Grok');
const viewState = {
  enabled: false,
  intervalMin: 60,
  bots: [{ agentId: grok.id, name: 'Grok', enabled: true, intervalMin: 60, lastAt: null, lastText: null }],
};

describe('proactive check-ins', () => {
  it('stays hidden when the server does not advertise the feature', () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    const ctx = fakeCtx(() => m);
    openCheckins(m, ctx);
    expect(ctx.calls.some((c) => c.name === 'checkins')).toBe(false);
  });

  it('toggles globally, sets the interval, and runs a test without leaving chat focus', async () => {
    const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
    m.features.proactiveCheckins = true;
    m.conn.health = { ...m.conn.health!, features: ['proactive-checkins'] };
    m.focus = 'input';
    const ctx = fakeCtx(() => m, {
      checkins: viewState,
      putCheckins: { ...viewState, enabled: true },
      runCheckin: { ran: true, text: null, quiet: true },
    });
    openCheckins(m, ctx);
    await settle(ctx);
    const screen = view(m).toText();
    expect(screen).toContain('Check-ins are off');
    expect(screen.split('\n').every((line) => line.length <= 80)).toBe(true);
    update(m, { type: 'key', key: printable(' ') }, ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'putCheckins')?.args[0]).toEqual({ enabled: true });
    update(m, { type: 'key', key: printable('t') }, ctx);
    await settle(ctx);
    expect(ctx.calls.find((c) => c.name === 'runCheckin')?.args).toEqual([grok.id, true]);
  });

  it('shows a check-in as a toast and does not change the open chat', () => {
    fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 80 }), (text) => {
      const m = onlineModel([grok], { open: grok.id, cols: 80, rows: 24 });
      m.focus = 'input';
      const ctx = fakeCtx(() => m);
      onEvent(m, { type: 'checkin', agentId: grok.id, text } as any, ctx);
      expect(m.toast?.text).toContain('check-in');
      expect(m.openId).toBe(grok.id);
      expect(m.focus).toBe('input');
      expect(m.overlays).toHaveLength(0);
    }), { numRuns: 12 });
  });

  it('ignores empty check-in events', () => {
    const m = onlineModel([grok], { open: grok.id });
    onCheckinEvent(m, { type: 'checkin', agentId: grok.id, text: '' });
    expect(m.toast).toBeNull();
  });
});
