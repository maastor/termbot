import { describe, expect, it } from 'vitest';
import { Api, ApiError } from '../../src/api/client.js';
import type { Message, WorkspaceView } from '../../src/api/types.js';
import { ed } from '../../src/state/editor.js';
import { loadPanel, onEvent, update } from '../../src/state/update.js';
import { key } from '../../src/term/input.js';
import { view } from '../../src/ui/view.js';
import { agent, fakeCtx, msg, onlineModel, settle } from '../helpers/fixtures.js';
import { pageJpeg } from '../helpers/frames.js';

const a = agent('Ada'), b = agent('Bea');
const binary = Buffer.from([0xff, 0, 0xc3, 10, 0x80, 0, 0x1b]);
const dir = (path: string): WorkspaceView => ({
  type: 'dir', path, root: 'workspace',
  entries: [{ name: 'raw.bin', size: binary.length, mtime: 10, dir: false }, { name: 'second.bin', size: 1, mtime: 12, dir: false }],
});
const file = (path: string): WorkspaceView => ({ type: 'file', path, size: 3, content: 'old', binary: false, truncated: false });

function setup(responses: Record<string, unknown> = {}, messages: Message[] = []) {
  const m = onlineModel([a, b], { open: a.id, cols: 50, rows: 18, messages: { [a.id]: messages } });
  m.focus = 'chat';
  m.input = ed('unsent chat');
  m.attachments = [{ name: 'mine.png', dataUrl: 'data:image/png;base64,AA==', size: 1 }];
  const ctx = fakeCtx(() => m, { workspace: dir, downloadFile: binary, ...responses });
  const calls = (name: string) => ctx.calls.filter(c => c.name === name).map(c => c.args);
  const writes: [string, Buffer][] = [];
  ctx.readBytes = async () => binary;
  ctx.writeBytes = async (p, data) => { writes.push([p, Buffer.from(data)]); return p; };
  const press = (...ids: string[]) => {
    for (const id of ids) update(m, { type: 'key', key: key(id, {}, id.length === 1 ? id : undefined) }, ctx);
  };
  const paste = (text: string) => update(m, { type: 'paste', text }, ctx);
  const openFiles = async (path = 'folder') => { m.panels.filesPath = path; press('7'); await settle(ctx); };
  const screen = () => view(m).toText();
  return { m, ctx, calls, writes, press, paste, openFiles, screen };
}

describe('7 Files', () => {
  it('can upload the first file to an empty folder without advertising a download', async () => {
    const t = setup({ workspace: { type: 'dir', path: 'empty', entries: [] } });
    t.m.rows = 14;
    await t.openFiles('empty');
    expect(t.screen()).toContain('u upload');
    expect(t.screen()).not.toContain('d download');
    t.press('u'); t.paste('first.bin'); t.press('enter');
    await settle(t.ctx);
    expect(t.calls('uploadFile')).toEqual([[expect.objectContaining({ dir: 'empty', name: 'first.bin', agentId: a.id })]]);
  });

  it('keeps the narrow file controls aligned with enabled actions', async () => {
    const t = setup();
    t.m.rows = 14;
    await t.openFiles();
    const frame = view(t.m);
    const lines = frame.toText().split('\n');
    const y = lines.findIndex(line => line.includes('d download'));
    const x = lines[y].indexOf('d download');
    update(t.m, { type: 'mouse', action: 'down', button: 0, x, y }, t.ctx);
    expect(t.screen()).toContain('Save to local file');
    t.press('escape');
    t.m.conn.state = 'offline';
    expect(t.screen()).not.toMatch(/u upload|d download/);
  });

  it('switches to the focused bot at its root, including after navigating another panel', async () => {
    const t = setup();
    await t.openFiles('deep');
    t.press('6');
    t.m.focus = 'bots'; t.m.botCursor = b.id;
    t.press('7');
    await settle(t.ctx);
    expect(t.calls('workspace')).toEqual([['deep', a.id], ['.', b.id]]);
    expect(t.m.panels.files?.path).toBe('.');
    expect(t.screen()).toContain('u upload');
    expect(t.screen()).toContain('d download');
    t.press('d'); t.paste('result'); t.press('enter', 'enter');
    await settle(t.ctx);
    expect(t.calls('downloadFile')).toEqual([['raw.bin', b.id]]);
    expect(t.writes).toEqual([['result', binary]]);
  });

  it('uses the parent of the open file and sends non-text bytes once under the chosen name', async () => {
    const t = setup({ workspace: file });
    await t.openFiles('folder/sub/file.txt');
    t.press('u'); t.paste('local path'); t.press('tab'); t.paste('name #1.bin'); t.press('enter', 'enter');
    await settle(t.ctx);
    expect(t.calls('uploadFile')).toEqual([[{
      agentId: a.id, dir: 'folder/sub', name: 'name #1.bin', dataBase64: binary.toString('base64'), overwrite: false,
    }]]);
    expect(t.m.input.text).toBe('unsent chat');
    expect(t.m.attachments[0].name).toBe('mine.png');
  });

  it.each(['cancel', 'agent', 'directory', 'selection', 'refresh', 'workspace change', 'connection'])('drops late reads on %s before upload or local save', async event => {
    for (const action of ['u', 'd']) {
      const pending = Promise.withResolvers<Buffer>();
      const t = setup({ downloadFile: () => pending.promise });
      t.ctx.readBytes = () => pending.promise;
      await t.openFiles();
      t.press(action); t.paste('data.bin'); t.press('enter');
      if (event === 'cancel') { t.press('escape', action); t.paste('replacement'); }
      if (event === 'agent') t.m.openId = b.id;
      if (event === 'directory') t.m.panels.filesPath = 'elsewhere';
      if (event === 'selection') t.m.panels.idx = 1;
      if (event === 'refresh') loadPanel(t.m, t.ctx);
      if (event === 'workspace change') {
        onEvent(t.m, { type: 'identity_changed', agentId: a.id, file: 'agent.json' }, t.ctx);
        expect(t.calls('workspace').at(-1)).toEqual(['.', a.id]);
      }
      if (event === 'connection') t.ctx.current = () => false;
      pending.resolve(binary);
      await settle(t.ctx);
      expect(t.calls('uploadFile')).toEqual([]);
      expect(t.writes).toEqual([]);
      expect(t.screen()).toContain(event === 'cancel' ? 'replacement' : 'data.bin');
      expect(t.m.input.text).toBe('unsent chat');
      expect(t.m.attachments[0].name).toBe('mine.png');
    }
  });

  it('preserves the file form on oversize and on a failed text create', async () => {
    const t = setup({ uploadFile: new ApiError(409, 'exists', 'already exists') });
    t.ctx.readBytes = async () => Buffer.alloc(10 * 1024 * 1024 + 1);
    await t.openFiles();
    t.press('u'); t.paste('huge.bin'); t.press('enter');
    await settle(t.ctx);
    expect(t.screen()).toContain('10 MB');
    expect(t.screen()).toContain('huge.bin');
    expect(t.calls('uploadFile')).toEqual([]);
    t.press('escape', 'n'); t.paste('notes'); t.press('tab'); t.paste('keep these edits'); t.press('enter');
    await settle(t.ctx);
    expect(t.screen()).toContain('already exists');
    expect(t.screen()).toContain('keep these edits');
  });

  it.each(['cancel', 'changed', 'replace', 'owner'])('binds confirmation to the original conflict: %s', async choice => {
    const t = setup({
      uploadFile: (body: { expectedVersion?: string }) => {
        if (!body.expectedVersion) return new ApiError(409, 'exists', 'already exists', { version: 'first' });
        if (choice === 'changed') return new ApiError(409, 'file_changed', 'Workspace file changed.');
        return { ok: true };
      },
    });
    await t.openFiles();
    t.press('u'); t.paste('data.bin'); t.press('enter');
    await settle(t.ctx);
    expect(t.screen()).toContain('Replace workspace file?');
    expect(t.screen()).toContain('folder/data.bin');
    if (choice === 'owner') t.m.openId = b.id;
    t.press(choice === 'cancel' ? 'n' : 'y');
    await settle(t.ctx);
    const writes = t.calls('uploadFile').map(([body]) => body);
    expect(writes).toHaveLength(choice === 'replace' || choice === 'changed' ? 2 : 1);
    expect(writes[0]).toMatchObject({ overwrite: false });
    if (writes.length === 2) expect(writes[1]).toEqual({ expectedVersion: 'first', agentId: a.id, dir: 'folder', name: 'data.bin', dataBase64: binary.toString('base64') });
    if (choice !== 'replace') expect(t.screen()).toContain('data.bin');
    if (choice === 'changed') expect(t.screen()).toContain('Workspace file changed');
  });

  it('keeps the upload form without offering unsafe overwrite on older servers', async () => {
    const t = setup({ uploadFile: new ApiError(409, 'exists', 'already exists') });
    await t.openFiles();
    t.press('u'); t.paste('data.bin'); t.press('enter');
    await settle(t.ctx);
    expect(t.screen()).toContain('new name');
    expect(t.screen()).toContain('data.bin');
    expect(t.m.overlays.at(-1)?.kind).toBe('form');
    expect(t.calls('uploadFile')).toHaveLength(1);
  });

  it('offers the unsaved text as a new file if a concurrent edit changed the original bytes', async () => {
    const t = setup({ workspace: file, downloadFileForEdit: { data: Buffer.from('new'), version: 'next' } });
    t.ctx.edit = async () => 'my local draft';
    await t.openFiles('folder/notes');
    t.press('e');
    await settle(t.ctx);
    expect(t.calls('downloadFileForEdit')).toEqual([['folder/notes', a.id]]);
    expect(t.calls('uploadFile')).toEqual([]);
    expect(t.screen()).toContain('my local draft');
    expect(t.screen()).toContain('Save edit as new file');
  });

  it.each(['legacy', 'lost race'])('keeps the text draft after the last read: %s', async mode => {
    const t = setup({
      workspace: file,
      downloadFileForEdit: { data: Buffer.from('old'), version: mode === 'legacy' ? null : 'first' },
      uploadFile: new ApiError(409, 'file_changed', 'Workspace file changed.'),
    });
    t.ctx.edit = async () => 'unsaved draft';
    await t.openFiles('folder/notes');
    t.press('e');
    await settle(t.ctx);
    expect(t.calls('uploadFile')).toHaveLength(mode === 'legacy' ? 0 : 1);
    expect(t.screen()).toContain('Save edit as new file');
    expect(t.screen()).toContain('unsaved draft');
  });

  it('sends a guarded edit only as PUT, even when the server no longer supports it', async () => {
    const methods: string[] = [];
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: async (url, init) => {
      methods.push(init!.method!);
      if (init?.method === 'GET') return new Response('old', { headers: { 'content-type': 'application/octet-stream', 'x-maestro-file-version': 'first' } });
      expect(String(url)).toMatch(/\/api\/files\/upload$/);
      expect(JSON.parse(String(init?.body))).toEqual({ agentId: a.id, dir: '.', name: 'notes', dataBase64: 'bmV3', expectedVersion: 'first' });
      return new Response(null, { status: 404 });
    } });
    const snapshot = await api.downloadFileForEdit('notes', a.id);
    expect(snapshot).toMatchObject({ data: Buffer.from('old'), version: 'first' });
    await expect(api.uploadFile({ agentId: a.id, dir: '.', name: 'notes', dataBase64: 'bmV3', expectedVersion: snapshot.version! })).rejects.toMatchObject({ status: 404 });
    expect(methods).toEqual(['GET', 'PUT']);
  });
});

describe('images on the selected message', () => {
  const jpg = pageJpeg(60, 20);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const stored = { name: 'capture.jpg', dataUrl: '/api/attachments/stored-01' };

  it('does not fetch a tool screenshot until asked, renders a bounded JPEG and saves its original bytes', async () => {
    const message = msg(a, 'tool', 'Screenshot', { name: 'browser', meta: { images: [stored] } });
    const t = setup({ attachment: { mime: 'image/jpeg', data: jpg } }, [message, msg(a, 'assistant', 'done')]);
    t.m.rows = 26;
    expect(t.screen()).toContain('capture.jpg');
    t.press('v', '[', 'v');
    expect(t.calls('attachment')).toEqual([]);
    t.press('[', 'v');
    await settle(t.ctx);
    expect(t.calls('attachment')).toEqual([['stored-01']]);
    expect(t.screen()).toContain('60x20');
    expect(t.screen()).toContain('▀▀▀');
    t.m.caps.unicode = false;
    expect(t.screen()).not.toContain('▀▀▀');
    t.press('s'); t.paste('output.jpg'); t.press('enter');
    await settle(t.ctx);
    expect(t.writes).toEqual([['output.jpg', jpg]]);
    expect(t.ctx.opened).toEqual([]);
    t.press('v');
    expect(t.screen()).not.toContain('60x20');
  });

  it('chooses among attachments and offers the original PNG locally when there is no decoder', async () => {
    const message = msg(a, 'assistant', '', { attachments: [
      { type: 'image', ...stored }, { type: 'image', name: 'sample.png', dataUrl: `data:image/png;base64,${png.toString('base64')}` },
    ] });
    const t = setup({}, [message]);
    t.press('[', 'v', 'down', 'enter');
    await settle(t.ctx);
    expect(t.screen()).toContain('s save to view locally');
    t.press('s', 'enter'); t.paste('result.png'); t.press('enter');
    await settle(t.ctx);
    expect(t.writes).toEqual([['result.png', png]]);
    expect(t.calls('attachment')).toEqual([]);
  });

  it.each(['escape', 'thread', 'message', 'attachment'])('does not save a late image after a change to %s', async change => {
    const pending = Promise.withResolvers<{ mime: string; data: Buffer }>();
    const message = msg(a, 'user', '', { attachments: [{ type: 'image', ...stored }] });
    const t = setup({ attachment: () => pending.promise }, [message]);
    t.press('[', 's'); t.paste('output.jpg'); t.press('enter');
    expect(t.calls('attachment')).toEqual([['stored-01']]);
    if (change === 'escape') t.press('escape');
    if (change === 'thread') { t.m.features.multipleChats = true; t.m.local.selectedChat[a.id] = 'different'; }
    if (change === 'message') t.m.threads[message.threadId].messages = [msg(a, 'user', 'new')];
    if (change === 'attachment') message.attachments![0].dataUrl = '/api/attachments/stored-02';
    pending.resolve({ mime: 'image/jpeg', data: jpg });
    await settle(t.ctx);
    expect(t.writes).toEqual([]);
    expect(t.m.input.text).toBe('unsent chat');
  });

  it('never opens or fetches arbitrary URLs, unrelated API routes or inconsistent IDs', async () => {
    for (const dataUrl of ['https://example.invalid/photo', '/api/files/download', '/api/attachments/some-other-id']) {
      const t = setup({}, [msg(a, 'user', '', { attachments: [{ type: 'image', id: 'stored-01', dataUrl }] })]);
      t.press('[', 'v', 's');
      await settle(t.ctx);
      expect(t.m.overlays).toEqual([]);
      expect(t.calls('attachment')).toEqual([]);
      expect(t.ctx.opened).toEqual([]);
      expect(t.writes).toEqual([]);
    }
  });

  it('uses only the current server attachment route, refuses redirects and non-image replies', async () => {
    const requests: string[] = [];
    const api = new Api({ baseUrl: 'http://127.0.0.1:7777', fetchImpl: async (url, init) => {
      expect(init?.redirect).toBe('manual');
      requests.push(String(url));
      return requests.length === 1 ? new Response(null, { status: 302 }) : new Response('not an image');
    } });
    await expect(api.attachment('stored-01')).rejects.toMatchObject({ status: 302 });
    await expect(api.attachment('stored-02')).rejects.toThrow('Unexpected file response');
    expect(requests).toEqual(['http://127.0.0.1:7777/api/attachments/stored-01', 'http://127.0.0.1:7777/api/attachments/stored-02']);
  });
});
