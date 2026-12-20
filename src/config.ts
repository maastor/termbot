import fs from 'node:fs';
import path from 'node:path';

export type ThemeName = 'navy' | 'light' | 'contrast';
export type NotifyMode = 'off' | 'bell' | 'osc' | 'all';
export type AutoUpdateMode = 'apply' | 'notify' | 'off';
export type UpdateChannel = 'stable' | 'latest';

export interface Config {
  version: 1;
  /** Server base URL; empty = discover on 127.0.0.1:7777–7787. */
  server: string;
  theme: ThemeName;
  notify: NotifyMode;
  /** auto = colour sprites when the terminal has colour, else ASCII. */
  avatars: 'auto' | 'color' | 'ascii';
  mouse: boolean;
  links: 'auto' | 'on' | 'off';
  updateCheck: boolean;
  updateChannel: UpdateChannel;
  /** Undefined means install-kind default ('apply' for binary installs, 'off' for git checkouts). */
  autoUpdate?: AutoUpdateMode;
  /** Where the update check looks for the latest release (GitHub "latest release" API shape). */
  updateUrl: string;
  logLevel: 'error' | 'warn' | 'info' | 'debug';
}

export const CONFIG_VERSION = 1;
export const DEFAULT_CONFIG: Config = {
  version: 1, server: '', theme: 'navy', notify: 'off', avatars: 'auto', mouse: true, links: 'auto',
  updateCheck: true, updateChannel: 'stable', updateUrl: 'https://api.github.com/repos/maastor/termbot/releases/latest', logLevel: 'info',
};

const THEMES = ['navy', 'light', 'contrast'];
const NOTIFY = ['off', 'bell', 'osc', 'all'];
const CHANNELS: readonly UpdateChannel[] = ['stable', 'latest'];
const AUTO_MODES: readonly AutoUpdateMode[] = ['apply', 'notify', 'off'];

/**
 * Bring any older config shape up to the current version. v0 (pre-release) used `url`, `colorScheme`
 * ('dark'|'light') and `notifications: boolean`.
 */
export function migrateConfig(raw: any): { config: Config; migrated: boolean; warnings: string[] } {
  const warnings: string[] = [];
  let migrated = false;
  let c: any = raw && typeof raw === 'object' ? { ...raw } : {};
  if (!c.version) {
    if (typeof c.url === 'string' && !c.server) c.server = c.url;
    if (c.colorScheme) c.theme = c.colorScheme === 'light' ? 'light' : 'navy';
    if (typeof c.notifications === 'boolean') c.notify = c.notifications ? 'all' : 'off';
    delete c.url; delete c.colorScheme; delete c.notifications;
    c.version = 1;
    migrated = Object.keys(raw ?? {}).length > 0;
  }
  if (c.version > CONFIG_VERSION) warnings.push(`config.json is from a newer termbot (version ${c.version}); unknown settings are ignored.`);
  const out: Config = { ...DEFAULT_CONFIG };
  if (typeof c.server === 'string') out.server = c.server.trim();
  if (THEMES.includes(c.theme)) out.theme = c.theme; else if (c.theme !== undefined) warnings.push(`Unknown theme "${c.theme}"; using navy.`);
  if (NOTIFY.includes(c.notify)) out.notify = c.notify;
  if (['auto', 'color', 'ascii'].includes(c.avatars)) out.avatars = c.avatars;
  if (typeof c.mouse === 'boolean') out.mouse = c.mouse;
  if (['auto', 'on', 'off'].includes(c.links)) out.links = c.links;
  if (typeof c.updateCheck === 'boolean') out.updateCheck = c.updateCheck;
  if (CHANNELS.includes(c.updateChannel)) out.updateChannel = c.updateChannel;
  else if (c.updateChannel !== undefined) warnings.push(`Unknown updateChannel "${c.updateChannel}"; using stable.`);
  if (AUTO_MODES.includes(c.autoUpdate)) out.autoUpdate = c.autoUpdate;
  else if (c.autoUpdate !== undefined) warnings.push(`Unknown autoUpdate "${c.autoUpdate}"; using default.`);
  if (typeof c.updateUrl === 'string' && /^https?:\/\//.test(c.updateUrl)) out.updateUrl = c.updateUrl;
  if (['error', 'warn', 'info', 'debug'].includes(c.logLevel)) out.logLevel = c.logLevel;
  return { config: out, migrated, warnings };
}

export function loadConfig(file: string): { config: Config; exists: boolean; warnings: string[] } {
  if (!fs.existsSync(file)) return { config: { ...DEFAULT_CONFIG }, exists: false, warnings: [] };
  let raw: unknown;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e: any) { return { config: { ...DEFAULT_CONFIG }, exists: true, warnings: [`Couldn't read ${file} (${e.message}); using defaults.`] }; }
  const r = migrateConfig(raw);
  if (r.migrated) {
    try { fs.copyFileSync(file, `${file}.bak`); writeJsonAtomic(file, r.config); r.warnings.push(`Migrated ${file} to version ${CONFIG_VERSION} (backup: config.json.bak).`); } catch { /* read-only: keep in memory */ }
  }
  return { config: r.config, exists: true, warnings: r.warnings };
}

export function writeJsonAtomic(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function saveConfig(file: string, c: Config) { writeJsonAtomic(file, c); }
