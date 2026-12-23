/**
 * Scan Claude Code, Cursor and Codex on the Maestro host, preview names only, then import after confirm.
 * Secret values are never shown: the scan returns secret names, and the preview drops anything that looks like a value.
 */
import { advertisesFeature } from './chats.js';
import { openAdmin } from './admin.js';
import type { AdminRow, Model } from './model.js';
import { agentById, confirm, errText, run, toast, type Ctx } from './update.js';

export const INSTALLED_IMPORT_FLAG = 'installed-import';

export interface InstalledScan {
  host?: string;
  sources?: { id: string; label: string; mcpPath?: string | null; skillsPath?: string | null; mcpFound?: boolean; skillsFound?: boolean }[];
  mcp?: InstalledMcp[];
  skills?: InstalledSkill[];
  skipped?: { kind?: string; name?: string; source?: string; reason?: string }[];
  warnings?: string[];
}

export interface InstalledMcp {
  id: string;
  name: string;
  source?: string;
  sourceLabel?: string;
  transport?: string;
  command?: string;
  args?: string[];
  url?: string;
  secretEnv?: string[];
  secretHeaders?: string[];
  alreadyImported?: boolean;
  skipReason?: string | null;
}

export interface InstalledSkill {
  id: string;
  name: string;
  description?: string;
  source?: string;
  sourceLabel?: string;
  alreadyImported?: boolean;
  skipReason?: string | null;
}

const SECRETISH = /(api[_-]?key|token|secret|password|authorization|bearer)\s*[:=]\s*\S+/i;

export function installedImportAvailable(m: Model): boolean {
  return advertisesFeature(m.conn.health, INSTALLED_IMPORT_FLAG);
}

/** Preview text for one candidate. Never includes secret values. */
export function installedPreviewLine(item: InstalledMcp | InstalledSkill, kind: 'mcp' | 'skill'): string {
  const source = item.sourceLabel || item.source || 'unknown';
  if (kind === 'skill') {
    const skill = item as InstalledSkill;
    const why = skill.alreadyImported ? 'already imported' : skill.skipReason || '';
    return [`skill ${skill.name}`, source, skill.description || '', why].filter(Boolean).join(' · ');
  }
  const mcp = item as InstalledMcp;
  const where = mcp.transport === 'http' ? (mcp.url || 'http') : [mcp.command, ...(mcp.args ?? [])].filter(Boolean).join(' ');
  const secrets = [...(mcp.secretEnv ?? []), ...(mcp.secretHeaders ?? [])];
  const why = mcp.alreadyImported ? 'already imported' : mcp.skipReason || '';
  const line = [`mcp ${mcp.name}`, source, where, secrets.length ? `secret names: ${secrets.join(', ')}` : '', why].filter(Boolean).join(' · ');
  return SECRETISH.test(line) ? line.replace(SECRETISH, '$1: [hidden]') : line;
}

export function scanHead(scan: InstalledScan): string[] {
  const lines = ['Scan of the Maestro host. Secret values stay hidden. Nothing is imported until you confirm.'];
  for (const s of scan.sources ?? []) {
    lines.push(`${s.label}: MCP ${s.mcpFound ? 'found' : 'not found'} · skills ${s.skillsFound ? 'found' : 'not found'}`);
  }
  for (const w of scan.warnings ?? []) lines.push(`Warning: ${w}`);
  for (const s of scan.skipped ?? []) lines.push(`Skipped ${s.kind ?? 'item'} ${s.name ?? ''}: ${s.reason ?? ''}`.trim());
  return lines;
}

function selectable(item: { alreadyImported?: boolean; skipReason?: string | null }) {
  return !item.alreadyImported && !item.skipReason;
}

export function openInstalledImport(m: Model, ctx: Ctx) {
  if (!installedImportAvailable(m)) {
    toast(m, 'Installed-tool import needs a newer Maestro.', 'info');
    return;
  }
  const picked = new Map<string, boolean>();
  openAdmin(m, ctx, {
    screen: 'installed-import',
    title: 'Scan installed tools',
    empty: 'No MCP servers or skills found on this Maestro host.',
    keys: [
      { keys: ['space'], label: 'space select', needsRow: true, run: (_m, _ctx, row, a) => {
        if (!row || row.data?.locked) return;
        const on = !picked.get(row.id);
        picked.set(row.id, on);
        row.checked = on;
        void a;
      } },
      { keys: ['enter', 'y'], label: 'enter import', run: (m, ctx, _row, a) => {
        const mcp = a.rows.filter((r) => r.checked && r.data?.kind === 'mcp').map((r) => r.id);
        const skills = a.rows.filter((r) => r.checked && r.data?.kind === 'skill').map((r) => r.id);
        if (!mcp.length && !skills.length) return toast(m, 'Select at least one server or skill.', 'info');
        const bot = m.openId ? agentById(m, m.openId) : undefined;
        confirm(m, `Import ${mcp.length + skills.length} item(s)?`, 'Only the selected names are imported. Secret values stay hidden.', () => {
          run(ctx, ctx.api.importInstalled({
            confirm: true,
            mcp,
            skills,
            ...(bot ? { agentId: bot.id, skillScope: 'shared' as const } : { skillScope: 'shared' as const }),
          }), (m, r) => {
            toast(m, `Imported ${r?.created?.length ?? 0} server(s) and ${r?.importedSkills?.length ?? 0} skill(s)${r?.skipped?.length ? `, skipped ${r.skipped.length}` : ''}.`, 'ok');
            a.reload?.(m, ctx, a);
          }, (m, e) => toast(m, errText(e), 'error'));
        });
      } },
      { keys: ['r'], label: 'r rescan', run: (m, ctx, _row, a) => a.reload?.(m, ctx, a) },
    ],
    reload: (m, ctx, a) => {
      a.loading = true;
      run(ctx, ctx.api.scanInstalled(), (m, scan: InstalledScan) => {
        if (!m.overlays.some((o) => o.kind === 'admin' && o.a === a)) return;
        const rows: AdminRow[] = [];
        for (const item of scan.mcp ?? []) {
          const locked = !selectable(item);
          const checked = picked.has(item.id) ? !!picked.get(item.id) : !locked;
          if (!picked.has(item.id)) picked.set(item.id, checked);
          rows.push({ id: item.id, label: installedPreviewLine(item, 'mcp'), checked, tone: locked ? 'dim' : undefined, data: { kind: 'mcp', locked } });
        }
        for (const item of scan.skills ?? []) {
          const locked = !selectable(item);
          const checked = picked.has(item.id) ? !!picked.get(item.id) : !locked;
          if (!picked.has(item.id)) picked.set(item.id, checked);
          rows.push({ id: item.id, label: installedPreviewLine(item, 'skill'), checked, tone: locked ? 'dim' : undefined, data: { kind: 'skill', locked } });
        }
        a.rows = rows;
        a.head = scanHead(scan);
        a.idx = Math.min(a.idx, Math.max(0, rows.length - 1));
        a.loading = false;
        a.error = undefined;
      }, (m, e) => {
        a.loading = false;
        a.rows = [];
        a.error = errText(e);
      });
    },
  });
}
