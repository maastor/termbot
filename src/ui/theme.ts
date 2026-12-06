export interface Theme {
  name: 'navy' | 'light' | 'contrast' | 'mono';
  bg: string; panel: string; raised: string; rule: string; frame: string;
  fg: string; strong: string; dim: string; faint: string;
  accent: string; accent2: string; link: string;
  selBg: string; selFg: string; userBg: string; userFg: string;
  pinActiveBg: string; pinActiveFg: string;
  unread: string; star: string; ok: string; warn: string; err: string; running: string;
  codeBg: string; codeFg: string; codeLabel: string; quote: string; heading: string;
  /** highlight.js scope → colour */
  syntax: Record<string, string>;
}

const NAVY_SYNTAX = {
  keyword: '#c79bff', built_in: '#7fd4ff', type: '#7fd4ff', literal: '#ff9e64', number: '#ff9e64', string: '#a8e08b',
  regexp: '#ffcf70', comment: '#7f87a6', meta: '#8f9ac2', title: '#84c0fe', 'title.function': '#84c0fe', 'title.class': '#ffcb6b',
  attr: '#ffcb6b', attribute: '#ffcb6b', variable: '#f2f4ff', params: '#e4e8fb', symbol: '#ff9e64', tag: '#ff7a93', name: '#ff7a93',
  property: '#90e4ef', subst: '#e4e8fb', section: '#84c0fe', bullet: '#90e4ef', addition: '#a8e08b', deletion: '#ff7d88',
};

export const THEMES: Record<Theme['name'], Theme> = {
  navy: {
    name: 'navy', bg: '#1e1e2c', panel: '#1e1e2c', raised: '#26283b', rule: '#4e5166', frame: '#8ea8df',
    fg: '#e4e8fb', strong: '#f2f4ff', dim: '#a8adc4', faint: '#8388a3',
    accent: '#84c0fe', accent2: '#b69eff', link: '#90e4ef',
    selBg: '#314188', selFg: '#f2f5ff', userBg: '#343e8b', userFg: '#e4ecff',
    pinActiveBg: '#ced6f4', pinActiveFg: '#1e1e2c',
    unread: '#1a8cff', star: '#ffd166', ok: '#7fe0a3', warn: '#f6c56f', err: '#ff7d88', running: '#7fd4ff',
    codeBg: '#25273a', codeFg: '#e2e6fa', codeLabel: '#8b90ac', quote: '#b2b8d4', heading: '#f2f4ff',
    syntax: NAVY_SYNTAX,
  },
  light: {
    name: 'light', bg: '#f7f8fc', panel: '#f7f8fc', raised: '#eceff8', rule: '#d9deec', frame: '#c5cce0',
    fg: '#2a3150', strong: '#0f1530', dim: '#68708f', faint: '#a3aac2',
    accent: '#3b5bdb', accent2: '#7048e8', link: '#2f5bd8',
    selBg: '#d4e0ff', selFg: '#0f1530', userBg: '#dbe5ff', userFg: '#0f1530',
    pinActiveBg: '#1e293b', pinActiveFg: '#f8fafc',
    unread: '#2f6cf0', star: '#e8a500', ok: '#1f9d55', warn: '#b7791f', err: '#d63447', running: '#0b7fb5',
    codeBg: '#eceff8', codeFg: '#1f2540', codeLabel: '#7a82a0', quote: '#59617f', heading: '#0f1530',
    syntax: { keyword: '#8839ef', built_in: '#1e66f5', type: '#1e66f5', literal: '#d65d0e', number: '#d65d0e', string: '#40a02b', regexp: '#df8e1d', comment: '#8c92ad', meta: '#6c7086', title: '#1e66f5', 'title.function': '#1e66f5', 'title.class': '#b5650d', attr: '#b5650d', attribute: '#b5650d', variable: '#2a3150', params: '#2a3150', symbol: '#d65d0e', tag: '#d20f39', name: '#d20f39', property: '#04a5e5', subst: '#2a3150', section: '#1e66f5', bullet: '#04a5e5', addition: '#40a02b', deletion: '#d20f39' },
  },
  contrast: {
    name: 'contrast', bg: '#000000', panel: '#000000', raised: '#111111', rule: '#9a9a9a', frame: '#ffffff',
    fg: '#ffffff', strong: '#ffffff', dim: '#d0d0d0', faint: '#a0a0a0',
    accent: '#7fd7ff', accent2: '#ffd75f', link: '#5fd7ff',
    selBg: '#ffff00', selFg: '#000000', userBg: '#003a8c', userFg: '#ffffff',
    pinActiveBg: '#ffffff', pinActiveFg: '#000000',
    unread: '#5fafff', star: '#ffd700', ok: '#5fff87', warn: '#ffd700', err: '#ff5f5f', running: '#5fd7ff',
    codeBg: '#121212', codeFg: '#ffffff', codeLabel: '#d0d0d0', quote: '#e0e0e0', heading: '#ffffff',
    syntax: { ...NAVY_SYNTAX, comment: '#b0b0b0' },
  },
  mono: {
    name: 'mono', bg: '', panel: '', raised: '', rule: '', frame: '', fg: '', strong: '', dim: '', faint: '',
    accent: '', accent2: '', link: '', selBg: '', selFg: '', userBg: '', userFg: '', pinActiveBg: '', pinActiveFg: '',
    unread: '', star: '', ok: '', warn: '', err: '', running: '',
    codeBg: '', codeFg: '', codeLabel: '', quote: '', heading: '', syntax: {},
  },
};

export function themeByName(n: string | undefined): Theme {
  return THEMES[(n as Theme['name']) ?? 'navy'] ?? THEMES.navy;
}
