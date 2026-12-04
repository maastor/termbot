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

/** Where an approval request came from, when not the bot acting on its own: another bot, or an outside event (webhook, file, git). */
export function viaLabel(a: { via?: { kind: string; fromAgentName?: string } | null }): string {
  const v = a.via; if (!v) return '';
  if (v.kind === 'external_event') return v.fromAgentName || 'an outside event (routine trigger)';
  if (v.kind === 'agent_reply') return `a reply from ${v.fromAgentName || 'another bot'}`;
  if (v.kind === 'agent_message') return `a message from ${v.fromAgentName || 'another bot'}`;
  return v.fromAgentName || v.kind.replace(/_/g, ' ');
}
export const isOutsideEvent = (a: { via?: { kind: string } | null }) => a.via?.kind === 'external_event';
