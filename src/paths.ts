import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envVar } from './env.js';

/**
 * Where config, state and logs live. TERMBOT_HOME puts everything in one folder (tests, portable use).
 * Otherwise XDG (Linux/macOS) or %APPDATA%/%LOCALAPPDATA% (Windows), in a `termbot` folder.
 */
export function paths(env: NodeJS.ProcessEnv = process.env) {
  const one = envVar(env, 'HOME');
  if (one) {
    const h = path.resolve(one);
    return { configDir: h, stateDir: h, config: path.join(h, 'config.json'), state: path.join(h, 'state.json'), log: path.join(h, 'termbot.log') };
  }
  const { configBase, stateBase } = bases(env);
  const configDir = path.join(configBase, 'termbot');
  const stateDir = path.join(stateBase, 'termbot');
  return { configDir, stateDir, config: path.join(configDir, 'config.json'), state: path.join(stateDir, 'state.json'), log: path.join(stateDir, 'termbot.log') };
}

function bases(env: NodeJS.ProcessEnv) {
  const home = env.HOME || os.homedir();
  const win = process.platform === 'win32';
  return {
    configBase: win ? env.APPDATA ?? path.join(home, 'AppData', 'Roaming') : env.XDG_CONFIG_HOME || path.join(home, '.config'),
    stateBase: win ? env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local') : env.XDG_STATE_HOME || path.join(home, '.local', 'state'),
  };
}

/**
 * One-time move from the pre-release folder name (grokbot-tui) to termbot: copies config.json and
 * state.json when the new files don't exist yet. Returns what was copied (for doctor/log).
 */
export function migrateLegacyDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  if (envVar(env, 'HOME')) return [];
  const p = paths(env);
  const { configBase, stateBase } = bases(env);
  const moved: string[] = [];
  for (const [from, to] of [[path.join(configBase, 'grokbot-tui', 'config.json'), p.config], [path.join(stateBase, 'grokbot-tui', 'state.json'), p.state]]) {
    try {
      if (fs.existsSync(from) && !fs.existsSync(to)) { fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 }); fs.copyFileSync(from, to); moved.push(to); }
    } catch { /* read-only home: keep using defaults */ }
  }
  return moved;
}
