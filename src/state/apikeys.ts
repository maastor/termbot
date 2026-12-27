/**
 * Pure helpers for masked provider API key management, CLI status formatting,
 * and surfaced admin/parity screens in 8 Settings.
 */
import type { CliStatus } from '../api/types.js';

export interface SettingsScreenItem {
  key: string;
  cmd: string;
  label: string;
  desc: string;
  shortcut?: string;
}

export const SETTINGS_SCREENS: readonly SettingsScreenItem[] = [
  { key: ':open-policy', cmd: 'policy', label: 'Policy', desc: 'Approval levels & rules' },
  { key: ':open-approval-audit', cmd: 'approval-audit', label: 'Audit', desc: 'Approval audit log', shortcut: '/audit' },
  { key: ':open-mcp', cmd: 'mcp', label: 'MCP', desc: 'MCP servers & tools' },
  { key: ':open-checkins', cmd: 'checkins', label: 'Check-ins', desc: 'Proactive check-ins' },
  { key: ':open-worker', cmd: 'worker-defaults', label: 'Worker', desc: 'Worker model and effort' },
  { key: ':open-secrets', cmd: 'stored-secrets', label: 'Secrets', desc: 'Stored bot secrets' },
  { key: ':open-triggers', cmd: 'triggers', label: 'Triggers', desc: 'Routine triggers & events' },
  { key: ':open-usage', cmd: 'usage', label: 'Usage', desc: 'Usage, caps & prices', shortcut: 'U' },
  { key: ':open-backups', cmd: 'backups', label: 'Backups', desc: 'Scheduled backups & restore' },
  { key: ':open-computers', cmd: 'computers', label: 'Computers', desc: 'Sandboxed machines' },
  { key: ':open-channels', cmd: 'channels', label: 'Channels', desc: 'Telegram fleet, pairing & routes' },
  { key: ':open-rooms', cmd: 'rooms', label: 'Rooms', desc: 'Group chats', shortcut: 'M' },
  { key: ':open-tables', cmd: 'tables', label: 'Tables', desc: 'Shared structured tables', shortcut: 'T' },
  { key: ':open-workspaces', cmd: 'repo-workspaces', label: 'Workspaces', desc: 'Registered git repos for all bots', shortcut: '/workspaces' },
  { key: ':open-server-updates', cmd: 'server-updates', label: 'Updates', desc: 'Maestro server version, channel & checks' },
  { key: ':open-telemetry', cmd: 'telemetry', label: 'Telemetry', desc: 'Opt-in anonymous telemetry & privacy' },
];

/** Mask every code point of a secret so raw key material is never rendered. */
export function maskApiKey(raw: string): string {
  return '•'.repeat(Array.from(raw).length);
}

/** Build a write-only provider key patch: non-empty trims to apiKey; blank clears. */
export function providerKeyPatch(raw: string): { apiKey: string } | { clearApiKey: true } {
  const trimmed = raw.trim();
  return trimmed ? { apiKey: trimmed } : { clearApiKey: true };
}

/** Scrub any accidental echo of a raw secret from error/toast messages. */
export function redactSecret(text: string, secret: string): string {
  if (!secret || !text) return text;
  let out = text.split(secret).join('[redacted]');
  const trimmed = secret.trim();
  if (trimmed && trimmed !== secret) out = out.split(trimmed).join('[redacted]');
  return out;
}

/** Check whether a provider's stored API key can be cleared from Settings. */
export function canClearProviderKey(p: { needsKey?: boolean; keySet?: boolean; keySource?: string | null }): { ok: true } | { ok: false; reason: string } {
  if (!p.needsKey) return { ok: false, reason: 'This provider does not use an API key.' };
  if (!p.keySet) return { ok: false, reason: 'No API key is currently set.' };
  if (p.keySource === 'env') return { ok: false, reason: 'Key comes from an environment variable; unset it in your shell to remove.' };
  return { ok: true };
}

/** Whether a CLI's reported auth state means the user must sign in before use. */
export function isCliSignedOut(c: CliStatus): boolean {
  return c.auth?.state === 'logged_out';
}

/** Shared status label for CLI providers in Settings and the welcome picker. */
export function cliStatusText(c: CliStatus): string {
  if (!c.installed) return 'not installed';
  const ver = typeof c.version === 'string' ? c.version.trim() : '';
  const base = ver ? `installed ${ver}` : 'installed';
  if (isCliSignedOut(c)) return `${base} · sign in first`;
  if (c.auth?.state === 'api_key') return `${base} · API key`;
  return base;
}

/** Actionable warning when a user tries to use a CLI that is not installed. */
export function cliNotInstalledMessage(label: string, c: CliStatus): string {
  const hint = typeof c.install === 'string' ? c.install.trim() : '';
  return hint ? `${label} is not installed. Install: ${hint}` : `${label} is not installed.`;
}

/** Honest, non-redundant display string for a provider/model pair. */
export function formatProviderDefault(provider: string | undefined, model?: string | undefined): string {
  const p = (provider ?? '').trim();
  const m = (model ?? '').trim();
  if (!p) return m || '—';
  if (p === 'mock') return 'mock (offline demo)';
  return m && m !== p ? `${p} · ${m}` : p;
}

/** Display string for rate-limit failover target (empty = off). */
export function formatFailoverTarget(provider: string | undefined, model?: string | undefined, ascii = false): string {
  const p = (provider ?? '').trim();
  const m = (model ?? '').trim();
  if (!p && !m) return 'off';
  if (!p) return m;
  if (p === 'mock') return 'mock (offline demo)';
  return m && m !== p ? `${p}${ascii ? ' / ' : ' · '}${m}` : p;
}
