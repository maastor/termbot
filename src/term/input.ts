/** Parsed terminal input. */
export type InputEvent =
  | { type: 'key'; key: Key }
  | { type: 'paste'; text: string }
  /** `mods`: shift 1, alt 2, ctrl 4. `pixels`: x/y are pixels (SGR-pixel mode 1016), else cells. */
  | { type: 'mouse'; action: 'down' | 'up' | 'drag' | 'wheelup' | 'wheeldown'; button: number; x: number; y: number; mods?: number; pixels?: boolean }
  /** Replies to terminal queries: cell size in pixels (CSI 16 t), a DEC private mode's support (DECRQM), primary DA. */
  | { type: 'report'; kind: 'cellsize'; w: number; h: number }
  | { type: 'report'; kind: 'mode'; mode: number; supported: boolean }
  | { type: 'report'; kind: 'da1'; attrs: number[] }
  | { type: 'focus'; focused: boolean };

export interface Key {
  /** Normalised id, e.g. "a", "A", "ctrl+c", "alt+enter", "shift+tab", "pageup". Used by the keymap. */
  id: string;
  name: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** Alt+Tab came from the ambiguous ESC + TAB bytes, not an explicit CSI modifier. */
  escPrefixed?: true;
  /** The printable text this key inserts, if any. */
  text?: string;
}

export function key(name: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean } = {}, text?: string): Key {
  const ctrl = !!mods.ctrl, alt = !!mods.alt, shift = !!mods.shift;
  const id = `${ctrl ? 'ctrl+' : ''}${alt ? 'alt+' : ''}${shift && name.length > 1 ? 'shift+' : ''}${name}`;
  return { id, name, ctrl, alt, shift, ...(text !== undefined ? { text } : {}) };
}

const CSI_TILDE: Record<string, string> = { '1': 'home', '2': 'insert', '3': 'delete', '4': 'end', '5': 'pageup', '6': 'pagedown', '7': 'home', '8': 'end', '15': 'f5', '17': 'f6', '18': 'f7', '19': 'f8', '20': 'f9', '21': 'f10', '23': 'f11', '24': 'f12' };
const CSI_LETTER: Record<string, string> = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end', P: 'f1', Q: 'f2', R: 'f3', S: 'f4', Z: 'tab' };
const SS3: Record<string, string> = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end', P: 'f1', Q: 'f2', R: 'f3', S: 'f4', M: 'enter' };

function modsOf(n: number) {
  const m = Math.max(0, n - 1);
  return { shift: !!(m & 1), alt: !!(m & 2), ctrl: !!(m & 4) };
}

function ctrlChar(c: number): Key | null {
  if (c === 13) return key('enter');
  if (c === 10) return key('j', { ctrl: true }); // ^J = LF: "new line" in the composer
  if (c === 9) return key('tab');
  if (c === 8 || c === 127) return key('backspace');
  if (c === 27) return key('escape');
  if (c === 0) return key('space', { ctrl: true });
  if (c >= 1 && c <= 26) return key(String.fromCharCode(c + 96), { ctrl: true });
  if (c === 28) return key('\\', { ctrl: true });
  if (c === 29) return key(']', { ctrl: true });
  if (c === 31) return key('/', { ctrl: true });
  return null;
}

export function printable(ch: string, alt = false): Key {
  if (ch === ' ') return key('space', { alt }, alt ? undefined : ' ');
  const upper = ch.length === 1 && ch >= 'A' && ch <= 'Z';
  return { ...key(ch, { alt }), shift: upper, ...(alt ? {} : { text: ch }) };
}

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

/**
 * Incremental parser. `feed` returns complete events and keeps an incomplete tail.
 * A lone ESC is ambiguous (escape key vs. start of a sequence); the caller calls `flush()` after a short
 * timeout to emit it as the escape key.
 */
export const ESC_TIMEOUT_MS = 30;

export class InputParser {
  private buf = '';
  private pasting: string | null = null;
  private pendingSince = 0;
  /** Set while SGR-pixel mouse reporting (1016) is on: coordinates are pixels. */
  pixelMouse = false;

  /**
   * `now` lets a stale lone ESC resolve on its own: if the event loop was busy (a big render) and the
   * flush timer hadn't fired yet, the next key must not be glued onto the old ESC as alt+key.
   */
  feed(data: string, now = Date.now()): InputEvent[] {
    const out: InputEvent[] = [];
    if (this.pending && now - this.pendingSince >= ESC_TIMEOUT_MS) out.push(...this.flush());
    this.buf += data;
    while (this.buf.length) {
      if (this.pasting !== null) {
        const end = this.buf.indexOf(PASTE_END);
        if (end < 0) {
          // Only a suffix beginning at the last ESC can still become the closing delimiter.
          const esc = this.buf.lastIndexOf('\x1b');
          const partial = esc >= 0 && PASTE_END.startsWith(this.buf.slice(esc));
          this.pasting += this.take(partial ? esc : this.buf.length);
          break;
        }
        this.pasting += this.buf.slice(0, end);
        this.buf = this.buf.slice(end + PASTE_END.length);
        out.push({ type: 'paste', text: this.pasting.replace(/\r\n?/g, '\n') });
        this.pasting = null;
        continue;
      }
      const r = this.one();
      if (r === null) { this.pendingSince = now; break; } // incomplete
      out.push(...r);
    }
    return out;
  }

  /** Emit a pending lone ESC (or a partial sequence) as keys. */
  flush(): InputEvent[] {
    if (!this.pending) return [];
    const b = this.buf;
    this.buf = '';
    if (b === '\x1b') return [{ type: 'key', key: key('escape') }];
    if (b.startsWith('\x1b') && b.length === 2) return [{ type: 'key', key: printable(b[1], true) }];
    return [...b].map((c) => ({ type: 'key' as const, key: ctrlChar(c.charCodeAt(0)) ?? printable(c) }));
  }

  get pending(): boolean { return this.pasting === null && this.buf.length > 0; }

  private take(n: number) { const s = this.buf.slice(0, n); this.buf = this.buf.slice(n); return s; }

  private one(): InputEvent[] | null {
    const b = this.buf;
    if (b.startsWith(PASTE_START)) { this.take(PASTE_START.length); this.pasting = ''; return []; }
    if (b[0] !== '\x1b') {
      const cp = b.codePointAt(0)!;
      const ch = String.fromCodePoint(cp);
      this.take(ch.length);
      const k = cp < 32 || cp === 127 ? ctrlChar(cp) : printable(ch);
      return k ? [{ type: 'key', key: k }] : [];
    }
    if (b.length === 1) return null;
    if (b[1] === '[') return this.csi();
    if (b[1] === 'O') {
      if (b.length < 3) return null;
      this.take(3);
      const n = SS3[b[2]];
      return n ? [{ type: 'key', key: key(n) }] : [];
    }
    if (b[1] === '\x1b') { this.take(1); return [{ type: 'key', key: key('escape') }]; }
    // ESC + char = alt+char
    const cp = b.codePointAt(1)!;
    const ch = String.fromCodePoint(cp);
    this.take(1 + ch.length);
    if (cp === 9) return [{ type: 'key', key: { ...key('tab', { alt: true }), escPrefixed: true } }];
    if (cp === 13) return [{ type: 'key', key: key('enter', { alt: true }) }];
    if (cp === 127 || cp === 8) return [{ type: 'key', key: key('backspace', { alt: true }) }];
    if (cp < 32) { const k = ctrlChar(cp); return k ? [{ type: 'key', key: { ...key(k.name, { ctrl: k.ctrl, alt: true }) } }] : []; }
    return [{ type: 'key', key: printable(ch, true) }];
  }

  private csi(): InputEvent[] | null {
    const b = this.buf;
    // SGR mouse: ESC [ < b ; x ; y (M|m)
    if (b[2] === '<') {
      const m = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(b);
      if (!m) return /^\x1b\[<[\d;]*$/.test(b) ? null : (this.take(3), []);
      this.take(m[0].length);
      const code = Number(m[1]);
      const x = Number(m[2]) - 1, y = Number(m[3]) - 1;
      const extra = { ...(code & 28 ? { mods: (code >> 2) & 7 } : {}), ...(this.pixelMouse ? { pixels: true } : {}) };
      if (code & 64) return [{ type: 'mouse', action: code & 1 ? 'wheeldown' : 'wheelup', button: 0, x, y, ...extra }];
      const action = m[4] === 'm' ? 'up' : code & 32 ? 'drag' : 'down';
      return [{ type: 'mouse', action, button: code & 3, x, y, ...extra }];
    }
    const m = /^\x1b\[([\d;:?]*)([\x20-\x2f]*)([\x40-\x7e])/.exec(b);
    if (!m) return /^\x1b\[[\d;:?\x20-\x2f]*$/.test(b) ? null : (this.take(2), [{ type: 'key', key: key('[', { alt: true }) }]);
    this.take(m[0].length);
    const params = m[1].split(';');
    const fin = m[3];
    if (fin === 't' && params[0] === '6' && params.length === 3) return [{ type: 'report', kind: 'cellsize', h: Number(params[1]), w: Number(params[2]) }];
    if (fin === 'y' && m[2] === '$' && m[1].startsWith('?')) { const [mode, st] = m[1].slice(1).split(';').map(Number); return [{ type: 'report', kind: 'mode', mode, supported: st === 1 || st === 2 || st === 3 }]; }
    if (fin === 'c' && m[1].startsWith('?')) return [{ type: 'report', kind: 'da1', attrs: m[1].slice(1).split(';').map(Number).filter((n) => Number.isFinite(n)) }];
    if (fin === 'I' && !m[1]) return [{ type: 'focus', focused: true }];
    if (fin === 'O' && !m[1]) return [{ type: 'focus', focused: false }];
    if (fin === '~') {
      const name = CSI_TILDE[params[0]];
      if (params[0] === '27') { // xterm modifyOtherKeys: CSI 27 ; mod ; code ~
        const code = Number(params[2]);
        const mods = modsOf(Number(params[1]));
        if (code === 13) return [{ type: 'key', key: key('enter', mods) }];
        return [{ type: 'key', key: key(String.fromCharCode(code).toLowerCase(), mods) }];
      }
      return name ? [{ type: 'key', key: key(name, modsOf(Number(params[1] ?? 1))) }] : [];
    }
    if (fin === 'u') { // kitty / fixterms CSI code ; mods u
      const code = Number(params[0].split(':')[0]);
      const mods = modsOf(Number(params[1] ?? 1));
      const name = code === 13 ? 'enter' : code === 27 ? 'escape' : code === 9 ? 'tab' : code === 127 ? 'backspace' : String.fromCodePoint(code);
      return [{ type: 'key', key: key(name, mods) }];
    }
    const name = CSI_LETTER[fin];
    if (!name) return [];
    if (fin === 'Z') return [{ type: 'key', key: key('tab', { shift: true }) }];
    return [{ type: 'key', key: key(name, modsOf(Number(params[1] ?? 1))) }];
  }
}
