import { ApiError, type MessagingLimits } from '../api/client.js';
import type { AgentConnection, MessagingPolicy, PeerAccess, PeerGroups } from '../api/types.js';
import { loadRows, openAdmin } from './admin.js';
import { peerDraft } from './botmsg.js';
import { activeThread, focusedBotId, type AdminRow, type AdminState, type Model } from './model.js';
import { whileCurrent } from './ownership.js';
import { agentById, confirm, errText, field, form, mutate, toast, type Ctx } from './update.js';

const changes = ['agents_changed', 'resync'];
const modes: PeerAccess[] = ['none', 'chosen', 'all'];
const bot = (m: Model, id: string) => `${agentById(m, id)?.name ?? 'Unknown bot'} (${id})`;
const ids = (v: unknown): v is string[] => Array.isArray(v) && v.every(id => typeof id === 'string' && id.length);
const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every(id => b.includes(id));

/** Maestro replaces the group map and can decide an already-decided request. Re-read before writing. */
function review<T>(m: Model, ctx: Ctx, list: AdminState, title: string, body: string, read: () => Promise<T>, save: (latest: T) => Promise<boolean>) {
  if (m.mutations.has(list.screen)) return toast(m, 'Saving. Wait for confirmation.');
  const owner = m.overlays.at(-1), server = m.conn.url;
  confirm(m, title, body, () => {
    if (m.overlays.at(-1) !== owner || (owner?.kind !== 'admin' && owner?.kind !== 'form')) return;
    if (owner.kind === 'form' || owner.a !== list) m.overlays.pop();
    const active = () => {
      const top = m.overlays.at(-1);
      return top?.kind === 'admin' && top.a === list && m.conn.url === server && m.features.messagingV2 && ctx.current?.() !== false;
    };
    if (!active()) return;
    mutate(m, whileCurrent(ctx, active), list.screen, async () => {
      const latest = await read();
      if (!active() || m.conn.state !== 'online') throw new Error('View changed. Review again.');
      if (!await save(latest)) throw new Error('Maestro did not confirm the change. Check before retrying.');
    }, m => {
      list.reload?.(m, ctx, list);
      toast(m, 'Saved.', 'ok');
    }, (m, e) => {
      list.reload?.(m, ctx, list);
      toast(m, e instanceof ApiError && (e.status === 404 || e.status === 405) ? 'Cannot save here. Update Maestro.' : errText(e), 'error');
    });
  }, true);
}

function chooseBots(m: Model, ctx: Ctx, title: string, initial: string[], limit: number, next: (members: string[]) => void, exclude?: string) {
  const rows = m.agents.filter(a => a.id !== exclude).map(a => ({ id: a.id, label: a.name, detail: a.id, checked: initial.includes(a.id) }));
  openAdmin(m, ctx, {
    screen: 'peer-members', title, loading: false, rows,
    head: [exclude ? 'Only checked bots get access. Empty means no bots.' : 'Check the group members. Maestro sends to at most 10 other bots.'],
    empty: 'No bots available.',
    keys: [
      { keys: ['space'], label: 'space toggle', needsRow: true, run: (_m, _ctx, row) => { row!.checked = !row!.checked; } },
      { keys: ['enter'], label: 'enter review', run: () => {
        const members = rows.filter(row => row.checked).map(row => row.id);
        if (members.length > limit) return toast(m, `Choose at most ${limit} bots.`);
        if (members.some(id => !agentById(m, id))) return toast(m, 'Bots changed. Reopen the list.');
        next(members);
      } },
    ],
  });
}

const groupName = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const reserved = ['all', 'idle', 'everyone'];
const shadowsGroup = (m: Model, name: string) => m.agents.some(a => a.name.trim().toLowerCase() === name);

function validGroups(g: PeerGroups) {
  return !!g && typeof g === 'object' && !Array.isArray(g) && Object.entries(g).every(([name, members]) =>
    groupName.test(name) && name !== 'all' && name !== 'idle' && ids(members));
}
async function readGroups(ctx: Ctx) {
  const groups = await ctx.api.peerGroups();
  if (!validGroups(groups)) throw new Error('Invalid group list. Update Maestro.');
  return groups;
}

function changeGroup(m: Model, ctx: Ctx, list: AdminState, name: string, before: string[] | undefined, members?: string[]) {
  const body = members ? `Members: ${members.map(id => bot(m, id)).join(', ') || 'none'}. This does not send a message.` : 'Remove this address for every bot. No bots will be deleted.';
  review(m, ctx, list, `${members ? 'Save' : 'Delete'} @${name}?`, body, () => readGroups(ctx), async latest => {
    const exists = Object.hasOwn(latest, name);
    if (before ? !exists || !sameIds(before, latest[name]) : exists) throw new Error('Group changed. Review it again.');
    const next = { ...latest };
    if (members) next[name] = members;
    else delete next[name];
    const saved = await ctx.api.putPeerGroups(next);
    return validGroups(saved) && Object.keys(saved).length === Object.keys(next).length
      && Object.entries(next).every(([k, v]) => Object.hasOwn(saved, k) && sameIds(saved[k], v));
  });
}

function openGroups(m: Model, ctx: Ctx) {
  const sender = focusedBotId(m);
  const origin = activeThread(m);
  let groups: PeerGroups = {};
  const edit = (list: AdminState, name: string, before?: string[]) => chooseBots(m, ctx, `Members of @${name}`, before ?? [], 50,
    members => changeGroup(m, ctx, list, name, before, members));
  openAdmin(m, ctx, {
    screen: 'peer-groups', title: 'Peer groups', on: changes,
    reload: (m, ctx, list) => loadRows(m, ctx, list, readGroups(ctx), result => {
      groups = result;
      return {
        head: ['Enter drafts in the open chat. Only your bot can send to a group.', 'Groups exclude the sender. Limit: 10 recipients per send.'],
        rows: [
          { id: 'all', label: '@all', detail: 'every other bot · built in' },
          { id: 'idle', label: '@idle', detail: 'available bots at send time · built in' },
          ...Object.entries(groups).map(([id, members]) => ({ id, label: `@${id}`, detail: members.map(x => agentById(m, x)?.name ?? x).join(', ') || 'empty' })),
        ],
      };
    }),
    keys: [
      { keys: ['enter'], label: 'enter draft', needsRow: true, run: (m, _ctx, row) => {
        const name = row!.id;
        if (!sender || sender !== m.openId || focusedBotId(m) !== sender || origin !== activeThread(m) || !agentById(m, sender)) {
          return toast(m, 'Open the sending bot’s chat first.');
        }
        if (shadowsGroup(m, name) || name === 'everyone') return toast(m, 'This name resolves to a bot or built-in alias. Use another name.');
        m.overlays.pop();
        peerDraft(m, `ask @${name}: `, 'Add your request. Enter sends it to your bot, not directly to peers.');
      } },
      { keys: ['n'], label: 'n new', needsRow: true, run: (m, _ctx, _row, list) => {
        if (Object.keys(groups).length >= 50) return toast(m, 'Maestro supports up to 50 groups.');
        form(m, 'New peer group', [field('group', 'Group name', '', { hint: '1–32 letters, digits, - or _' })], v => {
          const top = m.overlays.at(-1);
          if (top?.kind !== 'form') return;
          const name = v.group.trim().replace(/^@/, '').toLowerCase();
          if (!groupName.test(name)) return top.error = 'Start with a letter or digit. Use a-z, 0-9, - or _.';
          if (reserved.includes(name)) return top.error = 'That group address is reserved.';
          if (Object.hasOwn(groups, name) || shadowsGroup(m, name)) return top.error = 'A bot or group already has this name.';
          m.overlays.pop();
          edit(list, name);
        }, 'choose members');
      } },
      { keys: ['e'], label: 'e edit', needsRow: true, run: (m, _ctx, row, list) => {
        if (!Object.hasOwn(groups, row!.id)) return toast(m, 'Built-in groups cannot be edited.');
        edit(list, row!.id, groups[row!.id]);
      } },
      { keys: ['x'], label: 'x delete', needsRow: true, run: (m, ctx, row, list) => {
        if (!Object.hasOwn(groups, row!.id)) return toast(m, 'Built-in groups cannot be deleted.');
        changeGroup(m, ctx, list, row!.id, groups[row!.id]);
      } },
    ],
  });
}

function validPolicy(p: MessagingPolicy) {
  return p && modes.includes(p.accept) && modes.includes(p.read) && ids(p.allowFrom) && ids(p.readFrom);
}
async function readPolicy(ctx: Ctx, id: string) {
  const p = await ctx.api.messagingPolicy(id);
  if (!validPolicy(p)) throw new Error('Incomplete messaging settings. Update Maestro.');
  return p;
}
function samePolicy(p: MessagingPolicy, other: MessagingPolicy) {
  return validPolicy(p) && p.accept === other.accept && p.read === other.read
    && sameIds(p.allowFrom, other.allowFrom) && sameIds(p.readFrom, other.readFrom);
}

function openSettings(m: Model, ctx: Ctx) {
  const target = agentById(m, focusedBotId(m));
  if (!target) return toast(m, 'Select a bot first.');
  const { id } = target;
  const settings = [
    { key: 'accept', members: 'allowFrom', label: 'Accept messages' },
    { key: 'read', members: 'readFrom', label: 'Read chat (Main)' },
  ] as const;
  openAdmin(m, ctx, {
    screen: `bot-messaging:${id}`, title: `Bot messaging settings · ${target.name}`, on: changes,
    reload: (m, ctx, list) => loadRows(m, ctx, list, readPolicy(ctx, id), policy => ({
      head: [bot(m, id), 'Reading recent Main messages is separate from sending messages.'],
      rows: settings.map(({ key, members, label }) => ({
        id: key, label, data: policy, detail: policy[key] !== 'chosen' ? policy[key]
          : `chosen: ${policy[members].map(x => agentById(m, x)?.name ?? x).join(', ') || 'none'}`,
      })),
    })),
    keys: [{ keys: ['enter'], label: 'enter edit', needsRow: true, run: (m, ctx, row, list) => {
      const before: MessagingPolicy = row!.data;
      const { key, members, label } = settings.find(s => s.key === row!.id)!;
      const save = (mode: PeerAccess, selected: string[]) => {
        const audience = mode === 'chosen' ? selected.map(x => bot(m, x)).join(', ') || 'none' : `${mode} (clears the chosen list)`;
        review(m, ctx, list, `${label} · ${target.name}?`, `${bot(m, id)}\n${label}: ${audience}`, () => readPolicy(ctx, id), async latest => {
          if (!samePolicy(latest, before) || !agentById(m, id)) throw new Error('Settings changed. Review again.');
          const patch = key === 'accept' ? { accept: mode, allowFrom: selected } : { accept: latest.accept, read: mode, readFrom: selected };
          return samePolicy(await ctx.api.putMessagingPolicy(id, patch), { ...latest, ...patch });
        });
      };
      m.overlays.push({
        kind: 'picker', title: `${label} · ${target.name}`, idx: modes.indexOf(before[key]),
        items: modes.map(mode => ({ label: mode, value: mode, hint: mode === 'chosen' ? 'choose bots next' : mode === 'all' ? 'every other bot' : 'no bots' })),
        pick: mode => {
          if (mode === 'chosen') chooseBots(m, ctx, `${label} · ${target.name}`, before[key] === 'chosen' ? before[members] : [], 500, selected => save(mode, selected), id);
          else if (mode === 'all' || mode === 'none') save(mode, []);
        },
      });
    } }],
  });
}

async function connections(ctx: Ctx) {
  const result = await ctx.api.agentConnections();
  if (!Array.isArray(result?.connections) || !result.connections.every(c => c?.id && c.fromAgentId && c.toAgentId && ['approved', 'declined', 'pending'].includes(c.status))) {
    throw new Error('Incomplete connection list. Update Maestro.');
  }
  return result.connections;
}

function openConnections(m: Model, ctx: Ctx) {
  const decide = (list: AdminState, request: AgentConnection, approve: boolean) => {
    const { id, toAgentId: to, fromAgentId: from } = request;
    if (request.status !== 'pending') return toast(m, 'This request was already decided.');
    const verb = approve ? 'Allow' : 'Decline';
    const body = `${bot(m, from)} → ${bot(m, to)}\n${approve ? 'Allow future messages. This does not grant chat access or resend the original.' : 'Decline this request. This does not revoke previous access.'}`;
    review(m, ctx, list, `${verb} connection?`, body, async () => {
      const [rows, policy] = await Promise.all([connections(ctx), approve ? readPolicy(ctx, to) : null]);
      if (!rows.some(c => c.id === id && c.status === 'pending' && c.fromAgentId === from && c.toAgentId === to)) throw new Error('Request changed. Review again.');
      if (policy?.accept === 'none' && policy.allowFrom.some(x => x !== from)) {
        throw new Error('Would also allow other bots. Review Bot messaging settings first.');
      }
    }, async () => {
      if (!agentById(m, to) || !agentById(m, from)) throw new Error('Bot unavailable. Refresh the list.');
      const saved = await ctx.api.decideConnection(id, approve);
      return saved?.id === id && saved.fromAgentId === from && saved.toAgentId === to && saved.status === (approve ? 'approved' : 'declined');
    });
  };
  openAdmin(m, ctx, {
    screen: 'bot-connections', title: 'Bot connections', on: changes, empty: 'No connection requests.',
    reload: (m, ctx, list) => loadRows(m, ctx, list, connections(ctx), rows => ({
      head: ['Sender → recipient. Only pending requests can be decided.'],
      rows: rows.map(c => ({
        id: c.id, data: c, label: `${c.status} · ${agentById(m, c.fromAgentId)?.name ?? c.fromAgentId} → ${agentById(m, c.toAgentId)?.name ?? c.toAgentId}`, detail: c.id,
      })),
    })),
    keys: [
      { keys: ['y'], label: 'y allow', needsRow: true, run: (_m, _ctx, row, list) => decide(list, row!.data, true) },
      { keys: ['n'], label: 'n decline', needsRow: true, run: (_m, _ctx, row, list) => decide(list, row!.data, false) },
    ],
  });
}

const limits = [
  ['maxHops', 'Max hops per chain', 1, 10],
  ['ratePerMin', 'Messages per bot per minute', 1, 1000],
  ['waitSeconds', 'Wait for reply (seconds)', 5, 900],
  ['ttlHours', 'Mail expires after (hours)', 1, 336],
  ['queueCap', 'Mailbox size per bot', 1, 500],
  ['chainBudget', 'Messages per conversation', 2, 500],
] as const;

function validLimits(values: MessagingLimits) {
  return limits.every(([key, , min, max]) => Number.isInteger(values?.[key]) && values[key] >= min && values[key] <= max)
    && (values.autoApproveAgentRuns === undefined || typeof values.autoApproveAgentRuns === 'boolean');
}

function openLimits(m: Model, ctx: Ctx) {
  const server = m.conn.url;
  const read = async () => {
    const values = await ctx.api.messagingLimits();
    if (!validLimits(values)) throw new Error('Incomplete messaging limits. Update Maestro.');
    return values;
  };
  const toggleAutoApprove = (m: Model, ctx: Ctx, row: AdminRow, list: AdminState) => {
    if (m.mutations.has(list.screen)) return toast(m, 'Saving. Wait for confirmation.');
    if (m.conn.url !== server) return toast(m, 'Server changed. Reopen the limits.');
    const before = Boolean(row.data);
    const next = !before;
    const title = next ? 'Allow auto-approve for agent runs?' : 'Cap agent-triggered runs at Balanced?';
    const body = `${server}\nAuto-approve agent-triggered runs: ${before ? 'on' : 'off'} → ${next ? 'on' : 'off'}\n${next ? 'Agent-to-agent runs will be allowed above Balanced (up to Autonomous).' : 'Agent-to-agent runs will never go above Balanced.'}`;
    review(m, ctx, list, title, body, read, async latest => {
      if (latest.autoApproveAgentRuns !== before) throw new Error('Setting changed. Review again.');
      const saved = await ctx.api.putMessagingLimit('autoApproveAgentRuns', next);
      return validLimits(saved) && saved.autoApproveAgentRuns === next;
    });
  };
  openAdmin(m, ctx, {
    screen: 'messaging-limits', title: 'Global messaging limits', on: ['resync'],
    reload: (m, ctx, list) => loadRows(m, ctx, list, read(), values => {
      const rows: AdminRow[] = limits.map(([id, label]) => ({ id, label, detail: String(values[id]), data: values[id] }));
      if (typeof values.autoApproveAgentRuns === 'boolean') {
        rows.push({
          id: 'autoApproveAgentRuns',
          label: 'Auto-approve agent-triggered runs',
          detail: values.autoApproveAgentRuns ? 'on (Autonomous allowed)' : 'off (capped at Balanced)',
          tone: values.autoApproveAgentRuns ? 'warn' : 'dim',
          checked: values.autoApproveAgentRuns,
          data: values.autoApproveAgentRuns,
        });
      }
      return {
        head: [`All bots on ${server}`, 'Numeric limits apply globally. Auto-approve controls whether bot-to-bot runs can exceed Balanced.'],
        rows,
      };
    }),
    keys: [
      { keys: ['enter'], label: 'enter edit/toggle', needsRow: true, run: (m, ctx, row, list) => {
        if (row!.id === 'autoApproveAgentRuns') return toggleAutoApprove(m, ctx, row!, list);
        if (m.mutations.has(list.screen)) return toast(m, 'Saving. Wait for confirmation.');
        const [key, label, min, max] = limits.find(([key]) => key === row!.id)!;
        const before: number = row!.data;
        form(m, 'Global messaging limits · all bots', [field(key, label, String(before), { hint: `whole number ${min}–${max}` })], v => {
          const dialog = m.overlays.at(-1);
          if (dialog?.kind !== 'form') return;
          const raw = v[key].trim(), value = Number(raw);
          if (!/^\d+$/.test(raw) || value < min || value > max) return dialog.error = `Enter a whole number from ${min} to ${max}.`;
          if (value === before) return dialog.error = 'No change. Esc to go back.';
          if (m.conn.url !== server) return dialog.error = 'Server changed. Reopen the limits.';
          review(m, ctx, list, 'Change limit for all bots?', `${server}\n${label}: ${before} → ${value}`, read, async latest => {
            if (latest[key] !== before) throw new Error('Limit changed. Review again.');
            const saved = await ctx.api.putMessagingLimit(key, value);
            return validLimits(saved) && saved[key] === value;
          });
        }, 'review');
      } },
      { keys: ['space'], label: '', needsRow: true, run: (m, ctx, row, list) => {
        if (row!.id === 'autoApproveAgentRuns') toggleAutoApprove(m, ctx, row!, list);
      } },
    ],
  });
}

const screens = { 'peer-groups': openGroups, 'bot-connections': openConnections, 'bot-messaging': openSettings, 'messaging-limits': openLimits };
export function openMessaging(m: Model, ctx: Ctx, screen: keyof typeof screens) {
  if (!m.features.messagingV2) return toast(m, 'Bot messaging requires a newer Maestro.');
  screens[screen](m, ctx);
}
