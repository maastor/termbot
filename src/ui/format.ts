const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const dateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const longDayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' });

const dayRanges: { start: number; end: number }[] = [];
let lastDayStart = NaN;
let lastDayEnd = NaN;

export function startOfDay(t: number): number {
  if (t >= lastDayStart && t < lastDayEnd) return lastDayStart;
  for (let i = 0; i < dayRanges.length; i++) {
    const r = dayRanges[i];
    if (t >= r.start && t < r.end) {
      lastDayStart = r.start;
      lastDayEnd = r.end;
      return r.start;
    }
  }
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  const start = d.getTime();
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  if (Number.isFinite(start) && next > start) {
    lastDayStart = start;
    lastDayEnd = next;
    dayRanges.push({ start, end: next });
    if (dayRanges.length > 64) dayRanges.shift();
  }
  return start;
}

const clockCache = new Map<number, string>();
export const clock = (t: number) => {
  const min = Math.floor(t / 60_000);
  if (!Number.isFinite(min)) return timeFmt.format(t);
  let s = clockCache.get(min);
  if (s === undefined) {
    s = timeFmt.format(t);
    if (clockCache.size > 4096) clockCache.clear();
    clockCache.set(min, s);
  }
  return s;
};

/** List-row time like the mockup: "9:47 AM" today, "Wed" this week, "Oct 25" older. */
export function shortWhen(t: number, now: number): string {
  if (!t) return '';
  const days = Math.round((startOfDay(now) - startOfDay(t)) / 86_400_000);
  if (days <= 0) return clock(t);
  if (days === 1) return 'Yesterday';
  if (days < 7) return dayFmt.format(t);
  return dateFmt.format(t);
}

export function dayLabel(t: number, now: number): string {
  const days = Math.round((startOfDay(now) - startOfDay(t)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return longDayFmt.format(t);
}
export const sameDay = (a: number, b: number) => startOfDay(a) === startOfDay(b);

export function ago(t: number, now: number): string {
  const s = Math.round((now - t) / 1000);
  if (s < 0) return `in ${dur(-s)}`;
  if (s < 45) return 'just now';
  return `${dur(s)} ago`;
}
export function dur(s: number): string {
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}
export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

export const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
export const SPINNER_ASCII = ['|', '/', '-', '\\'];

/** One-line summary of a tool call's arguments (mirrors the web UI). */
export function toolSummary(name: string, args: any): string {
  const a = args && typeof args === 'object' ? args : {};
  switch (name) {
    case 'shell': return `$ ${a.command ?? ''}`;
    case 'read_file': case 'write_file': case 'list_files': return a.path ?? '.';
    case 'web_search': case 'recall': return a.query ?? '';
    case 'web_fetch': return a.url ?? '';
    case 'remember': return a.fact ?? '';
    case 'spawn_task': return a.title ?? '';
    case 'load_skill': case 'save_skill': return a.name ?? '';
    case 'create_routine': return `${a.name ?? ''} · ${a.cron ?? ''}`;
    case 'send_to_agent': return `→ ${a.target_id ?? a.target ?? a.agent ?? a.to ?? a.agentId ?? ''}: ${a.message ?? a.content ?? ''}`;
    case 'read_agent_transcript': return `${a.target_id ?? ''}`;
    case 'list_agents': return '';
    default: return Object.values(a).map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(' ').slice(0, 200);
  }
}

/** First line-ish preview text for a message. */
export function previewOf(content: string): string {
  return content.replace(/```[\s\S]*?```/g, '[code]').replace(/[*_`#>]/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ').trim();
}
