export interface Theme {
  name: 'navy' | 'light' | 'contrast' | 'mono';
  bg: string; panel: string; raised: string; rule: string; frame: string;
  fg: string; strong: string; dim: string; faint: string;
  accent: string; accent2: string; link: string;
  selBg: string; selFg: string; userBg: string; userFg: string;
  unread: string; star: string; ok: string; warn: string; err: string; running: string;
  codeBg: string; codeFg: string; codeLabel: string; quote: string; heading: string;
  /** highlight.js scope → colour */
  syntax: Record<string, string>;
}

const NAVY_SYNTAX = {
  keyword: '#c79bff', built_in: '#7fd4ff', type: '#7fd4ff', literal: '#ff9e64', number: '#ff9e64', string: '#a8e08b',
  regexp: '#ffcf70', comment: '#5d6894', meta: '#8f9ac2', title: '#82aaff', 'title.function': '#82aaff', 'title.class': '#ffcb6b',
  attr: '#ffcb6b', attribute: '#ffcb6b', variable: '#f0f3ff', params: '#e8ecff', symbol: '#ff9e64', tag: '#ff7a93', name: '#ff7a93',
  property: '#89ddff', subst: '#e8ecff', section: '#82aaff', bullet: '#89ddff', addition: '#a8e08b', deletion: '#ff7a85',
};

export const THEMES: Record<Theme['name'], Theme> = {
  navy: {
    name: 'navy', bg: '#0d1120', panel: '#0d1120', raised: '#151a2e', rule: '#232a47', frame: '#2f3860',
    fg: '#d5dbf0', strong: '#f3f5ff', dim: '#8089ad', faint: '#4d5579',
    accent: '#86a8ff', accent2: '#c4a7ff', link: '#7fb2ff',
    selBg: '#25407a', selFg: '#f3f6ff', userBg: '#22396c', userFg: '#eef2ff',
    unread: '#4f8cff', star: '#ffcf5c', ok: '#7fe0a3', warn: '#f6c56f', err: '#ff7d88', running: '#7fd4ff',
    codeBg: '#141a30', codeFg: '#dbe1f7', codeLabel: '#6f79a3', quote: '#9aa4c9', heading: '#f3f5ff',
    syntax: NAVY_SYNTAX,
  },
  light: {
    name: 'light', bg: '#f7f8fc', panel: '#f7f8fc', raised: '#eceff8', rule: '#d9deec', frame: '#c5cce0',
    fg: '#2a3150', strong: '#0f1530', dim: '#68708f', faint: '#a3aac2',
    accent: '#3b5bdb', accent2: '#7048e8', link: '#2f5bd8',
    selBg: '#d4e0ff', selFg: '#0f1530', userBg: '#dbe5ff', userFg: '#0f1530',
    unread: '#2f6cf0', star: '#e8a500', ok: '#1f9d55', warn: '#b7791f', err: '#d63447', running: '#0b7fb5',
    codeBg: '#eceff8', codeFg: '#1f2540', codeLabel: '#7a82a0', quote: '#59617f', heading: '#0f1530',
    syntax: { keyword: '#8839ef', built_in: '#1e66f5', type: '#1e66f5', literal: '#d65d0e', number: '#d65d0e', string: '#40a02b', regexp: '#df8e1d', comment: '#8c92ad', meta: '#6c7086', title: '#1e66f5', 'title.function': '#1e66f5', 'title.class': '#b5650d', attr: '#b5650d', attribute: '#b5650d', variable: '#2a3150', params: '#2a3150', symbol: '#d65d0e', tag: '#d20f39', name: '#d20f39', property: '#04a5e5', subst: '#2a3150', section: '#1e66f5', bullet: '#04a5e5', addition: '#40a02b', deletion: '#d20f39' },
  },
  contrast: {
    name: 'contrast', bg: '#000000', panel: '#000000', raised: '#111111', rule: '#9a9a9a', frame: '#ffffff',
    fg: '#ffffff', strong: '#ffffff', dim: '#d0d0d0', faint: '#a0a0a0',
    accent: '#7fd7ff', accent2: '#ffd75f', link: '#5fd7ff',
    selBg: '#ffff00', selFg: '#000000', userBg: '#003a8c', userFg: '#ffffff',
    unread: '#5fafff', star: '#ffd700', ok: '#5fff87', warn: '#ffd700', err: '#ff5f5f', running: '#5fd7ff',
    codeBg: '#121212', codeFg: '#ffffff', codeLabel: '#d0d0d0', quote: '#e0e0e0', heading: '#ffffff',
    syntax: { ...NAVY_SYNTAX, comment: '#b0b0b0' },
  },
  mono: {
    name: 'mono', bg: '', panel: '', raised: '', rule: '', frame: '', fg: '', strong: '', dim: '', faint: '',
    accent: '', accent2: '', link: '', selBg: '', selFg: '', userBg: '', userFg: '', unread: '', star: '', ok: '', warn: '', err: '', running: '',
    codeBg: '', codeFg: '', codeLabel: '', quote: '', heading: '', syntax: {},
  },
};

export function themeByName(n: string | undefined): Theme {
  return THEMES[(n as Theme['name']) ?? 'navy'] ?? THEMES.navy;
}
