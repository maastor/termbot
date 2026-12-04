import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

declare const __GROKBOT_TUI_VERSION__: string | undefined;

function fromPackage(): string {
  try {
    let dir = path.dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 4; i++) {
      const p = path.join(dir, 'package.json');
      if (fs.existsSync(p)) { const j = JSON.parse(fs.readFileSync(p, 'utf8')); if (j.name === 'local-grokbot-tui') return j.version; }
      dir = path.dirname(dir);
    }
  } catch { /* bundled */ }
  return '0.0.0';
}

/** Injected at bundle time for the single-file build; read from package.json otherwise. */
export const VERSION: string = typeof __GROKBOT_TUI_VERSION__ === 'string' ? __GROKBOT_TUI_VERSION__ : fromPackage();
