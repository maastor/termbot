import { compareVersions, parseVersion } from '../update/core.js';
import { MIN_SERVER } from './client.js';
import type { Health } from './types.js';

export const SUPPORTED_API_VERSION = 1;
export const MAX_SUPPORTED_API_VERSION = 1;

export type CompatibilityOutcome =
  | { kind: 'compatible'; apiVersion: number; serverVersion: string; features: ReadonlySet<string> }
  | { kind: 'legacy-compatible'; apiVersion: 0; serverVersion: string; features: ReadonlySet<string> }
  | { kind: 'client-too-old'; reason: string; apiVersion?: number; minClientVersion?: string; serverVersion: string }
  | { kind: 'server-too-old'; reason: string; minServerVersion: string; serverVersion: string };

export interface NegotiateOpts {
  minServer?: string;
  maxApiVersion?: number;
}

function collectFeatures(raw: unknown): ReadonlySet<string> {
  const out = new Set<string>();
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) out.add(item);
  }
  return out;
}

/**
 * Pure capability contract negotiation between termBot and Maestro `/api/health`.
 * Never throws on malformed or missing optional fields; unknown `features[]` are ignored safely.
 */
export function negotiateCapabilities(
  health: Health,
  clientVersion = '0.0.0',
  opts: NegotiateOpts = {},
): CompatibilityOutcome {
  const minServer = opts.minServer ?? MIN_SERVER;
  const maxApiVersion = opts.maxApiVersion ?? MAX_SUPPORTED_API_VERSION;
  const serverVersion = typeof health?.version === 'string' ? health.version : '';
  const features = collectFeatures(health?.features);

  if (!parseVersion(serverVersion) || compareVersions(serverVersion, minServer) < 0) {
    return {
      kind: 'server-too-old',
      minServerVersion: minServer,
      serverVersion,
      reason: `Server version ${serverVersion || '(unknown)'} is older than ${minServer}, the oldest this client supports. Update Maestro.`,
    };
  }

  const rawApi = health?.apiVersion;
  if (typeof rawApi === 'number' && Number.isFinite(rawApi) && rawApi > maxApiVersion) {
    return {
      kind: 'client-too-old',
      apiVersion: rawApi,
      serverVersion,
      reason: `Server requires a newer termBot (apiVersion ${rawApi}; max supported is ${maxApiVersion}). Run \`termbot update\`.`,
    };
  }

  const rawMinClient = health?.minClientVersion;
  if (typeof rawMinClient === 'string' && parseVersion(rawMinClient) && compareVersions(clientVersion, rawMinClient) < 0) {
    return {
      kind: 'client-too-old',
      minClientVersion: rawMinClient,
      ...(typeof rawApi === 'number' && Number.isFinite(rawApi) ? { apiVersion: rawApi } : {}),
      serverVersion,
      reason: `Server requires termBot ${rawMinClient} or newer (current: ${clientVersion}). Run \`termbot update\`.`,
    };
  }

  if (typeof rawApi === 'number' && Number.isInteger(rawApi) && rawApi >= 1) {
    return {
      kind: 'compatible',
      apiVersion: rawApi,
      serverVersion,
      features,
    };
  }

  return {
    kind: 'legacy-compatible',
    apiVersion: 0,
    serverVersion,
    features,
  };
}
