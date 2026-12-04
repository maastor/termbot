/**
 * Seed a realistic demo: bots in sections, pinned bots, chats with markdown, unread replies.
 * Writes straight into a Maestro DATA_DIR with the server's own Store (the server must be stopped),
 * and writes the TUI's state file (pins, sections, read marks) into TERMBOT_HOME.
 *
 *   tsx scripts/demo-seed.ts <dataDir> <tuiHome> <serverUrlForState>
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SERVER_DIR = path.resolve(process.env.TERMBOT_SERVER_DIR ?? process.env.MAESTRO_SERVER_DIR ?? process.env.GROKBOT_SERVER_DIR ?? (fs.existsSync(path.join(import.meta.dirname, '../../maestro')) ? path.join(import.meta.dirname, '../../maestro') : path.join(import.meta.dirname, '../../local-grokbot')));

export async function seed(dataDir: string, tuiHome: string, serverUrl: string, now = Date.now()) {
  const { Store } = await import(pathToFileURL(path.join(SERVER_DIR, 'dist/server/db.js')).href);
  fs.mkdirSync(dataDir, { recursive: true });
  const store = new Store(dataDir);
  for (const a of store.listAgents()) store.deleteAgent(a.id);
  const day = 86_400_000;
  const at = (daysAgo: number, h: number, m: number) => { const d = new Date(now - daysAgo * day); d.setHours(h, m, 0, 0); return Math.min(d.getTime(), now - 60_000); };
  const today = (h: number, m: number) => at(0, h, m);
  const mk = (name: string, title: string, avatar: string, color: string) => store.createAgent({ name, title, avatar, color, description: title, systemPrompt: '' });

  // Unset avatars (the server's 🤖 / #6366f1) are robots varied by id; 🍄 👻 🐱 🫧 pick creatures.
  const shopping = mk('Shopping', 'Finds the best price for anything', '🤖', '#6366f1');
  const travel = mk('Travel Planner', 'Flights, trains and hotels', '🤖', '#6366f1');
  const fitness = mk('Fitness Coach', 'Workouts and recovery', '🍄', '#f87171');
  const finance = mk('Finance', 'Budget and bills', '👻', '#a78bfa');
  const calendar = mk('Calendar', 'Keeps your week in order', '🤖', '#6366f1');
  const inbox = mk('Inbox Zero', 'Triage and reply drafts', '🤖', '#6366f1');
  const meals = mk('Meal Planner', 'Recipes and shopping lists', '🐱', '#fb923c');
  const deep = mk('Deep Research', 'Long-form research with sources', '🤖', '#6366f1');
  const market = mk('Market Watch', 'Momentum names and breakouts', '🤖', '#6366f1');
  const papers = mk('Paper Digest', 'Summaries of new AI papers', '🫧', '#c084fc');
  const editor = mk('Editor', 'Tightens your writing', '🤖', '#6366f1');
  const news = mk('Newsletter', 'Weekly issue drafts', '🤖', '#6366f1');
  const review = mk('Code Review', 'Reviews PRs for bugs', '🤖', '#6366f1');
  const devops = mk('DevOps', 'Deploys, logs and alerts', '🤖', '#6366f1');
  const bugs = mk('Bug Hunter', 'Reproduces and bisects bugs', '🤖', '#6366f1');

  const t = (a: any) => `agent:${a.id}`;
  const say = (a: any, role: string, content: string, createdAt: number, meta?: any, extra: any = {}) => store.addMessage({ threadId: t(a), agentId: a.id, role, content, createdAt, meta, ...extra });

  // Shopping: the showcase chat.
  say(shopping, 'user', 'Find me a good espresso machine under £400 for a small kitchen.', today(12, 31));
  store.addMessage({ threadId: t(shopping), agentId: shopping.id, role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'web_search', arguments: '{"query":"best compact espresso machine under £400 2026"}' }], createdAt: today(12, 31) + 2000, meta: { model: 'grok-4' } });
  store.addMessage({ threadId: t(shopping), agentId: shopping.id, role: 'tool', toolCallId: 'c1', name: 'web_search', content: '1. Sage Bambino Plus review — compact, 3 s heat-up…\n2. De\'Longhi Dedica Arte EC885 — 15 cm wide…\n3. Gaggia Classic Evo Pro — commercial steam wand…', createdAt: today(12, 31) + 4000, meta: { status: 'ok', args: { query: 'best compact espresso machine under £400 2026' }, durationMs: 1400 } });
  say(shopping, 'assistant', `Here are the three I'd shortlist for a small kitchen — all under **£400** and under 20 cm wide:

- **Sage Bambino Plus** — [£299 at John Lewis](https://www.johnlewis.com/sage-bambino-plus) · heats in 3 seconds, automatic milk texturing. Best if you mostly drink flat whites.
- **De'Longhi Dedica Arte** — [£199 at Argos](https://www.argos.co.uk/product/dedica-arte) · only 15 cm wide, manual steam wand. Best value.
- **Gaggia Classic Evo Pro** — [£379 at Amazon](https://www.amazon.co.uk/dp/gaggia-classic-evo) · built like a tank, café-grade steam. Best for espresso purists.

**My pick:** the *Bambino Plus* — it fits under wall cabinets and the auto-steam saves a lot of mess.`, today(12, 32), { model: 'grok-4' });
  say(shopping, 'user', 'Which one is easiest to clean?', today(12, 42));
  say(shopping, 'assistant', `The **Bambino Plus**, by a distance:

1. The steam wand **purges itself** after every milk drink, so milk never dries on.
2. The drip tray and water tank slide out from the front — no need to move the machine.
3. It runs a **descale cycle** on its own and tells you when it's due.

The Dedica is close behind; the Gaggia needs *backflushing* every week or two, which takes about 5 minutes:

\`\`\`bash
# Gaggia weekly backflush (blind basket in)
for i in 1 2 3 4 5; do echo "pump 10s, rest 10s"; done
\`\`\`

Want me to watch these for a price drop? I can check every morning and ping you here.`, today(12, 43), { model: 'grok-4' });

  // Other chats: previews and unread replies.
  const conv = (a: any, ts: number, q: string, r: string) => { say(a, 'user', q, ts); say(a, 'assistant', r, ts + 40_000, { model: 'grok-4' }); };
  conv(calendar, today(9, 46), 'What does tomorrow look like?', 'Tomorrow: **stand-up 9:30**, dentist at 14:00 (leave by 13:35), and the Cursor interview prep block from 16:00–17:30.');
  conv(inbox, today(8, 12), 'Anything urgent?', '3 emails need a reply today: the landlord about the boiler, Sam about Saturday, and the recruiter from xAI.');
  conv(meals, at(1, 18, 5), 'Dinner ideas with what is in the fridge?', 'Halloumi traybake with peppers and chickpeas, 30 minutes. Shopping list: lemon, za\'atar.');
  conv(deep, at(2, 21, 10), 'Summarise the state of on-device LLMs', 'On-device models crossed a usability line this year: 3–8B parameter models now run at 20+ tokens/s on laptops…');
  conv(market, today(13, 2), 'Any breakouts today?', '**NVDA** reclaimed the 10-day EMA on volume; **PLTR** tight flag near highs. Watchlist updated.');
  conv(papers, at(3, 7, 30), 'New papers on agents this week?', '5 worth reading. Top pick: "Learning to Delegate" — agents that hand off sub-tasks to other agents with budgets.');
  conv(editor, at(6, 16, 40), 'Tighten my cover letter intro', 'Cut it to two sentences and led with the 10 years of shipping AI-assisted tools. Draft below.');
  conv(news, at(40, 10, 0), 'Outline next week\'s issue', '1. Agents that message each other. 2. TUIs are back. 3. Reader mail.');
  conv(review, today(11, 15), 'Review PR #482', 'Two issues: a race in the SSE reconnect (replay before subscribe) and a missing `await` in the shutdown path.');
  conv(devops, at(1, 23, 50), 'Why did the deploy fail?', 'The health check timed out: the new image listens on 8080 but the probe hits 3000.');
  conv(bugs, at(2, 15, 20), 'Bisect the flaky sandbox test', 'Bisected to `a3f9c1` — the temp dir is reused between runs. Fix is a fresh mkdtemp per test.');
  conv(travel, at(1, 19, 0), 'Cheapest London → Lisbon in March?', '£48 return with easyJet, 14–17 March, Gatwick. TAP is £96 with a checked bag included.');
  conv(fitness, today(7, 5), 'Plan for today?', 'Upper body, 45 minutes: pull-ups 5×5, dips 4×8, rows 3×10, then 10 minutes mobility.');
  conv(finance, at(4, 9, 0), 'How am I doing this month?', 'You are £212 under budget. Subscriptions are up £14 (a new streaming plan).');
  // Extra unread replies.
  say(calendar, 'assistant', 'Reminder: your dentist moved to **14:30**.', today(9, 47), { model: 'grok-4' });
  say(market, 'assistant', 'Alert: **PLTR** broke out of the flag on 2× volume.', today(13, 4), { model: 'grok-4' });
  say(review, 'assistant', 'Follow-up: the race is also in the web client; same fix applies.', today(11, 20), { model: 'grok-4' });
  store.close?.();

  // TUI state: pins, sections, read marks (some unread).
  const read = (ts: number) => ts;
  const state = {
    version: 1,
    servers: {
      [serverUrl.replace(/\/+$/, '').toLowerCase()]: {
        pins: [shopping.id, travel.id, fitness.id], primary: shopping.id,
        sections: Object.fromEntries([
          ...[calendar, inbox, meals, finance].map((a) => [a.id, 'Personal Organization']),
          ...[deep, market, papers].map((a) => [a.id, 'Research']),
          ...[editor, news].map((a) => [a.id, 'Writing']),
          ...[review, devops, bugs].map((a) => [a.id, 'Coding & Development']),
        ]),
        sectionOrder: ['Personal Organization', 'Research', 'Writing', 'Coding & Development'],
        lastRead: Object.fromEntries([
          [shopping.id, now], [travel.id, at(1, 18, 0)], [fitness.id, today(7, 0)], [finance.id, now], [calendar.id, today(9, 0)], [inbox.id, today(8, 0)],
          [meals.id, now], [deep.id, now], [market.id, today(13, 0)], [papers.id, now], [editor.id, now], [news.id, now], [review.id, today(11, 0)], [devops.id, now], [bugs.id, now],
        ].map(([k, v]) => [k, read(v as number)])),
        history: ['Find me a good espresso machine under £400 for a small kitchen.', 'Which one is easiest to clean?'],
        lastOpen: shopping.id,
      },
    },
  };
  fs.mkdirSync(tuiHome, { recursive: true });
  fs.writeFileSync(path.join(tuiHome, 'state.json'), JSON.stringify(state, null, 2));
  fs.writeFileSync(path.join(tuiHome, 'config.json'), JSON.stringify({ version: 1, server: serverUrl, updateCheck: false }, null, 2));
  return { shopping, research: deep, market };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [dataDir, tuiHome, url] = process.argv.slice(2);
  if (!dataDir || !tuiHome || !url) { console.error('usage: demo-seed <dataDir> <tuiHome> <serverUrl>'); process.exit(2); }
  await seed(dataDir, tuiHome, url);
  console.log('seeded');
}
