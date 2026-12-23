import { describe, expect, it } from 'vitest';
import { view } from '../../src/ui/view.js';
import { agent, msg, onlineModel } from '../helpers/fixtures.js';

const shop = agent('Shopping');

function model(cols: number, rows: number) {
  const m = onlineModel([shop], {
    open: shop.id, cols, rows,
    messages: { [shop.id]: [msg(shop, 'assistant', 'noop local changes. transcript')] },
  });
  m.features.identity = true;
  m.features.multipleChats = true;
  return m;
}

describe('overlay and tab layout', () => {
  for (const [cols, rows] of [[80, 24], [120, 36]] as const) {
    it(`keeps onboarding and chats clear of background text at ${cols}x${rows}`, () => {
      const m = model(cols, rows);
      m.overlays.push({
        kind: 'picker', title: 'Welcome to Maestro: set up now?', idx: 0,
        note: 'Name, time zone and answer style.',
        items: [{ label: 'Set up now', value: 'now' }, { label: 'Skip', value: 'skip' }],
        pick() {},
      });
      const setup = view(m).toText();
      expect(setup).toContain('Welcome to Maestro');
      expect(setup).not.toContain('noop');
      expect(setup).not.toContain('local changes');
      m.overlays = [{
        kind: 'chats', agentId: shop.id, idx: 0, loading: false,
        items: [{ id: 'main', agentId: shop.id, title: 'Main', main: true, threadId: `agent:${shop.id}`, archived: false, updatedAt: m.now, createdAt: m.now }],
      }];
      const chats = view(m).toText();
      expect(chats).toContain('Chats');
      expect(chats).not.toContain('noop');
      expect(chats).not.toContain('local changes');
    });

    it(`keeps a detail modal off the footer and a toast off the top border at ${cols}x${rows}`, () => {
      const m = model(cols, rows);
      m.overlays.push({ kind: 'detail', title: 'Message detail', text: 'hello detail', scroll: 0 });
      const lines = view(m).toText().split('\n');
      expect(lines[rows - 2]).toContain('esc close');
      expect(lines[rows - 2]).not.toMatch(/[╰╯└┘]/);
      m.overlays = [];
      m.toast = { text: 'Copied selection.', kind: 'ok', at: m.now };
      const toast = view(m).toText().split('\n');
      expect(toast[0]).toMatch(/^╭/);
      expect(toast[0]).toMatch(/╮$/);
      expect(toast[0]).not.toContain('Copied selection');
      expect(toast[rows - 2]).toContain('Copied selection.');
    });

    it(`renders tab labels without mid-word chops at ${cols}x${rows}`, () => {
      const text = view(model(cols, rows)).toText();
      expect(text).toContain('Chat');
      expect(text).not.toMatch(/\bRout\b|\bSkil\b|\bSett\b|\bIden\b|\bMemo\b/);
      for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(cols);
    });
  }
});
