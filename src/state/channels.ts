/**
 * Channels (Telegram): account CRUD with masked write-only token (M-5),
 * test/restart, pairing code approval, per-channel chat trust management,
 * and group/forum-topic routing overrides.
 */
import { ApiError } from '../api/client.js';
import type { ChannelAccount, ChannelChat, ChannelGroupTrigger, ChannelRoute, ChannelsResponse } from '../api/types.js';
import { sanitizeInline } from '../term/width.js';
import { adminOverlay, loadRows, openAdmin } from './admin.js';
import { yes } from './manage.js';
import type { AdminRow, AdminState, Model, Overlay } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { agentById, confirm, errText, field, form, run, submitForm, toast, type Ctx } from './update.js';

const formError = (m: Model, text: string) => { const top = m.overlays[m.overlays.length - 1]; if (top?.kind === 'form') top.error = text; };
const popForm = (m: Model) => { const i = m.overlays.findIndex((o) => o.kind === 'form'); if (i >= 0) m.overlays.splice(i, 1); };
const stripCrLf = (s: string) => s.replace(/[\r\n]/g, '');

const GROUP_CHAT_ID_RE = /^-[0-9]{1,20}$/;
const TOPIC_ID_RE = /^[1-9][0-9]{0,15}$/;
const ROUTES_UNAVAILABLE_HEAD = ['Group/topic routes are not available on this Maestro server yet. Update Maestro to use channel routes.'];
const ROUTES_UNAVAILABLE_EMPTY = 'Endpoint unavailable (GET /api/channels/:id/routes).';
const ROUTES_UNAVAILABLE_TOAST = 'Group/topic routes are not available on this Maestro server yet. Update Maestro.';

interface ChannelRoutesAdminState extends AdminState {
  unavailable?: boolean;
}

const stateTone = (s: string | undefined): AdminRow['tone'] =>
  s === 'connected' || s === 'running' || s === 'ready' ? 'ok' : s === 'error' ? 'err' : s === 'stopped' ? 'dim' : 'warn';

const isRunningState = (s: string | undefined): boolean =>
  s === 'connected' || s === 'running' || s === 'ready';

function accountLabel(a: ChannelAccount): string {
  const base = a.name || (a.bot?.username ? `@${a.bot.username}` : a.id);
  return sanitizeInline(base);
}

export function isChannelRoutesUnavailableError(e: unknown): boolean {
  const status = e instanceof ApiError ? e.status : (e as { status?: unknown })?.status;
  const code = e instanceof ApiError ? e.code : (e as { code?: unknown })?.code;
  if (typeof status !== 'number') return false;
  if (status === 405) return true;
  if (status === 503 && (code === 'unavailable' || code === 'http_503')) return true;
  if (status === 404 && code !== 'not_found') return true;
  return false;
}

export function nextRouteTrigger(trigger: ChannelGroupTrigger): ChannelGroupTrigger {
  if (trigger === 'mention') return 'always';
  if (trigger === 'always') return 'off';
  return 'mention';
}

export function formatChannelRouteRow(
  route: ChannelRoute,
  acct: ChannelAccount,
  resolveBotName: (id: string) => string,
): AdminRow {
  const safeChat = sanitizeInline(route.chatId);
  const safeTopic = route.topicId ? sanitizeInline(route.topicId) : '';
  const hasLabel = !!route.label?.trim();
  const label = hasLabel ? sanitizeInline(route.label.trim()) : (safeTopic ? `${safeChat} #${safeTopic}` : safeChat);
  const tone: AdminRow['tone'] = route.trigger === 'always' ? 'ok' : route.trigger === 'off' ? 'dim' : undefined;
  const botText = route.agentId
    ? `bot ${sanitizeInline(resolveBotName(route.agentId))}`
    : `default (${sanitizeInline(resolveBotName(route.effectiveAgentId || acct.agentId))})`;
  const targetText = hasLabel
    ? (safeTopic ? `${safeChat} topic ${safeTopic}` : safeChat)
    : (safeTopic ? 'forum topic' : 'group');
  return {
    id: `${route.chatId}:${route.topicId ?? ''}`,
    label,
    detail: [route.trigger, botText, targetText].join(' · '),
    tone,
    data: route,
  };
}

export function formatChannelRouteDetail(
  route: ChannelRoute,
  acct: ChannelAccount,
  resolveBotName: (id: string) => string,
): string {
  const targetBot = route.agentId
    ? `${sanitizeInline(resolveBotName(route.agentId))} (override)`
    : `${sanitizeInline(resolveBotName(route.effectiveAgentId || acct.agentId))} (account default)`;
  return [
    `Channel:       ${accountLabel(acct)}`,
    `Group chat ID: ${sanitizeInline(route.chatId)}`,
    `Topic ID:      ${route.topicId ? sanitizeInline(route.topicId) : '(all topics / group default)'}`,
    `Trigger:       ${sanitizeInline(route.trigger)}`,
    `Target bot:    ${targetBot}`,
    `Label:         ${route.label ? sanitizeInline(route.label) : '(none)'}`,
    `Thread ID:     ${sanitizeInline(route.threadId)}`,
  ].join('\n');
}

function refreshParentChannels(m: Model, ctx: Ctx) {
  const parent = adminOverlay(m, 'channels');
  parent?.reload?.(m, ctx, parent);
}

export function openChannels(m: Model, ctx: Ctx) {
  const reload = (m: Model, ctx: Ctx, a: AdminState) => loadRows(
    m, ctx, a, ctx.api.channels(),
    (res: ChannelsResponse) => {
      const list = res.accounts ?? [];
      let running = 0;
      let totalRoutes = 0;
      let hasRoutes = false;
      const rows: AdminRow[] = list.map((acct) => {
        const botName = sanitizeInline(agentById(m, acct.agentId)?.name ?? acct.agentId);
        const st = acct.status?.state ?? (acct.enabled ? 'starting' : 'stopped');
        if (acct.enabled && isRunningState(st)) running++;
        if (typeof acct.routeCount === 'number') { hasRoutes = true; totalRoutes += acct.routeCount; }
        const allowed = acct.counts?.allowed ?? 0;
        const pending = acct.counts?.pending ?? 0;
        const label = `${acct.enabled ? '' : '(off) '}${accountLabel(acct)}`;
        const parts = [
          ...(acct.name && acct.bot?.username ? [`@${sanitizeInline(acct.bot.username)}`] : []),
          botName,
          sanitizeInline(st),
          acct.mode,
          acct.unknownChats,
          `${allowed} chat${allowed === 1 ? '' : 's'}${pending ? ` (${pending} pending)` : ''}`,
          ...(typeof acct.routeCount === 'number' ? [`${acct.routeCount} route${acct.routeCount === 1 ? '' : 's'}`] : []),
        ];
        return { id: `acct:${acct.id}`, label, detail: parts.join(' · '), tone: stateTone(acct.enabled ? st : 'stopped'), data: acct };
      });
      const head = `Telegram fleet (${list.length}) · ${running} running${hasRoutes ? ` · ${totalRoutes} route${totalRoutes === 1 ? '' : 's'}` : ''}${res.webhook?.listening ? ' · webhook on' : ''} · tokens write-only`;
      return { rows, head: [head] };
    },
  );

  openAdmin(m, ctx, {
    screen: 'channels',
    title: 'Channels (Telegram)',
    on: ['channels_changed', 'channel', 'resync'],
    empty: 'No Telegram channels yet. n adds one.',
    keys: [
      {
        keys: ['enter'], label: 'enter', needsRow: true,
        run: (m, ctx, row) => openChannelChats(m, ctx, row!.data as ChannelAccount),
      },
      {
        keys: ['g'], label: 'g routes', needsRow: true,
        run: (m, ctx, row) => openChannelRoutes(m, ctx, row!.data as ChannelAccount),
      },
      {
        keys: ['n'], label: 'n/e',
        run: (m, ctx, _row, a) => channelForm(m, ctx, a),
      },
      {
        keys: ['e'], label: '', needsRow: true,
        run: (m, ctx, row, a) => channelForm(m, ctx, a, row!.data as ChannelAccount),
      },
      {
        keys: ['t'], label: 't test', needsRow: true,
        run: (m, ctx, row, a) => {
          const acct = row!.data as ChannelAccount;
          toast(m, `Testing ${accountLabel(acct)}…`, 'info');
          run(ctx, ctx.api.testChannel(acct.id), (m, r) => {
            const ok = r.ok !== false && !r.error;
            const info = r.username ? `@${sanitizeInline(r.username)}` : sanitizeInline(String(r.detail ?? r.error ?? (ok ? 'OK' : 'Failed')));
            toast(m, `${accountLabel(acct)}: ${info}`, ok ? 'ok' : 'error');
            reload(m, ctx, a);
          }, (m, e) => toast(m, `Test failed: ${errText(e)}`, 'error'));
        },
      },
      {
        keys: ['R'], label: 'R restart', needsRow: true,
        run: (m, ctx, row, a) => {
          const acct = row!.data as ChannelAccount;
          toast(m, `Restarting ${accountLabel(acct)}…`, 'info');
          run(ctx, ctx.api.restartChannel(acct.id), (m) => {
            toast(m, `Restarted ${accountLabel(acct)}.`, 'ok');
            reload(m, ctx, a);
          }, (m, e) => toast(m, `Restart failed: ${errText(e)}`, 'error'));
        },
      },
      {
        keys: ['p'], label: 'p pair', needsRow: true,
        run: (m, ctx, row, a) => pairForm(m, ctx, row!.data as ChannelAccount, a),
      },
      {
        keys: ['d', 'delete'], label: 'd del', needsRow: true,
        run: (m, ctx, row, a) => {
          const acct = row!.data as ChannelAccount;
          const lbl = accountLabel(acct);
          confirm(m, `Delete channel ${lbl}?`, `Stops ${lbl} and deletes its saved Telegram bot token and chat list.`, () => {
            run(ctx, ctx.api.deleteChannel(acct.id), (m) => {
              toast(m, `Deleted ${lbl}.`, 'ok');
              reload(m, ctx, a);
            }, (m, e) => toast(m, `Delete failed: ${errText(e)}`, 'error'));
          }, true);
        },
      },
    ],
    reload,
  });
}

function channelForm(m: Model, ctx: Ctx, a: AdminState, cur?: ChannelAccount) {
  const defaultBot = cur
    ? (agentById(m, cur.agentId)?.name ?? cur.agentId)
    : (agentById(m, m.openId)?.name ?? m.agents[0]?.name ?? '');
  const tokenHint = cur
    ? (cur.tokenHint ? `saved (${sanitizeInline(cur.tokenHint)}): leave blank to keep` : 'leave blank to keep saved token')
    : 'masked · stored on server, never logged or shown';

  form(m, cur ? `Edit ${accountLabel(cur)}` : 'New Telegram channel', [
    field('bot', 'Bot', defaultBot, { hint: 'bot name or id' }),
    field('name', 'Label', cur?.name ?? '', { hint: 'optional display name' }),
    field('token', 'Bot token', '', { mask: true, hint: tokenHint }),
    field('mode', 'Mode (polling / webhook)', cur?.mode ?? 'polling'),
    field('webhookUrl', 'Webhook URL', cur?.webhookUrl ?? '', { hint: 'webhook mode only' }),
    field('unknownChats', 'Unknown chats (pairing / ignore)', cur?.unknownChats ?? 'pairing'),
    field('enabled', 'Enabled? (y/n)', cur ? (cur.enabled ? 'y' : 'n') : 'y'),
  ], (v) => {
    const botInput = v.bot.trim();
    if (!botInput) return formError(m, 'A bot is needed.');
    const hit = m.agents.find((x) => x.id === botInput || x.name.toLowerCase() === botInput.toLowerCase());
    if (!hit) return formError(m, `No bot found matching "${sanitizeInline(botInput)}".`);
    const token = stripCrLf(v.token).trim();
    if (!cur && !token) return formError(m, 'A Telegram bot token is needed.');
    const mode = v.mode.trim().toLowerCase() || 'polling';
    if (mode !== 'polling' && mode !== 'webhook') return formError(m, 'Mode must be polling or webhook.');
    const unknownChats = v.unknownChats.trim().toLowerCase() || 'pairing';
    if (unknownChats !== 'pairing' && unknownChats !== 'ignore') return formError(m, 'Unknown chats must be pairing or ignore.');

    const body: Record<string, unknown> = {
      ...(cur ? {} : { kind: 'telegram' }),
      agentId: hit.id,
      ...(v.name.trim() ? { name: v.name.trim() } : {}),
      ...(token ? { token } : {}),
      mode,
      ...(mode === 'webhook' && v.webhookUrl.trim() ? { webhookUrl: v.webhookUrl.trim() } : {}),
      unknownChats,
      enabled: yes(v.enabled, true),
    };

    run(ctx, cur ? ctx.api.patchChannel(cur.id, body) : ctx.api.createChannel(body), (m) => {
      popForm(m);
      toast(m, cur ? 'Channel saved.' : 'Telegram channel added.', 'ok');
      a.reload?.(m, ctx, a);
    }, (m, e) => formError(m, errText(e)));
  }, cur ? 'save' : 'add');
}

function pairForm(m: Model, ctx: Ctx, acct: ChannelAccount, a: AdminState) {
  form(m, `Approve pairing · ${accountLabel(acct)}`, [
    field('code', 'Pairing code', '', { hint: '8–12 characters from Telegram' }),
    field('trust', 'Trust (owner / guest)', 'guest'),
  ], (v) => {
    const code = v.code.trim();
    if (code.length < 8 || code.length > 12) return formError(m, 'Pairing code must be 8–12 characters.');
    const trust = v.trust.trim().toLowerCase() || 'guest';
    if (trust !== 'owner' && trust !== 'guest') return formError(m, 'Trust must be owner or guest.');
    run(ctx, ctx.api.pairChannel(acct.id, code, trust), (m, chat) => {
      popForm(m);
      toast(m, `Paired chat ${sanitizeInline(chat.title || chat.chatId)} (${chat.trust}).`, 'ok');
      a.reload?.(m, ctx, a);
    }, (m, e) => formError(m, errText(e)));
  }, 'pair');
}

function openChannelChats(m: Model, ctx: Ctx, acct: ChannelAccount) {
  const screen = `channel-chats:${acct.id}`;
  const reload = (m: Model, ctx: Ctx, a: AdminState) => loadRows(
    m, ctx, a, ctx.api.channelChats(acct.id),
    (chats: ChannelChat[]) => {
      const list = Array.isArray(chats) ? chats : [];
      const rows: AdminRow[] = list.map((c) => ({
        id: c.chatId,
        label: sanitizeInline(c.title || c.username || c.chatId),
        checked: c.status === 'allowed',
        tone: c.status === 'allowed' ? 'ok' : c.status === 'blocked' ? 'err' : 'warn',
        detail: `${c.status} · ${c.trust} · id ${sanitizeInline(c.chatId)}${c.code ? ` · code ${sanitizeInline(c.code)}` : ''}`,
        data: c,
      }));
      return { rows, head: [`Chats for ${accountLabel(acct)} (${list.length})`] };
    },
  );

  openAdmin(m, ctx, {
    screen,
    title: `Chats · ${accountLabel(acct)}`,
    on: ['channels_changed', 'channel_pairing', 'resync'],
    empty: 'No chats yet. n adds a chat ID, or approve a pairing code (p).',
    keys: [
      {
        keys: ['g'], label: 'g routes',
        run: (m, ctx) => openChannelRoutes(m, ctx, acct),
      },
      {
        keys: ['space', 'enter'], label: 'space allow', needsRow: true,
        run: (m, ctx, row, a) => {
          const c = row!.data as ChannelChat;
          const next = c.status === 'allowed' ? 'blocked' : 'allowed';
          run(ctx, ctx.api.patchChannelChat(acct.id, c.chatId, { status: next }), (m) => {
            toast(m, `Chat ${sanitizeInline(c.chatId)} is now ${next}.`, 'ok');
            reload(m, ctx, a);
          }, (m, e) => toast(m, errText(e), 'error'));
        },
      },
      {
        keys: ['t'], label: 't trust', needsRow: true,
        run: (m, ctx, row, a) => {
          const c = row!.data as ChannelChat;
          const next = c.trust === 'owner' ? 'guest' : 'owner';
          run(ctx, ctx.api.patchChannelChat(acct.id, c.chatId, { trust: next }), (m) => {
            toast(m, `Chat ${sanitizeInline(c.chatId)} trust set to ${next}.`, 'ok');
            reload(m, ctx, a);
          }, (m, e) => toast(m, errText(e), 'error'));
        },
      },
      {
        keys: ['n'], label: 'n add',
        run: (m, ctx, _row, a) => {
          form(m, `Add chat · ${accountLabel(acct)}`, [
            field('chatId', 'Telegram chat ID', '', { placeholder: '123456789' }),
            field('trust', 'Trust (owner / guest)', 'guest'),
            field('title', 'Title', '', { hint: 'optional label' }),
          ], (v) => {
            const chatId = v.chatId.trim();
            if (!/^-?[0-9]{1,20}$/.test(chatId)) return formError(m, 'Chat ID must be numeric (e.g. 123456789).');
            const trust = v.trust.trim().toLowerCase() || 'guest';
            if (trust !== 'owner' && trust !== 'guest') return formError(m, 'Trust must be owner or guest.');
            run(ctx, ctx.api.addChannelChat(acct.id, { chatId, trust, ...(v.title.trim() ? { title: v.title.trim() } : {}) }), (m) => {
              popForm(m);
              toast(m, `Added chat ${chatId}.`, 'ok');
              reload(m, ctx, a);
            }, (m, e) => formError(m, errText(e)));
          }, 'add');
        },
      },
      {
        keys: ['d', 'delete'], label: 'd del', needsRow: true,
        run: (m, ctx, row, a) => {
          const c = row!.data as ChannelChat;
          const lbl = sanitizeInline(c.title || c.chatId);
          confirm(m, `Remove chat ${lbl}?`, `Deletes ${lbl} (${sanitizeInline(c.chatId)}) from this channel's access list.`, () => {
            run(ctx, ctx.api.deleteChannelChat(acct.id, c.chatId), (m) => {
              toast(m, `Removed ${lbl}.`, 'ok');
              reload(m, ctx, a);
            }, (m, e) => toast(m, errText(e), 'error'));
          }, true);
        },
      },
    ],
    reload,
  });
}

function setRoutesUnavailable(state: ChannelRoutesAdminState) {
  state.loading = false;
  state.unavailable = true;
  state.rows = [];
  state.idx = 0;
  state.error = undefined;
  state.head = ROUTES_UNAVAILABLE_HEAD;
  state.empty = ROUTES_UNAVAILABLE_EMPTY;
}

export function openChannelRoutes(m: Model, ctx: Ctx, acct: ChannelAccount) {
  const screen = `channel-routes:${acct.id}`;
  const resolveBotName = (id: string) => agentById(m, id)?.name ?? id;

  const reload = (m: Model, ctx: Ctx, a: AdminState) => {
    const state = a as ChannelRoutesAdminState;
    const current = claim(state, 'rows');
    const owned = whileCurrent(ctx, () => current() && adminOverlay(m, state.screen) === state);
    state.loading = true;
    state.error = undefined;
    run(owned, ctx.api.channelRoutes(acct.id), (m, routes) => {
      if (!current()) return;
      if (routes === null) { setRoutesUnavailable(state); return; }
      const list = Array.isArray(routes) ? routes : [];
      const keepId = state.rows[state.idx]?.id;
      state.unavailable = false;
      state.empty = 'No group or topic routes yet. n adds a route.';
      state.rows = list.map((r) => formatChannelRouteRow(r, acct, resolveBotName));
      state.head = [`Routes for ${accountLabel(acct)} (${list.length}) · default bot: ${sanitizeInline(resolveBotName(acct.agentId))}`];
      const at = keepId ? state.rows.findIndex((x) => x.id === keepId) : -1;
      state.idx = at >= 0 ? at : Math.min(state.idx, Math.max(0, state.rows.length - 1));
      state.loading = false;
      state.error = undefined;
    }, (m, e) => {
      if (!current()) return;
      if (isChannelRoutesUnavailableError(e)) { setRoutesUnavailable(state); return; }
      state.loading = false;
      state.rows = [];
      state.head = undefined;
      state.idx = 0;
      state.error = errText(e);
    });
  };

  openAdmin(m, ctx, {
    screen,
    title: `Routes · ${accountLabel(acct)}`,
    on: ['channels_changed', 'resync'],
    empty: 'No group or topic routes yet. n adds a route.',
    keys: [
      {
        keys: ['enter', 'i'], label: 'enter inspect', needsRow: true,
        run: (m, _ctx, row) => {
          const r = row!.data as ChannelRoute;
          const detailOverlay: Extract<Overlay, { kind: 'detail' }> = {
            kind: 'detail',
            title: `Route · ${sanitizeInline(r.label || r.chatId)}`,
            text: formatChannelRouteDetail(r, acct, resolveBotName),
            scroll: 0,
          };
          m.overlays.push(detailOverlay);
        },
      },
      {
        keys: ['n'], label: 'n add',
        run: (m, ctx, _row, a) => {
          if ((a as ChannelRoutesAdminState).unavailable) {
            toast(m, ROUTES_UNAVAILABLE_TOAST, 'info');
            return;
          }
          routeForm(m, ctx, acct, a);
        },
      },
      {
        keys: ['e'], label: 'e edit', needsRow: true,
        run: (m, ctx, row, a) => routeForm(m, ctx, acct, a, row!.data as ChannelRoute),
      },
      {
        keys: ['t', 'space'], label: 't trigger', needsRow: true,
        run: (m, ctx, row, a) => {
          const r = row!.data as ChannelRoute;
          const next = nextRouteTrigger(r.trigger);
          run(ctx, ctx.api.patchChannelRoute(acct.id, r.chatId, { trigger: next }, r.topicId), (m) => {
            toast(m, `Route trigger set to ${next}.`, 'ok');
            reload(m, ctx, a);
            refreshParentChannels(m, ctx);
          }, (m, e) => toast(m, isChannelRoutesUnavailableError(e) ? ROUTES_UNAVAILABLE_TOAST : errText(e), 'error'));
        },
      },
      {
        keys: ['d', 'delete'], label: 'd del', needsRow: true,
        run: (m, ctx, row, a) => {
          const r = row!.data as ChannelRoute;
          const lbl = sanitizeInline(r.label || `${r.chatId}${r.topicId ? ` #${r.topicId}` : ''}`);
          const target = `${sanitizeInline(r.chatId)}${r.topicId ? ` topic ${sanitizeInline(r.topicId)}` : ''}`;
          confirm(m, `Remove route ${lbl}?`, `Deletes route override for ${target} on ${accountLabel(acct)}.`, () => {
            run(ctx, ctx.api.deleteChannelRoute(acct.id, r.chatId, r.topicId), (m) => {
              toast(m, `Removed route ${lbl}.`, 'ok');
              reload(m, ctx, a);
              refreshParentChannels(m, ctx);
            }, (m, e) => toast(m, isChannelRoutesUnavailableError(e) ? ROUTES_UNAVAILABLE_TOAST : errText(e), 'error'));
          }, true);
        },
      },
    ],
    reload,
  });
}

function routeForm(m: Model, ctx: Ctx, acct: ChannelAccount, a: AdminState, cur?: ChannelRoute) {
  const defaultBotName = cur?.agentId ? (agentById(m, cur.agentId)?.name ?? cur.agentId) : '';
  const fields = cur
    ? [
        field('bot', 'Bot override', defaultBotName, { hint: 'blank = account default bot' }),
        field('trigger', 'Trigger (mention / always / off)', cur.trigger),
        field('label', 'Label', cur.label ?? '', { hint: 'optional, max 80 chars' }),
      ]
    : [
        field('chatId', 'Group chat ID', '', { placeholder: '-1001234567890', hint: 'negative number (/whoami in group)' }),
        field('topicId', 'Topic ID', '', { placeholder: 'optional', hint: 'forum topic id (/whoami in topic)' }),
        field('bot', 'Bot override', '', { hint: 'optional; blank = account default bot' }),
        field('trigger', 'Trigger (mention / always / off)', 'mention'),
        field('label', 'Label', '', { hint: 'optional, max 80 chars' }),
      ];

  form(m, cur ? `Edit route · ${sanitizeInline(cur.label || cur.chatId)}` : `Add route · ${accountLabel(acct)}`, fields, (v) => {
    const chatId = cur ? cur.chatId : (v.chatId ?? '').trim();
    if (!cur && !GROUP_CHAT_ID_RE.test(chatId)) {
      return formError(m, 'Group chat ID must be a negative number (e.g. -1001234567890).');
    }
    const topicRaw = cur ? (cur.topicId ?? '') : (v.topicId ?? '').trim();
    if (!cur && topicRaw && !TOPIC_ID_RE.test(topicRaw)) {
      return formError(m, 'Topic ID must be a positive integer.');
    }
    const botInput = (v.bot ?? '').trim();
    let agentId: string | null = null;
    if (botInput) {
      const hit = m.agents.find((x) => x.id === botInput || x.name.toLowerCase() === botInput.toLowerCase());
      if (!hit) return formError(m, `No bot found matching "${sanitizeInline(botInput)}".`);
      agentId = hit.id;
    }
    const trigger = ((v.trigger ?? '').trim().toLowerCase() || 'mention') as ChannelGroupTrigger;
    if (trigger !== 'mention' && trigger !== 'always' && trigger !== 'off') {
      return formError(m, 'Trigger must be mention, always, or off.');
    }
    const label = (v.label ?? '').trim();
    if (label.length > 80) {
      return formError(m, 'Label must be 80 characters or fewer.');
    }

    const request = cur
      ? () => ctx.api.patchChannelRoute(acct.id, cur.chatId, { agentId, trigger, label }, cur.topicId)
      : () => ctx.api.createChannelRoute(acct.id, {
          chatId,
          topicId: topicRaw || null,
          agentId,
          trigger,
          ...(label ? { label } : {}),
        });

    submitForm(m, ctx, request, (m) => {
      toast(m, cur ? 'Route updated.' : 'Route saved.', 'ok');
      a.reload?.(m, ctx, a);
      refreshParentChannels(m, ctx);
    }, (m, e) => formError(m, isChannelRoutesUnavailableError(e) ? ROUTES_UNAVAILABLE_TOAST : errText(e)));
  }, cur ? 'save' : 'add');
}
