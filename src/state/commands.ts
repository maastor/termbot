import { activeThread, focusedBotId, type Model } from './model.js';
import { operatorAvailable } from './operator.js';

export interface Command { id: string; label: string; key?: string; group: string }

/** Everything the palette offers. Bots come first as a quick switcher. */
export function commands(m: Model): Command[] {
  const out: Command[] = [];
  for (const a of m.agents) out.push({ id: `open:${a.id}`, label: `${a.name}${a.title ? ` — ${a.title}` : ''}`, group: 'Open bot' });
  const open = !!m.openId;
  const target = focusedBotId(m);
  const operator = operatorAvailable(m);
  const add = (id: string, label: string, key?: string, when = true) => { if (when) out.push({ id, label, key, group: 'Actions' }); };
  add('new-agent', 'New bot', 'n');
  add('edit-agent', 'Edit this bot', 'e', open);
  add('rename-agent', 'Rename bot', 'r', open);
  add('delete-agent', 'Delete bot', 'x', open);
  add('pin', 'Pin / unpin bot', 'p', open);
  add('primary', 'Make primary bot ★', '*', open);
  add('section', 'Move bot to section', 's', open);
  add('run-settings', 'Model settings (model, context, effort)', 'm', open);
  add('pick-model', 'Model…', undefined, open);
  add('pick-context', 'Context window…', undefined, open);
  add('pick-effort', 'Effort…', undefined, open);
  add('approvals', 'Pending approvals', '^p');
  add('approval-audit', 'Approval audit log', '/audit');
  add('operator', 'Operator workspace', 'O', operator);
  add('operator-search', 'Search transcripts (Operator)', '/search', operator);
  add('repo-tasks', 'Repository tasks for the selected bot', target === m.openId ? '/repo' : undefined, !!target);
  add('repo-workspaces', 'Repository workspaces (register repos for all bots)', '/workspaces', m.features.repositoryWorkspaces);
  add('chains', 'Bot chains (who asked whom)', 'C', m.features.messagingV2);
  add('peer-groups', 'Peer groups (@all, @idle, named groups)', undefined, m.features.messagingV2);
  add('bot-connections', 'Bot connections (review requests)', undefined, m.features.messagingV2);
  add('bot-messaging', 'Bot messaging settings (senders and chat readers)', undefined, m.features.messagingV2 && !!target);
  add('messaging-limits', 'Global messaging limits (all bots)', undefined, m.features.messagingV2);
  add('run-setup', 'Run setup again (Maestro server)');
  add('chats', 'Chats for this bot (switch, new, rename, archive)', 'c', m.features.multipleChats && open);
  add('new-side-chat', 'New side chat for this bot', '/side', m.features.multipleChats && open);
  add('main-chat', 'Back to Main chat', '/main', m.features.multipleChats && open);
  add('close-chat-tab', 'Close tab', 'w', m.features.multipleChats && open);
  add('prev-chat', 'Previous chat', '[', m.features.multipleChats && open);
  add('next-chat', 'Next chat', ']', m.features.multipleChats && open);
  add('chat-tasks', 'Parallel tasks for this chat (inspect, steer, cancel)', 't', m.features.parallelTasks && open);
  add('rooms', `Group chats${Object.values(m.roomUnread).reduce((a, b) => a + b, 0) ? ` (${Object.values(m.roomUnread).reduce((a, b) => a + b, 0)} new)` : ''}`, 'M', m.features.rooms);
  add('tables', 'Shared tables (inspect, filter, delete)', 'T', m.features.sharedTables);
  add('usage', 'Usage and caps', 'U', m.features.usage);
  add('traces', 'Run traces (provider, model, tokens, latency, failures)', '/traces');
  add('vaults', 'Vaults (keys, grants, audit)', '/vaults');
  add('evals', 'Usage evals (cases and suite runs)', '/evals');
  add('goals', 'Goals (durable goals and activity)', '/goals');
  add('tracking', 'Tracking (commitments, due dates, activity)', '/tracking');
  add('evidence', 'Evidence (diff, log, test, link, verdict)', '/evidence');
  add('state', 'State (ticket, status, compact)', '/state');
  add('telemetry', 'Telemetry & privacy (opt-in, queue)', '/telemetry');
  add('connectors', 'Connectors (MCP catalog, install)', '/connectors');
  add('pause-bot', m.pause.bots.includes(target ?? '') ? 'Resume this bot' : 'Pause this bot', 'P', m.features.usage && !!target && !m.pause.all);
  add('pause-all', m.pause.all ? 'Resume all except individually paused bots' : 'Pause every bot', 'U then P', m.features.usage);
  add('policy', 'Approval policy and rules (all bots)', undefined, m.features.approvalPolicy);
  add('policy-bot', 'Approval level for this bot', undefined, m.features.approvalPolicy && open);
  add('policy-chat', 'Approval level for this chat', undefined, m.features.approvalPolicy && open);
  add('stored-secrets', 'Stored secrets (list, delete)', undefined, m.features.secrets);
  add('mcp', 'MCP servers (add, edit, test, tool modes)');
  add('installed-import', 'Scan installed tools (Claude/Cursor/Codex)', undefined, m.features.installedImport);
  add('checkins', 'Proactive check-ins (global and per bot)', undefined, m.features.proactiveCheckins);
  add('worker-defaults', 'Worker model and effort (global and per bot)', undefined, m.features.workerModel);
  add('backups', 'Backups & restore (schedule, download, restore)');
  add('computers', 'Computers (sandboxed machines)');
  add('assign-computer', 'Assign computer to this bot', undefined, open);
  add('channels', 'Channels (Telegram fleet, pairing, chats, routes)', '/channels');
  add('triggers', 'Routine triggers and event log (T in Routines)', undefined, open);
  add('prices', 'Model price table', undefined, m.features.usage);
  add('export-bot', 'Export this bot (.bot.zip)', undefined, open);
  add('import-bot', 'Import a bot (.bot.zip)');
  add('answer-secret', 'Answer a secret request', 'S', m.features.secrets && m.secrets.length > 0);
  add('attach-pane', 'Toggle attach pane', '^g');
  add('stop', 'Stop the reply', '^c', open);
  const chat = activeThread(m);
  if (chat && target === m.openId) add('retry', m.failedSends[chat]?.length ? 'Retry failed message' : 'Retry last chat message', 'R');
  add('copy-last', 'Copy last reply', 'Y', open);
  add('compact-context', 'Compact context', '/compact', open);
  add('clear-chat', 'Clear chat history', undefined, open);
  add('attach-file', 'Attach an image', '^x', open);
  add('editor', 'Compose in $EDITOR', '^o', open);
  add('new-task', 'New background task', undefined, open);
  add('new-routine', 'New routine', undefined, open);
  add('add-memory', 'Remember something', undefined);
  add('memory-recall', 'Toggle automatic memory recall');
  add('memory-upkeep', 'Memory upkeep (schedule, run, proposals)', undefined, open);
  add('memory-export', 'Export MEMORY.md');
  add('memory-import', 'Import MEMORY.md');
  add('identity-user', 'Edit shared USER.md', undefined, m.features.identity);
  add('identity-approval', 'Identity edit approval policy', undefined, m.features.identity);
  add('view-chat', 'Go to Chat', '1'); add('view-side-chats', 'Go to Side chats', '2'); add('view-tasks', 'Go to Tasks', '3'); add('view-routines', 'Go to Routines', '4');
  add('view-memory', 'Go to Memory', '5'); add('view-skills', 'Go to Skills', '6'); add('view-files', 'Go to Files', '7'); add('view-settings', 'Go to Settings', '8');
  if (m.features.identity) add('view-identity', 'Go to Identity (soul, rules, prompt)', '9');
  add('theme', 'Switch theme', '^t');
  add('server', 'Change server URL');
  add('notify', 'Notifications: cycle off / bell / osc / all');
  add('update-auto', 'Auto-update mode: cycle apply / notify / off');
  add('update-channel', 'Update channel: switch stable / latest');
  add('server-updates', 'Server updates (Maestro version, channel, check)');
  add('reconnect', 'Reconnect now');
  add('help', 'Keyboard shortcuts', '?');
  add('quit', 'Quit', '^c ^c');
  return out;
}

const isWordBoundary = (s: string, idx: number) => idx === 0 || !/[a-z0-9]/.test(s[idx - 1]);
const isWordEnd = (s: string, idx: number) => idx === s.length || !/[a-z0-9]/.test(s[idx]);

function findWordBoundaryIndex(text: string, needle: string): number {
  let from = 0;
  while (from <= text.length - needle.length) {
    const idx = text.indexOf(needle, from);
    if (idx < 0) return -1;
    if (isWordBoundary(text, idx)) return idx;
    from = idx + 1;
  }
  return -1;
}

/** Subsequence fuzzy match score (higher is better), or -1.
 *  Strict non-overlapping tiers: exact (5000) > prefix (4000+) > word-boundary substring (3000+)
 *  > mid-word substring (2000+) > ordered subsequence (1..999). */
export function fuzzy(q: string, s: string): number {
  const a = q.trim().toLowerCase();
  if (!a) return 0;
  const b = s.toLowerCase();
  if (b === a) return 5000;
  if (b.startsWith(a)) return 4000 + 1 / (1 + (b.length - a.length));

  const boundaryIdx = findWordBoundaryIndex(b, a);
  if (boundaryIdx > 0) {
    const wholeWord = isWordEnd(b, boundaryIdx + a.length) ? 100 : 0;
    return 3000 + wholeWord + 10 / (1 + boundaryIdx) + 1 / (1 + b.length);
  }

  const subIdx = b.indexOf(a);
  if (subIdx > 0) return 2000 + 10 / (1 + subIdx) + 1 / (1 + b.length);

  let qi = 0, endIdx = -1;
  for (let k = 0; k < b.length && qi < a.length; k++) {
    if (b[k] === a[qi]) {
      qi++;
      if (qi === a.length) endIdx = k;
    }
  }
  if (endIdx < 0) return -1;

  // Walk backward from earliest endIdx to get the tightest span ending there.
  const pos = new Array<number>(a.length);
  let qj = a.length - 1;
  for (let k = endIdx; k >= 0 && qj >= 0; k--) {
    if (b[k] === a[qj]) {
      pos[qj] = k;
      qj--;
    }
  }

  const startIdx = pos[0];
  const gaps = (endIdx - startIdx + 1) - a.length;
  let consecutive = 0, boundaryHits = 0;
  for (let k = 0; k < pos.length; k++) {
    if (k > 0 && pos[k] === pos[k - 1] + 1) consecutive++;
    if (isWordBoundary(b, pos[k])) boundaryHits++;
  }
  const raw = boundaryHits * 12 + consecutive * 8 - gaps * 4 - startIdx * 0.5 - (b.length - a.length) * 0.1;
  return 500 + (499 * raw) / (Math.abs(raw) + 50);
}

export function filteredCommands(m: Model, q: string): Command[] {
  const all = commands(m);
  if (!q.trim()) return all.filter((c) => c.group !== 'Open bot' || m.agents.length <= 8).concat(m.agents.length > 8 ? [] : []);
  return all.map((c) => ({ c, s: fuzzy(q.trim(), c.label) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s).map((x) => x.c);
}
