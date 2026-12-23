/**
 * Management screens that used to be web-only: approval policy and rules, stored secrets, MCP servers.
 * Each is an `admin` list (rows + keys); forms and pickers come from update.ts. Values typed into secret fields
 * are write-only here too: shown as dots, sent in the request body, never echoed.
 */
import { adminOverlay, loadRows, openAdmin } from './admin.js';
import { activeThread, type AdminRow, type Model } from './model.js';
import { agentById, confirm, errText, field, form, run, toast, type Ctx } from './update.js';
import { installedImportAvailable, openInstalledImport } from './installed-import.js';
import { loadPolicy } from './approvals.js';
import { ago } from '../ui/format.js';
import { overlayScrollMax } from '../ui/overlays.js';

export { pickMemoryEmbeddings, editUpkeepHelperModel } from './memory-ops.js';

export const oldServer = (m: Model, what: string) => toast(m, `This server has no ${what}. Update Maestro.`, 'info');
const formError = (m: Model, text: string) => { const top = m.overlays[m.overlays.length - 1]; if (top?.kind === 'form') top.error = text; };
const closeForm = (m: Model) => { m.overlays.pop(); };
export function picker(m: Model, title: string, items: { label: string; hint?: string; value: string }[], pick: (v: string) => void, note?: string) {
  m.overlays.push({ kind: 'picker', title, items, idx: 0, pick, note });
}
export const yes = (v: string, dflt = false) => { const t = v.trim().toLowerCase(); return t ? ['y', 'yes', 'true', '1', 'on'].includes(t) : dflt; };

// ---------------------------------------------------------------------------------------------------------
// Approval policy: level, custom grid, always-ask switches, rules
// ---------------------------------------------------------------------------------------------------------
const EFFECTS = ['allow', 'ask', 'deny'] as const;

export function openPolicy(m: Model, ctx: Ctx) {
  if (!m.features.approvalPolicy) return oldServer(m, 'approval levels');
  openAdmin(m, ctx, {
    screen: 'policy', title: 'Approval policy', on: ['approval_policy_changed', 'approval_rules_changed'],
    keys: [
      { keys: ['enter', 'space'], label: 'enter change', needsRow: true, run: (m, ctx, row) => policyAct(m, ctx, row!) },
      { keys: ['n'], label: 'n new rule', run: (m, ctx) => ruleForm(m, ctx) },
      { keys: ['d', 'delete'], label: 'd delete rule', needsRow: true, run: (m, ctx, row) => { if (row!.id.startsWith('rule:')) deleteRule(m, ctx, row!.data); else toast(m, 'Select a rule to delete it.', 'info'); } },
    ],
    reload: (m, ctx, a) => loadRows(m, ctx, a, Promise.all([ctx.api.approvalOptions(), ctx.api.approvalRules()]), ([p, rules]) => policyRows(m, p, rules)),
  });
}

function policyRows(m: Model, p: any, rules: any[]): { rows: AdminRow[]; head: string[] } {
  const g = p?.global ?? {};
  const levels: { id: string; label: string }[] = p?.options?.levels ?? [];
  const level = g.level ?? 'inherit';
  const rows: AdminRow[] = [{ id: 'level', label: `Level: ${levels.find((l) => l.id === level)?.label ?? level}`, detail: 'enter changes it (saved at once)', data: { levels, level } }];
  if (level === 'custom') for (const r of (p?.options?.risks ?? []) as string[]) rows.push({ id: `risk:${r}`, label: `${r}: ${g.custom?.[r] ?? 'ask'}`, detail: 'enter cycles allow → ask → deny', data: { risk: r, now: g.custom?.[r] ?? 'ask', custom: g.custom ?? {} } });
  const off: string[] = g.alwaysAskOff ?? [];
  for (const k of (p?.options?.alwaysAsk ?? []) as { id: string; label: string; locked: boolean }[]) rows.push({ id: `ask:${k.id}`, label: `Always ask: ${k.label}`, checked: k.locked || !off.includes(k.id), detail: k.locked ? 'locked on' : 'enter switches', tone: k.locked ? 'dim' : undefined, data: { ...k, off } });
  for (const r of rules) rows.push({ id: `rule:${r.id}`, label: `${r.effect === 'allow' ? 'allow' : 'deny'} ${r.tool}${r.target ? ` ${r.target}` : ''}`, tone: r.effect === 'allow' ? 'ok' : 'err', detail: `${r.agentId ? agentById(m, r.agentId)?.name ?? 'one bot' : 'all bots'}${r.text ? ` · ${r.text}` : ''}`, data: r });
  return { rows, head: [`Global default. Per bot and per chat levels: palette → "Approval level for this bot / chat". ${rules.length} rule${rules.length === 1 ? '' : 's'}.`] };
}

function policyAct(m: Model, ctx: Ctx, row: AdminRow) {
  const save = (body: Record<string, unknown>) => run(ctx, ctx.api.putApprovalPolicy({ scope: 'global', ...body }), (m) => { toast(m, 'Saved.', 'ok'); adminOverlay(m, 'policy')?.reload?.(m, ctx, adminOverlay(m, 'policy')!); }, (m, e) => toast(m, `Couldn't save: ${errText(e)}`, 'error'));
  if (row.id === 'level') picker(m, 'Approval level (all bots)', row.data.levels.map((l: any) => ({ label: l.label, value: l.id, hint: l.id === row.data.level ? 'current' : undefined })), (v) => save({ level: v }));
  else if (row.id.startsWith('risk:')) save({ custom: { ...row.data.custom, [row.data.risk]: EFFECTS[(EFFECTS.indexOf(row.data.now) + 1) % 3] } });
  else if (row.id.startsWith('ask:')) {
    if (row.data.locked) { toast(m, 'This one always asks; it cannot be switched off.', 'info'); return; }
    const off: string[] = row.data.off.includes(row.data.id) ? row.data.off.filter((x: string) => x !== row.data.id) : [...row.data.off, row.data.id];
    save({ alwaysAskOff: off });
  } else if (row.id.startsWith('rule:')) toast(m, 'd deletes this rule.', 'info');
}

function ruleForm(m: Model, ctx: Ctx) {
  form(m, 'New approval rule', [
    field('effect', 'Effect', 'allow', { hint: 'allow · deny' }),
    field('tool', 'Tool', '', { placeholder: 'shell, write_file, github__create_issue…' }),
    field('target', 'Target', '', { hint: 'optional: a command prefix, path or host', placeholder: 'npm test' }),
    field('bot', 'Bot', '', { hint: 'optional: one bot by name, empty = all bots' }),
    field('text', 'Note', '', { hint: 'optional' }),
  ], (v) => {
    const effect = v.effect.trim().toLowerCase(); const tool = v.tool.trim();
    if (effect !== 'allow' && effect !== 'deny') return formError(m, 'Effect is allow or deny.');
    if (!tool) return formError(m, 'A tool name is needed.');
    let agentId: string | null = null;
    if (v.bot.trim()) { const hit = m.agents.filter((a) => a.name.toLowerCase() === v.bot.trim().toLowerCase()); if (hit.length !== 1) return formError(m, `No single bot is called "${v.bot.trim()}".`); agentId = hit[0].id; }
    closeForm(m);
    run(ctx, ctx.api.addApprovalRule({ effect, tool, target: v.target.trim(), text: v.text.trim(), agentId }), (m) => toast(m, 'Rule added.', 'ok'), (m, e) => toast(m, `Couldn't add the rule: ${errText(e)}`, 'error'));
  }, 'add');
}

function deleteRule(m: Model, ctx: Ctx, r: any) {
  confirm(m, 'Delete this rule?', `${r.effect} ${r.tool}${r.target ? ` ${r.target}` : ''}`, () => run(ctx, ctx.api.deleteApprovalRule(r.id), (m) => toast(m, 'Rule deleted.', 'ok'), (m, e) => toast(m, `Couldn't delete: ${errText(e)}`, 'error')), true);
}

/** Per-bot and per-chat level (null = same as Settings / the bot). */
export function pickLevel(m: Model, ctx: Ctx, scope: 'agent' | 'chat') {
  if (!m.features.approvalPolicy) return oldServer(m, 'approval levels');
  const a = m.openId ? agentById(m, m.openId) : null;
  if (!a) { toast(m, 'Open a bot first.', 'info'); return; }
  const id = scope === 'agent' ? a.id : (activeThread(m, a.id) ?? `agent:${a.id}`);
  const items = [{ label: scope === 'agent' ? 'Same as Settings' : 'Same as the bot', value: '', hint: 'clear the override' }, ...['inherit', 'autonomous', 'balanced', 'cautious', 'custom'].map((l) => ({ label: l[0].toUpperCase() + l.slice(1), value: l }))];
  picker(m, `Approval level for ${scope === 'agent' ? a.name : `this chat with ${a.name}`}`, items, (v) => run(ctx, ctx.api.putApprovalPolicy({ scope, id, level: v || null }), (m) => { toast(m, v ? `Level set to ${v}.` : 'Override cleared.', 'ok'); loadPolicy(m, ctx, a.id); }, (m, e) => toast(m, `Couldn't save: ${errText(e)}`, 'error')), `Now: ${m.policy[a.id] ?? 'unknown'}`);
}

// ---------------------------------------------------------------------------------------------------------
// Stored secrets (names and origins only; a value can't be read back)
// ---------------------------------------------------------------------------------------------------------
export function openSecretsList(m: Model, ctx: Ctx) {
  openAdmin(m, ctx, {
    screen: 'secrets', title: 'Stored secrets (values are never shown)', on: ['secrets_changed'], empty: 'No bot has saved a secret.',
    keys: [{ keys: ['d', 'delete', 'x'], label: 'd delete', needsRow: true, run: (m, ctx, row) => confirm(m, `Delete ${row!.data.name}?`, `${row!.data.agentName ?? 'The bot'} loses ${row!.data.name}. It asks again if it needs it.`, () => run(ctx, ctx.api.deleteBotSecret(row!.data.agentId, row!.data.name), (m) => { toast(m, 'Deleted.', 'ok'); adminOverlay(m, 'secrets')?.reload?.(m, ctx, adminOverlay(m, 'secrets')!); }, (m, e) => toast(m, `Couldn't delete: ${errText(e)}`, 'error')), true) }],
    reload: (m, ctx, a) => loadRows(m, ctx, a, ctx.api.botSecrets(), (l) => ({ rows: (Array.isArray(l) ? l : []).map((s) => ({ id: `${s.agentId}/${s.name}`, label: `${s.agentName ?? agentById(m, s.agentId)?.name ?? 'a bot'} · ${s.name}`, detail: `${s.label ?? ''}${s.origin ? ` · ${s.origin}` : ''}${s.savedAt ? ` · saved ${ago(s.savedAt, m.now)}` : ''}`, data: s })) })),
  });
}

// ---------------------------------------------------------------------------------------------------------
// MCP servers
// ---------------------------------------------------------------------------------------------------------
const stateTone = (s: string) => (s === 'ready' ? 'ok' : s === 'error' || s === 'needs_auth' ? 'err' : s === 'disabled' || s === 'stopped' ? 'dim' : 'warn') as AdminRow['tone'];

export function openMcp(m: Model, ctx: Ctx) {
  openAdmin(m, ctx, {
    screen: 'mcp', title: 'MCP servers', on: ['mcp_server', 'mcp_changed'], empty: 'No MCP servers. n adds one, i imports a Cursor / Claude config.',
    keys: [
      { keys: ['enter'], label: 'enter tools', needsRow: true, run: (m, ctx, row) => openMcpTools(m, ctx, row!.data.id) },
      { keys: ['n'], label: 'n new', run: (m, ctx) => mcpForm(m, ctx) },
      { keys: ['e'], label: 'e edit', needsRow: true, run: (m, ctx, row) => mcpForm(m, ctx, row!.data) },
      { keys: ['t', 'space'], label: 't on/off', needsRow: true, run: (m, ctx, row) => run(ctx, ctx.api.patchMcp(row!.data.id, { enabled: !row!.data.enabled }), (m) => toast(m, row!.data.enabled ? 'Switched off.' : 'Switched on.', 'ok'), (m, e) => toast(m, errText(e), 'error')) },
      { keys: ['R'], label: 'R test (restart)', needsRow: true, run: (m, ctx, row) => { toast(m, `Restarting ${row!.data.name}…`, 'info'); run(ctx, ctx.api.restartMcp(row!.data.id), (m, s) => { const st = s?.status ?? {}; toast(m, `${row!.data.name}: ${st.state ?? 'unknown'}${st.detail ? ` (${st.detail})` : ''}${s?.tools ? ` · ${s.tools.length} tools` : ''}`, st.state === 'ready' ? 'ok' : 'error'); }, (m, e) => toast(m, `Restart failed: ${errText(e)}`, 'error')); } },
      { keys: ['l'], label: 'l logs', needsRow: true, run(m, ctx, row) {
        const log = { kind: 'detail' as const, title: `${row!.data.name}: log`, text: 'Loading…', scroll: 0 };
        m.overlays.push(log);
        run(ctx, ctx.api.mcpLogs(row!.id), (m, r) => {
          if (m.overlays.at(-1) !== log) return;
          log.text = r?.log || '(empty)';
          log.scroll = overlayScrollMax(m, log);
        }, (_, e) => { log.text = errText(e); });
      } },
      { keys: ['o'], label: 'o sign in', needsRow: true, run: (m, ctx, row) => run(ctx, ctx.api.mcpOauthStart(row!.data.id), async (m, r) => { toast(m, 'Opening the sign-in page…', 'info'); try { await ctx.openUrl(r.authorizeUrl); } catch { m.overlays.push({ kind: 'detail', title: 'Sign in', text: `Open this link in a browser that can reach the server:\n\n${r.authorizeUrl}`, scroll: 0 }); } }, (m, e) => toast(m, errText(e), 'error')) },
      { keys: ['O'], label: '', needsRow: true, run: (m, ctx, row) => run(ctx, ctx.api.mcpOauthDisconnect(row!.data.id), (m) => toast(m, 'Signed out.', 'ok'), (m, e) => toast(m, errText(e), 'error')) },
      { keys: ['i'], label: 'i import', run: (m, ctx) => installedImportAvailable(m)
        ? m.overlays.push({ kind: 'picker', title: 'Import MCP servers and skills', idx: 0, items: [
          { label: 'Scan installed tools (Claude/Cursor/Codex)', value: 'scan', hint: 'preview, then confirm' },
          { label: 'Paste JSON or a file path', value: 'json', hint: 'existing import' },
        ], pick: (v) => { m.overlays.pop(); if (v === 'scan') openInstalledImport(m, ctx); else mcpImport(m, ctx); } })
        : mcpImport(m, ctx) },
      { keys: ['s'], label: 's scan', run: (m, ctx) => openInstalledImport(m, ctx) },
      { keys: ['d', 'delete'], label: 'd delete', needsRow: true, run: (m, ctx, row) => confirm(m, `Delete ${row!.data.name}?`, 'It stops, and its saved keys are deleted.', () => run(ctx, ctx.api.deleteMcp(row!.data.id), (m) => toast(m, 'Deleted.', 'ok'), (m, e) => toast(m, errText(e), 'error')), true) },
    ],
    reload: (m, ctx, a) => loadRows(m, ctx, a, ctx.api.mcpServers(), (l) => ({ rows: l.map((s) => mcpRow(m, s)) })),
  });
}
function mcpRow(m: Model, s: any): AdminRow {
  const st = s.status ?? {}; const tools: any[] = s.tools ?? [];
  return { id: s.id, label: `${s.enabled ? '' : '(off) '}${s.name}`, tone: stateTone(s.enabled ? st.state : 'disabled'), data: s,
    detail: `${s.transport} · ${st.state ?? '?'}${st.detail ? ` (${st.detail})` : ''} · ${tools.filter((t) => t.enabled).length}/${tools.length} tools · ${s.agentId ? agentById(m, s.agentId)?.name ?? 'one bot' : 'all bots'}${s.auth === 'oauth' ? ` · ${s.oauth?.connected ? 'signed in' : 'not signed in'}` : ''}` };
}

function openMcpTools(m: Model, ctx: Ctx, id: string) {
  const POL = ['inherit', 'ask', 'auto'];
  openAdmin(m, ctx, {
    screen: `mcp-tools:${id}`, title: 'MCP tools', on: ['mcp_server', 'mcp_changed'], empty: 'This server exposes no tools yet (is it ready?).',
    keys: [
      { keys: ['space', 'enter'], label: 'space on/off', needsRow: true, run: (m, ctx, row) => run(ctx, ctx.api.patchMcpTools(id, [{ name: row!.data.name, enabled: !row!.data.enabled }]), undefined, (m, e) => toast(m, errText(e), 'error')) },
      { keys: ['p'], label: 'p mode', needsRow: true, run: (m, ctx, row) => run(ctx, ctx.api.patchMcpTools(id, [{ name: row!.data.name, policy: POL[(POL.indexOf(row!.data.policy ?? 'inherit') + 1) % 3] }]), (m) => toast(m, 'Mode changed.', 'ok'), (m, e) => toast(m, errText(e), 'error')) },
      { keys: ['a'], label: 'a all on', run: (m, ctx, _r, a) => run(ctx, ctx.api.patchMcpTools(id, a.rows.map((r) => ({ name: r.data.name, enabled: true }))), undefined, (m, e) => toast(m, errText(e), 'error')) },
      { keys: ['A'], label: '', run: (m, ctx, _r, a) => run(ctx, ctx.api.patchMcpTools(id, a.rows.map((r) => ({ name: r.data.name, enabled: false }))), undefined, (m, e) => toast(m, errText(e), 'error')) },
    ],
    reload: (m, ctx, a) => loadRows(m, ctx, a, ctx.api.mcpServers(), (l) => { const s = l.find((x) => x.id === id); a.title = `${s?.name ?? 'MCP'}: tools (default mode: ${s?.defaultPolicy ?? 'ask'})`; return { rows: ((s?.tools ?? []) as any[]).map((t) => ({ id: t.name, label: t.exposedName ?? t.name, checked: !!t.enabled, tone: t.present === false ? 'dim' : undefined, detail: `${t.policy ?? 'inherit'} → ${t.effectivePolicy ?? '?'}${t.annotations?.readOnlyHint ? ' · read-only' : ''}${t.annotations?.destructiveHint ? ' · destructive' : ''}${t.title ? ` · ${t.title}` : ''}`, data: t })) }; }),
  });
}

/** `a b "c d"` → ['a','b','c d'] */
export function splitArgs(s: string): string[] {
  const out: string[] = []; const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g; let x: RegExpExecArray | null;
  while ((x = re.exec(s))) out.push(x[1] !== undefined ? x[1].replace(/\\(.)/g, '$1') : x[2] !== undefined ? x[2] : x[3]);
  return out;
}
/** Lines `NAME=value`; a leading `*` marks a secret (write-only). `*NAME=` with no value keeps the saved one. */
export function parseKv(text: string): { name: string; value?: string; secret?: boolean }[] | string {
  const out: { name: string; value?: string; secret?: boolean }[] = [];
  for (const raw of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const secret = raw.startsWith('*'); const line = secret ? raw.slice(1) : raw; const i = line.indexOf('=');
    const name = (i < 0 ? line : line.slice(0, i)).trim(); const value = i < 0 ? '' : line.slice(i + 1);
    if (!name) return `Bad line: ${raw}`;
    out.push({ name, ...(value !== '' || !secret ? { value } : {}), ...(secret ? { secret: true } : {}) });
  }
  return out;
}
const kvText = (l: any[] | undefined) => (l ?? []).map((e) => (e.secret ? `*${e.name}=` : `${e.name}=${e.value ?? ''}`)).join('\n');

function mcpForm(m: Model, ctx: Ctx, s?: any) {
  const F = (k: string, label: string, v: string, more: Record<string, unknown> = {}) => field(k, label, v, more as any);
  form(m, s ? `Edit ${s.name}` : 'New MCP server', [
    F('name', 'Name', s?.name ?? '', { placeholder: 'github', hint: 'letters, digits, - and _' }),
    F('transport', 'Transport', s?.transport ?? 'stdio', { hint: 'stdio (a command) · http (a URL)' }),
    F('command', 'Command', s?.command ?? '', { hint: 'stdio only', placeholder: 'npx' }),
    F('args', 'Arguments', (s?.args ?? []).map((a: string) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' '), { hint: 'stdio only · quote with "" if needed', placeholder: '-y @modelcontextprotocol/server-github' }),
    F('cwd', 'Folder', s?.cwd ?? '', { hint: 'optional working directory' }),
    F('url', 'URL', s?.url ?? '', { hint: 'http only', placeholder: 'https://mcp.example.com/mcp' }),
    F('env', 'Environment', kvText(s?.env), { multiline: true, hint: 'NAME=value per line · *NAME=value is a secret (write-only)' }),
    F('headers', 'Headers', kvText(s?.headers), { multiline: true, hint: 'http only · same format' }),
    F('auth', 'Sign-in', s?.auth ?? 'none', { hint: 'none · bearer · oauth (http only)' }),
    F('bearer', 'Bearer token', '', { mask: true, hint: s?.bearerSet ? 'set: leave empty to keep, "-" to clear' : 'http + bearer only' }),
    F('oauthClientId', 'OAuth client id', s?.oauth?.clientId ?? '', { hint: 'oauth only · optional' }),
    F('oauthClientSecret', 'OAuth client secret', '', { mask: true, hint: s?.oauth?.clientSecretSet ? 'set: leave empty to keep' : 'optional' }),
    F('oauthScope', 'OAuth scope', s?.oauth?.scope ?? '', { hint: 'optional' }),
    F('bot', 'Bot', s?.agentId ? agentById(m, s.agentId)?.name ?? '' : '', { hint: 'empty = every bot, or one bot by name' }),
    F('defaultPolicy', 'Tool mode', s?.defaultPolicy ?? 'ask', { hint: 'ask · auto · auto_readonly' }),
    F('timeoutSec', 'Timeout (s)', String(s?.timeoutSec ?? 120)),
  ], (v) => {
    const name = v.name.trim(); const transport = v.transport.trim().toLowerCase();
    if (!name) return formError(m, 'A name is needed.');
    if (transport !== 'stdio' && transport !== 'http') return formError(m, 'Transport is stdio or http.');
    const env = parseKv(v.env); if (typeof env === 'string') return formError(m, env);
    const headers = parseKv(v.headers); if (typeof headers === 'string') return formError(m, headers);
    const auth = v.auth.trim().toLowerCase() || 'none';
    if (!['none', 'bearer', 'oauth'].includes(auth)) return formError(m, 'Sign-in is none, bearer or oauth.');
    const timeoutSec = Number(v.timeoutSec); if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) return formError(m, 'Timeout is a positive number of seconds.');
    let agentId: string | null = null;
    if (v.bot.trim()) { const hit = m.agents.filter((a) => a.name.toLowerCase() === v.bot.trim().toLowerCase()); if (hit.length !== 1) return formError(m, `No single bot is called "${v.bot.trim()}".`); agentId = hit[0].id; }
    const body: Record<string, unknown> = { name, transport, agentId, defaultPolicy: v.defaultPolicy.trim() || 'ask', timeoutSec, env, headers,
      ...(transport === 'stdio' ? { command: v.command.trim(), args: splitArgs(v.args), cwd: v.cwd.trim() || null } : { url: v.url.trim(), auth }) };
    if (transport === 'http' && auth === 'bearer') { if (v.bearer === '-') body.clearBearerToken = true; else if (v.bearer) body.bearerToken = v.bearer; }
    if (transport === 'http' && auth === 'oauth') { body.oauthClientId = v.oauthClientId.trim(); body.oauthScope = v.oauthScope.trim(); if (v.oauthClientSecret) body.oauthClientSecret = v.oauthClientSecret; }
    run(ctx, s ? ctx.api.patchMcp(s.id, body) : ctx.api.createMcp(body), (m, r) => { const i = m.overlays.findIndex((o) => o.kind === 'form'); if (i >= 0) m.overlays.splice(i, 1); toast(m, s ? 'Saved. It reconnects if the connection changed.' : `Added ${r?.name ?? name}. Connecting…`, 'ok'); }, (m, e) => formError(m, errText(e)));
  }, s ? 'save' : 'add');
}

function mcpImport(m: Model, ctx: Ctx) {
  form(m, 'Import MCP servers', [field('src', 'File or JSON', '', { multiline: true, hint: 'a path to mcp.json (Cursor, Claude, …) or paste the JSON · ^j new line' }), field('bot', 'Bot', '', { hint: 'empty = every bot' })], (v) => {
    const src = v.src.trim(); if (!src) return formError(m, 'Give a file path or paste the JSON.');
    run(ctx, src.startsWith('{') ? Promise.resolve(src) : ctx.readText(src.replace(/^['"]|['"]$/g, '')), (m, text) => {
      let agentId: string | undefined;
      if (v.bot.trim()) { const hit = m.agents.filter((a) => a.name.toLowerCase() === v.bot.trim().toLowerCase()); if (hit.length !== 1) return formError(m, `No single bot is called "${v.bot.trim()}".`); agentId = hit[0].id; }
      run(ctx, ctx.api.importMcp(text, { agentId, dryRun: true }), (m, pre) => {
        if (!pre.preview?.length && !pre.skipped?.length) return formError(m, 'No servers found in that JSON.');
        const lines = [...(pre.preview ?? []).map((p: any) => `+ ${p.name} (${p.transport}${p.command ? `: ${p.command} ${(p.args ?? []).join(' ')}` : p.url ? `: ${p.url}` : ''})${p.secretEnv || p.secretHeaders ? ` — ${(p.secretEnv ?? 0) + (p.secretHeaders ?? 0)} secret value(s) kept write-only` : ''}`), ...(pre.skipped ?? []).map((x: any) => `- ${x.name}: skipped (${x.reason})`)];
        confirm(m, `Import ${pre.preview?.length ?? 0} server(s)?`, lines.join('\n'), () => run(ctx, ctx.api.importMcp(text, { agentId }), (m, r) => { const i = m.overlays.findIndex((o) => o.kind === 'form'); if (i >= 0) m.overlays.splice(i, 1); toast(m, `Imported ${r.created?.length ?? 0}${r.skipped?.length ? `, skipped ${r.skipped.length}` : ''}.`, 'ok'); }, (m, e) => toast(m, `Import failed: ${errText(e)}`, 'error')));
      }, (m, e) => formError(m, errText(e)));
    }, (m, e) => formError(m, `Can't read that file: ${errText(e)}`));
  }, 'preview');
}
