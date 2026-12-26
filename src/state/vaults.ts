/** Credential vaults view (GET /api/vault, /api/vault/credentials, /api/vault/grants, /api/vault/audit). */
import { ApiError } from '../api/client.js';
import type { VaultAuditEntry, VaultCredentialView, VaultGrantView } from '../api/types.js';
import { ago } from '../ui/format.js';
import { openAdmin } from './admin.js';
import type { AdminRow, AdminState, Model, Overlay } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { errText, run, toast, type Ctx } from './update.js';

export const VAULTS_AUDIT_LIMIT = 20;

export interface VaultsAdminState extends AdminState {
  filterVault?: string | null;
  backend?: string;
  vaultNames?: string[];
  credentials?: VaultCredentialView[];
}

function fmtIso(ts: number | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return 'unknown';
  return new Date(ts).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, 'Z');
}

export function formatExpiry(expiresAt: number | null | undefined, now: number): string {
  if (expiresAt === null || expiresAt === undefined) return 'never';
  if (!Number.isFinite(expiresAt)) return 'unknown';
  const iso = fmtIso(expiresAt);
  if (expiresAt <= now) return `expired ${ago(expiresAt, now)} (${iso})`;
  return `${iso}`;
}

export function formatVaultCredentialRow(cred: VaultCredentialView, now: number): AdminRow {
  const expired = cred.status === 'expired' || (cred.expiresAt !== null && cred.expiresAt <= now);
  const labelPart = cred.label && cred.label.trim() && cred.label.trim() !== cred.name ? cred.label.trim() : '';
  const grants = `${cred.grantCount} grant${cred.grantCount === 1 ? '' : 's'}`;
  const expText = cred.expiresAt !== null ? (expired ? 'expired' : `exp ${fmtIso(cred.expiresAt).slice(0, 10)}`) : '';
  const detail = [
    labelPart,
    cred.origin,
    grants,
    expired ? 'expired' : 'active',
    ...(expText && !expired ? [expText] : []),
  ].filter(Boolean).join(' · ');
  return {
    id: cred.id,
    label: `${cred.vault}/${cred.name}`,
    detail,
    tone: expired ? 'err' : 'ok',
    data: cred,
  };
}

export function formatVaultCredentialDetail(
  cred: VaultCredentialView,
  opts: {
    now: number;
    backend?: string;
    grants?: VaultGrantView[] | null;
    audit?: VaultAuditEntry[] | null;
    loading?: boolean;
    detailError?: string;
  },
): string {
  const lines: string[] = [
    `ID:             ${cred.id}`,
    `Vault:          ${cred.vault}`,
    `Name:           ${cred.name}`,
    ...(cred.label ? [`Label:          ${cred.label}`] : []),
    `Origin:         ${cred.origin}`,
    `Status:         ${cred.status}`,
    ...(opts.backend ? [`Backend:        ${opts.backend}`] : []),
    ...(cred.description ? [`Description:    ${cred.description}`] : []),
    `Expires:        ${formatExpiry(cred.expiresAt, opts.now)}`,
    `Created:        ${fmtIso(cred.createdAt)} (${ago(cred.createdAt, opts.now)})`,
    `Updated:        ${fmtIso(cred.updatedAt)} (${ago(cred.updatedAt, opts.now)})`,
    `Active grants:  ${cred.grantCount}`,
    '',
    'Values are strictly write-only and are never returned by Maestro.',
    '',
  ];

  if (opts.loading) {
    lines.push('Grants', '  Loading grants…', '', 'Recent audit', '  Loading audit log…');
    return lines.join('\n');
  }

  if (opts.detailError) {
    lines.push(`Detail error: ${opts.detailError}`);
    return lines.join('\n');
  }

  const grants = opts.grants;
  if (grants === null || grants === undefined) {
    lines.push('Grants', '  Unavailable (GET /api/vault/grants).');
  } else {
    lines.push(`Grants (${grants.length})`);
    if (!grants.length) {
      lines.push('  None.');
    } else {
      for (const g of grants) {
        const exp = g.expiresAt !== null ? ` · exp ${fmtIso(g.expiresAt).slice(0, 10)}` : '';
        const rev = g.revokedAt !== null ? ` · revoked ${ago(g.revokedAt, opts.now)}` : '';
        lines.push(`  - ${g.scopeKind}:${g.scopeName || g.scopeId} [${g.status}]${exp}${rev} · by ${g.grantedBy}`);
      }
    }
  }

  lines.push('');
  const audit = opts.audit;
  if (audit === null || audit === undefined) {
    lines.push('Recent audit', '  Unavailable (GET /api/vault/audit).');
  } else {
    lines.push(`Recent audit (${audit.length})`);
    if (!audit.length) {
      lines.push('  No audit events recorded.');
    } else {
      for (const entry of audit) {
        const actor = entry.actorId ? `${entry.actorKind}:${entry.actorId}` : entry.actorKind;
        const target = entry.targetOrigin ? ` → ${entry.targetOrigin}` : '';
        const reason = entry.reason ? ` (${entry.reason})` : '';
        lines.push(`  - ${ago(entry.ts, opts.now)} · ${entry.action} · ${actor}${target}${reason}`);
      }
    }
  }

  return lines.join('\n');
}

const UNAVAILABLE_HEAD = ['Credential vaults are not available on this Maestro server yet. Update Maestro to inspect vaults.'];
const UNAVAILABLE_EMPTY = 'Endpoint unavailable (GET /api/vault, /api/vault/credentials).';

export function openVaults(m: Model, ctx: Ctx, opts: { vault?: string | null } = {}) {
  const initialVault = opts.vault?.trim() ? opts.vault.trim().toLowerCase() : null;
  openAdmin(m, ctx, {
    screen: 'vaults',
    title: 'Credential vaults',
    empty: 'No vault credentials stored yet.',
    filterVault: initialVault,
    keys: [
      {
        keys: ['enter', 'i'],
        label: 'enter inspect',
        needsRow: true,
        run(m, ctx, row, admin) {
          const cred = row?.data as VaultCredentialView | undefined;
          if (!cred) return;
          const state = admin as VaultsAdminState;
          const detailOverlay: Extract<Overlay, { kind: 'detail' }> = {
            kind: 'detail',
            title: `Vault · ${cred.vault}/${cred.name}`,
            text: formatVaultCredentialDetail(cred, {
              now: m.now,
              backend: state.backend,
              loading: true,
            }),
            scroll: 0,
          };
          m.overlays.push(detailOverlay);
          const current = claim(state, 'detail');
          const owned = whileCurrent(ctx, () => current() && m.overlays.includes(detailOverlay));
          run(
            owned,
            Promise.all([
              ctx.api.vaultGrants({ credentialId: cred.id, includeRevoked: true }),
              ctx.api.vaultAudit({ credentialId: cred.id, limit: VAULTS_AUDIT_LIMIT }),
            ]),
            (m, [grants, audit]) => {
              if (!current() || !m.overlays.includes(detailOverlay)) return;
              detailOverlay.text = formatVaultCredentialDetail(cred, {
                now: m.now,
                backend: state.backend,
                grants,
                audit,
              });
            },
            (m, e) => {
              if (!current() || !m.overlays.includes(detailOverlay)) return;
              detailOverlay.text = formatVaultCredentialDetail(cred, {
                now: m.now,
                backend: state.backend,
                detailError: e instanceof ApiError && (e.status === 404 || e.status === 405)
                  ? 'Grants/audit endpoints unavailable on this Maestro server.'
                  : errText(e),
              });
            },
          );
        },
      },
      {
        keys: ['v'],
        label: 'v vault',
        run(m, ctx, _row, admin) {
          const state = admin as VaultsAdminState;
          const vaults = state.vaultNames ?? [];
          if (vaults.length < 2) {
            toast(m, 'Only one vault available.', 'info');
            return;
          }
          const cycle: (string | null)[] = [null, ...vaults];
          const curIdx = cycle.indexOf(state.filterVault ?? null);
          state.filterVault = cycle[(curIdx + 1) % cycle.length];
          state.reload?.(m, ctx, state);
        },
      },
      {
        keys: ['y'],
        label: 'y copy',
        needsRow: true,
        run(m, ctx, row, admin) {
          const cred = row?.data as VaultCredentialView | undefined;
          if (!cred) return;
          const state = admin as VaultsAdminState;
          ctx.copy(formatVaultCredentialDetail(cred, { now: m.now, backend: state.backend }));
          toast(m, 'Copied vault credential.', 'ok');
        },
      },
    ],
    reload(m, ctx, admin) {
      const state = admin as VaultsAdminState;
      const current = claim(state, 'rows');
      const owned = whileCurrent(ctx, () => current() && m.overlays.some((o) => o.kind === 'admin' && o.a === state));
      state.loading = true;
      state.error = undefined;
      const vault = state.filterVault ?? undefined;
      const keepId = state.rows[state.idx]?.id;
      run(
        owned,
        Promise.all([
          ctx.api.vaultSummary(),
          ctx.api.vaultCredentials(vault ? { vault } : {}),
        ]),
        (m, [summary, creds]) => {
          if (!current()) return;
          state.loading = false;
          if (summary === null || creds === null) {
            state.credentials = [];
            state.rows = [];
            state.idx = 0;
            state.error = undefined;
            state.head = UNAVAILABLE_HEAD;
            state.empty = UNAVAILABLE_EMPTY;
            return;
          }
          if (!Array.isArray(creds)) {
            state.credentials = [];
            state.rows = [];
            state.idx = 0;
            state.head = undefined;
            state.error = 'Unexpected response from credential vaults endpoint.';
            return;
          }
          state.backend = summary.backend;
          state.vaultNames = Array.isArray(summary.vaults) ? summary.vaults : [];
          state.credentials = creds;
          state.rows = creds.map((c) => formatVaultCredentialRow(c, m.now));
          const at = keepId ? state.rows.findIndex((r) => r.id === keepId) : -1;
          state.idx = at >= 0 ? at : Math.min(state.idx, Math.max(0, state.rows.length - 1));
          const expired = creds.filter((c) => c.status === 'expired' || (c.expiresAt !== null && c.expiresAt <= m.now)).length;
          const scopeLabel = vault ?? `all (${state.vaultNames.length})`;
          state.head = [
            `Showing ${creds.length} key${creds.length === 1 ? '' : 's'} · vault: ${scopeLabel} · backend: ${summary.backend}${expired ? ` · ${expired} expired` : ''}`,
            'enter inspects grants & audit log · v switches vault · y copies',
          ];
          state.empty = vault ? `No credentials in vault "${vault}". Press v to switch vault.` : 'No vault credentials stored yet.';
          state.error = undefined;
        },
        (_m, e) => {
          if (!current()) return;
          state.loading = false;
          state.credentials = [];
          state.rows = [];
          state.idx = 0;
          if (e instanceof ApiError && (e.status === 404 || e.status === 405)) {
            state.error = undefined;
            state.head = UNAVAILABLE_HEAD;
            state.empty = UNAVAILABLE_EMPTY;
            return;
          }
          state.head = undefined;
          state.error = errText(e);
        },
      );
    },
  } as Parameters<typeof openAdmin>[2] & { filterVault?: string | null });
}
