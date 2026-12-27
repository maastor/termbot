import { Api } from './api/client.js';
import type { Health } from './api/types.js';
import { envVar } from './env.js';

export const DEFAULT_DISCOVERY_PORTS: readonly number[] = Array.from({ length: 11 }, (_, i) => 7777 + i);
export const DEFAULT_URL = 'http://127.0.0.1:7777';

export function isMaestroHealth(h: unknown): h is Health {
  return !!h && typeof h === 'object' && typeof (h as any).version === 'string' && typeof (h as any).schemaVersion === 'number';
}

/**
 * Ports scanned by `discover()`.
 * Override with `TERMBOT_DISCOVERY_PORTS`: unset uses 7777–7787; empty or `none` disables scanning;
 * comma-separated integers (1–65535) override the list. An invalid override never falls back to 7777–7787.
 */
export function discoveryPorts(env: NodeJS.ProcessEnv = process.env): number[] {
  const raw = envVar(env, 'DISCOVERY_PORTS');
  if (raw === undefined) return [...DEFAULT_DISCOVERY_PORTS];
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'none') return [];
  const seen = new Set<number>();
  const ports: number[] = [];
  for (const part of trimmed.split(',')) {
    const token = part.trim();
    if (!/^\d+$/.test(token)) continue;
    const port = Number(token);
    if (port < 1 || port > 65535 || seen.has(port)) continue;
    seen.add(port);
    ports.push(port);
  }
  return ports;
}

export function formatDiscoveryPorts(ports: readonly number[]): string | null {
  if (!ports.length) return null;
  if (ports.length === 1) return String(ports[0]);
  if (ports.length >= 3 && ports.every((p, i) => i === 0 || p === ports[i - 1]! + 1)) {
    return `${ports[0]}–${ports[ports.length - 1]}`;
  }
  return ports.join(',');
}

/** Look for a Maestro server on the configured discovery ports (default 7777–7787). First healthy one wins. */
export async function discover(timeoutMs = 700, hosts = ['127.0.0.1'], env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const ports = discoveryPorts(env);
  if (!ports.length) return null;
  const urls = hosts.flatMap((h) => ports.map((p) => `http://${h}:${p}`));
  const results = await Promise.all(urls.map(async (u) => {
    try { const h = await new Api({ baseUrl: u }).health(timeoutMs); return isMaestroHealth(h) ? u : null; } catch { return null; }
  }));
  return results.find(Boolean) ?? null;
}
