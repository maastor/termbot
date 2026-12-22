import type { WorkspaceView } from '../api/types.js';

/** Matches Maestro's WORKSPACE_PREVIEW_BYTES so truncated or oversized files are never overwritten. */
export const MAX_EDIT_BYTES = 200_000;

const CONTROL_OR_BIDI = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
const WINDOWS_DRIVE = /^[a-zA-Z]:/;

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Validate a single file name (no path separators, traversal, null/control/bidi chars). */
export function validateFileName(raw: string): ValidationResult<string> {
  const name = raw.trim();
  if (!name) return { ok: false, error: 'File name is required.' };
  if (name === '.' || name === '..') return { ok: false, error: 'Invalid file name.' };
  if (name.length > 255) return { ok: false, error: 'File name is too long (max 255 chars).' };
  if (name.includes('/') || name.includes('\\')) return { ok: false, error: 'File name cannot contain path separators.' };
  if (CONTROL_OR_BIDI.test(name)) return { ok: false, error: 'File name contains invalid control characters.' };
  return { ok: true, value: name };
}

/** Validate and normalize a workspace-relative path, rejecting traversal and absolute paths. */
export function validateWorkspacePath(raw: string): ValidationResult<string> {
  if (raw.includes('\0') || raw.includes('\\')) return { ok: false, error: 'Invalid workspace path.' };
  if (CONTROL_OR_BIDI.test(raw)) return { ok: false, error: 'Workspace path contains invalid control characters.' };
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '.') return { ok: true, value: '.' };
  if (trimmed.startsWith('/') || WINDOWS_DRIVE.test(trimmed)) return { ok: false, error: 'Absolute paths are not allowed.' };
  const parts: string[] = [];
  for (const seg of trimmed.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return { ok: false, error: 'Path traversal ("..") is not allowed.' };
    if (seg.length > 255) return { ok: false, error: 'Path segment is too long.' };
    parts.push(seg);
  }
  return { ok: true, value: parts.length ? parts.join('/') : '.' };
}

/** Split a workspace-relative file path into its validated parent dir and file name. */
export function splitDirAndName(relPath: string): ValidationResult<{ dir: string; name: string }> {
  const checked = validateWorkspacePath(relPath);
  if (!checked.ok) return checked;
  if (checked.value === '.') return { ok: false, error: 'Cannot target the workspace root.' };
  const slash = checked.value.lastIndexOf('/');
  const dir = slash < 0 ? '.' : checked.value.slice(0, slash);
  const nameRaw = slash < 0 ? checked.value : checked.value.slice(slash + 1);
  const nameChecked = validateFileName(nameRaw);
  if (!nameChecked.ok) return nameChecked;
  if (relPath !== checked.value || nameRaw !== nameChecked.value) return { ok: false, error: 'Cannot target a normalized file name.' };
  return { ok: true, value: { dir, name: nameChecked.value } };
}

/** Check whether a previewed workspace file is safe to open in $EDITOR and save back. */
export function canEditWorkspaceFile(v: Extract<WorkspaceView, { type: 'file' }>): { ok: true } | { ok: false; reason: string } {
  if (v.binary) return { ok: false, reason: 'Binary file. Press d to download it.' };
  if (v.truncated || v.size > MAX_EDIT_BYTES) return { ok: false, reason: `File is too large to edit safely (limit ${Math.round(MAX_EDIT_BYTES / 1000)} KB).` };
  if (v.content.includes('\0')) return { ok: false, reason: 'File contains null bytes and cannot be edited as text.' };
  return { ok: true };
}

/** Check whether edited or newly created text content is safe to upload. */
export function isSafeTextContent(content: string): { ok: true; bytes: number } | { ok: false; reason: string } {
  if (content.includes('\0')) return { ok: false, reason: 'Binary / null-byte content cannot be saved as a text file.' };
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > MAX_EDIT_BYTES) return { ok: false, reason: `File exceeds the ${Math.round(MAX_EDIT_BYTES / 1000)} KB edit limit.` };
  return { ok: true, bytes };
}

/** Extract a safe lowercase file extension for temp editor files. */
export function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return 'txt';
  const ext = name.slice(dot + 1);
  return /^[a-zA-Z0-9]{1,10}$/.test(ext) ? ext.toLowerCase() : 'txt';
}
