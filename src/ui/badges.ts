/** Pure helpers shared by the transcript and the chains overlay (no state imports, so no cycles). */
export function statusGlyph(status: string, ascii = false): string {
  const g: Record<string, [string, string]> = { queued: ['◌', '.'], running: ['●', '*'], replied: ['✓', 'v'], failed: ['✕', 'x'], rejected: ['⊘', '!'], cancelled: ['⊘', '-'], expired: ['⌛', '~'] };
  return (g[status] ?? ['•', '*'])[ascii ? 1 : 0];
}
/** Badges: intent (not `request`) and priority (not `normal`). */
export function badges(r: { intent?: string; priority?: string }, ascii = false): string[] {
  const out: string[] = [];
  if (r.priority === 'urgent') out.push(ascii ? '!! urgent' : '⚑ urgent'); else if (r.priority === 'high') out.push(ascii ? '! high' : '▲ high');
  if (r.intent === 'question') out.push(ascii ? '? question' : '❓ question'); else if (r.intent === 'fyi') out.push('fyi'); else if (r.intent === 'result') out.push('result');
  return out;
}
export const peerLabel = (p: { status: string; queued: number } | undefined): string | null => {
  if (!p || p.status === 'available') return null;
  const t: Record<string, string> = { working: 'working', busy: 'busy with you', paused: 'paused', over_cap: 'over its usage cap' };
  return `${t[p.status] ?? p.status}${p.queued ? ` · ${p.queued} queued` : ''}`;
};

/** Where an approval request came from, when not the bot acting on its own: another bot, an outside event (webhook, file, git), or an internal event trigger. */
export function viaLabel(a: { via?: { kind: string; fromAgentName?: string; eventType?: string; source?: string } | null }): string {
  const v = a.via; if (!v) return '';
  if (v.kind === 'external_event') return v.fromAgentName || 'an outside event (routine trigger)';
  if (v.kind === 'internal_event' || v.kind === 'event') {
    const ev = v.eventType ? ` (${v.eventType})` : '';
    if (v.fromAgentName) return v.eventType && !v.fromAgentName.includes(v.eventType) ? `${v.fromAgentName}${ev}` : v.fromAgentName;
    return `internal event${ev}`;
  }
  if (v.kind === 'agent_reply') return `a reply from ${v.fromAgentName || 'another bot'}`;
  if (v.kind === 'agent_message') return `a message from ${v.fromAgentName || 'another bot'}`;
  return v.fromAgentName || v.kind.replace(/_/g, ' ');
}
export const isOutsideEvent = (a: { via?: { kind: string } | null }) => a.via?.kind === 'external_event';

const INTERNAL_EVENTS = new Set(['task_completed', 'message_received', 'approval_decided', 'routine_failed']);

/** Compact trigger/provenance label for routine runs (transcript messages and run traces). */
export function routineRunLabel(src?: Record<string, any> | null): string | null {
  if (!src) return null;
  const triggerKind = String(src.triggerKind ?? src.trigger?.kind ?? '').trim();
  const eventType = String(src.eventType ?? src.triggerEvent ?? src.trigger?.eventType ?? src.via?.eventType ?? '').trim();
  const provenance = String(src.provenance ?? src.triggerProvenance ?? src.trigger?.provenance ?? src.via?.source ?? '').trim();
  const viaKind = String(src.via?.kind ?? '').trim();
  if (triggerKind === 'event' || viaKind === 'internal_event' || viaKind === 'event' || (eventType && INTERNAL_EVENTS.has(eventType))) {
    const prov = !provenance || provenance === 'internal' ? 'internal' : `internal:${provenance}`;
    return eventType ? `event:${eventType} (${prov})` : `event (${prov})`;
  }
  if (triggerKind || viaKind === 'external_event') {
    const k = triggerKind || 'external';
    const ev = eventType ? `:${eventType}` : '';
    const p = provenance ? ` (${provenance})` : '';
    return `${k}${ev}${p}`;
  }
  return null;
}
