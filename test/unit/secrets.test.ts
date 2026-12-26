import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/client.js';
import type { SecretRequest } from '../../src/api/types.js';
import { key, printable } from '../../src/term/input.js';
import { loadAll, onEvent, update } from '../../src/state/update.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const A = agent('Ana'), B = agent('Bo');
const REQ: SecretRequest = { id: 'sr1', agentId: A.id, agentName: 'Ana', name: 'GITHUB_TOKEN', label: 'GitHub token', origin: 'https://api.github.com', reason: 'to open the pull request', createdAt: 1, expiresAt: 9e12 };
const VALUE = 'ghp_SuperSecret123';

function setup(o: { feature?: boolean; responses?: Record<string, unknown> } = {}) {
  const m = onlineModel([A, B], { open: A.id, cols: 130, rows: 36 });
  m.focus = 'input'; m.features.secrets = o.feature !== false;
  const ctx = fakeCtx(() => m, { answerSecret: { status: 'saved' }, ...(o.responses ?? {}) });
  const press = (...ids: string[]) => { for (const id of ids) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx); };
  const type = (s: string) => { for (const ch of s) press(ch); };
  const req = () => onEvent(m, { type: 'secret_request', request: REQ }, ctx);
  const focusRequest = () => { req(); press('alt+s'); };
  return { m, ctx, press, type, screen: () => view(m).toText(), req, focusRequest };
}

describe('secret request card', () => {
  it('shows who asks, what for and where it is sent; rings once; value never mentioned', () => {
    const s = setup(); s.req();
    const t = s.screen();
    expect(t).toContain('Ana needs a secret'); expect(t).toContain('GitHub token'); expect(t).toContain('https://api.github.com'); expect(t).toContain('M-s focus');
    s.press('x');
    expect(s.m.input.text).toBe('x');
    expect(s.ctx.calls).toHaveLength(0);
    s.press('alt+s');
    expect(s.screen()).toContain('x decline');
    expect(s.ctx.notified.at(-1)).toMatchObject({ title: 'Ana needs a secret', urgent: true });
  });
  it('types into a masked field: the screen shows dots, never the value; only the POST body carries it', async () => {
    const s = setup(); s.focusRequest();
    s.press('enter');
    expect(s.m.overlays.at(-1)).toMatchObject({ kind: 'form' });
    s.type(VALUE);
    const t = s.screen();
    expect(t).not.toContain(VALUE); expect(t).not.toContain('ghp_'); expect(t).toContain('•'.repeat(VALUE.length));
    s.press('enter'); await settle(s.ctx);
    expect(s.ctx.calls.filter((c) => c.name === 'answerSecret')).toEqual([{ name: 'answerSecret', args: ['sr1', { value: VALUE }] }]);
    expect(s.m.overlays).toHaveLength(0);
    expect(s.m.secrets).toHaveLength(0);
    expect(s.m.toast?.text).toMatch(/Saved GITHUB_TOKEN for Ana/);
    // nowhere else: composer, drafts, history, toast, notifications, screen
    expect(JSON.stringify([s.m.input.text, s.m.drafts, s.m.toast, s.ctx.notified, s.m.history ?? null])).not.toContain(VALUE);
    expect(s.screen()).not.toContain(VALUE);
  });
  it('an empty value is refused in the form; esc leaves it pending; S answers it later', async () => {
    const s = setup(); s.focusRequest();
    s.press('enter', 'enter');
    expect((s.m.overlays.at(-1) as any).error).toMatch(/Type the value/);
    expect(s.ctx.calls.some((c) => c.name === 'answerSecret')).toBe(false);
    s.press('escape');
    expect(s.m.overlays).toHaveLength(0);
    expect(s.m.secrets).toHaveLength(1);
    expect(s.screen()).toContain('enter type it'); // still a card
    s.press('escape');
    expect(s.m.dismissedSecrets.has('sr1')).toBe(true);
    s.m.focus = 'bots'; s.press('S');
    expect(s.m.overlays.at(-1)).toMatchObject({ kind: 'form' });
  });
  it('x declines with { decline: true }', async () => {
    const s = setup(); s.focusRequest(); s.press('x'); await settle(s.ctx);
    expect(s.ctx.calls.find((c) => c.name === 'answerSecret')?.args).toEqual(['sr1', { decline: true }]);
    expect(s.m.secrets).toHaveLength(0);
  });
  it('answered elsewhere closes the prompt; a 409 is friendly; the failure keeps no value', async () => {
    const s = setup(); s.focusRequest(); s.press('enter'); s.type(VALUE);
    onEvent(s.m, { type: 'secret_request_resolved', id: 'sr1', status: 'saved' }, s.ctx);
    expect(s.m.overlays).toHaveLength(0);
    expect(s.m.toast?.text).toMatch(/answered elsewhere/);
    const f = setup({ responses: { answerSecret: new ApiError(409, 'x', 'gone') } }); f.focusRequest(); f.press('enter'); f.type(VALUE); f.press('enter'); await settle(f.ctx);
    expect(f.m.toast?.text).toMatch(/no longer waiting/);
    const g = setup({ responses: { answerSecret: new ApiError(500, 'x', 'boom') } }); g.focusRequest(); g.press('enter'); g.type(VALUE); g.press('enter'); await settle(g.ctx);
    expect(g.m.toast?.text).toMatch(/Couldn't save the secret/);
    expect(JSON.stringify([g.m.toast, g.m.input.text])).not.toContain(VALUE);
  });
  it('loads waiting requests on connect and stays off on a server without them', async () => {
    const on = setup({ feature: false, responses: { agents: [A, B], secretRequests: [REQ] } });
    loadAll(on.m, on.ctx); await settle(on.ctx);
    expect(on.m.features.secrets).toBe(true); expect(on.m.secrets).toHaveLength(1);
    const off = setup({ feature: false, responses: { agents: [A, B], secretRequests: new ApiError(404, 'x', 'x') } });
    loadAll(off.m, off.ctx); await settle(off.ctx);
    expect(off.m.features.secrets).toBe(false);
    off.m.focus = 'bots'; off.press('S');
    expect(off.m.overlays).toHaveLength(0);
  });

  it('allows /stop, /cancel, and ^c to decline an Esc-dismissed secret instead of blocking or queuing behind it', async () => {
    // 1) Foreground running + Esc-dismissed secret: /stop declines secret and stops run
    const s1 = setup({ stop: { stopped: true } });
    s1.m.running.add(`agent:${A.id}`);
    s1.focusRequest();
    s1.press('escape');
    expect(s1.m.dismissedSecrets.has('sr1')).toBe(true);
    s1.type('/stop');
    s1.press('enter');
    await settle(s1.ctx);
    expect(s1.ctx.calls.some((c) => c.name === 'send')).toBe(false);
    expect(s1.ctx.calls.find((c) => c.name === 'answerSecret')?.args).toEqual(['sr1', { decline: true }]);
    expect(s1.ctx.calls.some((c) => c.name === 'stop' && c.args[0] === A.id)).toBe(true);
    expect(s1.m.secrets).toHaveLength(0);
    expect(s1.m.dismissedSecrets.has('sr1')).toBe(false);

    // 2) Parallel task awaiting Esc-dismissed secret (foreground idle): /stop must NOT queue via send()
    const s2 = setup({ cancelChatTask: { ok: true } });
    s2.m.features.parallelTasks = true;
    const taskSecret: SecretRequest = { ...REQ, id: 'sr-task', taskId: 't1', taskNumber: 1, parentThreadId: `agent:${A.id}` };
    s2.m.chatTasks[`agent:${A.id}`] = [{
      id: 't1', agentId: A.id, chatId: 'main', parentThreadId: `agent:${A.id}`, taskThreadId: 'task:t1',
      taskNumber: 1, title: 'Needs secret', status: 'running', awaitingHuman: 'secret', createdAt: 1, updatedAt: 1,
    } as any];
    onEvent(s2.m, { type: 'secret_request', request: taskSecret }, s2.ctx);
    s2.press('alt+s', 'escape');
    expect(s2.m.dismissedSecrets.has('sr-task')).toBe(true);
    s2.type('/stop');
    s2.press('enter');
    await settle(s2.ctx);
    expect(s2.ctx.calls.some((c) => c.name === 'send')).toBe(false);
    expect(s2.ctx.calls.find((c) => c.name === 'answerSecret')?.args).toEqual(['sr-task', { decline: true }]);
    expect(s2.ctx.calls.find((c) => c.name === 'cancelChatTask')?.args).toEqual([A.id, 'main', 't1']);
    expect(s2.m.secrets).toHaveLength(0);

    // 3) Bare /cancel and ^c unblock an Esc-dismissed secret even when foreground running is false
    const s3 = setup();
    s3.focusRequest();
    s3.press('escape');
    s3.type('/cancel');
    s3.press('enter');
    await settle(s3.ctx);
    expect(s3.ctx.calls.some((c) => c.name === 'send')).toBe(false);
    expect(s3.ctx.calls.find((c) => c.name === 'answerSecret')?.args).toEqual(['sr1', { decline: true }]);
    expect(s3.m.secrets).toHaveLength(0);

    const s4 = setup();
    s4.focusRequest();
    s4.press('escape');
    s4.press('ctrl+c');
    await settle(s4.ctx);
    expect(s4.ctx.calls.find((c) => c.name === 'answerSecret')?.args).toEqual(['sr1', { decline: true }]);
    expect(s4.m.secrets).toHaveLength(0);

    // 4) /stop #1 with Esc-dismissed task secret cancels directly instead of queuing
    const s5 = setup({ cancelChatTask: { ok: true } });
    s5.m.features.parallelTasks = true;
    s5.m.chatTasks[`agent:${A.id}`] = [{
      id: 't1', agentId: A.id, chatId: 'main', parentThreadId: `agent:${A.id}`, taskThreadId: 'task:t1',
      taskNumber: 1, title: 'Needs secret', status: 'running', awaitingHuman: 'secret', createdAt: 1, updatedAt: 1,
    } as any];
    onEvent(s5.m, { type: 'secret_request', request: taskSecret }, s5.ctx);
    s5.press('alt+s', 'escape');
    s5.type('/stop #1');
    s5.press('enter');
    await settle(s5.ctx);
    expect(s5.ctx.calls.some((c) => c.name === 'send')).toBe(false);
    expect(s5.ctx.calls.find((c) => c.name === 'answerSecret')?.args).toEqual(['sr-task', { decline: true }]);
    expect(s5.ctx.calls.find((c) => c.name === 'cancelChatTask')?.args).toEqual([A.id, 'main', 't1']);
  });
});
