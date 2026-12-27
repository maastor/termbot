/** Curated MCP connector catalog overlay (GET /api/connectors/catalog, /api/connectors/catalog/:id, install via POST /api/mcp/servers). */
import { ApiError } from '../api/client.js';
import type {
  ConnectorCatalogResponse,
  ConnectorPreset,
  ConnectorRisk,
  ConnectorTransport,
  McpServerView,
} from '../api/types.js';
import { openAdmin } from './admin.js';
import { openMcp } from './manage.js';
import type { AdminRow, AdminState, Model, Overlay } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { agentById, confirm, errText, field, form, run, submitForm, toast, type Ctx } from './update.js';

export interface ConnectorsAdminState extends AdminState {
  filterTransport?: ConnectorTransport | null;
  filterRisk?: ConnectorRisk | null;
  scopeAgentId?: string | null;
  catalog?: ConnectorCatalogResponse;
  presets?: ConnectorPreset[];
  existingServers?: McpServerView[];
  unavailable?: boolean;
}

const TRANSPORT_CYCLE: (ConnectorTransport | null)[] = [null, 'stdio', 'http'];
const RISK_CYCLE: (ConnectorRisk | null)[] = [null, 'read', 'read-write'];
const UNAVAILABLE_HEAD = ['Connector catalog is not available on this Maestro server yet. Update Maestro to browse presets.'];
const UNAVAILABLE_EMPTY = 'Endpoint unavailable (GET /api/connectors/catalog).';
const UNAVAILABLE_TOAST = 'Connector catalog is not available on this Maestro server yet. Update Maestro.';

export const WRITE_APPROVAL_NOTE = 'Write actions (create/update/post) ask for your approval before they run; the default policy is ask.';
export const READ_APPROVAL_NOTE = 'Read-only preset; tool calls ask for approval according to the approval policy (any write asks).';

export function approvalNoteFor(preset: Pick<ConnectorPreset, 'risk' | 'defaultPolicy'>): string {
  if (preset.risk === 'read-write') return WRITE_APPROVAL_NOTE;
  return preset.defaultPolicy === 'ask'
    ? 'Read-only preset; tool calls still ask for your approval by default (policy: ask).'
    : READ_APPROVAL_NOTE;
}
const CONNECT_NO_SECRETS = 'This preset needs no token. Press i to install.';

const prefixSlug = (s: string) =>
  (s.replace(/[^A-Za-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '') || 'x')
    .slice(0, 20)
    .toLowerCase();

export function isConnectorsUnavailableError(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 405) return true;
  if (e.status === 503 && (e.code === 'unavailable' || e.code === 'http_503')) return true;
  if (e.status === 404 && e.code !== 'not_found') return true;
  return false;
}

/** Pick a non-colliding server name matching Maestro uniqueness and tool-prefix slug rules. */
export function nextPresetServerName(baseName: string, existingNames: string[]): string {
  const takenNames = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  const takenSlugs = new Set(existingNames.map((n) => prefixSlug(n)));
  const clean = baseName.trim().slice(0, 40) || 'connector';
  if (!takenNames.has(clean.toLowerCase()) && !takenSlugs.has(prefixSlug(clean))) return clean;
  for (let i = 2; i < 100; i++) {
    const suffix = `-${i}`;
    const candidate = `${clean.slice(0, 40 - suffix.length)}${suffix}`;
    if (!takenNames.has(candidate.toLowerCase()) && !takenSlugs.has(prefixSlug(candidate))) return candidate;
  }
  return `${clean.slice(0, 35)}-${Date.now().toString(36).slice(-4)}`;
}

function needsConnectSecret(preset: ConnectorPreset): boolean {
  return preset.requiredEnvKeys.length > 0 || preset.auth === 'bearer';
}

/** Build the POST /api/mcp/servers payload for a catalog preset without any plaintext secret values. */
export function buildPresetServerPayload(
  preset: ConnectorPreset,
  opts: { agentId?: string | null; existingNames?: string[]; name?: string } = {},
): Record<string, unknown> {
  const name = opts.name?.trim() || nextPresetServerName(preset.defaultServerName, opts.existingNames ?? []);
  const enabled = !needsConnectSecret(preset);
  const base = {
    name,
    agentId: opts.agentId || null,
    enabled,
    defaultPolicy: preset.defaultPolicy,
  };
  if (preset.transport === 'stdio') {
    return {
      ...base,
      transport: 'stdio',
      command: preset.command ?? '',
      args: [...(preset.args ?? [])],
      env: preset.requiredEnvKeys.map((key) => ({ name: key, secret: true })),
      auth: 'none',
    };
  }
  return {
    ...base,
    transport: 'http',
    url: preset.url ?? '',
    auth: preset.auth,
    headers: [],
    ...(preset.requiredEnvKeys.length
      ? { env: preset.requiredEnvKeys.map((key) => ({ name: key, secret: true })) }
      : {}),
  };
}

function serversForPreset(preset: ConnectorPreset, servers: McpServerView[]): McpServerView[] {
  const base = preset.defaultServerName.toLowerCase();
  return servers.filter((s) => {
    const name = s.name.toLowerCase();
    return name === base || name.startsWith(`${base}-`);
  });
}

/** Connection status of the installed server for a preset, or undefined when not installed. */
export function connectionStatus(preset: ConnectorPreset, servers: McpServerView[], agentId?: string | null): string | undefined {
  const matches = serversForPreset(preset, servers);
  const srv = matches.find((s) => (s.agentId ?? null) === (agentId ?? null)) ?? matches[0];
  if (!srv) return undefined;
  if (srv.enabled === false) return needsConnectSecret(preset) ? 'needs token (disabled)' : 'disabled';
  const st = srv.status?.state;
  return st === 'ready' || st === 'connected' ? 'connected' : st ?? 'enabled';
}

function statusFor(state: ConnectorsAdminState, preset: ConnectorPreset): string {
  return connectionStatus(preset, state.existingServers ?? [], state.scopeAgentId) ?? 'not installed';
}

/** Strip any occurrence of the secret from text before it reaches a toast, form error or log. */
export function redactSecret(text: string, secret: string): string {
  return secret ? text.split(secret).join('[redacted]') : text;
}

function installedCountForPreset(preset: ConnectorPreset, servers: McpServerView[]): number {
  const base = preset.defaultServerName.toLowerCase();
  return servers.filter((s) => {
    const name = s.name.toLowerCase();
    return name === base || name.startsWith(`${base}-`);
  }).length;
}

export function formatConnectorRow(preset: ConnectorPreset, opts: { installedCount?: number; status?: string } = {}): AdminRow {
  const tone: AdminRow['tone'] = preset.risk === 'read' ? 'ok' : 'warn';
  const authSummary = preset.auth === 'oauth'
    ? 'oauth'
    : preset.auth === 'bearer'
      ? 'bearer'
      : preset.requiredEnvKeys.length > 0
        ? `${preset.requiredEnvKeys.length} ${preset.requiredEnvKeys.length === 1 ? 'secret' : 'secrets'}`
        : preset.auth;
  const installedCount = opts.installedCount ?? 0;
  const installedBadge = installedCount > 1
    ? `installed (${installedCount})`
    : installedCount === 1
      ? 'installed'
      : '';
  const detail = [
    preset.transport,
    authSummary,
    preset.risk === 'read' ? 'read-only' : 'read-write',
    `policy: ${preset.defaultPolicy}`,
    installedBadge,
    installedBadge && opts.status ? opts.status : '',
  ].filter(Boolean).join(' · ');
  return {
    id: preset.id,
    label: preset.name,
    detail,
    tone,
    data: preset,
  };
}

export function formatConnectorDetail(
  preset: ConnectorPreset,
  opts: {
    catalogScopeNote?: string;
    scopeAgentName?: string;
    loading?: boolean;
    detailError?: string;
    status?: string;
  } = {},
): string {
  const lines: string[] = [
    `ID:              ${preset.id}`,
    `Name:            ${preset.name}`,
    `Server name:     ${preset.defaultServerName}`,
    `Transport:       ${preset.transport}`,
    ...(preset.transport === 'stdio'
      ? [`Command:         ${[preset.command ?? '', ...(preset.args ?? [])].filter(Boolean).join(' ')}`]
      : [`URL:             ${preset.url ?? ''}`]),
    `Auth:            ${preset.auth}`,
    `Risk:            ${preset.risk === 'read' ? 'read-only' : 'read-write'}`,
    `Default policy:  ${preset.defaultPolicy}`,
    `Install scope:   ${opts.scopeAgentName ? `bot: ${opts.scopeAgentName}` : 'all bots'}`,
    `Docs:            ${preset.docsUrl}`,
    ...(opts.status ? [`Status:          ${opts.status}`] : []),
  ];

  lines.push('', 'Description', `  ${preset.description}`);
  lines.push('', 'Risk summary', `  ${preset.riskSummary}`);
  lines.push(`  ${approvalNoteFor(preset)}`);

  if (preset.scopes.length) {
    lines.push('', 'Scopes', `  ${preset.scopes.join(', ')}`);
  }

  if (preset.requiredEnvKeys.length) {
    lines.push('', 'Required env secrets (names only)');
    for (const key of preset.requiredEnvKeys) {
      lines.push(`  - ${key} (write-only placeholder)`);
    }
    lines.push('  Installed disabled. Enter secret values in MCP servers (e edit) or Credential vaults before enabling.');
  }

  if (preset.auth === 'oauth') {
    lines.push(
      '',
      'OAuth sign-in',
      '  Installed enabled. Complete browser sign-in via MCP servers (o sign in) or POST /api/mcp/servers/:id/oauth/start.',
    );
  }

  if (preset.auth === 'bearer' && preset.requiredEnvKeys.length === 0) {
    lines.push(
      '',
      'Bearer token',
      '  Installed disabled. Press c to connect with a write-only API key, or edit in MCP servers (e edit) before enabling.',
    );
  }

  if (preset.authNote) {
    lines.push('', 'Auth note', `  ${preset.authNote}`);
  }

  const scopeNotes = [preset.scopeNote];
  if (opts.catalogScopeNote && opts.catalogScopeNote !== preset.scopeNote) {
    scopeNotes.push(opts.catalogScopeNote);
  }
  lines.push('', 'Scope note');
  for (const note of scopeNotes) {
    lines.push(`  ${note}`);
  }

  if (opts.loading) {
    lines.push('', 'Refreshing preset details…');
  } else if (opts.detailError) {
    lines.push('', `Detail refresh: ${opts.detailError}`);
  }

  return lines.join('\n');
}

function buildHead(m: Model, state: ConnectorsAdminState): string[] {
  const count = state.presets?.length ?? 0;
  const scopeName = state.scopeAgentId
    ? agentById(m, state.scopeAgentId)?.name ?? state.scopeAgentId
    : 'all bots';
  const transportLabel = state.filterTransport ?? 'all';
  const riskLabel = state.filterRisk ?? 'all';
  return [
    `Showing ${count} ${count === 1 ? 'preset' : 'presets'} · scope: ${scopeName} · transport: ${transportLabel} · risk: ${riskLabel}`,
    'enter inspect · i install · c connect · s scope · t transport · f risk · m mcp',
  ];
}

function setUnavailable(state: ConnectorsAdminState) {
  state.loading = false;
  state.unavailable = true;
  state.presets = [];
  state.rows = [];
  state.idx = 0;
  state.error = undefined;
  state.head = UNAVAILABLE_HEAD;
  state.empty = UNAVAILABLE_EMPTY;
}

export function openConnectors(
  m: Model,
  ctx: Ctx,
  opts: { transport?: ConnectorTransport | null; risk?: ConnectorRisk | null } = {},
) {
  openAdmin(m, ctx, {
    screen: 'connectors',
    title: 'Connector catalog',
    empty: 'No connector presets match the current filters.',
    on: ['mcp_changed', 'mcp_server', 'resync'],
    filterTransport: opts.transport ?? null,
    filterRisk: opts.risk ?? null,
    scopeAgentId: null,
    keys: [
      {
        keys: ['enter', 'd'],
        label: 'enter inspect',
        needsRow: true,
        run(m, ctx, row, admin) {
          const preset = row?.data as ConnectorPreset | undefined;
          if (!preset) return;
          const state = admin as ConnectorsAdminState;
          const scopeAgentName = state.scopeAgentId
            ? agentById(m, state.scopeAgentId)?.name ?? state.scopeAgentId
            : undefined;
          const catalogScopeNote = state.catalog?.scopeNote;
          const detailOverlay: Extract<Overlay, { kind: 'detail' }> = {
            kind: 'detail',
            title: `Connector · ${preset.name}`,
            text: formatConnectorDetail(preset, { status: statusFor(state, preset), catalogScopeNote, scopeAgentName, loading: true }),
            scroll: 0,
          };
          m.overlays.push(detailOverlay);
          const current = claim(state, 'detail');
          const owned = whileCurrent(ctx, () => current() && m.overlays.includes(detailOverlay));
          run(
            owned,
            ctx.api.connectorPreset(preset.id),
            (_m, detail) => {
              if (!current() || !m.overlays.includes(detailOverlay)) return;
              if (detail === null) {
                detailOverlay.text = formatConnectorDetail(preset, { status: statusFor(state, preset),
                  catalogScopeNote,
                  scopeAgentName,
                  detailError: 'Preset detail endpoint unavailable on this Maestro server.',
                });
                return;
              }
              detailOverlay.text = formatConnectorDetail(detail, { status: statusFor(state, detail), catalogScopeNote, scopeAgentName });
            },
            (_m, e) => {
              if (!current() || !m.overlays.includes(detailOverlay)) return;
              detailOverlay.text = formatConnectorDetail(preset, { status: statusFor(state, preset),
                catalogScopeNote,
                scopeAgentName,
                detailError: isConnectorsUnavailableError(e)
                  ? 'Preset detail endpoint unavailable on this Maestro server.'
                  : errText(e),
              });
            },
          );
        },
      },
      {
        keys: ['i'],
        label: 'i install',
        needsRow: true,
        run(m, ctx, row, admin) {
          const state = admin as ConnectorsAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_TOAST, 'info');
            return;
          }
          const preset = row?.data as ConnectorPreset | undefined;
          if (!preset) return;
          const existingNames = (state.existingServers ?? []).map((s) => s.name);
          const agentId = state.scopeAgentId ?? null;
          const scopeLabel = agentId ? `bot: ${agentById(m, agentId)?.name ?? agentId}` : 'all bots';
          const payload = buildPresetServerPayload(preset, { agentId, existingNames });
          const targetName = String(payload.name);
          const bodyLines = [
            `Server name: ${targetName} (${scopeLabel})`,
            `Transport: ${preset.transport} · default policy: ${preset.defaultPolicy}`,
          ];
          bodyLines.push(approvalNoteFor(preset));
          if (preset.requiredEnvKeys.length) {
            bodyLines.push(
              `Created disabled with empty secret placeholder slots: ${preset.requiredEnvKeys.join(', ')}.`,
              'No secret values are sent. Fill them via MCP servers (e edit) or Credential vaults before enabling.',
            );
          } else if (preset.auth === 'bearer') {
            bodyLines.push(
              'Created disabled with auth: bearer (no token sent).',
              'Press c to connect with a write-only API key, or set the bearer token in MCP servers (e edit) before enabling.',
            );
          }
          if (preset.auth === 'oauth') {
            bodyLines.push(
              'Created enabled with auth: oauth.',
              'Complete browser sign-in via MCP servers (o sign in) or POST /api/mcp/servers/:id/oauth/start.',
            );
          }
          confirm(m, `Install ${preset.name}?`, bodyLines.join('\n'), () => {
            const owned = whileCurrent(ctx, () => m.overlays.some((o) => o.kind === 'admin' && o.a === state));
            run(
              owned,
              ctx.api.createMcp(payload),
              (m, created) => {
                const createdName = (created as { name?: string } | null)?.name ?? targetName;
                if (preset.requiredEnvKeys.length) {
                  toast(
                    m,
                    `Added ${createdName} (disabled). Fill ${preset.requiredEnvKeys.join(', ')} in MCP servers (m → e), then enable.`,
                    'ok',
                  );
                } else if (preset.auth === 'bearer') {
                  toast(
                    m,
                    `Added ${createdName} (disabled). Press c to connect or set the bearer token in MCP servers (m → e), then enable.`,
                    'ok',
                  );
                } else if (preset.auth === 'oauth') {
                  toast(
                    m,
                    `Added ${createdName} (enabled). Sign in via MCP servers (m → o) to connect OAuth.`,
                    'ok',
                  );
                } else {
                  toast(m, `Added ${createdName}.`, 'ok');
                }
                state.reload?.(m, ctx, state);
              },
              (m, e) => {
                toast(m, isConnectorsUnavailableError(e) ? UNAVAILABLE_TOAST : errText(e), 'error');
              },
            );
          });
        },
      },
      {
        keys: ['c'],
        label: 'c connect',
        needsRow: true,
        run(m, ctx, row, admin) {
          const state = admin as ConnectorsAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_TOAST, 'info');
            return;
          }
          const preset = row?.data as ConnectorPreset | undefined;
          if (!preset) return;
          if (preset.auth === 'oauth') {
            toast(m, 'Sign in via MCP servers (m → o).', 'info');
            return;
          }
          const isBearer = preset.auth === 'bearer';
          const envKeys = preset.requiredEnvKeys;
          if (!isBearer && envKeys.length === 0) {
            toast(m, CONNECT_NO_SECRETS, 'info');
            return;
          }
          const bearerOnly = isBearer && envKeys.length === 0;
          const secretSpecs = bearerOnly
            ? [{ key: 'bearerToken', label: 'Bearer token / API key' }]
            : envKeys.map((name) => ({ key: name, label: name }));
          const single = secretSpecs.length === 1;
          const agentId = state.scopeAgentId ?? null;
          const matches = serversForPreset(preset, state.existingServers ?? []);
          const existing = matches.find((s) => (s.agentId ?? null) === agentId) ?? (agentId ? undefined : matches[0]);
          const owned = whileCurrent(ctx, () => m.overlays.some((o) => o.kind === 'admin' && o.a === state));
          const askToken = (serverId: string, serverName: string) => {
            const fields = secretSpecs.map((spec, idx) =>
              field(spec.key, spec.label, '', {
                mask: true,
                hint:
                  idx === 0
                    ? `write-only · stored on the server, never shown again · ${approvalNoteFor(preset)}`
                    : 'write-only · stored on the server, never shown again',
                placeholder: idx === 0 ? 'Paste token' : `Enter ${spec.label}`,
              }),
            );
            form(
              m,
              `Connect ${preset.name} (${serverName})`,
              fields,
              (vals) => {
                const entries = secretSpecs.map((spec) => ({
                  name: spec.key,
                  value: (vals[spec.key] ?? '').replace(/[\r\n]/g, '').trim(),
                }));
                const missing = entries.filter((e) => !e.value).map((e) => e.name);
                const top = m.overlays[m.overlays.length - 1];
                if (missing.length) {
                  if (top?.kind === 'form') {
                    top.error = single
                      ? 'Paste the token, or press esc to cancel.'
                      : `Enter ${missing.join(', ')}, or press esc to cancel.`;
                  }
                  return;
                }
                const patchBody: Record<string, unknown> = bearerOnly
                  ? { bearerToken: entries[0].value, enabled: true }
                  : isBearer
                    ? {
                        bearerToken: entries[0].value,
                        env: entries.map(({ name, value }) => ({ name, value, secret: true as const })),
                        enabled: true,
                      }
                    : {
                        env: entries.map(({ name, value }) => ({ name, value, secret: true as const })),
                        enabled: true,
                      };
                submitForm(
                  m,
                  ctx,
                  () => ctx.api.patchMcp(serverId, patchBody),
                  (m) => {
                    toast(
                      m,
                      single
                        ? `Token saved for ${serverName} (write-only). Connecting…`
                        : `Credentials saved for ${serverName} (write-only). Connecting…`,
                      'ok',
                    );
                    state.reload?.(m, ctx, state);
                  },
                  (m, e) => {
                    const dialog = m.overlays.at(-1);
                    const rawMsg = isConnectorsUnavailableError(e) ? UNAVAILABLE_TOAST : errText(e);
                    const msg = entries.reduce((acc, entry) => redactSecret(acc, entry.value), rawMsg);
                    if (dialog?.kind === 'form') {
                      dialog.error = msg;
                      dialog.saving = false;
                    }
                  },
                );
              },
              'connect',
            );
          };
          if (existing) {
            askToken(existing.id, existing.name);
            return;
          }
          const payload = buildPresetServerPayload(preset, { agentId, existingNames: (state.existingServers ?? []).map((s) => s.name) });
          const targetName = String(payload.name);
          confirm(
            m,
            `Install ${preset.name} and connect?`,
            [
              `Server name: ${targetName} (${agentId ? `bot: ${agentById(m, agentId)?.name ?? agentId}` : 'all bots'})`,
              approvalNoteFor(preset),
              single
                ? 'You will be asked for the token next (masked, never logged).'
                : `You will be asked for ${envKeys.join(' and ')} next (masked, never logged).`,
            ].join('\n'),
            () => {
              run(
                owned,
                ctx.api.createMcp(payload),
                (m, created) => {
                  const c = created as { id?: string; name?: string } | null;
                  if (!c?.id) {
                    toast(
                      m,
                      bearerOnly
                        ? `Added ${targetName}. Set the bearer token in MCP servers (m → e).`
                        : `Added ${targetName}. Fill ${envKeys.join(', ')} in MCP servers (m → e).`,
                      'info',
                    );
                    return;
                  }
                  state.reload?.(m, ctx, state);
                  askToken(c.id, c.name ?? targetName);
                },
                (m, e) => toast(m, isConnectorsUnavailableError(e) ? UNAVAILABLE_TOAST : errText(e), 'error'),
              );
            },
          );
        },
      },
      {
        keys: ['s'],
        label: 's scope',
        run(m, _ctx, _row, admin) {
          const state = admin as ConnectorsAdminState;
          if (!m.agents.length) {
            toast(m, 'No bots available for scoping. Installing for all bots.', 'info');
            return;
          }
          const scopes: (string | null)[] = [null, ...m.agents.map((a) => a.id)];
          const curIdx = scopes.indexOf(state.scopeAgentId ?? null);
          state.scopeAgentId = scopes[(curIdx + 1) % scopes.length];
          if (!state.unavailable) {
            state.head = buildHead(m, state);
            if (state.presets) {
              const existingServers = state.existingServers ?? [];
              state.rows = state.presets.map((preset) =>
                formatConnectorRow(preset, {
                  installedCount: installedCountForPreset(preset, existingServers),
                  status: connectionStatus(preset, existingServers, state.scopeAgentId),
                }),
              );
            }
          }
        },
      },
      {
        keys: ['t'],
        label: 't transport',
        run(m, ctx, _row, admin) {
          const state = admin as ConnectorsAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_TOAST, 'info');
            return;
          }
          const curIdx = TRANSPORT_CYCLE.indexOf(state.filterTransport ?? null);
          state.filterTransport = TRANSPORT_CYCLE[(curIdx + 1) % TRANSPORT_CYCLE.length];
          state.reload?.(m, ctx, state);
        },
      },
      {
        keys: ['f'],
        label: 'f risk',
        run(m, ctx, _row, admin) {
          const state = admin as ConnectorsAdminState;
          if (state.unavailable) {
            toast(m, UNAVAILABLE_TOAST, 'info');
            return;
          }
          const curIdx = RISK_CYCLE.indexOf(state.filterRisk ?? null);
          state.filterRisk = RISK_CYCLE[(curIdx + 1) % RISK_CYCLE.length];
          state.reload?.(m, ctx, state);
        },
      },
      {
        keys: ['m'],
        label: 'm mcp',
        run(m, ctx) {
          openMcp(m, ctx);
        },
      },
      {
        keys: ['y'],
        label: 'y copy',
        needsRow: true,
        run(m, ctx, row, admin) {
          const preset = row?.data as ConnectorPreset | undefined;
          if (!preset) return;
          const state = admin as ConnectorsAdminState;
          const scopeAgentName = state.scopeAgentId
            ? agentById(m, state.scopeAgentId)?.name ?? state.scopeAgentId
            : undefined;
          ctx.copy(formatConnectorDetail(preset, { status: statusFor(state, preset), catalogScopeNote: state.catalog?.scopeNote, scopeAgentName }));
          toast(m, 'Copied connector details.', 'ok');
        },
      },
    ],
    reload(m, ctx, admin) {
      const state = admin as ConnectorsAdminState;
      const current = claim(state, 'rows');
      const owned = whileCurrent(ctx, () => current() && m.overlays.some((o) => o.kind === 'admin' && o.a === state));
      state.loading = true;
      state.error = undefined;
      const transport = state.filterTransport ?? undefined;
      const risk = state.filterRisk ?? undefined;
      const keepId = state.rows[state.idx]?.id;
      const serversPromise = typeof ctx.api.mcpServers === 'function'
        ? Promise.resolve(ctx.api.mcpServers()).catch(() => [])
        : Promise.resolve([]);
      run(
        owned,
        Promise.all([
          ctx.api.connectorCatalog({
            ...(transport ? { transport } : {}),
            ...(risk ? { risk } : {}),
          }),
          serversPromise,
        ]),
        (m, [res, rawServers]) => {
          if (!current()) return;
          if (res === null) {
            setUnavailable(state);
            return;
          }
          if (!res || !Array.isArray(res.presets)) {
            state.loading = false;
            state.unavailable = false;
            state.presets = [];
            state.rows = [];
            state.idx = 0;
            state.head = undefined;
            state.error = 'Unexpected response from connector catalog endpoint.';
            return;
          }
          const existingServers = Array.isArray(rawServers) ? rawServers : [];
          state.loading = false;
          state.unavailable = false;
          state.catalog = res;
          state.presets = res.presets;
          state.existingServers = existingServers;
          state.rows = res.presets.map((preset) =>
            formatConnectorRow(preset, { installedCount: installedCountForPreset(preset, existingServers), status: connectionStatus(preset, existingServers, state.scopeAgentId) }),
          );
          const at = keepId ? state.rows.findIndex((r) => r.id === keepId) : -1;
          state.idx = at >= 0 ? at : Math.min(state.idx, Math.max(0, state.rows.length - 1));
          state.head = buildHead(m, state);
          state.empty = transport || risk
            ? 'No connector presets match the current filters. Press t or f to change filters.'
            : 'No connector presets returned by Maestro.';
          state.error = undefined;
        },
        (_m, e) => {
          if (!current()) return;
          if ((e instanceof ApiError && e.status === 404) || isConnectorsUnavailableError(e)) {
            setUnavailable(state);
            return;
          }
          state.loading = false;
          state.unavailable = false;
          state.presets = [];
          state.rows = [];
          state.idx = 0;
          state.head = undefined;
          state.error = errText(e);
        },
      );
    },
  } as Parameters<typeof openAdmin>[2] & {
    filterTransport?: ConnectorTransport | null;
    filterRisk?: ConnectorRisk | null;
    scopeAgentId?: string | null;
  });
}
