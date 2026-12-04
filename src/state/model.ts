import type { Agent, AgentMessage, Approval, Health, IdentityView, Memory, MemoryType, Message, Providers, Routine, Settings, Skill, Task, Template, WorkspaceView } from '../api/types.js';
import type { Config } from '../config.js';
import type { ServerLocal } from '../localstate.js';
import type { Caps } from '../term/caps.js';
import type { Theme } from '../ui/theme.js';
import type { Editor } from './editor.js';

export type Focus = 'bots' | 'chat' | 'input';
export const VIEWS = ['chat', 'tasks', 'routines', 'memory', 'skills', 'files', 'settings', 'identity'] as const;
export type View = (typeof VIEWS)[number];

export interface Thread { messages: Message[]; hasMore: boolean; oldestId: string | null; loaded: boolean; loading: boolean; loadingOlder: boolean; error?: string }
export interface ChatState {
  /** Lines scrolled up from the bottom; 0 = following new output. */
  scroll: number;
  /** Index into the transcript's selectable blocks, or null. */
  sel: number | null;
  expanded: Record<string, boolean>;
  /** Total transcript lines at the last layout (keeps the view still while scrolled up). */
  lastTotal: number;
}
export interface Preview { text: string; at: number; role: string }

export interface FormField { key: string; label: string; value: Editor; mask?: boolean; multiline?: boolean; hint?: string; placeholder?: string }
export type Overlay =
  | { kind: 'help'; scroll: number }
  | { kind: 'palette'; query: Editor; idx: number }
  | { kind: 'approvals'; idx: number }
  | { kind: 'form'; title: string; fields: FormField[]; idx: number; submit: (values: Record<string, string>) => void; error?: string; submitLabel?: string }
  | { kind: 'confirm'; title: string; body: string; yes: () => void; danger?: boolean }
  | { kind: 'picker'; title: string; items: { label: string; hint?: string; value: string; disabled?: string }[]; idx: number; pick: (v: string) => void; note?: string }
  | { kind: 'detail'; title: string; text: string; markdown?: boolean; scroll: number };

export type ConnState = 'discovering' | 'starting' | 'connecting' | 'online' | 'retrying' | 'offline' | 'incompatible';
export interface Conn { state: ConnState; attempt: number; error?: string; health?: Health; everOnline: boolean; nextRetryAt?: number; url: string }

export interface Panels {
  idx: number;
  loading: boolean;
  error?: string;
  tasks?: Task[]; routines?: Routine[]; memory?: Memory[]; skills?: Skill[];
  /** Bot identity files of the open bot (servers with identity only). */
  identity?: IdentityView;
  /** Memory filters: by type, and by who sees it (this bot / shared / everything). */
  memType: MemoryType | 'all'; memScope: 'all' | 'bot' | 'shared';
  files?: WorkspaceView; filesPath: string;
  settings?: Settings; providers?: Providers;
  scroll: number;
}

export interface Toast { text: string; kind: 'info' | 'ok' | 'error'; at: number }

export interface Model {
  /** Per-bot model / context window / effort, loaded when a chat opens (see runsettings.ts). */
  runSettings: Record<string, import('./runsettings.js').RunInfo>;
  cfg: Config;
  caps: Caps;
  theme: Theme;
  cols: number;
  rows: number;
  now: number;
  frame: number; // animation tick
  conn: Conn;
  agents: Agent[];
  running: Set<string>;
  approvals: Approval[];
  dismissedApprovals: Set<string>;
  previews: Record<string, Preview>;
  unread: Record<string, number>;
  counted: Set<string>;
  local: ServerLocal;
  focus: Focus;
  botCursor: string | null;
  botScroll: number;
  filter: { active: boolean; text: Editor };
  openId: string | null;
  view: View;
  threads: Record<string, Thread>;
  chat: Record<string, ChatState>;
  input: Editor;
  drafts: Record<string, string>;
  histIdx: number | null;
  histDraft: string;
  attachments: { name: string; dataUrl: string; size: number }[];
  panels: Panels;
  attachPane: boolean;
  overlays: Overlay[];
  toast: Toast | null;
  quitArmedAt: number;
  termFocused: boolean;
  /** Server features detected at connect. */
  features: { agentMessaging: boolean; /** per-bot identity, typed memory, scoped skills and templates (docs/IDENTITY.md) */ identity: boolean };
  templates: Template[];
  agentMessages: AgentMessage[];
  /** Server-side unread pings from bot-to-bot messages (incoming + unseen async replies). */
  agentUnread: Record<string, number>;
  update: { latest?: string } | null;
  /** True when this is the first run (no config file): show onboarding on connection failure. */
  firstRun: boolean;
}

export const DEFAULT_CHAT = (): ChatState => ({ scroll: 0, sel: null, expanded: {}, lastTotal: 0 });
export const thread = (id: string) => `agent:${id}`;
