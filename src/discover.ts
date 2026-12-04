import { Api } from './api/client.js';
import type { Health } from './api/types.js';

export const DEFAULT_URL = 'http://127.0.0.1:7777';

export function isGrokbotHealth(h: unknown): h is Health {
  return !!h && typeof h === 'object' && typeof (h as any).version === 'string' && typeof (h as any).schemaVersion === 'number';
}

/** Look for a local-grokbot server on the ports `PORT=auto` uses (7777–7787). First healthy one wins. */
export async function discover(timeoutMs = 700, hosts = ['127.0.0.1']): Promise<string | null> {
  const urls = hosts.flatMap((h) => Array.from({ length: 11 }, (_, i) => `http://${h}:${7777 + i}`));
  const results = await Promise.all(urls.map(async (u) => {
    try { const h = await new Api({ baseUrl: u }).health(timeoutMs); return isGrokbotHealth(h) ? u : null; } catch { return null; }
  }));
  return results.find(Boolean) ?? null;
}
