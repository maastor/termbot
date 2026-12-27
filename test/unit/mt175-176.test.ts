import { describe, expect, it } from 'vitest';
import { buildTranscript, statusView } from '../../src/ui/transcript.js';
import { THEMES } from '../../src/ui/theme.js';
import { lineWidth } from '../../src/ui/wrap.js';
import { agent, msg, NOW } from '../helpers/fixtures.js';

const chief = agent('Chief');

function render(messages: ReturnType<typeof msg>[], o: { ascii?: boolean; width?: number } = {}) {
  const theme = o.ascii ? THEMES.mono : THEMES.navy;
  const width = o.width ?? 80;
  const tr = buildTranscript(messages, {
    theme,
    width,
    agent: chief,
    agentsById: new Map([[chief.id, chief]]),
    expanded: {},
    running: false,
    frame: 0,
    now: NOW,
    ascii: !!o.ascii,
    spriteMode: o.ascii ? 'ascii' : 'color',
  });
  for (const l of tr.lines) expect(lineWidth(l)).toBeLessThanOrEqual(width);
  return tr;
}

const toText = (tr: ReturnType<typeof render>) => tr.lines.map((l) => l.map((s) => s.text).join('')).join('\n');

describe('MT-175/176 transcript parity', () => {
  it('renders interrupted tool status distinctly with warn color and glyph', () => {
    expect(statusView('interrupted', THEMES.navy, false, 0)).toEqual({
      icon: '⏸',
      label: 'interrupted',
      color: THEMES.navy.warn,
    });
    expect(statusView('interrupted', THEMES.mono, true, 0)).toEqual({
      icon: '!',
      label: 'interrupted',
      color: undefined,
    });

    const tool = msg(chief, 'tool', '(the run ended before this step reported a result)', {
      name: 'run_command',
      meta: { status: 'interrupted', args: { command: 'node "/app/scripts/maestro-tools.mjs" list_agents' } },
    });
    const tr = render([msg(chief, 'user', 'go'), tool]);
    const text = toText(tr);
    expect(text).toContain('run_command');
    expect(text).toContain('☰ list_agents');
    expect(text).toContain('⏸ interrupted');
    expect(tr.lines.flat().some((s) => s.text.includes('⏸ interrupted') && s.style?.fg === THEMES.navy.warn)).toBe(true);

    const ascii = render([msg(chief, 'user', 'go'), tool], { ascii: true });
    expect(toText(ascii)).toContain('! interrupted');
  });

  it('renders legacy _(no text reply)_ and blank messages honestly with warning chrome', () => {
    for (const raw of ['_(no text reply)_', '(no text reply)', '']) {
      const tr = render([msg(chief, 'user', 'do it'), msg(chief, 'assistant', raw)]);
      const text = toText(tr);
      expect(text).toContain('⚠ No text reply');
      expect(text).toMatch(/ended without a text reply/i);
      expect(text).not.toContain('(no text reply)');
      expect(text).not.toContain('(empty reply)');
      expect(tr.lines.flat().some((s) => s.text.includes('⚠ No text reply') && s.style?.fg === THEMES.navy.warn)).toBe(true);
    }
  });

  it('renders new-server emptyReply with interruptedTools distinctly in Unicode and ASCII', () => {
    const content = 'The run ended without a text reply. Interrupted tool(s): run_command — that step did not report a result, so nothing it was doing is confirmed done. Please retry or check the tool output above.';
    const reply = msg(chief, 'assistant', content, {
      meta: { emptyReply: true, interruptedTools: ['run_command'] },
    });

    const tr = render([msg(chief, 'user', 'run it'), reply], { width: 72 });
    const text = toText(tr);
    expect(text).toContain('⚠ Run ended with interrupted tool');
    expect(text).toContain('run_command');
    expect(text).toContain('did not report a result');
    expect(tr.lines.flat().some((s) => s.text === '▏ ' && s.style?.fg === THEMES.navy.warn)).toBe(true);

    const ascii = render([msg(chief, 'user', 'run it'), reply], { ascii: true, width: 72 });
    const aText = toText(ascii);
    expect(aText).toContain('! Run ended with interrupted tool');
    expect(aText).toContain('| ');
  });
});
