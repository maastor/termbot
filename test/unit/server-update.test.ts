import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import type { ServerUpdateStatus } from '../../src/api/types.js';
import { onEvent, update } from '../../src/state/update.js';
import { key, printable } from '../../src/term/input.js';
import { panelItems } from '../../src/ui/panels.js';
import { view } from '../../src/ui/view.js';
import { NOW, agent, fakeCtx, onlineModel, settle } from '../helpers/fixtures.js';

const ada = agent('Ada');

function status(over: Partial<ServerUpdateStatus> = {}): ServerUpdateStatus {
  return {
    running: '1.2.0',
    installed: '1.2.0',
    restartRequired: false,
    method: 'release',
    channel: 'stable',
    autoCheck: true,
    locked: { channel: false, autoCheck: false },
    latest: null,
    available: false,
    checking: false,
    checkedAt: NOW - 60_000,
    error: null,
    notesUrl: null,
    howTo: 'Run `maestro update`, then restart Maestro.',
    ...over,
  };
}

function setup(responses: Record<string, unknown> = {}, cols = 80, rows = 24) {
  const m = onlineModel([ada], { open: ada.id, cols, rows });
  const ctx = fakeCtx(() => m, {
    serverUpdate: status(),
    checkServerUpdate: status({ latest: '1.3.0', available: true, notesUrl: 'https://example.com/releases/1.3.0' }),
    putServerUpdateSettings: (patch: { channel?: 'stable' | 'latest'; autoCheck?: boolean }) => status(patch),
    ...responses,
  });
  const press = (...keys: string[]) => {
    for (const id of keys) update(m, { type: 'key', key: id.length === 1 ? printable(id) : key(id) }, ctx);
  };
  const openPalette = async () => {
    press('ctrl+k', ...'Server updates', 'enter');
    await settle(ctx);
  };
  return {
    m,
    ctx,
    press,
    openPalette,
    screen: () => view(m).toText(),
    calls: (name: string) => ctx.calls.filter((c) => c.name === name).map((c) => c.args),
    flush: () => settle(ctx),
  };
}

describe('remote Maestro server updates', () => {
  it('uses exact paths, methods, and JSON bodies', async () => {
    const calls: unknown[] = [];
    const api = new Api({
      baseUrl: 'http://localhost',
      fetchImpl: async (url, init) => {
        calls.push([init?.method, new URL(String(url)).pathname, init?.body ? JSON.parse(String(init.body)) : null]);
        return Response.json(status());
      },
    });
    await api.serverUpdate();
    await api.checkServerUpdate();
    await api.putServerUpdateSettings({ channel: 'latest', autoCheck: false });
    expect(calls).toEqual([
      ['GET', '/api/update', null],
      ['POST', '/api/update/check', {}],
      ['PUT', '/api/update/settings', { channel: 'latest', autoCheck: false }],
    ]);
  });

  it('opens from command palette and 8 Settings, rendering cleanly at 80x24', async () => {
    const s = setup();
    await s.openPalette();
    const out = s.screen();
    expect(out).toContain('Maestro server updates');
    expect(out).toContain('Maestro 1.2.0 (release)');
    expect(out).toContain('up to date');
    expect(out).toContain('Check for updates now');
    expect(out).toContain('Update channel');
    expect(out).toContain('Check for updates automatically');
    for (const line of out.split('\n')) expect(line.length).toBeLessThanOrEqual(80);

    s.press('escape');
    s.m.view = 'settings';
    s.m.focus = 'chat';
    s.m.panels.idx = panelItems(s.m).findIndex((row) => row.key === ':open-server-updates');
    expect(s.m.panels.idx).toBeGreaterThan(-1);
    s.press('enter');
    await s.flush();
    expect(s.m.overlays.at(-1)?.kind).toBe('admin');
    expect(s.screen()).toContain('Maestro server updates');
  });

  it('renders available release, git behind, restart required, and error states', async () => {
    const rel = setup({
      serverUpdate: status({ latest: '1.4.0', available: true, notesUrl: 'https://example.com/r/1.4.0' }),
    });
    await rel.openPalette();
    expect(rel.screen()).toContain('v1.4.0 available');
    expect(rel.screen()).toContain('Release notes');

    const git = setup({
      serverUpdate: status({ method: 'git', branch: 'main', behind: 3, latest: 'abc1234', available: true }),
    });
    await git.openPalette();
    expect(git.screen()).toContain('git · main');
    expect(git.screen()).toContain('3 new commits on main');

    const restart = setup({
      serverUpdate: status({ installed: '1.4.0', restartRequired: true }),
    });
    await restart.openPalette();
    expect(restart.screen()).toContain('v1.4.0 installed — restart Maestro to finish');

    const err = setup({
      serverUpdate: status({ error: 'network offline' }),
    });
    await err.openPalette();
    expect(err.screen()).toContain('Last check error: network offline');
  });

  it('runs check now via enter and c, updates channel and autoCheck via enter and space', async () => {
    let cur = status();
    const s = setup({
      serverUpdate: () => cur,
      checkServerUpdate: () => cur = status({ latest: '1.3.0', available: true, notesUrl: 'https://example.com/1.3.0' }),
      putServerUpdateSettings: (patch: { channel?: 'stable' | 'latest'; autoCheck?: boolean }) => cur = { ...cur, ...patch },
    });
    await s.openPalette();
    s.press('enter');
    await s.flush();
    expect(s.calls('checkServerUpdate')).toHaveLength(1);
    expect(s.screen()).toContain('v1.3.0 available');

    s.press('c');
    await s.flush();
    expect(s.calls('checkServerUpdate')).toHaveLength(2);

    s.press('down', 'enter');
    await s.flush();
    expect(s.calls('putServerUpdateSettings')).toEqual([[{ channel: 'latest' }]]);
    expect(s.screen()).toContain('latest (enter: stable)');

    s.press('space');
    await s.flush();
    expect(s.calls('putServerUpdateSettings')).toEqual([[{ channel: 'latest' }], [{ channel: 'stable' }]]);

    s.press('down', 'space');
    await s.flush();
    expect(s.calls('putServerUpdateSettings')).toEqual([
      [{ channel: 'latest' }],
      [{ channel: 'stable' }],
      [{ autoCheck: false }],
    ]);
    expect(s.screen()).toContain('off');

    s.press('enter');
    await s.flush();
    expect(s.calls('putServerUpdateSettings')).toHaveLength(4);
    expect(s.screen()).toContain('on');
  });

  it('blocks env-locked channel and autoCheck without sending PUTs', async () => {
    const s = setup({
      serverUpdate: status({ locked: { channel: true, autoCheck: true } }),
    }, 100, 24);
    await s.openPalette();
    expect(s.screen()).toContain('locked by MAESTRO_UPDATE_CHANNEL');
    expect(s.screen()).toContain('locked by MAESTRO_DISABLE_UPDATE_CHECK');

    s.press('down', 'enter');
    expect(s.calls('putServerUpdateSettings')).toEqual([]);
    expect(s.m.toast?.text).toContain('MAESTRO_UPDATE_CHANNEL');

    s.press('down', 'space');
    expect(s.calls('putServerUpdateSettings')).toEqual([]);
    expect(s.m.toast?.text).toContain('MAESTRO_DISABLE_UPDATE_CHECK');
  });

  it('copies update command, docker instructions, or release notes URL, opens detail and notes', async () => {
    const s = setup({
      serverUpdate: status({ latest: '1.3.0', available: true, notesUrl: 'https://example.com/notes' }),
    });
    await s.openPalette();
    s.press('y');
    expect(s.ctx.copied).toEqual(['maestro update']);

    s.press('end', 'y');
    expect(s.ctx.copied.at(-1)).toBe('https://example.com/notes');

    s.press('enter');
    await s.flush();
    expect(s.ctx.opened).toEqual(['https://example.com/notes']);

    s.press('up', 'enter');
    expect(s.m.overlays.at(-1)?.kind).toBe('detail');
    expect(s.screen()).toContain('How to update:');
    expect(s.screen()).toContain('https://example.com/notes');

    const docker = setup({
      serverUpdate: status({ method: 'docker', howTo: 'Run git pull && docker compose up -d --build' }),
    });
    await docker.openPalette();
    docker.press('y');
    expect(docker.ctx.copied).toEqual(['Run git pull && docker compose up -d --build']);
  });

  it('applies live update_status events in place and reloads on resync', async () => {
    const s = setup();
    await s.openPalette();
    expect(s.calls('serverUpdate')).toHaveLength(1);
    onEvent(s.m, {
      type: 'update_status',
      status: status({ latest: '2.0.0', available: true }),
    }, s.ctx);
    expect(s.screen()).toContain('v2.0.0 available');
    expect(s.calls('serverUpdate')).toHaveLength(1);

    onEvent(s.m, { type: 'resync' } as never, s.ctx);
    await s.flush();
    expect(s.calls('serverUpdate')).toHaveLength(2);
  });

  it.each([new ApiError(404, 'not_found', 'Not found'), new ApiError(405, 'method', 'Method'), { running: '1.0.0' }])(
    'fails closed on unsupported or incomplete update payloads',
    async (res) => {
      const s = setup({ serverUpdate: res });
      await s.openPalette();
      expect(s.screen()).toContain('Update Maestro');
      s.press('c');
      expect(s.calls('checkServerUpdate')).toEqual([]);
    },
  );
});
