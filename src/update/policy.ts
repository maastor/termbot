import fs from 'node:fs';
import path from 'node:path';
import type { AutoUpdateMode, Config } from '../config.js';
import { envVar } from '../env.js';
import { rootDir } from '../server.js';
import { compareVersions, isChannel, parseVersion, type Channel, type Release } from './core.js';
import { readInstallRecord } from './install.js';

export type InstallKind = 'binary' | 'source' | 'git';

export interface CliUpdateFlags {
  noUpdateCheck?: boolean;
  noAutoUpdate?: boolean;
}

export interface UpdatePolicyInput {
  env: NodeJS.ProcessEnv;
  cliFlags?: CliUpdateFlags;
  config: Pick<Config, 'updateCheck' | 'updateChannel' | 'autoUpdate'>;
  installKind: InstallKind;
}

export interface UpdatePolicy {
  mode: AutoUpdateMode;
  channel: Channel;
  shouldCheck: boolean;
  shouldStage: boolean;
  shouldApply: boolean;
  disabledReason?: string;
}

function isTruthyFlag(val: string | undefined): boolean {
  if (val === undefined) return false;
  const s = val.trim().toLowerCase();
  return s !== '' && s !== '0' && s !== 'false' && s !== 'no' && s !== 'off';
}

function envMode(env: NodeJS.ProcessEnv): AutoUpdateMode | undefined {
  const mode = env.TERMBOT_AUTO_UPDATE?.trim().toLowerCase();
  if (mode === '0' || mode === 'false' || mode === 'off') return 'off';
  return mode === 'apply' || mode === 'notify' ? mode : undefined;
}

function hasGitAncestor(startDir: string): boolean {
  let dir = path.resolve(startDir);
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '.git'))) return true;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return false;
}

/**
 * Determine how this termBot installation was provisioned:
 * - 'binary': installed via install.sh / install.ps1 binary release (apply is opt-in)
 * - 'git': running from a git checkout (autoUpdate defaults to 'off', never mutates checkout)
 * - 'source': npm/tarball source install (autoUpdate defaults to 'notify', never mutates source)
 */
export function detectInstallKind(
  root: string,
  opts: { moduleDir?: string; isBunCompiled?: boolean } = {},
): InstallKind {
  const rec = readInstallRecord(root);
  if (rec?.kind === 'binary') return 'binary';
  if (rec?.kind === 'source') return 'source';
  const compiled = opts.isBunCompiled ?? Boolean((globalThis as Record<string, unknown>).__TERMBOT_MULTICALL__);
  if (!compiled && opts.moduleDir && hasGitAncestor(opts.moduleDir)) return 'git';
  if (!compiled && hasGitAncestor(import.meta.dirname)) return 'git';
  return 'source';
}

/**
 * Pure update policy resolution enforcing hard-disable precedence and install-kind safety invariants.
 */
export function resolveUpdatePolicy(input: UpdatePolicyInput): UpdatePolicy {
  const { env, cliFlags = {}, config, installKind } = input;
  const envChannel = env.TERMBOT_UPDATE_CHANNEL?.trim();
  const channel: Channel = isChannel(envChannel) ? envChannel : isChannel(config.updateChannel) ? config.updateChannel : 'stable';

  const envAutoMode = envMode(env);

  if (isTruthyFlag(env.CI)) {
    return { mode: 'off', channel, shouldCheck: false, shouldStage: false, shouldApply: false, disabledReason: 'CI' };
  }
  if (isTruthyFlag(envVar(env, 'NO_UPDATE_CHECK'))) {
    return { mode: 'off', channel, shouldCheck: false, shouldStage: false, shouldApply: false, disabledReason: 'TERMBOT_NO_UPDATE_CHECK' };
  }
  if (envAutoMode === 'off') {
    return { mode: 'off', channel, shouldCheck: false, shouldStage: false, shouldApply: false, disabledReason: 'TERMBOT_AUTO_UPDATE' };
  }
  if (cliFlags.noUpdateCheck === true) {
    return { mode: 'off', channel, shouldCheck: false, shouldStage: false, shouldApply: false, disabledReason: '--no-update-check' };
  }
  if (cliFlags.noAutoUpdate === true) {
    return { mode: 'off', channel, shouldCheck: false, shouldStage: false, shouldApply: false, disabledReason: '--no-auto-update' };
  }
  if (config.updateCheck === false) {
    return { mode: 'off', channel, shouldCheck: false, shouldStage: false, shouldApply: false, disabledReason: 'config.updateCheck=false' };
  }
  if (config.autoUpdate === 'off') {
    return { mode: 'off', channel, shouldCheck: false, shouldStage: false, shouldApply: false, disabledReason: 'config.autoUpdate=off' };
  }

  const defaultMode: AutoUpdateMode = installKind === 'git' ? 'off' : 'notify';
  const requestedMode: AutoUpdateMode = envAutoMode ?? config.autoUpdate ?? defaultMode;

  if (requestedMode === 'off') {
    return { mode: 'off', channel, shouldCheck: false, shouldStage: false, shouldApply: false, disabledReason: `installKind=${installKind}` };
  }

  const canMutate = installKind === 'binary';
  const effectiveMode: AutoUpdateMode = !canMutate && requestedMode === 'apply' ? 'notify' : requestedMode;

  return {
    mode: effectiveMode,
    channel,
    shouldCheck: true,
    shouldStage: canMutate && effectiveMode === 'apply',
    shouldApply: canMutate && effectiveMode === 'apply',
  };
}

// Settings redraws on every frame. Read install.json once per config, not per frame.
const installKinds = new WeakMap<Config, InstallKind>();
const cycle: Record<AutoUpdateMode, AutoUpdateMode> = { apply: 'notify', notify: 'off', off: 'apply' };

export function updateSettings(config: Config) {
  const env = process.env;
  let installKind = installKinds.get(config);
  if (!installKind) {
    installKind = detectInstallKind(rootDir(env));
    installKinds.set(config, installKind);
  }
  const cliFlags = {
    noAutoUpdate: process.argv.includes('--no-auto-update'),
    noUpdateCheck: process.argv.includes('--no-update-check'),
  };
  const input = { env, config, installKind, cliFlags };
  const policy = resolveUpdatePolicy(input);
  const next = resolveUpdatePolicy({ ...input, config: { ...config, autoUpdate: cycle[policy.mode] } });
  const modeLock = next.mode === policy.mode && policy.disabledReason
    ? policy.disabledReason : envMode(env) ? 'TERMBOT_AUTO_UPDATE' : undefined;
  const channelLock = isChannel(env.TERMBOT_UPDATE_CHANNEL?.trim()) ? 'TERMBOT_UPDATE_CHANNEL'
    : cliFlags.noAutoUpdate || cliFlags.noUpdateCheck ? policy.disabledReason : undefined;
  const nextChannel: Channel = policy.channel === 'latest' ? 'stable' : 'latest';
  return { ...policy, nextMode: next.mode, nextChannel, modeLock, channelLock };
}

/**
 * Pure monotonic release candidate selector.
 * - `stable` never selects a prerelease (either `r.prerelease` flag or semver prerelease tag).
 * - Never selects a version `<= current` or matching `failedVersion` unless `force` is true.
 */
export function selectCandidateRelease(
  releases: readonly Release[],
  opts: { channel: Channel; current: string; failedVersion?: string; force?: boolean },
): Release | null {
  let best: Release | null = null;
  for (const r of releases) {
    const parsed = parseVersion(r.version);
    if (!parsed) continue;
    if (opts.channel === 'stable' && (r.prerelease || parsed.pre.length > 0)) continue;
    if (!opts.force) {
      if (compareVersions(r.version, opts.current) <= 0) continue;
      if (opts.failedVersion && compareVersions(r.version, opts.failedVersion) === 0) continue;
    }
    if (!best || compareVersions(r.version, best.version) > 0) best = r;
  }
  return best;
}
