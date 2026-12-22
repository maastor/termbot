/** Shared Structured Tables inspector (`T` / `tables` command) using `openAdmin` overlays. */
import type { SharedTableColumn, SharedTableRow, SharedTableRowsPage, SharedTableSummary } from '../api/types.js';
import { sanitizeInline, truncate, width } from '../term/width.js';
import { adminOverlay, loadRows, openAdmin } from './admin.js';
import type { AdminRow, AdminState, Model } from './model.js';
import { confirm, errText, field, form, run, toast, type Ctx } from './update.js';

const PAGE_SIZE = 20;

function canDelete(m: Model, a: AdminState, row?: AdminRow) {
  if (m.conn.state !== 'online' || adminOverlay(m, a.screen) !== a || a.loading || a.error || !row || row !== a.rows[a.idx]) {
    toast(m, 'Refresh and review the selection before deleting.');
    return false;
  }
  a.loading = true;
  return true;
}

function clipToWidth(raw: string, w: number, isAscii: boolean): string {
  if (w <= 0) return '';
  const cleaned = isAscii ? sanitizeInline(raw).replace(/[^\x20-\x7e]/g, '?') : sanitizeInline(raw);
  if (width(cleaned) <= w) return cleaned;
  if (isAscii) return w <= 3 ? cleaned.slice(0, w) : `${cleaned.slice(0, w - 3)}...`;
  return truncate(cleaned, w);
}

/** Format a table summary line clipped safely to `w` columns. */
export function formatTableSummaryRow(t: SharedTableSummary, w: number, ascii = false): string {
  const sep = ascii ? ' | ' : ' · ';
  const cols = t.columns.map((c) => `${c.name}:${c.type}`).join(',');
  const raw = `${t.rowCount} rows${sep}[${cols}]${t.description ? `${sep}${sanitizeInline(t.description)}` : ''}`;
  return clipToWidth(raw, w, ascii);
}

/** Format a single table row line clipped safely to `w` columns. */
export function formatTableRowLine(row: SharedTableRow, columns: SharedTableColumn[], w: number, ascii = false): string {
  const parts = columns.map((c) => {
    const v = row.data[c.name];
    if (v === undefined || v === null) return `${c.name}=-`;
    const s = typeof v === 'string' ? sanitizeInline(v) : JSON.stringify(v);
    return `${c.name}=${clipToWidth(s, 24, ascii)}`;
  });
  return clipToWidth(parts.join(' | '), w, ascii);
}

export function openSharedTables(m: Model, ctx: Ctx) {
  if (!m.features.sharedTables) {
    toast(m, 'This server has no shared tables yet. Update Maestro.', 'info');
    return;
  }
  const load = (mm: Model, cc: Ctx, a: AdminState) => {
    loadRows(mm, cc, a, cc.api.tables(), (list: SharedTableSummary[]) => {
      const items = Array.isArray(list) ? list : [];
      const rows: AdminRow[] = items.map((t) => ({
        id: t.name,
        label: t.name,
        detail: formatTableSummaryRow(t, Math.max(20, mm.cols - 30), !mm.caps.unicode),
        data: t,
      }));
      return {
        head: [`${items.length} shared table${items.length === 1 ? '' : 's'}`],
        rows,
      };
    });
  };
  openAdmin(m, ctx, {
    screen: 'shared-tables',
    title: 'Shared tables',
    empty: 'No shared tables yet.',
    on: ['tables_changed'],
    reload: load,
    keys: [
      {
        keys: ['enter'],
        label: 'enter rows',
        needsRow: true,
        run: (mm, cc, row) => {
          const table = row?.data as SharedTableSummary | undefined;
          if (table) openTableRows(mm, table, cc);
        },
      },
      {
        keys: ['d', 'x'],
        label: 'd delete',
        needsRow: true,
        run: (mm, cc, row, a) => {
          const table = row?.data as SharedTableSummary | undefined;
          if (!table) return;
          confirm(
            mm,
            `Delete table "${table.name}"?`,
            `Removes "${table.name}" and all ${table.rowCount} row${table.rowCount === 1 ? '' : 's'} for every bot.`,
            () => {
              if (!canDelete(mm, a, row)) return;
              run(cc, cc.api.deleteTable(table.name), (m2) => {
                toast(m2, `Deleted table ${table.name}.`, 'ok');
                load(m2, cc, a);
              }, (m2, e) => { a.loading = false; a.error = errText(e); toast(m2, errText(e), 'error'); });
            },
            true,
          );
        },
      },
    ],
  });
}

export function openTableRows(m: Model, table: SharedTableSummary, ctx: Ctx) {
  if (!m.features.sharedTables) return toast(m, 'This server has no shared tables yet. Update Maestro.');
  let query = '';
  let offset = 0;
  let total = table.rowCount;
  const cols = table.columns;
  const load = (mm: Model, cc: Ctx, a: AdminState) => {
    const request = { q: query || undefined, limit: PAGE_SIZE, offset };
    a.rows = [];
    a.head = undefined;
    loadRows(mm, cc, a, cc.api.tableRows(table.name, request), (page: SharedTableRowsPage) => {
      total = page.total;
      if (request.offset > 0 && request.offset >= total) {
        offset = Math.max(0, Math.floor((total - 1) / PAGE_SIZE) * PAGE_SIZE);
        a.idx = 0;
        load(mm, cc, a);
        return null;
      }
      const start = total ? request.offset + 1 : 0;
      const end = Math.min(request.offset + page.rows.length, total);
      const schemaLine = cols.map((c) => `${c.name}:${c.type}${c.required ? '*' : ''}`).join(' · ');
      const filterLine = request.q ? ` · filter="${request.q}"` : '';
      return {
        head: [`${schemaLine}${filterLine} · ${start}-${end} of ${total}`],
        rows: (page.rows ?? []).map((r) => ({
          id: r.id,
          label: r.id,
          detail: formatTableRowLine(r, cols, Math.max(16, mm.cols - 26), !mm.caps.unicode),
          data: r,
        })),
      };
    });
  };
  openAdmin(m, ctx, {
    screen: `shared-table-rows:${table.name}`,
    title: `Table · ${table.name}`,
    empty: 'No rows match.',
    on: ['tables_changed'],
    reload: load,
    keys: [
      {
        keys: ['enter'],
        label: 'enter view',
        needsRow: true,
        run: (mm, _cc, row) => {
          const r = row?.data as SharedTableRow | undefined;
          if (!r) return;
          mm.overlays.push({
            kind: 'detail',
            title: `${table.name} · ${r.id}`,
            text: JSON.stringify(r, null, 2),
            scroll: 0,
          });
        },
      },
      {
        keys: ['/'],
        label: '/ filter',
        run: (mm, cc, _row, a) => {
          form(mm, `Filter ${table.name}`, [field('q', 'Search text', query, { hint: 'leave blank to clear' })], (vals) => {
            mm.overlays.pop();
            query = (vals.q ?? '').trim();
            offset = 0;
            a.idx = 0;
            load(mm, cc, a);
          }, 'apply');
        },
      },
      {
        keys: ['n'],
        label: 'n next',
        run: (mm, cc, _row, a) => {
          if (a.loading || a.error) return;
          if (offset + PAGE_SIZE >= total) { toast(mm, 'Already on the last page.', 'info'); return; }
          offset += PAGE_SIZE;
          a.idx = 0;
          load(mm, cc, a);
        },
      },
      {
        keys: ['p'],
        label: 'p prev',
        run: (mm, cc, _row, a) => {
          if (a.loading || a.error) return;
          if (offset === 0) { toast(mm, 'Already on the first page.', 'info'); return; }
          offset = Math.max(0, offset - PAGE_SIZE);
          a.idx = 0;
          load(mm, cc, a);
        },
      },
      {
        keys: ['d', 'x'],
        label: 'd delete',
        needsRow: true,
        run: (mm, cc, row, a) => {
          const r = row?.data as SharedTableRow | undefined;
          if (!r) return;
          confirm(mm, `Delete row "${r.id}"?`, `Removes row "${r.id}" from "${table.name}".`, () => {
            if (!canDelete(mm, a, row)) return;
            run(cc, cc.api.deleteTableRow(table.name, r.id), (m2) => {
              toast(m2, `Deleted row ${r.id}.`, 'ok');
              load(m2, cc, a);
            }, (m2, e) => { a.loading = false; a.error = errText(e); toast(m2, errText(e), 'error'); });
          }, true);
        },
      },
    ],
  });
}
