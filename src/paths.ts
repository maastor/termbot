import os from 'node:os';
import path from 'node:path';

/** Where config, state and logs live. GROKBOT_TUI_HOME puts everything in one folder (tests, portable use). */
export function paths(env: NodeJS.ProcessEnv = process.env) {
  if (env.GROKBOT_TUI_HOME) {
    const h = path.resolve(env.GROKBOT_TUI_HOME);
    return { configDir: h, stateDir: h, config: path.join(h, 'config.json'), state: path.join(h, 'state.json'), log: path.join(h, 'tui.log') };
  }
  const home = os.homedir();
  const win = process.platform === 'win32';
  const configDir = win ? path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'grokbot-tui') : path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'grokbot-tui');
  const stateDir = win ? path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'grokbot-tui') : path.join(env.XDG_STATE_HOME || path.join(home, '.local', 'state'), 'grokbot-tui');
  return { configDir, stateDir, config: path.join(configDir, 'config.json'), state: path.join(stateDir, 'state.json'), log: path.join(stateDir, 'tui.log') };
}
