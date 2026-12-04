import { envVar } from '../env.js';
export type ColorDepth = 0 | 16 | 256 | 24;

export interface Caps {
  color: ColorDepth;
  /** OSC 8 hyperlinks. */
  links: boolean;
  /** Unicode box drawing / half blocks. */
  unicode: boolean;
  tmux: boolean;
  /** Synchronised output (CSI ?2026). Harmless when unsupported. */
  sync: boolean;
}

/** Detect terminal capabilities from the environment; flags override. */
export function detectCaps(env: NodeJS.ProcessEnv = process.env, over: Partial<Caps> = {}): Caps {
  const term = env.TERM ?? '';
  const ct = (env.COLORTERM ?? '').toLowerCase();
  let color: ColorDepth = 16;
  if ('NO_COLOR' in env && env.NO_COLOR !== undefined && env.NO_COLOR !== '') color = 0;
  else if (term === 'dumb') color = 0;
  else if (ct === 'truecolor' || ct === '24bit' || env.WT_SESSION || /^(iTerm|WezTerm|ghostty|vscode)/i.test(env.TERM_PROGRAM ?? '') || /kitty|alacritty|direct/.test(term)) color = 24;
  else if (/256/.test(term)) color = 256;
  if (env.FORCE_COLOR === '0') color = 0;
  else if (env.FORCE_COLOR === '3') color = 24;
  const tmux = !!env.TMUX || term.startsWith('tmux') || term.startsWith('screen');
  const lang = `${env.LC_ALL ?? ''}${env.LC_CTYPE ?? ''}${env.LANG ?? ''}`;
  const unicode = envVar(env, 'ASCII') ? false : process.platform === 'win32' ? !!(env.WT_SESSION || env.TERM_PROGRAM) : lang === '' || /utf-?8/i.test(lang);
  // Links: most modern terminals; tmux only passes them with `set -ga terminal-features "*:hyperlinks"` (3.4+).
  const links = color !== 0 && term !== 'linux' && !(tmux && !envVar(env, 'LINKS'));
  return { color, links, unicode, tmux, sync: true, ...over };
}
