/**
 * Channels (Telegram): account CRUD with masked write-only token (M-5),
 * test/restart, pairing code approval, and per-channel chat trust management.
 */
import type { ChannelAccount, ChannelChat, ChannelsResponse } from '../api/types.js';
import { sanitizeInline } from '../term/width.js';
import { loadRows, openAdmin } from './admin.js';
import { yes } from './manage.js';
import type { AdminRow, AdminState, Model } from './model.js';
import { agentById, confirm, errText, field, form, run, toast, type Ctx } from './update.js';

const formError = (m: Model, text: string) => { const top = m.overlays[m.overlays.length - 1]; if (top?.kind === 'form') top.error = text; };
const popForm = (m: Model) => { const i = m.overlays.findIndex((o) => o.kind === 'form'); if (i >= 0) m.overlays.splice(i, 1); };
const stripCrLf = (s: string) => s.replace(/[\r\n]/g, '');

const stateTone = (s: string | undefined): AdminRow['tone'] =>
  s === 'connected' || s === 'running' || s === 'ready' ? 'ok' : s === 'error' ? 'err' : s === 'stopped' ? 'dim' : 'warn';

function accountLabel(a: ChannelAccount): string {
  const base = a.name || (a.bot?.username ? `@${a.bot.username}` : a.id);
  return sanitizeInline(base);
}

export function openChannels(m: Model, ctx: Ctx) {
  const reload = (m: Model, ctx: Ctx, a: AdminState) => loadRows(
    m, ctx, a, ctx.api.channels(),
    (res: ChannelsResponse) => {
      const list = res.accounts ?? [];
      const rows: AdminRow[] = list.map((acct) => {
        const botName = sanitizeInline(agentById(m, acct.agentId)?.name ?? acct.agentId);
        const st = acct.status?.state ?? (acct.enabled ? 'starting' : 'stopped');
        const allowed = acct.counts?.allowed ?? 0;
        const pending = acct.counts?.pending ?? 0;
        const label = `${acct.enabled ? '' : '(off) '}${accountLabel(acct)}`;
        const detail = `${botName} · ${sanitizeInline(st)} · ${acct.mode} · ${acct.unknownChats} · ${allowed} chat${allowed === 1 ? '' : 's'}${pending ? ` (${pending} pending)` : ''}`;
        return { id: `acct:${acct.id}`, label, detail, tone: stateTone(acct.enabled ? st : 'stopped'), data: acct };
      });
      return { rows, head: [`Telegram channels (${list.length}) · tokens are stored write-only on the server`] };
    },
  );

  openAdmin(m, ctx, {
    screen: 'channels',
    title: 'Channels (Telegram)',
    on: ['channels_changed'],
    empty: 'No Telegram channels yet. n adds one.',
    keys: [
      {
        keys: ['enter'], label: 'enter', needsRow: true,
        run: (m, ctx, row) => openChannelChats(m, ctx, row!.data as ChannelAccount),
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
    on: ['channels_changed'],
    empty: 'No chats yet. n adds a chat ID, or approve a pairing code (p).',
    keys: [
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
