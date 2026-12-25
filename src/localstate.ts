import fs from 'node:fs';
import { writeJsonAtomic } from './config.js';

/** Client-only, per-server view preferences. The server has no notion of these. */
export interface ServerLocal {
  pins: string[];
  primary: string | null;
  /** agentId → section name. Agents without one are in DEFAULT_SECTION. */
  sections: Record<string, string>;
  sectionOrder: string[];
  /** agentId → ms of the newest reply the user has seen. */
  lastRead: Record<string, number>;
  /** Legacy history lacks an owner. Keep it on disk but never recall it into an arbitrary chat. */
  history: string[];
  threadHistory?: { threadId: string; text: string }[];
  lastOpen: string | null;
  /** agentId → selected chatId ('main' or 12-char chat id). */
  selectedChat: Record<string, string>;
  /** agentId → open non-main side chat IDs in tab order (Main is always synthesized first). */
  openChatTabs: Record<string, string[]>;
  /** First-run provider onboarding done (or skipped) for this server. */
  onboarded?: boolean;
  /** Local pins/sections already migrated (or deferred to server state) for this server. */
  sidebarMigrated?: boolean;
}
export interface LocalFile { version: 1; servers: Record<string, ServerLocal>; updateCheckedAt?: number; latestVersion?: string }

export const DEFAULT_SECTION = 'Agents';
export const HISTORY_MAX = 200;

export const emptyLocal = (): ServerLocal => ({ pins: [], primary: null, sections: {}, sectionOrder: [], lastRead: {}, history: [], lastOpen: null, selectedChat: {}, openChatTabs: {} });

export function serverKey(url: string) {
  return url.replace(/\/+$/, '').replace(/^https?:\/\/[^/]+/i, (origin) => origin.toLowerCase());
}

export class LocalStore {
  data: LocalFile = { version: 1, servers: {} };
  private timer: NodeJS.Timeout | null = null;
  constructor(private file: string) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw === 'object' && raw.servers && typeof raw.servers === 'object') {
        this.data = { ...raw, version: 1 };
        for (const [k, v] of Object.entries(this.data.servers)) {
          const merged = { ...emptyLocal(), ...(v as object) };
          if (merged.threadHistory !== undefined) {
            merged.threadHistory = Array.isArray(merged.threadHistory)
              ? merged.threadHistory.filter((r) => typeof r?.threadId === 'string' && typeof r.text === 'string').slice(-HISTORY_MAX)
              : [];
          }
          if (!merged.selectedChat || typeof merged.selectedChat !== 'object' || Array.isArray(merged.selectedChat)) {
            merged.selectedChat = {};
          } else {
            const clean: Record<string, string> = {};
            for (const [aid, cid] of Object.entries(merged.selectedChat)) {
              if (typeof cid === 'string' && cid) clean[aid] = cid;
            }
            merged.selectedChat = clean;
          }
          if (!merged.openChatTabs || typeof merged.openChatTabs !== 'object' || Array.isArray(merged.openChatTabs)) {
            merged.openChatTabs = {};
          } else {
            const cleanTabs: Record<string, string[]> = {};
            for (const [aid, list] of Object.entries(merged.openChatTabs)) {
              if (!Array.isArray(list)) continue;
              const seen = new Set<string>();
              const deduped: string[] = [];
              for (const cid of list) {
                if (typeof cid === 'string' && cid && cid !== 'main' && !seen.has(cid)) {
                  seen.add(cid);
                  deduped.push(cid);
                }
              }
              if (deduped.length) cleanTabs[aid] = deduped;
            }
            merged.openChatTabs = cleanTabs;
          }
          this.data.servers[k] = merged;
        }
      }
    } catch { /* first run or corrupt: start empty (corrupt file is kept as .bad) */
      if (fs.existsSync(file)) try { fs.renameSync(file, `${file}.bad`); } catch { /* ignore */ }
    }
  }
  forServer(url: string): ServerLocal {
    const k = serverKey(url);
    return (this.data.servers[k] ??= emptyLocal());
  }
  /** Debounced atomic write. */
  save(now = false) {
    if (this.timer) clearTimeout(this.timer);
    const write = () => { this.timer = null; try { writeJsonAtomic(this.file, this.data); } catch { /* read-only home: keep in memory */ } };
    if (now) write(); else this.timer = setTimeout(write, 400);
  }
}
