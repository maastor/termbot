import type { View } from './model.js';

export type KeyCtx = 'global' | 'bots' | 'chat' | 'input' | 'approval' | 'secret' | 'takeover' | 'panel';
export type Action =
  | 'quit-or-stop' | 'palette' | 'help' | 'approvals' | 'focus-next' | 'focus-prev' | 'attach-pane' | 'theme' | 'escape'
  | 'view-chat' | 'view-side-chats' | 'view-tasks' | 'view-routines' | 'view-memory' | 'view-skills' | 'view-files' | 'view-settings' | 'view-identity'
  | 'up' | 'down' | 'left' | 'right' | 'open' | 'filter' | 'top' | 'bottom' | 'new-agent' | 'rename-agent' | 'delete-agent' | 'pin' | 'primary' | 'section' | 'edit-agent'
  | 'page-up' | 'page-down' | 'half-up' | 'half-down' | 'prev-block' | 'next-block' | 'toggle-block' | 'copy-block' | 'copy-last' | 'run-code' | 'pager' | 'focus-input' | 'focus-slash' | 'retry' | 'clear-chat'
  | 'send' | 'newline' | 'editor' | 'attach-file' | 'run-settings'
  | 'peer-groups' | 'bot-connections' | 'bot-messaging' | 'messaging-limits' | 'run-setup'
  | 'inspect-approval' | 'focus-secret' | 'approve' | 'deny' | 'later' | 'chains' | 'cancel-message' | 'answer-question' | 'secret-answer' | 'secret-decline' | 'secret-later' | 'answer-secret' | 'rooms' | 'usage' | 'traces' | 'vaults' | 'evals' | 'goals' | 'tracking' | 'evidence' | 'state' | 'telemetry' | 'connectors' | 'policy' | 'policy-bot' | 'policy-chat' | 'approval-audit' | 'stored-secrets' | 'mcp' | 'installed-import' | 'checkins' | 'worker-defaults' | 'triggers' | 'export-bot' | 'import-bot' | 'prices' | 'panel-triggers' | 'pause-bot' | 'pause-all' | 'approve-bot' | 'approve-all-bots' | 'approve-like' | 'deny-like'
  | 'chats' | 'prev-chat' | 'next-chat' | 'new-side-chat' | 'main-chat' | 'close-chat-tab' | 'chat-tasks' | 'tables' | 'operator' | 'operator-search' | 'repo-tasks' | 'repo-workspaces'
  | 'browser-view' | 'takeover-open' | 'takeover-headed' | 'takeover-view' | 'takeover-copy' | 'takeover-done' | 'takeover-cancel' | 'takeover-later'
  | 'panel-upload' | 'panel-download' | 'inspect-image' | 'save-image'
  | 'panel-new' | 'panel-delete' | 'panel-edit' | 'panel-run' | 'panel-toggle' | 'panel-cancel' | 'panel-up-dir' | 'panel-refresh' | 'panel-key' | 'panel-model' | 'panel-provider'
  | 'memory-type' | 'memory-scope' | 'memory-set-type' | 'memory-move' | 'memory-upkeep' | 'memory-export' | 'memory-import' | 'memory-recall' | 'identity-workspace' | 'identity-prompt' | 'identity-history';

export interface Binding { ctx: KeyCtx; keys: string[]; label: string; desc: string; action: Action; hint?: number; views?: View[] }

/**
 * The single keymap. The dispatcher, the footer hints and the ? overlay all read this table,
 * so what the footer says is what the keys do.
 */
export const KEYMAP: Binding[] = [
  { ctx: 'global', keys: ['ctrl+c'], label: '^c', desc: 'Stop the reply / clear input / quit (twice)', action: 'quit-or-stop' },
  { ctx: 'global', keys: ['ctrl+k'], label: '^k', desc: 'Command palette (also : when not typing)', action: 'palette', hint: 6 },
  { ctx: 'global', keys: ['ctrl+p'], label: '^p', desc: 'Pending requests · i inspect approval · enter focus card', action: 'approvals' },
  { ctx: 'global', keys: ['ctrl+g'], label: '^g', desc: 'Attach pane: tool output and tasks (70 chat columns)', action: 'attach-pane', hint: 2 },
  { ctx: 'global', keys: ['alt+m'], label: 'M-m', desc: 'Model, context window and effort for this bot', action: 'run-settings' },
  { ctx: 'global', keys: ['ctrl+t'], label: '^t', desc: 'Switch theme (navy / light / high contrast)', action: 'theme' },
  { ctx: 'global', keys: ['tab'], label: 'tab', desc: 'Next pane', action: 'focus-next' },
  { ctx: 'global', keys: ['shift+tab'], label: 'S-tab', desc: 'Previous pane', action: 'focus-prev' },

  { ctx: 'bots', keys: ['up', 'k'], label: '↑↓ jk', desc: 'Move', action: 'up' },
  { ctx: 'bots', keys: ['down', 'j'], label: '', desc: '', action: 'down' },
  { ctx: 'bots', keys: ['left', 'h'], label: '←→ hl', desc: 'Move in the pinned grid', action: 'left' },
  { ctx: 'bots', keys: ['right', 'l'], label: '', desc: '', action: 'right' },
  { ctx: 'bots', keys: ['enter'], label: 'enter', desc: 'Open chat', action: 'open', hint: 1 },
  { ctx: 'bots', keys: ['i'], label: 'i', desc: 'Type a message', action: 'focus-input' },
  { ctx: 'bots', keys: ['/'], label: '/', desc: 'Filter bots', action: 'filter', hint: 2 },
  { ctx: 'bots', keys: ['g', 'home'], label: 'g G', desc: 'First / last bot', action: 'top' },
  { ctx: 'bots', keys: ['G', 'end'], label: '', desc: '', action: 'bottom' },
  { ctx: 'bots', keys: ['n'], label: 'n', desc: 'New bot', action: 'new-agent', hint: 3 },
  { ctx: 'bots', keys: ['e'], label: 'e', desc: 'Edit bot (name, title, emoji, colour, prompt)', action: 'edit-agent' },
  { ctx: 'bots', keys: ['r'], label: 'r', desc: 'Rename bot', action: 'rename-agent' },
  { ctx: 'bots', keys: ['x', 'delete'], label: 'x', desc: 'Delete bot', action: 'delete-agent' },
  { ctx: 'bots', keys: ['p'], label: 'p', desc: 'Pin / unpin', action: 'pin', hint: 4 },
  { ctx: 'bots', keys: ['*'], label: '*', desc: 'Make primary (★)', action: 'primary' },
  { ctx: 'bots', keys: ['s'], label: 's', desc: 'Move to section', action: 'section', hint: 5 },
  { ctx: 'bots', keys: ['c'], label: 'c', desc: 'Chats (switch, new, rename, archive, delete)', action: 'chats', hint: 6 },
  { ctx: 'bots', keys: ['[', '{'], label: '[ ]', desc: 'Previous / next chat', action: 'prev-chat' },
  { ctx: 'bots', keys: [']', '}'], label: '', desc: '', action: 'next-chat' },
  { ctx: 'bots', keys: ['t'], label: 't', desc: 'Parallel tasks for this chat', action: 'chat-tasks' },

  { ctx: 'chat', keys: ['escape'], label: 'esc', desc: 'Back to bots', action: 'escape', hint: 1 },
  { ctx: 'chat', keys: ['up', 'k'], label: '↑↓ jk', desc: 'Scroll', action: 'up' },
  { ctx: 'chat', keys: ['down', 'j'], label: '', desc: '', action: 'down' },
  { ctx: 'chat', keys: ['pageup', 'ctrl+b'], label: 'pgup pgdn', desc: 'Page', action: 'page-up' },
  { ctx: 'chat', keys: ['pagedown', 'ctrl+f', 'space'], label: '', desc: '', action: 'page-down' },
  { ctx: 'chat', keys: ['ctrl+u'], label: '^u ^d', desc: 'Half page', action: 'half-up' },
  { ctx: 'chat', keys: ['ctrl+d'], label: '', desc: '', action: 'half-down' },
  { ctx: 'chat', keys: ['g', 'home'], label: 'g G', desc: 'Top (loads older) / bottom', action: 'top' },
  { ctx: 'chat', keys: ['G', 'end'], label: '', desc: '', action: 'bottom' },
  { ctx: 'chat', keys: ['['], label: '[ ]', desc: 'Select previous / next block', action: 'prev-block', hint: 3 },
  { ctx: 'chat', keys: [']'], label: '', desc: '', action: 'next-block' },
  { ctx: 'chat', keys: ['v'], label: 'v', desc: 'Inspect selected image / toggle JPEG preview', action: 'inspect-image' },
  { ctx: 'chat', keys: ['s'], label: 's', desc: 'Save an image from the selected message', action: 'save-image' },
  { ctx: 'chat', keys: ['enter', 'o', 'e'], label: 'enter', desc: 'Expand / collapse tool card or recalled notes', action: 'toggle-block', hint: 4 },
  { ctx: 'chat', keys: ['x'], label: 'x', desc: 'Cancel the selected bot message (while queued or running)', action: 'cancel-message' },
  { ctx: 'chat', keys: ['Q'], label: 'Q', desc: 'Draft an answer in the clarifying question’s original chat', action: 'answer-question' },
  { ctx: 'chat', keys: ['y'], label: 'y Y', desc: 'Copy block / last reply (OSC 52)', action: 'copy-block', hint: 5 },
  { ctx: 'chat', keys: ['Y'], label: '', desc: '', action: 'copy-last' },
  { ctx: 'chat', keys: ['ctrl+r'], label: '^r', desc: 'Run selected code block via the bot (you review first)', action: 'run-code', hint: 2 },
  { ctx: 'chat', keys: ['ctrl+o'], label: '^o', desc: 'Open selected block in $PAGER', action: 'pager', hint: 6 },
  { ctx: 'chat', keys: ['i', 'a'], label: 'i', desc: 'Type a message', action: 'focus-input' },
  { ctx: 'chat', keys: ['/'], label: '/', desc: 'Slash command (focus composer)', action: 'focus-slash' },
  { ctx: 'chat', keys: ['R'], label: 'R', desc: 'Retry last message', action: 'retry' },
  { ctx: 'chat', keys: ['m'], label: 'm', desc: 'Model, context window and effort for this bot', action: 'run-settings' },
  { ctx: 'chat', keys: ['c'], label: 'c', desc: 'Chats (switch, new, rename, archive, delete)', action: 'chats', hint: 7 },
  { ctx: 'chat', keys: ['w'], label: 'w', desc: 'Close tab', action: 'close-chat-tab', hint: 8 },
  { ctx: 'chat', keys: ['{'], label: '{ }', desc: 'Previous / next chat', action: 'prev-chat' },
  { ctx: 'chat', keys: ['}'], label: '', desc: '', action: 'next-chat' },
  { ctx: 'chat', keys: ['t'], label: 't', desc: 'Parallel tasks for this chat', action: 'chat-tasks' },

  { ctx: 'input', keys: ['escape'], label: 'esc', desc: 'Back to bots', action: 'escape', hint: 1 },
  { ctx: 'input', keys: ['f1'], label: 'F1', desc: 'Keyboard help without leaving the message box', action: 'help', hint: 2 },
  { ctx: 'input', keys: ['enter'], label: 'enter', desc: 'Send', action: 'send' },
  { ctx: 'input', keys: ['ctrl+j', 'alt+enter', 'shift+enter'], label: '^j', desc: 'New line', action: 'newline' },
  { ctx: 'input', keys: ['ctrl+r'], label: '^r', desc: 'Run selected code block via the bot', action: 'run-code', hint: 3 },
  { ctx: 'input', keys: ['ctrl+o'], label: '^o', desc: 'Compose in $EDITOR', action: 'editor', hint: 4 },
  { ctx: 'input', keys: ['ctrl+x'], label: '^x', desc: 'Attach an image', action: 'attach-file', hint: 5 },
  { ctx: 'input', keys: ['alt+s'], label: 'M-s', desc: 'Focus the secret request in this chat', action: 'focus-secret' },
  { ctx: 'input', keys: ['alt+w'], label: 'M-w', desc: 'Close tab', action: 'close-chat-tab' },
  { ctx: 'input', keys: ['alt+{'], label: 'M-{ M-}', desc: 'Previous / next chat tab', action: 'prev-chat' },
  { ctx: 'input', keys: ['alt+}'], label: '', desc: '', action: 'next-chat' },
  { ctx: 'input', keys: ['pageup'], label: 'pgup pgdn', desc: 'Scroll the chat', action: 'page-up' },
  { ctx: 'input', keys: ['pagedown'], label: '', desc: '', action: 'page-down' },

  { ctx: 'approval', keys: ['i'], label: 'i', desc: 'Inspect the full request and arguments', action: 'inspect-approval', hint: 1 },
  { ctx: 'approval', keys: ['y', 'a'], label: 'y a', desc: 'Allow once', action: 'approve', hint: 1 },
  { ctx: 'approval', keys: ['n', 'd'], label: 'n d', desc: 'Deny', action: 'deny', hint: 2 },
  { ctx: 'approval', keys: ['A'], label: 'A', desc: 'Always allow for this bot (servers with approval levels)', action: 'approve-bot' },
  { ctx: 'approval', keys: ['g'], label: 'g', desc: 'Always allow for every bot (servers with approval levels)', action: 'approve-all-bots' },
  { ctx: 'approval', keys: ['Y'], label: 'Y N', desc: 'Allow / deny all like this one (same bot and tool)', action: 'approve-like' },
  { ctx: 'approval', keys: ['N'], label: '', desc: '', action: 'deny-like' },
  { ctx: 'approval', keys: ['escape'], label: 'esc', desc: 'Decide later', action: 'later', hint: 3 },
  { ctx: 'secret', keys: ['enter', 'v'], label: 'enter', desc: 'Type the secret (masked, never shown or kept)', action: 'secret-answer', hint: 1 },
  { ctx: 'secret', keys: ['x', 'n'], label: 'x', desc: 'Decline the secret request', action: 'secret-decline', hint: 2 },
  { ctx: 'secret', keys: ['escape'], label: 'esc', desc: 'Answer later', action: 'secret-later', hint: 3 },

  { ctx: 'takeover', keys: ['o'], label: 'o', desc: 'Open the takeover page in your browser', action: 'takeover-open', hint: 1 },
  { ctx: 'takeover', keys: ['h'], label: 'h', desc: 'Open a browser window on this machine', action: 'takeover-headed', hint: 2 },
  { ctx: 'takeover', keys: ['v'], label: 'v', desc: 'Live view in the terminal (^] for termBot keys)', action: 'takeover-view', hint: 3 },
  { ctx: 'takeover', keys: ['c'], label: 'c', desc: 'Copy the link and show a QR code', action: 'takeover-copy', hint: 4 },
  { ctx: 'takeover', keys: ['d'], label: 'd', desc: 'Done: the bot carries on', action: 'takeover-done', hint: 5 },
  { ctx: 'takeover', keys: ['x'], label: 'x', desc: 'Cancel the takeover', action: 'takeover-cancel', hint: 6 },
  { ctx: 'takeover', keys: ['escape'], label: 'esc', desc: 'Later (^p lists it)', action: 'takeover-later', hint: 7 },

  { ctx: 'panel', keys: ['escape'], label: 'esc', desc: 'Back to chat', action: 'escape', hint: 1 },
  { ctx: 'panel', keys: ['up', 'k'], label: '↑↓', desc: 'Move', action: 'up' },
  { ctx: 'panel', keys: ['down', 'j'], label: '', desc: '', action: 'down' },
  { ctx: 'panel', keys: ['enter'], label: 'enter', desc: 'Open / view', action: 'open', hint: 2 },
  { ctx: 'panel', keys: ['/'], label: '/', desc: 'Slash command (focus composer)', action: 'focus-slash' },
  { ctx: 'panel', keys: ['n'], label: 'n', desc: 'New', action: 'panel-new', hint: 3, views: ['side-chats', 'tasks', 'routines', 'memory', 'skills', 'files'] },
  { ctx: 'panel', keys: ['e'], label: 'e', desc: 'Edit ($EDITOR for long text)', action: 'panel-edit', hint: 4, views: ['routines', 'memory', 'skills', 'files', 'identity'] },
  { ctx: 'panel', keys: ['x', 'delete'], label: 'x', desc: 'Delete / clear key', action: 'panel-delete', hint: 5, views: ['routines', 'memory', 'skills', 'files', 'identity', 'settings'] },
  { ctx: 'panel', keys: ['r'], label: 'r', desc: 'Run now', action: 'panel-run', hint: 6, views: ['routines'] },
  { ctx: 'panel', keys: ['T'], label: 'T', desc: 'Triggers (webhook, file, git, event) and event log', action: 'panel-triggers', hint: 8, views: ['routines'] },
  { ctx: 'panel', keys: ['space'], label: 'space', desc: 'Enable / disable', action: 'panel-toggle', hint: 7, views: ['routines', 'skills'] },
  { ctx: 'panel', keys: ['i'], label: 'i', desc: 'Scan installed tools (Claude/Cursor/Codex)', action: 'installed-import', views: ['skills'] },
  { ctx: 'panel', keys: ['f'], label: 'f', desc: 'Filter by type (fact, preference, workstream, journal)', action: 'memory-type', hint: 6, views: ['memory'] },
  { ctx: 'panel', keys: ['v'], label: 'v', desc: 'Show this bot / shared / all', action: 'memory-scope', hint: 7, views: ['memory'] },
  { ctx: 'panel', keys: ['t'], label: 't', desc: 'Change the type', action: 'memory-set-type', views: ['memory'] },
  { ctx: 'panel', keys: ['s'], label: 's', desc: 'Move between this bot and shared', action: 'memory-move', views: ['memory'] },
  { ctx: 'panel', keys: ['u'], label: 'u', desc: 'Memory upkeep (schedule, run, proposals)', action: 'memory-upkeep', views: ['memory'] },
  { ctx: 'panel', keys: ['E'], label: 'E', desc: 'Export MEMORY.md', action: 'memory-export', views: ['memory'] },
  { ctx: 'panel', keys: ['I'], label: 'I', desc: 'Import MEMORY.md', action: 'memory-import', views: ['memory'] },
  { ctx: 'panel', keys: ['R'], label: 'R', desc: 'Toggle automatic memory recall', action: 'memory-recall', views: ['memory'] },
  { ctx: 'panel', keys: ['p'], label: 'p', desc: 'Show the exact system prompt', action: 'identity-prompt', hint: 5, views: ['identity'] },
  { ctx: 'panel', keys: ['w'], label: 'w', desc: 'Own workspace folder / shared', action: 'identity-workspace', views: ['identity'] },
  { ctx: 'panel', keys: ['h'], label: 'h', desc: 'File revision history & restore', action: 'identity-history', hint: 6, views: ['identity'] },
  { ctx: 'panel', keys: ['c'], label: 'c', desc: 'Cancel task', action: 'panel-cancel', hint: 6, views: ['tasks'] },
  { ctx: 'panel', keys: ['backspace', 'h', 'left'], label: '⌫', desc: 'Parent folder', action: 'panel-up-dir', hint: 6, views: ['files'] },
  { ctx: 'panel', keys: ['u'], label: 'u', desc: 'Upload a local file to this folder', action: 'panel-upload', views: ['files'] },
  { ctx: 'panel', keys: ['d'], label: 'd', desc: 'Download the selected or open file', action: 'panel-download', views: ['files'] },
  { ctx: 'panel', keys: ['p'], label: 'p', desc: 'Default provider', action: 'panel-provider', hint: 3, views: ['settings'] },
  { ctx: 'panel', keys: ['m'], label: 'm', desc: 'Default model', action: 'panel-model', hint: 4, views: ['settings'] },
  { ctx: 'panel', keys: ['K'], label: 'K', desc: 'Set / update API key for the selected provider', action: 'panel-key', hint: 5, views: ['settings'] },
  { ctx: 'panel', keys: ['ctrl+l', 'f5'], label: '^l', desc: 'Refresh', action: 'panel-refresh' },
];

/** Keys that work when not typing (bots, chat, panels). */
export const NOT_TYPING: Binding[] = [
  { ctx: 'global', keys: [':'], label: ':', desc: 'Command palette', action: 'palette' },
  { ctx: 'global', keys: ['?'], label: '?', desc: 'This help', action: 'help', hint: 7 },
  { ctx: 'global', keys: ['1'], label: '1–9', desc: 'Chat, Side chats, Tasks, Routines, Memory, Skills, Files, Settings, Identity', action: 'view-chat' },
  { ctx: 'global', keys: ['2'], label: '', desc: '', action: 'view-side-chats' },
  { ctx: 'global', keys: ['3'], label: '', desc: '', action: 'view-tasks' },
  { ctx: 'global', keys: ['4'], label: '', desc: '', action: 'view-routines' },
  { ctx: 'global', keys: ['5'], label: '', desc: '', action: 'view-memory' },
  { ctx: 'global', keys: ['6'], label: '', desc: '', action: 'view-skills' },
  { ctx: 'global', keys: ['7'], label: '', desc: '', action: 'view-files' },
  { ctx: 'global', keys: ['8'], label: '', desc: '', action: 'view-settings' },
  { ctx: 'global', keys: ['9'], label: '', desc: '', action: 'view-identity' },
  { ctx: 'global', keys: ['S'], label: 'S', desc: 'Answer a bot that is asking for a secret', action: 'answer-secret' },
  { ctx: 'global', keys: ['O'], label: 'O', desc: 'Operator workspace · / search · i inspect · y copy handoff', action: 'operator' },
  { ctx: 'global', keys: ['M'], label: 'M', desc: 'Group chats (rooms)', action: 'rooms' },
  { ctx: 'global', keys: ['T'], label: 'T', desc: 'Shared tables (rows & schema)', action: 'tables' },
  { ctx: 'global', keys: ['U'], label: 'U', desc: 'Usage and caps', action: 'usage' },
  { ctx: 'global', keys: ['P'], label: 'P', desc: 'Pause / resume this bot (usage screen: all bots)', action: 'pause-bot' },
  { ctx: 'global', keys: ['C'], label: 'C', desc: 'Bot chains: who asked whom, cancel, work threads (when the server has them)', action: 'chains' },
  { ctx: 'global', keys: ['b'], label: 'b', desc: "Watch the bot's browser live (when it has one open)", action: 'browser-view' },
];

export function lookup(ctx: KeyCtx, id: string, view?: View): Action | null {
  for (const b of KEYMAP) if (b.ctx === ctx && b.keys.includes(id) && (!b.views || (view && b.views.includes(view)))) return b.action;
  return null;
}
/** The shared editor handles word motion before an unbound Alt key can become Esc + text. */
export function isBound(id: string): boolean {
  return id === 'alt+b' || id === 'alt+f' || [...KEYMAP, ...NOT_TYPING].some((b) => b.keys.includes(id));
}

export function lookupNotTyping(id: string): Action | null {
  for (const b of NOT_TYPING) if (b.keys.includes(id)) return b.action;
  return null;
}

/** Footer hints for a context, most important first. */
export function hints(ctx: KeyCtx, view?: View): { key: string; desc: string; action: Action }[] {
  const own = KEYMAP.filter((b) => b.ctx === ctx && b.hint && (!b.views || (view && b.views.includes(view)))).sort((a, b) => a.hint! - b.hint!);
  const glob = [...KEYMAP, ...NOT_TYPING].filter((b) => b.ctx === 'global' && b.hint && !(ctx === 'input' && b.keys.includes('?'))).sort((a, b) => a.hint! - b.hint!);
  return [...own, ...glob].map((b) => ({ key: b.label, desc: ctx === 'panel' && b.action === 'escape' ? 'back' : SHORT[b.action] ?? b.desc.toLowerCase(), action: b.action }));
}

const SHORT: Partial<Record<Action, string>> = {
  escape: 'bots', 'attach-pane': 'attach pane', 'run-code': 'run code', pager: 'pager', editor: 'editor', palette: 'commands', help: 'help',
  open: 'open', filter: 'filter', 'new-agent': 'new', pin: 'pin', section: 'section', chats: 'chats', 'close-chat-tab': 'Close tab', 'prev-block': 'select', 'toggle-block': 'expand', 'copy-block': 'copy',
  'attach-file': 'image', 'inspect-approval': 'details', approve: 'approve', deny: 'deny', later: 'later', 'panel-new': 'new', 'panel-edit': 'edit', 'panel-delete': 'delete',
  'panel-triggers': 'triggers', 'panel-run': 'run now', 'panel-toggle': 'on/off', 'panel-cancel': 'cancel', 'panel-up-dir': 'up', 'panel-provider': 'provider', 'panel-model': 'model', 'panel-key': 'api key',
  'identity-prompt': 'prompt', 'identity-history': 'history',
};
