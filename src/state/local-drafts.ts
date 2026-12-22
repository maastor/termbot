import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from '../config.js';
import { serverKey } from '../localstate.js';
import { acquireUpdateLock } from '../update/state.js';
import { attachmentsReading } from './drafts.js';
import { ed, type Editor } from './editor.js';
import { activeThread, MAIN_CHAT_ID, selectedChatId, type Model } from './model.js';

interface StoredDraft { owner: string; text: string; images: number; revision: number }
interface DraftFile { version: 1; consent: string; drafts: Record<string, StoredDraft> }

function chatOwner(m: Model, thread: string) {
  const agents = m.agents.filter(a => a.id === m.openId);
  const bot = agents[0];
  if (agents.length !== 1 || !Number.isSafeInteger(bot.createdAt) || bot.createdAt <= 0 || m.agentsStale) return;
  const id = selectedChatId(m, bot.id);
  // Main's createdAt is the time of its first message, not its identity.
  if (id === MAIN_CHAT_ID) return JSON.stringify([bot.id, bot.createdAt, id]);
  const rows = m.chats[bot.id]?.filter(c => c.id === id);
  const chat = rows?.[0];
  if (rows?.length !== 1 || !chat || chat.agentId !== bot.id || chat.threadId !== thread || chat.archived !== false
    || !Number.isSafeInteger(chat.createdAt) || chat.createdAt <= 0) return;
  return JSON.stringify([bot.id, bot.createdAt, id, chat.createdAt]);
}

/** Separate from the debounced view preferences. Only the Settings action can create a consent epoch. */
export class LocalDrafts {
  private readonly file: string;
  private consent?: string;
  private readonly seen = new Map<string, StoredDraft>();
  private readonly edited = new Set<string>();
  private readonly conflicts = new Set<string>();
  readonly requiredImages = new Map<string, number>();

  constructor(stateFile: string, url: string) {
    const server = serverKey(new URL(url).href);
    this.file = path.join(`${stateFile}.drafts`, createHash('sha256').update(server).digest('hex'), 'text.json');
    try { this.consent = this.read()?.consent; } catch { /* no valid local consent */ }
  }

  get enabled() { return !!this.consent; }

  private read(): DraftFile | undefined {
    if (!fs.existsSync(this.file)) return;
    const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (data?.version !== 1 || typeof data.consent !== 'string' || !data.consent
      || !data.drafts || typeof data.drafts !== 'object' || Array.isArray(data.drafts)) throw new Error('Invalid draft file');
    return data;
  }

  private write(m: Model, change: (data?: DraftFile) => void) {
    try {
      const root = path.dirname(this.file);
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      // Use the existing exclusive file lock in this server's private directory, never the updater's directory.
      const lock = acquireUpdateLock(root);
      if (!lock) throw new Error('Busy');
      try {
        const data = this.read();
        if (data?.consent !== this.consent) {
          this.consent = undefined;
          throw new Error('Consent changed');
        }
        change(data);
      } finally {
        lock.release();
      }
      return true;
    } catch {
      m.toast = { text: 'Could not change local drafts. Check permissions or another termBot session.', kind: 'error', at: m.now };
      return false;
    }
  }

  setEnabled(m: Model, enabled: boolean) {
    if (this.enabled === enabled) return;
    const ok = this.write(m, () => {
      if (enabled) {
        const consent = `${process.pid}-${Date.now()}-${Math.random()}`;
        writeJsonAtomic(this.file, { version: 1, consent, drafts: {} });
        this.consent = consent;
      } else {
        fs.rmSync(this.file, { force: true });
        this.consent = undefined;
      }
      this.seen.clear();
      this.edited.clear();
      this.conflicts.clear();
    });
    if (!ok) return;
    m.toast = { text: enabled ? 'Local text recovery on.' : 'Recovery off. Saved drafts erased.', kind: 'ok', at: m.now };
    this.sync(m);
  }

  private save(m: Model, thread: string, next: StoredDraft) {
    const before = this.seen.get(thread);
    if (!before || !this.enabled || this.conflicts.has(thread) || (before.text === next.text && before.images === next.images)) return;
    this.write(m, data => {
      if (!data) return;
      if ((data.drafts[before.owner]?.revision ?? 0) !== before.revision) {
        this.conflicts.add(thread);
        m.toast = { text: 'Another session changed this draft. Your edits are in memory only.', kind: 'error', at: m.now };
        return;
      }
      // Keep an empty revision on clear so a stale editor cannot bring the draft back.
      const saved = { owner: before.owner, text: next.text, images: next.images, revision: before.revision + 1 };
      data.drafts[before.owner] = saved;
      writeJsonAtomic(this.file, data);
      this.seen.set(thread, saved);
    });
  }

  clear(m: Model, thread: string) {
    this.requiredImages.delete(thread);
    if (!this.enabled) return;
    this.edited.add(thread);
    const before = this.seen.get(thread);
    if (before) this.save(m, thread, { ...before, text: '', images: 0 });
  }

  forget(m: Model, thread: string) {
    this.clear(m, thread);
    this.seen.delete(thread);
  }

  sync(m: Model, room = m.overlays.find(o => o.kind === 'rooms')?.room) {
    const thread = activeThread(m);
    if (thread && (this.enabled || this.requiredImages.has(thread))) {
      this.visit(m, thread, chatOwner(m, thread), m, m.attachments.length, attachmentsReading.get(m.attachments) ?? 0);
    }
    if (!this.enabled) return;
    if (room) {
      const { id, createdAt } = room.view.room;
      const listed = m.rooms.filter(row => row.id === id);
      if (listed.length === 1 && listed[0].createdAt === createdAt && Number.isSafeInteger(createdAt) && createdAt > 0) {
        this.visit(m, `room:${id}`, JSON.stringify([id, createdAt]), room, 0, 0);
      }
    }
  }

  private visit(m: Model, thread: string, owner: string | undefined, composer: { input: Editor }, images: number, reading: number) {
    const text = composer.input.text;
    if (text || images || reading || m.sending.has(thread)) this.edited.add(thread);
    if (!owner) return;
    let previous = this.seen.get(thread);
    if (previous && previous.owner !== owner) {
      composer.input = ed();
      if (!thread.startsWith('room:')) m.attachments = [];
      this.requiredImages.delete(thread);
      this.seen.delete(thread);
      delete m.drafts[thread];
      delete m.draftAttachments[thread];
      return;
    }
    if (!this.enabled) return;
    if (!previous) {
      let data;
      try { data = this.read(); } catch { return; }
      if (!data || data.consent !== this.consent) { this.consent = undefined; return; }
      const saved = data.drafts[owner];
      previous = { owner, text: '', images: 0, revision: saved?.revision ?? 0 };
      if (saved?.owner === owner && typeof saved.text === 'string'
        && !saved.text.trimStart().startsWith('/') && Number.isInteger(saved.images) && saved.images >= 0 && saved.images <= 4
        && (saved.text || saved.images)) {
        previous = saved;
        if (!this.edited.has(thread)) {
          this.seen.set(thread, saved);
          composer.input = ed(saved.text);
          if (saved.images) this.requiredImages.set(thread, saved.images);
          return;
        }
      }
      this.seen.set(thread, previous);
    }
    const failed = m.failedSends[thread]?.some(f => f.text.trim() === text.trim());
    const omit = failed || text.trimStart().startsWith('/');
    const count = Math.max(this.requiredImages.get(thread) ?? 0, Math.min(images + reading, 4));
    this.save(m, thread, { ...previous, text: omit ? '' : text, images: omit ? 0 : count });
  }
}
