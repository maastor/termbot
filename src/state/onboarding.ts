/**
 * First-run setup (Maestro docs/ONBOARDING.md) as a terminal flow: when the server says `needed`, offer "Set up now" or
 * "Skip", then one form. A daily brief needs a time, a specific bot and explicit confirmation.
 * `MAESTRO_ONBOARDING=off` suppresses the automatic prompt, not a manual rerun.
 */
import { ApiError, type SetupView } from '../api/client.js';
import type { OnboardingBody } from '../api/types.js';
import { loadRows, openAdmin } from './admin.js';
import type { Model, Overlay } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { confirm, enqueueWelcome, errText, field, form, mutate, openAgent, run, submitForm, toast, loadAll, type Ctx } from './update.js';

export const STYLES = ['concise', 'balanced', 'detailed'] as const;
export const validZone = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };
export const localZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };

type Choice = { id: string; name: string; title?: string };
const choices = (rows?: Choice[]): Choice[] => Array.isArray(rows)
  ? rows.filter(t => typeof t?.id === 'string' && t.id && typeof t.name === 'string' && t.name)
  : [];

/** Defer the prompt until the provider picker closes; never interrupt active user navigation. */
export function checkOnboarding(m: Model, ctx: Ctx) {
  if (m.onboardingAsked || m.welcomeBlocked) return;
  const current = claim(m, 'onboarding');
  const offer = (picker: Extract<Overlay, { kind: 'picker' }>) => {
    if (m.welcomeBlocked) return;
    m.onboardingAsked = true;
    enqueueWelcome(m, () => { if (current() && !m.welcomeBlocked) m.overlays.push(picker); });
  };
  run(whileCurrent(ctx, current), ctx.api.onboarding(), (m, s) => {
    if (s?.needed !== true || m.onboardingAsked || m.welcomeBlocked) return;
    const extras = choices(s.templates).length ? ' Optional first bot and daily brief.' : choices(s.agents).length ? ' Optional daily brief.' : '';
    const welcome: Extract<Overlay, { kind: 'picker' }> = {
      kind: 'picker', id: 'welcome-setup', title: 'Welcome to Maestro: set up now?', idx: 0,
      note: `Name, time zone and answer style.${extras} Tab moves between fields. Esc asks again next time.`,
      items: [{ label: 'Set up now', value: 'now' }, { label: 'Skip', hint: 'change nothing', value: 'skip' }],
      pick: v => {
        if (v === 'now') return onboardingForm(m, ctx, s);
        run(ctx, ctx.api.skipOnboarding(), m => toast(m, 'Skipped. Use ^k → Run setup again to return.', 'info'), (m, e) => {
          if (e instanceof ApiError && e.status === 409) return toast(m, 'Already set up.', 'info');
          toast(m, `Couldn't skip: ${errText(e)}`, 'error');
          offer(welcome);
        });
      },
    };
    offer(welcome);
  }, (m, e) => {
    if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return;
    offer({ kind: 'picker', id: 'welcome-setup-retry', title: 'Setup unavailable', note: errText(e), idx: 0,
      items: [{ label: 'Retry setup', value: 'retry' }, { label: 'Decide later', value: 'later' }],
      pick: v => { if (v === 'retry') { m.onboardingAsked = false; checkOnboarding(m, ctx); } },
    });
  });
}

function setupView(s: SetupView) {
  if (typeof s?.needed !== 'boolean' || typeof s.userMd !== 'string' || typeof s.timezone !== 'string'
    || !(s.status === null || s.status === 'done' || s.status === 'skipped')) {
    throw new Error('Incomplete setup status. Update Maestro.');
  }
  return s;
}

function unchanged(before: SetupView, latest: SetupView) {
  if (setupView(latest).status !== before.status || latest.timezone !== before.timezone || latest.userMd !== before.userMd) {
    throw new Error('Setup changed. Review it again before saving.');
  }
}

export function runSetupAgain(m: Model, ctx: Ctx) {
  const server = m.conn.url;
  openAdmin(m, ctx, {
    screen: 'run-setup', title: 'Run setup again',
    reload: (m, ctx, list) => loadRows(m, ctx, list, ctx.api.onboarding().then(setupView), state => ({
      head: [`Server: ${server}`, 'Existing bots, chats and routines stay in place.'],
      rows: [{ id: 'setup', label: `Setup: ${state.status ?? 'not completed'}`, detail: state.timezone, data: state }],
    })),
    keys: [{ keys: ['enter'], label: 'enter review', needsRow: true, run: (m, ctx, row, list) => {
      if (m.mutations.has(list.screen)) return toast(m, 'Checking setup. Wait for confirmation.');
      const before: SetupView = row!.data;
      const active = () => {
        const top = m.overlays.at(-1);
        return top?.kind === 'admin' && top.a === list && m.conn.url === server && ctx.current?.() !== false;
      };
      const effect = before.status ? 'Clear the server’s setup decision now. Esc after reset will not undo it.' : 'Open the unfinished setup form.';
      confirm(m, 'Run setup again?', `${server}\n${effect} Finishing replaces the setup section of shared USER.md. Existing routines keep running.`, () => {
        if (!active()) return;
        mutate(m, whileCurrent(ctx, active), list.screen, async () => {
          const latest = await ctx.api.onboarding();
          unchanged(before, latest);
          if (!before.status) return latest;
          if (!active() || m.conn.state !== 'online') throw new Error('Server changed. Review setup again.');
          const reset = setupView(await ctx.api.resetOnboarding());
          // Existing conversations suppress the automatic prompt even after a successful reset.
          if (reset.status !== null) throw new Error('Maestro did not confirm the setup reset.');
          return reset;
        }, (m, state) => {
          claim(m, 'onboarding');
          m.onboardingAsked = true;
          m.overlays.pop();
          onboardingForm(m, ctx, state, true);
        }, (m, e) => {
          list.reload?.(m, ctx, list);
          toast(m, e instanceof ApiError && (e.status === 404 || e.status === 405) ? 'Setup reset unavailable. Update Maestro.' : errText(e), 'error');
        });
      }, true);
    } }],
  });
}

function onboardingForm(m: Model, ctx: Ctx, state: SetupView, manual = false) {
  const templates = choices(state.templates), bots = choices(state.agents);
  const server = m.conn.url;
  const previous = typeof state.userMd === 'string' && state.userMd.match(/<!-- onboarding:start -->([\s\S]*?)<!-- onboarding:end -->/)?.[1].trim();
  const review = manual || !!previous;
  let uncertain = false;
  form(m, 'Set up Maestro', [
    field('name', 'Your name', '', { hint: 'optional · bots address you by it' }),
    field('timezone', 'Time zone', typeof state.timezone === 'string' && state.timezone || localZone(), { hint: 'server-wide · e.g. Europe/London' }),
    field('style', 'Answer style', 'balanced', { hint: STYLES.join(' · ') }),
    field('about', 'About you', '', { multiline: true, hint: 'optional · ^j new line' }),
    ...(templates.length ? [field('botName', 'First bot name', '', { hint: 'name or + for template default · blank skips' })] : []),
    ...(templates.length || bots.length ? [
      field('time', 'Daily brief', '', { hint: 'HH:MM · blank adds no routine' }),
      field('prompt', 'Brief prompt', '', { hint: 'optional · blank uses the default' }),
    ] : []),
  ], (v) => {
    const top = m.overlays[m.overlays.length - 1];
    const err = (t: string) => { if (top?.kind === 'form') top.error = t; };
    const tz = v.timezone.trim(); const style = (v.style.trim() || 'balanced').toLowerCase();
    if (tz && !validZone(tz)) return err(`"${tz}" is not a time zone (try Europe/London).`);
    if (!(STYLES as readonly string[]).includes(style)) return err(`Style is one of: ${STYLES.join(', ')}.`);
    const botName = v.botName?.trim(), time = v.time?.trim(), prompt = v.prompt?.trim();
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return err('Use a daily brief time from 00:00 to 23:59.');
    if (time && !tz) return err('Set a time zone for the daily brief.');
    if (time && !botName && !bots.length) return err('Choose a first bot to schedule a daily brief.');
    if (prompt && !time) return err('Enter a daily brief time or clear the brief prompt.');
    if (prompt && prompt.length > 2000) return err('Use at most 2,000 characters for the brief prompt.');
    const finish = (choice?: Choice) => {
      if (m.overlays.at(-1) !== top) return;
      const template = botName && choice ? choice.id : undefined;
      const body: OnboardingBody = {
        ...(v.name.trim() ? { name: v.name.trim() } : {}),
        ...(tz ? { timezone: tz } : {}),
        style: style as OnboardingBody['style'],
        ...(v.about.trim() ? { about: v.about.trim() } : {}),
        ...(template ? { template, ...(botName === '+' ? {} : { botName }) } : {}),
        ...(time && choice ? { brief: { time, ...(prompt ? { prompt } : {}), ...(!template ? { agentId: choice.id } : {}) } } : {}),
      };
      const save = () => submitForm(m, ctx, async () => {
        if (review || uncertain) unchanged(state, await ctx.api.onboarding());
        if (m.conn.url !== server || ctx.current?.() === false || m.overlays.at(-1) !== top || m.conn.state !== 'online') {
          throw new Error('Server changed. Review setup again.');
        }
        const r = await ctx.api.completeOnboarding(body);
        const legacyReceipt = !review && r?.status === undefined && r?.ok === true;
        if (r?.status !== 'done' && !legacyReceipt) throw new Error('Maestro did not confirm setup. Check setup before retrying.');
        return r;
      }, (m, r) => {
        const id = r?.agentId ?? r?.agent?.id;
        loadAll(m, ctx);
        if (template && !id) return toast(m, 'Setup saved. Maestro did not confirm bot creation.', 'error');
        if (template && id) openAgent(m, id, ctx);
        if (time && !r.routineId) return toast(m, 'Setup saved. Maestro did not confirm the daily brief.', 'error');
        toast(m, time ? `Daily brief scheduled for ${time} ${tz}.` : 'All set.', 'ok');
      }, (m, e) => {
        if (e instanceof ApiError && e.status === 409) { m.overlays.pop(); toast(m, 'Already set up.', 'info'); }
        else {
          uncertain = true;
          err(e instanceof ApiError && e.offline ? 'Setup unconfirmed. Check bots and routines before retrying.' : errText(e));
        }
      });
      if (!review && !time) return save();
      const summary = review ? `${server}\nReplace the setup section of shared USER.md, including blank fields. Server time zone: ${tz || 'unchanged'}. Existing routines stay.\n` : '';
      let extra = 'No new bot or routine.';
      if (choice) {
        const target = template ? `new bot ${body.botName ?? choice.name} (${choice.name} template)` : `${choice.name} (${choice.id})`;
        extra = time ? `Add a daily brief at ${time} ${tz} for ${target} while Maestro is running. Manage it in 4 Routines.` : `Create ${target}.`;
      }
      const prior = previous ? `\nCurrent section to replace:\n${previous}` : '';
      confirm(m, time ? 'Schedule daily brief?' : 'Finish setup?', summary + extra + prior, save, true);
    };
    if (!botName && !time) return finish();
    const list = botName ? templates : bots;
    m.overlays.push({
      kind: 'picker', title: !botName ? 'Bot for the daily brief' : botName === '+' ? 'First bot template' : `Template for ${botName}`, idx: 0,
      items: list.map(t => ({ label: t.name, hint: t.title || t.id, value: t.id })),
      pick: id => { const selected = list.find(t => t.id === id); if (selected) finish(selected); },
    });
  }, review ? 'review' : 'finish');
}
