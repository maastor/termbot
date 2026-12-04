import hljs from 'highlight.js/lib/common';
import type { Line, Style } from '../term/style.js';

const ENT: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'", '&#39;': "'" };
const unescape = (s: string) => s.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (m) => ENT[m] ?? m);

const ALIAS: Record<string, string> = { sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', ts: 'typescript', js: 'javascript', py: 'python', yml: 'yaml', md: 'markdown', rs: 'rust', golang: 'go' };

/**
 * Highlight code into one styled Line per source line. highlight.js emits nested
 * <span class="hljs-..."> markup; we walk it with a scope stack.
 */
export function highlight(code: string, lang: string | undefined, syntax: Record<string, string>, base: Style): Line[] {
  const l = lang ? ALIAS[lang.toLowerCase()] ?? lang.toLowerCase() : '';
  let html: string;
  try {
    html = l && hljs.getLanguage(l) ? hljs.highlight(code, { language: l, ignoreIllegals: true }).value : code.length < 20000 && !l ? autoOrPlain(code) : escapeHtml(code);
  } catch { html = escapeHtml(code); }
  const lines: Line[] = [[]];
  const stack: Style[] = [base];
  const re = /<span class="([^"]+)">|<\/span>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[1] !== undefined) {
      const scope = m[1].split(' ')[0].replace(/^hljs-/, '').replace(/_$/, '');
      const color = syntax[scope] ?? syntax[scope.split('.')[0]];
      const top = stack[stack.length - 1];
      stack.push(color ? { ...top, fg: color, italic: scope === 'comment' ? true : top.italic } : top);
    } else if (m[0] === '</span>') {
      if (stack.length > 1) stack.pop();
    } else {
      const text = unescape(m[2]);
      const st = stack[stack.length - 1];
      text.split('\n').forEach((part, i) => {
        if (i > 0) lines.push([]);
        if (part) lines[lines.length - 1].push({ text: part, style: st });
      });
    }
  }
  if (lines.length > 1 && lines[lines.length - 1].length === 0 && code.endsWith('\n')) lines.pop();
  return lines;
}

function escapeHtml(s: string) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

/** Guess the language only when highlight.js is confident; prose in a bare fence stays plain. */
function autoOrPlain(code: string): string {
  const r = hljs.highlightAuto(code);
  return r.relevance >= 10 ? r.value : escapeHtml(code);
}
