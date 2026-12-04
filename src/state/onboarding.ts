/**
 * First-run setup (Maestro docs/ONBOARDING.md) as a terminal flow: when the server says `needed`, offer "Set up now" or
 * "Skip", then one form (name, time zone, style, about you, first bot). Esc leaves it for the next launch.
 * `MAESTRO_ONBOARDING=off` on the server turns it off (needed stays false).
 */
import { ApiError } from '../api/client.js';
import type { OnboardingBody } from '../api/types.js';
import type { Model } from './model.js';
import { errText, field, form, openAgent, run, toast, loadAll, type Ctx } from './update.js';

export const STYLES = ['concise', 'balanced', 'detailed'] as const;
export const validZone = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };
export const localZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };

/** After connecting: ask the server. Only when nothing else is on screen (the provider picker, a dialog). */
export function checkOnboarding(m: Model, ctx: Ctx) {
  if (m.onboardingAsked) return;
  run(ctx, ctx.api.onboarding(), (m, s) => {
    if (!s?.needed || m.onboardingAsked || m.overlays.length) return;
    m.onboardingAsked = true;
    m.overlays.push({ kind: 'picker', title: 'Welcome to Maestro: set up now?', idx: 0, note: 'A minute: your name, time zone and how you like answers. esc asks again next time.',
      items: [{ label: 'Set up now', value: 'now' }, { label: 'Skip', hint: 'change nothing', value: 'skip' }],
      pick: (v) => { if (v === 'skip') skipOnboarding(m, ctx); else onboardingForm(m, ctx); } });
  }, () => {});
}

export function skipOnboarding(m: Model, ctx: Ctx) {
  run(ctx, ctx.api.skipOnboarding(), (m) => toast(m, 'Skipped. Settings has "Run setup again" on the web app.', 'info'), (m, e) => toast(m, e instanceof ApiError && e.status === 409 ? 'Already set up.' : `Couldn't skip: ${errText(e)}`, e instanceof ApiError && e.status === 409 ? 'info' : 'error'));
}

export function onboardingForm(m: Model, ctx: Ctx) {
  form(m, 'Set up Maestro', [
    field('name', 'Your name', '', { hint: 'optional · bots address you by it' }),
    field('timezone', 'Time zone', localZone(), { hint: 'IANA name, e.g. Europe/London' }),
    field('style', 'Answer style', 'balanced', { hint: STYLES.join(' · ') }),
    field('about', 'About you', '', { multiline: true, hint: 'optional · ^j new line' }),
    field('botName', 'First bot name', '', { hint: 'optional' }),
  ], (v) => {
    const top = m.overlays[m.overlays.length - 1];
    const err = (t: string) => { if (top?.kind === 'form') top.error = t; };
    const tz = v.timezone.trim(); const style = (v.style.trim() || 'balanced').toLowerCase();
    if (tz && !validZone(tz)) return err(`"${tz}" is not a time zone (try Europe/London).`);
    if (!(STYLES as readonly string[]).includes(style)) return err(`Style is one of: ${STYLES.join(', ')}.`);
    const body: OnboardingBody = { ...(v.name.trim() ? { name: v.name.trim() } : {}), ...(tz ? { timezone: tz } : {}), style: style as OnboardingBody['style'], ...(v.about.trim() ? { about: v.about.trim() } : {}), ...(v.botName.trim() ? { botName: v.botName.trim() } : {}) };
    run(ctx, ctx.api.completeOnboarding(body), (m, r: any) => {
      const i = m.overlays.findIndex((o) => o.kind === 'form' && o.title === 'Set up Maestro'); if (i >= 0) m.overlays.splice(i, 1);
      toast(m, 'All set.', 'ok');
      loadAll(m, ctx);
      const id = r?.agentId ?? r?.agent?.id; if (typeof id === 'string') openAgent(m, id, ctx);
    }, (m, e) => {
      if (e instanceof ApiError && e.status === 409) { const i = m.overlays.findIndex((o) => o.kind === 'form' && o.title === 'Set up Maestro'); if (i >= 0) m.overlays.splice(i, 1); toast(m, 'Already set up.', 'info'); }
      else err(errText(e));
    });
  }, 'finish');
}
