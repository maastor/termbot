/**
 * Secret requests (Maestro docs/SECRETS.md). A bot's run blocks on `request_secret` until someone answers, so the
 * request shows as a card on that bot's chat. The value is typed into a masked field, goes only into the POST body,
 * and is never kept: not in the draft, history, toasts, notifications or logs.
 */
import { ApiError } from '../api/client.js';
import type { SecretRequest } from '../api/types.js';
import { activeThread, thread, type Model } from './model.js';
import { viaLabel } from '../ui/badges.js';
import { cardContextParts } from './chats.js';
import { errText, field, form, run, toast, type Ctx } from './update.js';

export function loadSecrets(m: Model, ctx: Ctx) {
  run(ctx, ctx.api.secretRequests(), (m, l) => { m.features.secrets = true; m.secrets = Array.isArray(l) ? l.filter((r) => r && typeof r.id === 'string') : []; }, (m) => { m.features.secrets = false; m.secrets = []; });
}

export function onSecretEvent(m: Model, e: { type: string; [k: string]: any }, ctx: Ctx): boolean {
  if (e.type === 'secret_request' && e.request?.id) {
    const r = e.request as SecretRequest;
    m.features.secrets = true;
    if (!m.secrets.some((x) => x.id === r.id)) m.secrets.push(r);
    // Title and label only: never anything the user typed.
    ctx.notify(`${r.agentName || 'A bot'} needs a secret`, `${r.label || r.name}${r.reason ? `: ${r.reason}` : ''}`, true);
    return true;
  }
  if (e.type === 'secret_request_resolved') {
    m.secrets = m.secrets.filter((x) => x.id !== e.id);
    m.dismissedSecrets.delete(e.id);
    // Someone else (the web app, a timeout) answered: take the prompt away so a late value isn't typed into nothing.
    const i = m.overlays.findIndex((o) => o.kind === 'form' && o.tag === `secret:${e.id}`);
    if (i >= 0) { m.overlays.splice(i, 1); toast(m, `That secret request was ${e.status === 'saved' ? 'answered elsewhere' : e.status}.`, 'info'); }
    return true;
  }
  return false;
}

export function pendingSecretsForThread(m: Model, agentId: string, th: string): SecretRequest[] {
  if (!m.features.secrets) return [];
  return m.secrets.filter((r) =>
    r.agentId === agentId &&
    (r.parentThreadId ? r.parentThreadId === th : (r.threadId ? r.threadId === th : th === thread(agentId)))
  );
}

export function pendingSecretForOpen(m: Model): SecretRequest | null {
  if (!m.openId || m.view !== 'chat' || !m.features.secrets) return null;
  const th = activeThread(m);
  if (!th) return null;
  return pendingSecretsForThread(m, m.openId, th).find((r) => !m.dismissedSecrets.has(r.id)) ?? null;
}

/** The masked prompt. `hint` says where the value goes; the value itself is never shown. */
export function answerSecret(m: Model, r: SecretRequest, ctx: Ctx) {
  const ctxParts = cardContextParts(r, viaLabel(r));
  const ctxSuffix = ctxParts.length ? ` [${ctxParts.join(' · ')}]` : '';
  const title = `${r.agentName || 'A bot'} asks for ${r.label || r.name}${ctxSuffix}`;
  const hint = [ctxParts.length ? ctxParts.join(' · ') : '', r.origin ? `only sent to ${r.origin}` : '', 'stored on the server, the bot never sees it'].filter(Boolean).join(' · ');
  form(m, title, [field('value', r.label || r.name, '', { mask: true, hint, placeholder: r.reason || '' })], (vals) => {
    const value = (vals.value ?? '').replace(/[\r\n]/g, '');
    const top = m.overlays[m.overlays.length - 1];
    if (!value) { if (top?.kind === 'form') top.error = 'Type the value, or press esc and decline with x.'; return; }
    const i = m.overlays.findIndex((o) => o.kind === 'form' && o.tag === `secret:${r.id}`);
    if (i >= 0) m.overlays.splice(i, 1);
    m.secrets = m.secrets.filter((x) => x.id !== r.id);
    run(ctx, ctx.api.answerSecret(r.id, { value }), (m) => toast(m, `Saved ${r.name} for ${r.agentName || 'the bot'}. It never sees the value.`, 'ok'), (m, e) => {
      if (e instanceof ApiError && e.status === 409) toast(m, 'That request is no longer waiting.', 'info');
      else { toast(m, `Couldn't save the secret: ${errText(e)}`, 'error'); loadSecrets(m, ctx); }
    });
  }, 'save');
  const o = m.overlays[m.overlays.length - 1];
  if (o?.kind === 'form') o.tag = `secret:${r.id}`;
}

export function declineSecret(m: Model, r: SecretRequest, ctx: Ctx, opts?: { silent?: boolean }) {
  m.secrets = m.secrets.filter((x) => x.id !== r.id);
  m.dismissedSecrets.delete(r.id);
  const i = m.overlays.findIndex((o) => o.kind === 'form' && o.tag === `secret:${r.id}`);
  if (i >= 0) m.overlays.splice(i, 1);
  run(ctx, ctx.api.answerSecret(r.id, { decline: true }), (m) => {
    if (!opts?.silent) toast(m, `Declined. ${r.agentName || 'The bot'} is told you said no.`, 'info');
  }, (m, e) => {
    if (e instanceof ApiError && e.status === 409) {
      if (!opts?.silent) toast(m, 'That request is no longer waiting.', 'info');
    } else {
      toast(m, `Couldn't decline: ${errText(e)}`, 'error');
      loadSecrets(m, ctx);
    }
  });
}

/** `S` anywhere: the open chat's request first, then open bot's, else the oldest request. */
export function answerFirstSecret(m: Model, ctx: Ctx) {
  const r = pendingSecretForOpen(m) ?? (m.openId ? m.secrets.find((x) => x.agentId === m.openId) : undefined) ?? m.secrets[0];
  if (!r) { toast(m, 'No bot is waiting for a secret.', 'info'); return; }
  answerSecret(m, r, ctx);
}
