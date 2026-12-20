import fs from 'node:fs';
import path from 'node:path';
import { rootDir } from './server.js';

export type MulticallMode = 'server' | 'client';

export interface MulticallDispatch {
  mode: MulticallMode;
  argv: string[];
  reason: 'argv0' | 'subcommand' | 'env' | 'default';
}

const SERVER_BASENAMES = new Set(['maestro', 'maestro.exe', 'local-grokbot', 'local-grokbot.exe']);
const SERVER_PKG_NAMES = new Set(['maestro', 'local-grokbot']);

function baseNameAny(p: string): string {
  return p.replace(/.*[\\/]/, '').toLowerCase();
}

/**
 * Pure, total, deterministic mode resolver for the multicall termBot/Maestro binary.
 * Recognizes `maestro[.exe]` / `local-grokbot[.exe]` argv[0], the `__maestro-server` subcommand,
 * and `MAESTRO_MULTICALL_MODE=server`; everything else routes to client mode.
 */
export function resolveMulticallMode(
  argv0: string,
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): MulticallDispatch {
  const safeArgv0 = typeof argv0 === 'string' ? argv0 : '';
  const safeArgv = Array.isArray(argv) ? argv.filter((x): x is string => typeof x === 'string') : [];
  if (SERVER_BASENAMES.has(baseNameAny(safeArgv0))) {
    return { mode: 'server', argv: [...safeArgv], reason: 'argv0' };
  }
  if (safeArgv[0] === '__maestro-server') {
    return { mode: 'server', argv: safeArgv.slice(1), reason: 'subcommand' };
  }
  const envMode = typeof env?.MAESTRO_MULTICALL_MODE === 'string' ? env.MAESTRO_MULTICALL_MODE.trim().toLowerCase() : '';
  if (envMode === 'server') {
    return { mode: 'server', argv: [...safeArgv], reason: 'env' };
  }
  return { mode: 'client', argv: [...safeArgv], reason: 'default' };
}

function isMaestroAssetRoot(dir: string): boolean {
  try {
    const pkgPath = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgPath)) return false;
    const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: unknown };
    return typeof raw?.name === 'string' && SERVER_PKG_NAMES.has(raw.name);
  } catch {
    return false;
  }
}

/**
 * Locate the Maestro server asset root (`package.json`, `dist/web`, `skills`) for a multicall server boot.
 */
export function resolveServerAssetRoot(
  execPath: string,
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const candidates: string[] = [];
  if (env.MAESTRO_PACKAGE_ROOT?.trim()) candidates.push(path.resolve(env.MAESTRO_PACKAGE_ROOT.trim()));
  if (env.TERMBOT_BUNDLED_SERVER?.trim()) candidates.push(path.resolve(env.TERMBOT_BUNDLED_SERVER.trim()));
  if (cwd) candidates.push(path.resolve(cwd));
  if (execPath) candidates.push(path.resolve(path.dirname(execPath), '..', 'server'));
  candidates.push(path.join(rootDir(env), 'server'));

  for (const dir of candidates) {
    if (isMaestroAssetRoot(dir)) return dir;
  }
  return null;
}

export function isCompiledMulticall(): boolean {
  return Boolean((globalThis as Record<string, unknown>).__TERMBOT_MULTICALL__);
}
