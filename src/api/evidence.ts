/** Client-side redaction for Evidence store payloads and display text. */

const REDACTED = '[redacted]';

const PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi;
const URL_BASIC_AUTH_RE = /\b([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^/\s@]+)(@)/gi;
const BEARER_RE = /\b(Bearer)\s+([A-Za-z0-9._~+/=-]{6,})/gi;
const ASSIGNMENT_RE =
  /\b([A-Za-z0-9_.-]*(?:bearer|token|api[-_]?key|password|passwd|secret)[A-Za-z0-9_.-]*)(["']?)(\s*[:=]\s*)(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s&;,)"'}]+))/gi;
const GH_TOKEN_RE = /\bgh[pousr]_[A-Za-z0-9_]{6,}\b/g;
const SK_TOKEN_RE = /\bsk-[A-Za-z0-9_-]{6,}\b/g;
const SLACK_TOKEN_RE = /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g;
const GOOGLE_KEY_RE = /\bAIza[A-Za-z0-9_-]{20,}\b/g;
const AWS_KEY_RE = /\bAKIA[0-9A-Z]{16}\b/g;

/** Redact secrets (bearer/token/api-key/password/secret assignments, URL creds, ghp_/gho_/sk-, etc.). Idempotent. */
export function redactEvidenceText(raw: string): string {
  if (!raw) return raw;
  let out = raw;
  out = out.replace(PRIVATE_KEY_RE, REDACTED);
  out = out.replace(URL_BASIC_AUTH_RE, (_m, prefix: string, pass: string, at: string) =>
    pass === REDACTED ? _m : `${prefix}${REDACTED}${at}`,
  );
  out = out.replace(BEARER_RE, (_m, scheme: string, val: string) =>
    val === REDACTED ? _m : `${scheme} ${REDACTED}`,
  );
  out = out.replace(
    ASSIGNMENT_RE,
    (
      match,
      key: string,
      keyQuote: string,
      sep: string,
      dqVal: string | undefined,
      sqVal: string | undefined,
      bareVal: string | undefined,
    ) => {
      if (dqVal !== undefined) {
        if (!dqVal || dqVal === REDACTED) return match;
        return `${key}${keyQuote}${sep}"${REDACTED}"`;
      }
      if (sqVal !== undefined) {
        if (!sqVal || sqVal === REDACTED) return match;
        return `${key}${keyQuote}${sep}'${REDACTED}'`;
      }
      if (!bareVal || bareVal === REDACTED) return match;
      return `${key}${keyQuote}${sep}${REDACTED}`;
    },
  );
  out = out.replace(GH_TOKEN_RE, REDACTED);
  out = out.replace(SK_TOKEN_RE, REDACTED);
  out = out.replace(SLACK_TOKEN_RE, REDACTED);
  out = out.replace(GOOGLE_KEY_RE, REDACTED);
  out = out.replace(AWS_KEY_RE, REDACTED);
  return out;
}

/** Return a shallow copy of an Evidence-like payload with `title`, `body`, and `url` redacted. */
export function redactEvidence<T extends { title?: string; body?: string | null; url?: string | null }>(ev: T): T {
  const next: T = { ...ev };
  if (typeof next.title === 'string') next.title = redactEvidenceText(next.title);
  if (typeof next.body === 'string') next.body = redactEvidenceText(next.body);
  if (typeof next.url === 'string') next.url = redactEvidenceText(next.url);
  return next;
}
