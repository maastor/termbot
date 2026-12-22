import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import { checkOnboarding } from '../../src/state/onboarding.js';
import { loadAll, update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const bots = [agent('Ada'), agent('Bob')];
const onboarding = { needed: true, timezone: 'Europe/Paris', agents: bots, templates: [{ id: 'dev', name: 'Coder' }] };
const done = { status: 'done', routineId: 'daily' };

async function setup(responses: Record<string, unknown> = {}, firstRun = false) {
  const m = onlineModel(bots, { rows: 24, cols: 80 });
  const ctx = fakeCtx(() => m, { agents: bots, onboarding, completeOnboarding: done, ...responses });
  const press = (...ids: string[]) => {
    for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx);
  };
  if (firstRun) { m.firstRun = true; loadAll(m, ctx); }
  else checkOnboarding(m, ctx);
  await settle(ctx);
  return { m, press, screen: () => view(m).toText(), calls: (name = 'completeOnboarding') => ctx.calls.filter(c => c.name === name).map(c => c.args[0]), flush: () => settle(ctx) };
}

describe('optional first-run routine at 80x24', () => {
  it('keeps the fast path unscheduled and uses the server zone', async () => {
    const s = await setup();
    expect(s.screen()).toContain('daily brief');
    s.press('enter', ...'Max', 'enter');
    await s.flush();
    expect(s.calls()).toEqual([{ name: 'Max', timezone: 'Europe/Paris', style: 'balanced' }]);
    expect(s.m.overlays).toHaveLength(0);
  });

  it('opt-in with a template reviews the new bot, time and timezone before one write', async () => {
    const s = await setup({ completeOnboarding: { ...done, agentId: 'new' }, agents: [...bots, agent('Coder', { id: 'new' })] });
    s.press('enter', 'tab', 'tab', 'tab', 'tab');
    expect(s.screen()).toContain('template');
    s.press('+', 'tab');
    expect(s.screen()).toContain('HH:MM');
    s.press(...'07:30', 'tab', ...'Priorities', 'enter');
    expect(s.screen()).toContain('Coder');
    s.press('enter', 'enter');
    expect(s.screen()).toContain('07:30 Europe/Paris');
    expect(s.screen()).toContain('Coder');
    expect(s.calls()).toEqual([]);
    s.press('escape');
    expect(s.screen()).toContain('Priorities');
    s.press('enter', 'enter', 'y', 'enter');
    await s.flush();
    expect(s.calls()).toEqual([{ timezone: 'Europe/Paris', style: 'balanced', template: 'dev', brief: { time: '07:30', prompt: 'Priorities' } }]);
    expect(s.m.openId).toBe('new');
    expect(s.m.toast?.text).toContain('07:30');
  });

  it('rejects invalid time, requires a specific existing bot and reports a missing routine receipt', async () => {
    const s = await setup({ completeOnboarding: { status: 'done' } });
    s.press('enter', 'tab', 'tab', 'tab', 'tab', 'tab', ...'24:01', 'enter');
    expect(s.screen()).toContain('00:00');
    expect(s.calls()).toEqual([]);
    s.press('ctrl+u', ...'19:21', 'enter', 'down', 'enter');
    expect(s.screen()).toContain('Bob');
    s.press('y');
    await s.flush();
    expect(s.calls()).toEqual([{ timezone: 'Europe/Paris', style: 'balanced', brief: { time: '19:21', agentId: bots[1].id } }]);
    expect(s.m.toast?.text).toMatch(/not confirm.*brief/);
  });

  it('does not ask Maestro to guess the target or zone, and leaves setup editable on failure', async () => {
    const s = await setup({ onboarding: { ...onboarding, agents: [] }, completeOnboarding: new ApiError(503, 'busy', 'Please retry') });
    s.press('enter', 'tab', 'ctrl+u', 'tab', 'tab', 'tab', 'tab', ...'12:34', 'enter');
    expect(s.screen()).toContain('time zone');
    s.press('tab', 'tab', 'tab', ...'UTC', 'enter');
    expect(s.screen()).toContain('first bot');
    expect(s.calls()).toEqual([]);
    s.press('tab', 'tab', 'tab', ...'Helper', 'enter', 'enter', 'y');
    await s.flush();
    expect(s.screen()).toContain('Please retry');
    expect(s.screen()).toContain('Helper');
    expect(s.calls()).toEqual([{ timezone: 'UTC', style: 'balanced', template: 'dev', botName: 'Helper', brief: { time: '12:34' } }]);
  });

  it('offers retry for transient setup failures; a failed skip never completes setup', async () => {
    let tries = 0;
    const failure = new ApiError(503, 'busy', 'try again');
    const s = await setup({ onboarding: () => tries++ ? onboarding : failure, skipOnboarding: failure });
    expect(s.screen()).toContain('Retry setup');
    s.press('enter');
    await s.flush();
    expect(s.screen()).toContain('Welcome to Maestro');
    s.press('down', 'enter');
    await s.flush();
    expect(s.screen()).toContain('Welcome to Maestro');
    expect(s.m.toast?.text).toContain('try again');
    expect(s.calls()).toEqual([]);
  });

  it('keeps the provider choice recoverable until the server confirms it', async () => {
    const s = await setup({ providers: { providers: [{ id: 'mock', kind: 'mock' }] }, get: { clis: [] }, putSettings: { provider: 'other' } }, true);
    s.press('enter', 'enter');
    await s.flush();
    expect(s.calls('putSettings')).toHaveLength(1);
    expect(s.calls('onboarding')).toEqual([]);
    expect(s.m.local.onboarded).toBeFalsy();
    expect(s.screen()).toContain('Welcome to termBot');
    s.press('end', 'enter');
    await s.flush();
    expect(s.screen()).toContain('Welcome to Maestro');
  });
});

describe('Run setup again', () => {
  const completed = { ...onboarding, needed: false, status: 'done', userMd: 'other notes\n<!-- onboarding:start -->\nExisting profile\n<!-- onboarding:end -->' };
  const reset = { ...completed, status: null };
  const open = async (s: Awaited<ReturnType<typeof setup>>) => {
    s.press('ctrl+k', ...'Run setup again', 'enter');
    await s.flush();
  };

  it('requires separate reset and finish confirmations even when chats suppress the welcome prompt', async () => {
    let current: typeof completed | typeof reset = completed;
    const s = await setup({ onboarding: () => current, resetOnboarding: () => current = reset });
    await open(s);
    expect(s.screen()).toContain('Setup: done');
    s.press('enter', 'enter');
    expect(s.screen()).toContain(s.m.conn.url);
    expect(s.screen()).toContain('USER.md');
    s.press('escape');
    expect(s.calls('resetOnboarding')).toEqual([]);
    s.press('enter', 'y');
    await s.flush();
    expect(s.screen()).toContain('Set up Maestro');
    s.press(...'Ada', 'enter', 'enter');
    expect(s.screen()).toContain('No new bot or routine');
    expect(s.screen()).toContain('Existing profile');
    expect(s.screen()).not.toContain('other notes');
    expect(s.calls()).toEqual([]);
    s.press('escape');
    expect(s.screen()).toContain('Ada');
    s.press('enter', 'y');
    await s.flush();
    expect(s.calls('resetOnboarding')).toHaveLength(1);
    expect(s.calls()).toEqual([{ name: 'Ada', timezone: 'Europe/Paris', style: 'balanced' }]);
    expect(s.calls('putSettings')).toEqual([]);
    expect(s.m.overlays).toHaveLength(0);
  });

  it('shows current status after an uncertain reset and resumes without a second reset', async () => {
    let current: typeof completed | typeof reset = { ...completed, status: 'skipped' };
    const s = await setup({ onboarding: () => current, resetOnboarding: () => {
      current = reset;
      return new ApiError(0, 'offline', 'timed out');
    } });
    await open(s);
    s.press('enter', 'y');
    await s.flush();
    expect(s.screen()).toContain('timed out');
    expect(s.screen()).toContain('Setup: not completed');
    s.press('enter', 'y');
    await s.flush();
    expect(s.screen()).toContain('Set up Maestro');
    expect(s.calls('resetOnboarding')).toHaveLength(1);
    expect(s.calls()).toEqual([]);
  });

  it('keeps an uncertain brief in the form and refuses to replay after another completion', async () => {
    let current: typeof completed | typeof reset = reset;
    const s = await setup({ onboarding: () => current, completeOnboarding: () => {
      current = completed;
      return new ApiError(0, 'offline', 'timed out');
    } });
    await open(s);
    s.press('enter', 'y');
    await s.flush();
    s.press('tab', 'tab', 'tab', 'tab', 'tab', ...'08:59', 'enter', 'enter', 'y');
    await s.flush();
    expect(s.screen()).toContain('08:59');
    expect(s.screen()).toContain('unconfirmed');
    s.press('enter', 'enter', 'y');
    await s.flush();
    expect(s.screen()).toContain('Setup changed');
    expect(s.calls()).toHaveLength(1);
    expect(s.calls('resetOnboarding')).toEqual([]);
  });

  it('rejects stale setup and closing the view during a recheck', async () => {
    let current = completed;
    const s = await setup({ onboarding: () => current });
    await open(s);
    current = { ...completed, userMd: 'edited elsewhere' };
    s.press('enter', 'y');
    await s.flush();
    expect(s.screen()).toContain('Setup changed');
    s.press('enter', 'y', 'escape');
    await s.flush();
    expect(s.calls('resetOnboarding')).toEqual([]);
    expect(s.m.overlays).toHaveLength(0);
  });

  it.each([new ApiError(404, 'missing', 'missing'), { needed: false }])('does not reset older or incomplete servers', async result => {
    const s = await setup({ onboarding: result });
    await open(s);
    s.press('enter', 'y');
    expect(s.screen()).toContain('Update Maestro');
    expect(s.calls('resetOnboarding')).toEqual([]);
  });

  it.each([new ApiError(405, 'missing', 'missing'), { ok: true }, completed])('does not open a form after an unconfirmed reset', async result => {
    const s = await setup({ onboarding: completed, resetOnboarding: result });
    await open(s);
    s.press('enter', 'y');
    await s.flush();
    expect(s.screen()).toContain('Setup: done');
    expect(s.screen()).toMatch(/Update Maestro|not confirm/);
    expect(s.calls()).toEqual([]);
  });
});
