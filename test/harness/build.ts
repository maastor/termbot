/**
 * The pty suites and the screenshot script run the built CLI (dist/), so a stale dist silently tests old
 * code. Always rebuild first; a failed build fails the run loudly.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function buildDist() {
  const tsc = path.join(ROOT_DIR, 'node_modules', 'typescript', 'bin', 'tsc');
  try {
    execFileSync(process.execPath, [tsc, '-p', path.join(ROOT_DIR, 'tsconfig.json')], { cwd: ROOT_DIR, stdio: 'pipe' });
  } catch (e) {
    const out = String((e as { stdout?: Buffer }).stdout ?? '') + String((e as { stderr?: Buffer }).stderr ?? '');
    throw new Error(`termbot build failed; refusing to test a stale dist/.\n${out}`);
  }
}

/** vitest globalSetup */
export default function setup() { buildDist(); }
