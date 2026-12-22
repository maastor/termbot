import fs from 'node:fs';
import path from 'node:path';
import { isChannel, type Channel } from './core.js';

export interface InstallRecord {
  version: string;
  kind: string;
  installedAt?: string;
  channel?: Channel;
  os?: string;
  arch?: string;
  appDir?: string;
  noServer?: boolean;
  server?: { version?: string; ref?: string };
}

export function readInstallRecord(dir: string): InstallRecord | null {
  try {
    // Windows PowerShell 5 wrote UTF-8 with a BOM.
    const r = JSON.parse(fs.readFileSync(path.join(dir, 'install.json'), 'utf8').replace(/^\uFEFF/, '')) as InstallRecord;
    if (typeof r.kind !== 'string') return null;
    const server = r.server && typeof r.server === 'object' ? r.server : undefined;
    // Older --no-server records still included a release ref, but no version or server directory.
    const noServer = typeof r.noServer === 'boolean' ? r.noServer
      : server?.version === '' && !fs.existsSync(path.join(dir, 'server'));
    return {
      version: typeof r.version === 'string' ? r.version : '0.0.0',
      kind: r.kind,
      installedAt: typeof r.installedAt === 'string' ? r.installedAt : undefined,
      channel: isChannel(r.channel) ? r.channel : undefined,
      os: typeof r.os === 'string' ? r.os : undefined,
      arch: typeof r.arch === 'string' ? r.arch : undefined,
      appDir: typeof r.appDir === 'string' && r.appDir.trim() ? r.appDir.trim() : undefined,
      noServer,
      server,
    };
  } catch {
    return null;
  }
}
