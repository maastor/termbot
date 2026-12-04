import { Unicode11Addon } from '@xterm/addon-unicode11';
/**
 * Terminal capture → PNG. ANSI bytes are replayed into a headless xterm.js (a real terminal emulator),
 * the resulting screen is read cell by cell and drawn as HTML, then Chrome screenshots it.
 * Half blocks and box-drawing characters are drawn with CSS so they join seamlessly (fonts leave gaps).
 */
import fs from 'node:fs';
import xterm from '@xterm/headless';
import { chromium, type Browser } from 'playwright-core';

const { Terminal } = xterm as unknown as { Terminal: typeof import('@xterm/headless').Terminal };

const PALETTE16 = ['#1b1e2b', '#f07178', '#a6da95', '#eed49f', '#8aadf4', '#c6a0f6', '#8bd5ca', '#cad3f5', '#5b6078', '#ff8a8a', '#b8f0a8', '#ffe6a8', '#a8c5ff', '#dbbcff', '#a6f0e4', '#ffffff'];

function xcolor(mode: number, value: number, fallback: string): string {
  // xterm.js color modes: 0 default, 16777216 P16, 33554432 P256, 50331648 RGB
  if (mode === 50331648) return `#${value.toString(16).padStart(6, '0')}`;
  if (mode === 16777216 || mode === 33554432) {
    if (value < 16) return PALETTE16[value];
    if (value >= 232) { const g = 8 + (value - 232) * 10; return `rgb(${g},${g},${g})`; }
    const v = value - 16; const c = [Math.floor(v / 36), Math.floor(v / 6) % 6, v % 6].map((n) => (n ? 55 + n * 40 : 0));
    return `rgb(${c.join(',')})`;
  }
  return fallback;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export interface Shot { ansi: string; cols: number; rows: number; title?: string; defaultFg?: string; defaultBg?: string }

export async function ansiToHtml(s: Shot): Promise<string> {
  const term = new Terminal({ cols: s.cols, rows: s.rows, allowProposedApi: true, scrollback: 0 });
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  await new Promise<void>((r) => term.write(s.ansi, () => r()));
  const buf = term.buffer.active;
  const fg0 = s.defaultFg ?? '#d7dcef', bg0 = s.defaultBg ?? '#0e1222';
  const rows: string[] = [];
  const cell = term.buffer.active.getNullCell();
  for (let y = 0; y < s.rows; y++) {
    const line = buf.getLine(buf.viewportY + y);
    let html = '';
    for (let x = 0; x < s.cols; x++) {
      line?.getCell(x, cell);
      const w = cell.getWidth();
      if (w === 0) continue;
      const ch = cell.getChars() || ' ';
      let fg = xcolor(cell.getFgColorMode(), cell.getFgColor(), fg0);
      let bg = xcolor(cell.getBgColorMode(), cell.getBgColor(), bg0);
      if (cell.isInverse()) [fg, bg] = [bg === bg0 && cell.getBgColorMode() === 0 ? bg0 : bg, fg];
      if (cell.isDim()) fg = `color-mix(in srgb, ${fg} 55%, ${bg})`;
      const cls: string[] = [];
      if (cell.isBold()) cls.push('b');
      if (cell.isItalic()) cls.push('i');
      if (cell.isUnderline()) cls.push('u');
      if (cell.isStrikethrough()) cls.push('s');
      const style = `background:${bg};color:${fg};width:calc(var(--cw)*${w})`;
      const BOX: Record<string, string> = { '│': 'v', '─': 'h', '╭': 'tl', '╮': 'tr', '╰': 'bl', '╯': 'br', '┌': 'tl sq', '┐': 'tr sq', '└': 'bl sq', '┘': 'br sq', '├': 'vr', '┤': 'vl', '┬': 'hd', '┴': 'hu' };
      if (ch === '▀') html += `<span class="c" style="${style};background:linear-gradient(${fg} 50%, ${bg} 50%)"></span>`;
      else if (ch === '▄') html += `<span class="c" style="${style};background:linear-gradient(${bg} 50%, ${fg} 50%)"></span>`;
      else if (ch === '█') html += `<span class="c" style="${style};background:${fg}"></span>`;
      else if (BOX[ch]) html += `<span class="c bx ${BOX[ch]}" style="${style};--fg:${fg}"></span>`;
      else html += `<span class="c ${cls.join(' ')}" style="${style}">${ch === ' ' ? '&nbsp;' : esc(ch)}</span>`;
    }
    rows.push(`<div class="r">${html}</div>`);
  }
  term.dispose();
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  @font-face { font-family: TermFont; src: local("JetBrains Mono"), local("Geist Mono"), local("DejaVu Sans Mono"); }
  :root { --cw: 8.6px; --ch: 19px; }
  html,body { margin:0; background: #05070f; }
  body { padding: 28px; display:inline-block; background: radial-gradient(1200px 600px at 20% 0%, #1a2150 0%, #070a17 60%); }
  .win { border-radius: 14px; overflow:hidden; box-shadow: 0 30px 80px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.07); background:${bg0}; }
  .bar { height: 30px; display:flex; align-items:center; gap:8px; padding: 0 14px; background: #161b2e; color:#8a93b8; font: 12px -apple-system, "Inter", sans-serif; }
  .dot { width:12px; height:12px; border-radius:50%; } .t { flex:1; text-align:center; margin-right:56px; }
  .scr { padding: 10px 12px; font-family: "Geist Mono", "JetBrains Mono", "DejaVu Sans Mono", monospace; font-size: 14.5px; }
  .r { display:flex; height: var(--ch); line-height: var(--ch); white-space: pre; }
  .c { display:inline-block; height: var(--ch); overflow:visible; text-align:left; position:relative; font-variant-ligatures:none; }
  .b { font-weight: 700; } .i { font-style: italic; } .u { text-decoration: underline; text-underline-offset: 3px; } .s { text-decoration: line-through; }
  .bx::before, .bx::after { content:''; position:absolute; background: var(--fg); }
  .v::before { left:50%; top:0; bottom:0; width:1px; }
  .h::before { top:50%; left:0; right:0; height:1px; }
  .vr::before { left:50%; top:0; bottom:0; width:1px; } .vr::after { top:50%; left:50%; right:0; height:1px; }
  .vl::before { left:50%; top:0; bottom:0; width:1px; } .vl::after { top:50%; left:0; right:50%; height:1px; }
  .hd::before { top:50%; left:0; right:0; height:1px; } .hd::after { left:50%; top:50%; bottom:0; width:1px; }
  .hu::before { top:50%; left:0; right:0; height:1px; } .hu::after { left:50%; top:0; bottom:50%; width:1px; }
  .tl::before, .tr::before, .bl::before, .br::before { background: none; border: 1px solid var(--fg); width: 50%; height: 50%; }
  .tl::before { left:50%; top:50%; border-right:none; border-bottom:none; border-top-left-radius: 6px; width: 60%; height: 60%; }
  .tr::before { right:50%; top:50%; border-left:none; border-bottom:none; border-top-right-radius: 6px; width: 60%; height: 60%; }
  .bl::before { left:50%; bottom:50%; border-right:none; border-top:none; border-bottom-left-radius: 6px; width: 60%; height: 60%; }
  .br::before { right:50%; bottom:50%; border-left:none; border-top:none; border-bottom-right-radius: 6px; width: 60%; height: 60%; }
  .sq::before { border-radius: 0 !important; }
  </style></head><body><div class="win"><div class="bar"><span class="dot" style="background:#ff5f57"></span><span class="dot" style="background:#febc2e"></span><span class="dot" style="background:#28c840"></span><span class="t">${esc(s.title ?? 'termbot')}</span></div><div class="scr">${rows.join('')}</div></div></body></html>`;
}

const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean) as string[];

let browser: Browser | null = null;
async function chrome() {
  if (!browser) {
    const executablePath = CHROME.find((p) => fs.existsSync(p));
    if (!executablePath) throw new Error('No Chrome found; set CHROME_PATH');
    browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
  }
  return browser;
}
/** Render an HTML page to a JPEG, the way a CDP screencast frame would look. */
export async function pageJpegOf(html: string, width = 1280, height = 800): Promise<Buffer> {
  const page = await (await chrome()).newPage({ viewport: { width, height } });
  await page.setContent(html);
  const jpg = await page.screenshot({ type: 'jpeg', quality: 70 });
  await page.close();
  return jpg;
}
export async function shoot(s: Shot, outPng: string) {
  const html = await ansiToHtml(s);
  const page = await (await chrome()).newPage({ deviceScaleFactor: 2, viewport: { width: 400, height: 300 } });
  await page.setContent(html);
  await page.evaluate(() => document.fonts.ready);
  const body = await page.$('body');
  await body!.screenshot({ path: outPng });
  await page.close();
  fs.writeFileSync(outPng.replace(/\.png$/, '.html'), html);
}
export async function closeBrowser() { await browser?.close(); browser = null; }
