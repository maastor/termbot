import path from 'node:path';
import { ApiError } from '../api/client.js';
import type { WorkspaceView } from '../api/types.js';
import { isSafeTextContent, splitDirAndName, validateFileName, validateWorkspacePath } from './files.js';
import type { Model } from './model.js';
import { confirm, errText, field, form, run, toast, type Ctx } from './update.js';

const MAX_UPLOAD = 10 * 1024 * 1024;
const changed = 'Target changed. Reopen the intended file or image.';
const unguarded = 'Choose a new name. Safe replacement unavailable.';
type Owns = () => boolean;
type Transfer = (check: () => void) => Promise<string | { target: string; replace: Transfer }>;

// Keep the form (including paths and text) until the write succeeds. Esc detaches
// this particular form, so a late read cannot write on behalf of its replacement.
function transfer(m: Model, ctx: Ctx, owns: Owns, request: Transfer, refresh?: () => void) {
  const dialog = m.overlays.at(-1);
  if (dialog?.kind !== 'form' || dialog.saving) return;
  const check = () => {
    if (ctx.current?.() === false || m.overlays.at(-1) !== dialog || !owns()) throw new Error(changed);
    if (m.conn.state !== 'online') throw new Error('Offline. Reconnect and try again.');
  };
  const submit = (send: Transfer) => {
    if (m.overlays.at(-1) !== dialog || dialog.saving) return;
    dialog.saving = true;
    const title = dialog.title;
    dialog.title = `Working · ${title}`;
    const finish = () => {
      dialog.saving = false;
      dialog.title = title;
      if (m.overlays.at(-1) !== dialog || ctx.current?.() === false) return false;
      if (!owns()) { dialog.error = changed; return false; }
      return true;
    };
    run(ctx, (async () => { check(); return send(check); })(), (_, result) => {
      if (!finish()) return;
      if (typeof result !== 'string') {
        confirm(m, 'Replace workspace file?', `${result.target} already exists. Replace its contents?`, () => submit(result.replace), true);
        return;
      }
      m.overlays.pop();
      toast(m, result, 'ok');
      refresh?.();
    }, (_, error) => {
      if (finish()) dialog.error = (error as { code?: string })?.code === 'EEXIST'
        ? 'Local file exists. Choose a new path.' : errText(error);
    });
  };
  submit(request);
}

export function saveLocal(m: Model, ctx: Ctx, title: string, owns: Owns, read: () => Promise<Buffer>) {
  form(m, title, [field('path', 'Save to local file', '', { hint: 'new path only · no overwrite' })], ({ path }) => {
    transfer(m, ctx, owns, async check => {
      if (!path.trim()) throw new Error('Enter a local file path.');
      const data = await read();
      check();
      const saved = await ctx.writeBytes(path, data);
      return `Saved ${data.length} bytes to ${saved}`;
    });
  }, 'save');
}

export interface WorkspaceTarget {
  agentId: string;
  dir: string;
  owns: Owns;
  refresh: () => void;
}

export function workspaceDirectory(view: WorkspaceView) {
  if (view.type === 'dir') {
    const dir = validateWorkspacePath(view.path);
    if (dir.ok && dir.value !== view.path) return { ok: false as const, error: 'Cannot target a normalized directory.' };
    return dir;
  }
  const parts = splitDirAndName(view.path);
  return parts.ok ? { ok: true as const, value: parts.value.dir } : parts;
}

export function uploadLocal(m: Model, ctx: Ctx, { agentId, dir, owns, refresh }: WorkspaceTarget) {
  form(m, `Upload to ${dir}`, [
    field('path', 'Local file', '', { hint: 'up to 10 MB' }),
    field('name', 'Workspace name', '', { hint: 'blank keeps the local name' }),
  ], v => transfer(m, ctx, owns, async check => {
    if (!v.path.trim()) throw new Error('Enter a local file path.');
    const raw = v.name || path.basename(v.path);
    const name = validateFileName(raw);
    if (!name.ok) throw new Error(name.error);
    if (name.value !== raw) throw new Error('Choose a name without leading or trailing spaces.');
    const target = dir === '.' ? raw : `${dir}/${raw}`;
    const data = await ctx.readBytes(v.path, MAX_UPLOAD);
    if (data.length > MAX_UPLOAD) throw new Error('Upload exceeds 10 MB.');
    const body = { agentId, dir, name: raw, dataBase64: data.toString('base64') };
    check();
    try {
      await ctx.api.uploadFile({ ...body, overwrite: false });
      return `Uploaded ${target}`;
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409 || e.code !== 'exists') throw e;
      check();
      const expectedVersion = (e.body as { version?: unknown } | null)?.version;
      if (typeof expectedVersion !== 'string' || !expectedVersion) throw new Error(unguarded);
      return { target, replace: async () => {
        await ctx.api.uploadFile({ ...body, expectedVersion });
        return `Replaced ${target}`;
      } };
    }
  }, refresh), 'upload');
}

export function newTextFile(m: Model, ctx: Ctx, { agentId, dir, owns, refresh }: WorkspaceTarget, draft = '', error?: string) {
  form(m, error ? 'Save edit as new file' : 'New workspace file', [
    field('name', 'File name', '', { placeholder: 'notes.md', hint: `in ${dir} · no / or ..` }),
    field('content', 'Content', draft, { multiline: true, hint: 'optional · ^o opens $EDITOR' }),
  ], vals => {
    const top = m.overlays.at(-1);
    if (top?.kind !== 'form') return;
    const name = validateFileName(vals.name);
    if (!name.ok) { top.error = name.error; return; }
    const text = isSafeTextContent(vals.content);
    if (!text.ok) { top.error = text.reason; return; }
    transfer(m, ctx, owns, async () => {
      await ctx.api.uploadFile({ agentId, dir, name: name.value, dataBase64: Buffer.from(vals.content).toString('base64'), overwrite: false });
      return `Created ${name.value}.`;
    }, refresh);
  }, 'create');
  const top = m.overlays.at(-1);
  if (top?.kind === 'form') top.error = error;
}

export function saveTextEdit(m: Model, ctx: Ctx, scope: WorkspaceTarget, name: string, original: string, draft: string) {
  const { agentId, dir, owns, refresh } = scope;
  const target = dir === '.' ? name : `${dir}/${name}`;
  const save = async () => {
    const safe = isSafeTextContent(draft);
    if (!safe.ok) throw new Error(safe.reason);
    const current = await ctx.api.downloadFileForEdit(target, agentId);
    if (!owns() || ctx.current?.() === false || m.conn.state !== 'online') throw new Error(changed);
    if (!current.data.equals(Buffer.from(original))) throw new Error('Workspace file changed. Your edit was not applied.');
    if (!current.version) throw new Error(unguarded);
    await ctx.api.uploadFile({ agentId, dir, name, dataBase64: Buffer.from(draft).toString('base64'), expectedVersion: current.version });
  };
  run(ctx, save(), () => {
    if (!owns()) return;
    toast(m, `Saved ${name}.`, 'ok');
    refresh();
  }, (_, error) => {
    if (owns()) newTextFile(m, ctx, scope, draft, errText(error));
  });
}
