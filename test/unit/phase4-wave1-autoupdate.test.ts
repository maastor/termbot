import fc from 'fast-check';
import { createHash, generateKeyPairSync, sign as edSign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse, reexecUpdate } from '../../src/cli.js';
import { DEFAULT_CONFIG, loadConfig, migrateConfig, saveConfig, type Config } from '../../src/config.js';
import { act, update } from '../../src/state/update.js';
import { key } from '../../src/term/input.js';
import { agent, fakeCtx, onlineModel } from '../helpers/fixtures.js';
import { serverPaths } from '../../src/server.js';
import { panelItems } from '../../src/ui/panels.js';
import { commands } from '../../src/state/commands.js';
import { view } from '../../src/ui/view.js';
import { applyStagedUpdate } from '../../src/update/apply.js';
import { CHECK_INTERVAL_MS, stageBackgroundUpdate } from '../../src/update/background.js';
import { compareVersions, keyIdOf, type Feed, type Release, type TrustedKey } from '../../src/update/core.js';
import { resolveUpdatePolicy, selectCandidateRelease, type InstallKind } from '../../src/update/policy.js';
import { readInstallRecord, runUpdate, type ServerLifecycle } from '../../src/update/service.js';
import { acquireUpdateLock, readStagedUpdate, readUpdateState, stagingRoot, writeStagedUpdate, writeUpdateState } from '../../src/update/state.js';

const tmps: string[] = [];
function mkTmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmps.push(d);
  return d;
}
afterEach(() => {
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

function makeKeyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const pubSpkiB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const keyId = keyIdOf(pubSpkiB64);
  return { privPem, keyId, trusted: { id: keyId, publicKey: pubSpkiB64, comment: 'test' } as TrustedKey };
}

function writeTarGz(dest: string, entries: Array<{ name: string; content: string | Buffer; mode?: number }>): void {
  const chunks: Buffer[] = [];
  const octal = (n: number, w: number) => n.toString(8).padStart(w - 1, '0') + '\0';
  for (const e of entries) {
    const data = Buffer.isBuffer(e.content) ? e.content : Buffer.from(e.content, 'utf8');
    const h = Buffer.alloc(512);
    h.write(e.name.slice(0, 100), 0, 'utf8');
    h.write(octal(e.mode ?? 0o644, 8), 100);
    h.write(octal(0, 8), 108);
    h.write(octal(0, 8), 116);
    h.write(octal(data.length, 12), 124);
    h.write(octal(Math.floor(Date.now() / 1000), 12), 136);
    h.fill(' ', 148, 156);
    h.write('0', 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(octal(sum, 7) + ' ', 148);
    chunks.push(h);
    if (data.length) {
      chunks.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad) chunks.push(Buffer.alloc(pad));
    }
  }
  chunks.push(Buffer.alloc(1024));
  fs.writeFileSync(dest, zlib.gzipSync(Buffer.concat(chunks)));
}

function makeSignedBundle(opts: { version: string; prerelease?: boolean; binScript: string; key: ReturnType<typeof makeKeyPair>; assetName?: string }) {
  const dir = mkTmp('upd-rel-');
  const assetName = opts.assetName ?? 'termbot-linux-x64.tar.gz';
  const archive = path.join(dir, assetName);
  writeTarGz(archive, [
    { name: 'termbot/bin/termbot', content: opts.binScript, mode: 0o755 },
    { name: 'termbot/server/package.json', content: JSON.stringify({ name: 'maestro', version: opts.version }), mode: 0o644 },
  ]);
  const buf = fs.readFileSync(archive);
  const sha256 = createHash('sha256').update(buf).digest('hex');
  const manifestBytes = Buffer.from(
    JSON.stringify({
      schema: 1,
      product: 'termbot',
      version: opts.version,
      tag: `v${opts.version}`,
      createdAt: new Date().toISOString(),
      assets: [{ name: assetName, size: buf.length, sha256 }],
    }, null, 2) + '\n',
  );
  const sig = edSign(null, manifestBytes, opts.key.privPem).toString('base64');
  const sigText = JSON.stringify({ alg: 'ed25519', keyId: opts.key.keyId, sig }) + '\n';
  fs.writeFileSync(path.join(dir, 'manifest.json'), manifestBytes);
  fs.writeFileSync(path.join(dir, 'manifest.json.sig'), sigText);
  return {
    dir,
    assetName,
    manifestBytes,
    sigBytes: Buffer.from(sigText),
    archiveBytes: buf,
    release: {
      tag: `v${opts.version}`,
      version: opts.version,
      prerelease: Boolean(opts.prerelease),
      assets: [
        { name: 'manifest.json', size: manifestBytes.length, url: `mem://${opts.version}/manifest.json` },
        { name: 'manifest.json.sig', size: sigText.length, url: `mem://${opts.version}/manifest.json.sig` },
        { name: assetName, size: buf.length, url: `mem://${opts.version}/${assetName}` },
      ],
    } as Release,
  };
}

function makeMemoryFeed(bundles: ReturnType<typeof makeSignedBundle>[]): Feed {
  const byTag = new Map(bundles.map((b) => [b.release.tag, b]));
  return {
    describe: 'memory-feed',
    async list() {
      return bundles.map((b) => b.release);
    },
    async download(release, name, dest) {
      const b = byTag.get(release.tag);
      if (!b) throw new Error(`missing ${release.tag}`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (name === 'manifest.json') fs.writeFileSync(dest, b.manifestBytes);
      else if (name === 'manifest.json.sig') fs.writeFileSync(dest, b.sigBytes);
      else if (name === b.assetName) fs.writeFileSync(dest, b.archiveBytes);
      else throw new Error(`missing asset ${name}`);
    },
  };
}

function makeInstalledRoot(version: string, dataContent = 'secret-user-data-42'): string {
  const root = mkTmp('upd-root-');
  fs.mkdirSync(path.join(root, 'app', 'bin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'server'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'app', 'bin', 'termbot'), `#!/bin/sh\necho "${version}"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'server', 'package.json'), JSON.stringify({ name: 'maestro', version }));
  fs.writeFileSync(path.join(root, 'data', 'maestro.db'), dataContent);
  fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify({ version, kind: 'binary', os: 'linux', arch: 'x64', server: { version, ref: 'test' } }));
  return root;
}

const fakeServer = {
  status: async () => ({ running: false }),
  stop: async () => false,
  start: async () => 'http://127.0.0.1:7777',
};

describe('MT-16 update policy & candidate selection properties', () => {
  it('only notifies for an unconfigured binary install; apply is explicit', () => {
    const defaults = { env: {}, config: DEFAULT_CONFIG, installKind: 'binary' as const };
    expect(resolveUpdatePolicy(defaults)).toMatchObject({ mode: 'notify', shouldCheck: true, shouldStage: false, shouldApply: false });
    expect(resolveUpdatePolicy({ ...defaults, config: { ...DEFAULT_CONFIG, autoUpdate: 'apply' } })).toMatchObject({ shouldStage: true, shouldApply: true });
    expect(resolveUpdatePolicy({ ...defaults, env: { TERMBOT_AUTO_UPDATE: 'apply' } })).toMatchObject({ shouldStage: true, shouldApply: true });
  });

  it('property: selectCandidateRelease enforces channel monotonicity and never downgrades or retries failedVersion', () => {
    const verArb = fc.tuple(
      fc.nat({ max: 3 }),
      fc.nat({ max: 5 }),
      fc.nat({ max: 5 }),
      fc.option(fc.constantFrom('alpha.1', 'beta.2', 'rc.1'), { nil: undefined }),
    ).map(([maj, min, pat, pre]) => (pre ? `${maj}.${min}.${pat}-${pre}` : `${maj}.${min}.${pat}`));

    const relArb = fc.record({
      version: verArb,
      prerelease: fc.boolean(),
    }).map(({ version, prerelease }) => ({
      tag: `v${version}`,
      version,
      prerelease,
      assets: [],
    }));

    fc.assert(
      fc.property(
        fc.array(relArb, { maxLength: 20 }),
        verArb,
        fc.option(verArb, { nil: undefined }),
        (releases, current, failedVersion) => {
          const stable = selectCandidateRelease(releases, { channel: 'stable', current, failedVersion });
          const latest = selectCandidateRelease(releases, { channel: 'latest', current, failedVersion });

          if (stable) {
            expect(stable.prerelease).toBe(false);
            expect(stable.version).not.toContain('-');
            expect(compareVersions(stable.version, current)).toBeGreaterThan(0);
            if (failedVersion) expect(compareVersions(stable.version, failedVersion)).not.toBe(0);
          }
          if (latest) {
            expect(compareVersions(latest.version, current)).toBeGreaterThan(0);
            if (failedVersion) expect(compareVersions(latest.version, failedVersion)).not.toBe(0);
          }
          if (stable && latest) {
            expect(compareVersions(latest.version, stable.version)).toBeGreaterThanOrEqual(0);
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('property: hard-disable hierarchy always overrides and git/source never mutate', () => {
    const kindArb = fc.constantFrom<InstallKind>('binary', 'source', 'git');
    const autoArb = fc.option(fc.constantFrom<'apply' | 'notify' | 'off'>('apply', 'notify', 'off'), { nil: undefined });
    const envVal = (vals: string[]) => fc.option(fc.constantFrom(...vals), { nil: undefined });

    fc.assert(
      fc.property(
        kindArb,
        autoArb,
        fc.boolean(),
        envVal(['1', 'true', '0', '']),
        envVal(['1', '0', '']),
        envVal(['0', 'off', 'apply', 'notify', '']),
        fc.boolean(),
        fc.boolean(),
        (installKind, autoUpdate, updateCheck, ci, noCheckEnv, autoEnv, noCheckFlag, noAutoFlag) => {
          const env: NodeJS.ProcessEnv = {};
          if (ci !== undefined) env.CI = ci;
          if (noCheckEnv !== undefined) env.TERMBOT_NO_UPDATE_CHECK = noCheckEnv;
          if (autoEnv !== undefined) env.TERMBOT_AUTO_UPDATE = autoEnv;

          const p = resolveUpdatePolicy({
            env,
            cliFlags: { noUpdateCheck: noCheckFlag, noAutoUpdate: noAutoFlag },
            config: { updateCheck, updateChannel: 'stable', autoUpdate },
            installKind,
          });

          const hardDisabled =
            (ci !== undefined && ['1', 'true'].includes(ci))
            || noCheckEnv === '1'
            || (autoEnv !== undefined && ['0', 'off'].includes(autoEnv))
            || noCheckFlag
            || noAutoFlag
            || !updateCheck
            || autoUpdate === 'off';

          if (hardDisabled) {
            expect(p.mode).toBe('off');
            expect(p.shouldCheck).toBe(false);
            expect(p.shouldStage).toBe(false);
            expect(p.shouldApply).toBe(false);
          }
          if (installKind !== 'binary') {
            expect(p.shouldStage).toBe(false);
            expect(p.shouldApply).toBe(false);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('MT-16 tamper rejection, lockfile, lifecycle & rollback', () => {
  it.each(['manifest', 'signature', 'metadata', 'archive'] as const)('property: a changed %s byte fails before writing staging/', async (target) => {
    const key = makeKeyPair();
    const bundle = makeSignedBundle({ version: '0.4.0', binScript: '#!/bin/sh\necho "0.4.0"\n', key });

    await fc.assert(
      fc.asyncProperty(
        fc.nat({ max: 500 }),
        async (idxRaw) => {
          const root = makeInstalledRoot('0.3.0');
          const mBytes = Buffer.from(bundle.manifestBytes);
          const sBytes = Buffer.from(bundle.sigBytes);
          const aBytes = Buffer.from(bundle.archiveBytes);
          // Changing base64 padding need not change the signature. Mutate its decoded bytes.
          const envelope = JSON.parse(sBytes.toString());
          const buf = {
            manifest: mBytes, archive: aBytes, metadata: sBytes.subarray(0, sBytes.indexOf('"sig":')),
            signature: Buffer.from(envelope.sig, 'base64'),
          }[target];
          const idx = idxRaw % buf.length;
          buf[idx] = buf[idx]! ^ 0x01;
          const sigBytes = target === 'signature'
            ? Buffer.from(JSON.stringify({ ...envelope, sig: buf.toString('base64') }) + '\n')
            : sBytes;
          const mutated = { ...bundle, manifestBytes: mBytes, sigBytes, archiveBytes: aBytes };
          const res = await stageBackgroundUpdate({
            root,
            policy: { mode: 'apply', channel: 'stable', shouldCheck: true, shouldStage: true, shouldApply: true },
            currentVersion: '0.3.0',
            feed: makeMemoryFeed([mutated]),
            keys: [key.trusted],
            platform: 'linux',
            arch: 'x64',
            forceCheck: true,
          });
          expect(res.status).toBe('failed');
          expect(fs.existsSync(stagingRoot(root))).toBe(false);
        },
      ),
      { numRuns: 10 },
    );
  });

  it('runs real lifecycle: stage -> next-start apply -> probe pass; failing probe -> rollback + failedVersion skip; data/ untouched', async () => {
    const key = makeKeyPair();
    const dataPayload = 'important-sqlite-bytes-0123456789';
    const root = makeInstalledRoot('0.3.0', dataPayload);
    const dataBefore = fs.readFileSync(path.join(root, 'data', 'maestro.db'));

    const good040 = makeSignedBundle({ version: '0.4.0', binScript: '#!/bin/sh\necho "0.4.0"\n', key });
    const bad041 = makeSignedBundle({ version: '0.4.1', binScript: '#!/bin/sh\necho "broken" >&2\nexit 1\n', key });
    const pre050 = makeSignedBundle({ version: '0.5.0-rc.1', prerelease: true, binScript: '#!/bin/sh\necho "0.5.0-rc.1"\n', key });

    // 1. stable skips prerelease and stages 0.4.1 (highest stable); wait: test 0.4.0 first
    const rStage1 = await stageBackgroundUpdate({
      root,
      policy: { mode: 'apply', channel: 'stable', shouldCheck: true, shouldStage: true, shouldApply: true },
      currentVersion: '0.3.0',
      feed: makeMemoryFeed([good040, pre050]),
      keys: [key.trusted],
      platform: 'linux',
      arch: 'x64',
      forceCheck: true,
    });
    expect(rStage1).toEqual({ status: 'staged', channel: 'stable', version: '0.4.0' });
    expect(readStagedUpdate(root)?.version).toBe('0.4.0');

    // 2. Next-start apply swaps 0.4.0 in, real --version probe passes
    const rApply1 = await applyStagedUpdate({ root, currentVersion: '0.3.0', platform: 'linux', arch: 'x64', server: fakeServer });
    expect(rApply1.status).toBe('applied');
    expect(readStagedUpdate(root)).toBeNull();
    expect(fs.readFileSync(path.join(root, 'data', 'maestro.db')).equals(dataBefore)).toBe(true);

    // 3. Stage broken 0.4.1; next-start apply probe fails -> automatic rollback to 0.4.0 + failedVersion=0.4.1
    const rStage2 = await stageBackgroundUpdate({
      root,
      policy: { mode: 'apply', channel: 'stable', shouldCheck: true, shouldStage: true, shouldApply: true },
      currentVersion: '0.4.0',
      feed: makeMemoryFeed([good040, bad041, pre050]),
      keys: [key.trusted],
      platform: 'linux',
      arch: 'x64',
      forceCheck: true,
    });
    expect(rStage2).toEqual({ status: 'staged', channel: 'stable', version: '0.4.1' });

    const rApply2 = await applyStagedUpdate({ root, currentVersion: '0.4.0', platform: 'linux', arch: 'x64', server: fakeServer });
    expect(rApply2.status).toBe('rolled-back');
    if (rApply2.status === 'rolled-back') expect(rApply2.failedVersion).toBe('0.4.1');
    expect(readUpdateState(root).failedVersion).toBe('0.4.1');
    expect(readInstallRecord(path.join(root, 'previous'))?.version).toBe('0.3.0');
    expect(fs.readFileSync(path.join(root, 'data', 'maestro.db')).equals(dataBefore)).toBe(true);

    // 4. Subsequent stable check skips failedVersion 0.4.1 (no boot loop)
    const rStage3 = await stageBackgroundUpdate({
      root,
      policy: { mode: 'apply', channel: 'stable', shouldCheck: true, shouldStage: true, shouldApply: true },
      currentVersion: '0.4.0',
      feed: makeMemoryFeed([good040, bad041, pre050]),
      keys: [key.trusted],
      platform: 'linux',
      arch: 'x64',
      forceCheck: true,
    });
    expect(rStage3).toEqual({ status: 'up-to-date', channel: 'stable' });

    // 5. latest channel DOES stage prerelease 0.5.0-rc.1
    const rStageLatest = await stageBackgroundUpdate({
      root,
      policy: { mode: 'apply', channel: 'latest', shouldCheck: true, shouldStage: true, shouldApply: true },
      currentVersion: '0.4.0',
      feed: makeMemoryFeed([good040, bad041, pre050]),
      keys: [key.trusted],
      platform: 'linux',
      arch: 'x64',
      forceCheck: true,
    });
    expect(rStageLatest).toEqual({ status: 'staged', channel: 'latest', version: '0.5.0-rc.1' });
  });

  // Each activation runs a real binary probe. Give each sequence length its own test and cleanup.
  it.each([1, 2, 3, 4])('property: %i stage/apply-pass/apply-fail steps preserve data/ bit-for-bit', async (length) => {
    const key = makeKeyPair();
    const opArb = fc.constantFrom<'good' | 'bad'>('good', 'bad');
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: length, maxLength: length }), async (ops) => {
        const sentinel = `data-${Math.random()}-payload`;
        const root = makeInstalledRoot('0.3.0', sentinel);
        let curVer = '0.3.0';
        for (let i = 0; i < ops.length; i++) {
          const nextVer = `0.3.${i + 1}`;
          const isBad = ops[i] === 'bad';
          const b = makeSignedBundle({
            version: nextVer,
            binScript: isBad ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\necho "${nextVer}"\n`,
            key,
          });
          await stageBackgroundUpdate({
            root,
            policy: { mode: 'apply', channel: 'stable', shouldCheck: true, shouldStage: true, shouldApply: true },
            currentVersion: curVer,
            feed: makeMemoryFeed([b]),
            keys: [key.trusted],
            platform: 'linux',
            arch: 'x64',
            forceCheck: true,
          });
          const res = await applyStagedUpdate({ root, currentVersion: curVer, platform: 'linux', arch: 'x64', server: fakeServer });
          if (isBad) {
            expect(res.status).toBe('rolled-back');
            expect(readUpdateState(root).failedVersion).toBe(nextVer);
          } else {
            expect(res.status).toBe('applied');
            curVer = nextVer;
          }
          expect(fs.readFileSync(path.join(root, 'data', 'maestro.db'), 'utf8')).toBe(sentinel);
        }
      }),
      { numRuns: 3 },
    );
  });

  it('enforces exclusive O_EXCL update.lock and reclaims dead PID lock', () => {
    const root = mkTmp('lock-');
    const l1 = acquireUpdateLock(root, { now: 1000, pid: process.pid });
    expect(l1).not.toBeNull();
    const l2 = acquireUpdateLock(root, { now: 1001, pid: process.pid });
    expect(l2).toBeNull();
    l1!.release();

    // Dead PID lock is reclaimed
    fs.writeFileSync(path.join(root, 'update.lock'), JSON.stringify({ pid: 999999, startedAt: 1000 }));
    const l3 = acquireUpdateLock(root, { now: 2000, pid: process.pid });
    expect(l3).not.toBeNull();
    l3!.release();
  });

  it('property: throttled check never returns latest <= current, failedVersion, prerelease on stable, or stale existingStaged', async () => {
    const verArb = fc.tuple(
      fc.nat({ max: 2 }),
      fc.nat({ max: 4 }),
      fc.nat({ max: 4 }),
      fc.option(fc.constantFrom('alpha.1', 'rc.1'), { nil: undefined }),
    ).map(([maj, min, pat, pre]) => (pre ? `${maj}.${min}.${pat}-${pre}` : `${maj}.${min}.${pat}`));

    const throwingFeed: Feed = {
      describe: 'should-not-be-called',
      async list() {
        throw new Error('feed.list() must not be called while throttled');
      },
      async download() {
        throw new Error('feed.download() must not be called while throttled');
      },
    };

    const now = 1_700_000_000_000;
    await fc.assert(
      fc.asyncProperty(
        verArb,
        fc.option(verArb, { nil: undefined }),
        fc.option(verArb, { nil: undefined }),
        fc.option(verArb, { nil: undefined }),
        fc.constantFrom<'stable' | 'latest'>('stable', 'latest'),
        fc.integer({ min: 0, max: CHECK_INTERVAL_MS - 1 }),
        async (current, cachedLatest, stagedVersion, failedVersion, channel, elapsedMs) => {
          const root = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-throttle-'));
          try {
            fs.mkdirSync(path.join(root, 'app', 'bin'), { recursive: true });
            fs.mkdirSync(path.join(root, 'server'), { recursive: true });
            fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify({ version: current, kind: 'binary', os: 'linux', arch: 'x64' }));
            writeUpdateState(root, {
              version: 1,
              lastCheckByChannel: { [channel]: now - elapsedMs },
              ...(cachedLatest !== undefined ? { latestByChannel: { [channel]: cachedLatest } } : {}),
              ...(failedVersion !== undefined ? { failedVersion } : {}),
            });
            if (stagedVersion !== undefined) {
              writeStagedUpdate(root, {
                schema: 1,
                version: stagedVersion,
                tag: `v${stagedVersion}`,
                channel,
                dir: stagedVersion,
                asset: 'termbot-linux-x64.tar.gz',
                hasServer: false,
                manifestSha256: '0'.repeat(64),
                binarySha256: '0'.repeat(64),
                stagedAt: now - elapsedMs,
              });
            }

            const isEligible = (v: string | undefined): v is string =>
              v !== undefined
              && compareVersions(v, current) > 0
              && (!failedVersion || compareVersions(v, failedVersion) !== 0)
              && (channel === 'latest' || !v.includes('-'));

            const res = await stageBackgroundUpdate({
              root,
              policy: { mode: 'apply', channel, shouldCheck: true, shouldStage: true, shouldApply: true },
              currentVersion: current,
              feed: throwingFeed,
              platform: 'linux',
              arch: 'x64',
              now,
            });

            if (isEligible(stagedVersion)) {
              expect(res).toEqual({ status: 'staged', channel, version: stagedVersion, reused: true });
              if (res.status === 'staged') {
                expect(compareVersions(res.version, current)).toBeGreaterThan(0);
                if (failedVersion) expect(compareVersions(res.version, failedVersion)).not.toBe(0);
                if (channel === 'stable') expect(res.version).not.toContain('-');
              }
            } else {
              expect(res.status).toBe('throttled');
              if (res.status === 'throttled') {
                const expectedLatest = isEligible(cachedLatest) ? cachedLatest : undefined;
                expect(res.latest).toBe(expectedLatest);
                if (res.latest !== undefined) {
                  expect(compareVersions(res.latest, current)).toBeGreaterThan(0);
                  if (failedVersion) expect(compareVersions(res.latest, failedVersion)).not.toBe(0);
                  if (channel === 'stable') expect(res.latest).not.toContain('-');
                }
              }
            }
          } finally {
            fs.rmSync(root, { recursive: true, force: true });
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it.each(Array.from({ length: 11 }, (_, i) => i + 1))('property: failure at rename #%i restores current, previous/ and data/', async (failAtRename) => {
    const key = makeKeyPair();
    const bundles = new Map<number, ReturnType<typeof makeSignedBundle>>();
    for (let offset = 0; offset <= 3; offset++) {
      const stagedVer = `0.4.${offset}`;
      bundles.set(offset, makeSignedBundle({ version: stagedVer, binScript: `#!/bin/sh\necho "${stagedVer}"\n`, key }));
    }

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<'full' | 'half-empty'>('full', 'half-empty'),
        fc.integer({ min: 0, max: 3 }),
        fc.stringMatching(/^data-[a-z0-9]{6,12}$/),
        async (stalePrevLayout, patchOffset, sentinel) => {
          const stalePrevVer = '0.1.0';
          const currentVer = `0.3.${patchOffset}`;
          const stagedVer = `0.4.${patchOffset}`;
          const root = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-midswap-'));
          try {
            fs.mkdirSync(path.join(root, 'app', 'bin'), { recursive: true });
            fs.mkdirSync(path.join(root, 'server'), { recursive: true });
            fs.mkdirSync(path.join(root, 'data'), { recursive: true });
            fs.writeFileSync(path.join(root, 'app', 'bin', 'termbot'), `#!/bin/sh\necho "${currentVer}"\n`, { mode: 0o755 });
            fs.writeFileSync(path.join(root, 'server', 'package.json'), JSON.stringify({ name: 'maestro', version: currentVer }));
            fs.writeFileSync(path.join(root, 'data', 'maestro.db'), sentinel);
            fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify({ version: currentVer, kind: 'binary', os: 'linux', arch: 'x64', server: { version: currentVer, ref: 'test' } }));

            // Pre-populate stale <root>/previous from an earlier upgrade or rollback
            const prevDir = path.join(root, 'previous');
            fs.mkdirSync(prevDir, { recursive: true });
            fs.writeFileSync(path.join(prevDir, 'install.json'), JSON.stringify({ version: stalePrevVer, kind: 'binary', os: 'linux', arch: 'x64', server: { version: stalePrevVer, ref: 'stale' } }));
            if (stalePrevLayout === 'full') {
              fs.mkdirSync(path.join(prevDir, 'app', 'bin'), { recursive: true });
              fs.mkdirSync(path.join(prevDir, 'server'), { recursive: true });
              fs.writeFileSync(path.join(prevDir, 'app', 'bin', 'termbot'), `#!/bin/sh\necho "${stalePrevVer}"\n`, { mode: 0o755 });
              fs.writeFileSync(path.join(prevDir, 'server', 'package.json'), JSON.stringify({ name: 'maestro', version: stalePrevVer }));
            }

            const stageRes = await stageBackgroundUpdate({
              root,
              policy: { mode: 'apply', channel: 'stable', shouldCheck: true, shouldStage: true, shouldApply: true },
              currentVersion: currentVer,
              feed: makeMemoryFeed([bundles.get(patchOffset)!]),
              keys: [key.trusted],
              platform: 'linux',
              arch: 'x64',
              forceCheck: true,
            });
            expect(stageRes).toEqual({ status: 'staged', channel: 'stable', version: stagedVer });

            const realRename = fs.renameSync.bind(fs);
            let calls = 0;
            const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
              if (!String(from).startsWith(root + path.sep)) return realRename(from, to);
              calls++;
              if (calls === failAtRename) {
                throw Object.assign(new Error(`simulated EIO at rename #${calls}`), { code: 'EIO' });
              }
              return realRename(from, to);
            });
            let res;
            try {
              res = await applyStagedUpdate({ root, currentVersion: currentVer, platform: 'linux', arch: 'x64', server: fakeServer });
            } finally {
              spy.mockRestore();
            }

            expect(res).toMatchObject({ status: 'rolled-back', failedVersion: stagedVer, reason: `simulated EIO at rename #${failAtRename}` });

            const binContent = fs.readFileSync(path.join(root, 'app', 'bin', 'termbot'), 'utf8');
            expect(binContent).toContain(currentVer);
            expect(binContent).not.toContain(stalePrevVer);
            expect(binContent).not.toContain(stagedVer);

            const srvPkg = JSON.parse(fs.readFileSync(path.join(root, 'server', 'package.json'), 'utf8')) as { version: string };
            expect(srvPkg.version).toBe(currentVer);
            expect(readInstallRecord(root)?.version).toBe(currentVer);
            expect(fs.readFileSync(path.join(root, 'data', 'maestro.db'), 'utf8')).toBe(sentinel);
            expect(readUpdateState(root).failedVersion).toBe(stagedVer);
            expect(readStagedUpdate(root)).toBeNull();
            expect(readInstallRecord(prevDir)?.version).toBe(stalePrevVer);
          } finally {
            fs.rmSync(root, { recursive: true, force: true });
          }
        },
      ),
      { numRuns: 3 },
    );
  });

  it('clears corrupt staged.json metadata without touching live app', async () => {
    const root = makeInstalledRoot('0.3.0');
    writeStagedUpdate(root, {
      schema: 1,
      version: '0.4.0',
      tag: 'v0.4.0',
      channel: 'stable',
      dir: '0.4.0',
      asset: 'termbot-linux-x64.tar.gz',
      hasServer: false,
      manifestSha256: '0'.repeat(64),
      binarySha256: '0'.repeat(64),
      stagedAt: Date.now(),
    });
    const res = await applyStagedUpdate({ root, currentVersion: '0.3.0', platform: 'linux', arch: 'x64', server: fakeServer });
    expect(res.status).toBe('corrupt');
    expect(fs.existsSync(path.join(root, 'app', 'bin', 'termbot'))).toBe(true);
  });
});

describe('binary update and recovery lifecycle', () => {
  const policy = { mode: 'apply', channel: 'stable', shouldCheck: true, shouldStage: true, shouldApply: true } as const;
  function setup(version = '0.4.0', prerelease = false) {
    const key = makeKeyPair();
    const root = makeInstalledRoot('0.3.0', 'unchanged');
    fs.writeFileSync(path.join(root, 'server', 'maestro'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const bundle = makeSignedBundle({ version, prerelease, binScript: `#!/bin/sh\necho "${version}"\n`, key });
    const opts = { root, env: { TERMBOT_ROOT: root, TERMBOT_HOME: root }, feed: makeMemoryFeed([bundle]), keys: [key.trusted], platform: 'linux' as const, arch: 'x64' };
    return { ...opts, policy, forceCheck: true };
  }

  function runningServer(root: string, fail?: 'start' | 'health' | 'compatibility' | 'stop') {
    let running = true;
    const events: string[] = [];
    const server: ServerLifecycle = {
      async status(env) {
        const next = readInstallRecord(root)?.version === '0.4.0';
        return {
          running, healthy: running && !(next && fail === 'health'), compatible: !(next && fail === 'compatibility'),
          url: 'http://127.0.0.1:7781', port: 7781, dataDir: serverPaths(env).data,
        };
      },
      async stop(env) {
        events.push(`stop:${serverPaths(env).launch.kind}`);
        if (fail === 'stop') throw new Error('still running');
        const was = running;
        running = false;
        return was;
      },
      async start(env) {
        const p = serverPaths(env);
        expect(p.data).toBe(path.join(root, 'data'));
        expect(fs.readFileSync(path.join(p.data, 'maestro.db'), 'utf8')).toBe('unchanged');
        events.push(`start:${p.launch.kind}:${env.TERMBOT_SERVER_PORT}`);
        if (p.launch.kind === 'multicall') {
          expect(p.launch.cmd).toBe(path.join(root, 'app', 'bin', 'termbot'));
          expect(p.launch.args).toEqual(['__maestro-server']);
          if (fail === 'start') throw new Error('failed to start candidate');
        }
        running = true;
        return 'http://127.0.0.1:7781';
      },
    };
    return { events, server, running: () => running };
  }

  it.each(['manual', 'staged'])('migrates a running separate server to multicall and back (%s)', async (mode) => {
    const opts = setup();
    const { root } = opts;
    const svc = runningServer(root);
    if (mode === 'manual') {
      expect(await runUpdate({ ...opts, server: svc.server })).toMatchObject({ changed: true, restarted: true });
    } else {
      expect((await stageBackgroundUpdate(opts)).status).toBe('staged');
      expect(await applyStagedUpdate({ ...opts, server: svc.server })).toMatchObject({ status: 'applied', restarted: true });
    }
    expect(svc.events).toEqual(['stop:legacy-binary', 'start:multicall:7781']);
    expect(svc.running()).toBe(true);
    expect(await runUpdate({ ...opts, rollback: true, server: svc.server })).toMatchObject({ to: '0.3.0', restarted: true });
    expect(svc.events.slice(2)).toEqual(['stop:multicall', 'start:legacy-binary:7781']);
    expect(svc.running()).toBe(true);
    expect((await stageBackgroundUpdate(opts)).status).toBe('up-to-date');
    expect((await applyStagedUpdate(opts)).status).toBe('none');
    expect(readInstallRecord(root)?.version).toBe('0.3.0');
  });

  it.each(['start', 'health', 'compatibility'] as const)('restores the running old service after failed %s, with no false success or retry', async (failure) => {
    const opts = setup();
    const svc = runningServer(opts.root, failure);
    await stageBackgroundUpdate(opts);
    const res = await applyStagedUpdate({ ...opts, server: svc.server });
    expect(res).toMatchObject({ status: 'rolled-back', restarted: true, failedVersion: '0.4.0' });
    expect(svc.events.at(-1)).toBe('start:legacy-binary:7781');
    expect(svc.running()).toBe(true);
    expect(readInstallRecord(opts.root)?.version).toBe('0.3.0');
    expect(readUpdateState(opts.root).lastApplied).toBeUndefined();
    expect((await stageBackgroundUpdate(opts)).status).toBe('up-to-date');
    expect(readStagedUpdate(opts.root)).toBeNull();
  });

  it.each(['stop', 'start', 'health', 'compatibility'] as const)('fails a manual update on %s and preserves the launchable pair', async (failure) => {
    const opts = setup();
    const svc = runningServer(opts.root, failure);
    const shim = path.join(opts.root, 'bin', 'termbot');
    fs.mkdirSync(path.dirname(shim));
    fs.writeFileSync(shim, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await expect(runUpdate({ ...opts, server: svc.server })).rejects.toMatchObject({ code: 'io' });
    expect(svc.running()).toBe(true);
    expect(svc.events.at(-1)).toBe(failure === 'stop' ? 'stop:legacy-binary' : 'start:legacy-binary:7781');
    expect(fs.readFileSync(shim, 'utf8')).toBe('#!/bin/sh\nexit 0\n');
    expect(readInstallRecord(opts.root)?.version).toBe('0.3.0');
    expect(readUpdateState(opts.root).lastApplied).toBeUndefined();
    expect(fs.existsSync(path.join(opts.root, 'update.lock'))).toBe(false);
  });

  it('reports a failed recovery instead of claiming the previous service restarted', async () => {
    const opts = setup();
    const svc = runningServer(opts.root);
    svc.server.start = async () => { throw new Error('port unavailable'); };
    expect((await stageBackgroundUpdate(opts)).status).toBe('staged');
    await expect(applyStagedUpdate({ ...opts, server: svc.server })).rejects.toMatchObject({
      code: 'io', recovered: false, restarted: false, message: expect.stringContaining('Recovery failed'),
    });
    expect(readInstallRecord(opts.root)?.version).toBe('0.3.0');
    expect(svc.running()).toBe(false);
    expect(readUpdateState(opts.root).lastApplied).toBeUndefined();
    expect(readUpdateState(opts.root).failedVersion).toBe('0.4.0');
    expect(fs.existsSync(path.join(opts.root, 'update.lock'))).toBe(false);
  });

  it('rejects an obsolete stage if the install has been replaced since download', async () => {
    const opts = setup();
    const file = path.join(opts.root, 'install.json');
    const initial = readInstallRecord(opts.root)!;
    fs.writeFileSync(file, JSON.stringify({ ...initial, installedAt: '2026-12-01T10:00:00Z' }));
    await stageBackgroundUpdate(opts);
    fs.writeFileSync(file, JSON.stringify({ ...initial, installedAt: '2026-12-02T10:00:00Z' }));
    const svc = runningServer(opts.root);
    expect(await applyStagedUpdate({ ...opts, server: svc.server })).toMatchObject({ status: 'skipped' });
    expect(svc.events).toEqual([]);
    expect(readStagedUpdate(opts.root)).toBeNull();
  });

  it('clears a previously staged update on manual install and on intentional rollback', async () => {
    const opts = setup();
    await stageBackgroundUpdate(opts);
    await runUpdate({ ...opts, server: fakeServer });
    expect(readStagedUpdate(opts.root)).toBeNull();
    expect(readUpdateState(opts.root).lastApplied?.to).toBe('0.4.0');
    const newer = setup('0.5.0');
    expect((await stageBackgroundUpdate({ ...newer, root: opts.root, env: opts.env })).status).toBe('staged');
    await runUpdate({ ...opts, server: fakeServer, rollback: true });
    expect(readStagedUpdate(opts.root)).toBeNull();
    expect(readUpdateState(opts.root).failedVersion).toBe('0.4.0');
    expect(readUpdateState(opts.root).lastApplied).toBeUndefined();
  });

  it.runIf(process.platform !== 'win32')('reports a failed re-exec and restores only the just-applied install', async () => {
    const opts = setup();
    await stageBackgroundUpdate(opts);
    const result = await applyStagedUpdate({ ...opts, server: fakeServer });
    if (result.status !== 'applied') throw new Error(`expected applied, got ${result.status}`);
    const missing = { ...result, newBin: path.join(opts.root, 'missing-client') };
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(await reexecUpdate(opts.root, { ...missing, installedAt: 'stale' }, [])).toBe(1);
      expect(readInstallRecord(opts.root)?.version).toBe('0.4.0');
      expect(await reexecUpdate(opts.root, missing, [])).toBe(1);
      expect(readInstallRecord(opts.root)?.version).toBe('0.3.0');
      expect(readUpdateState(opts.root).failedVersion).toBe('0.4.0');
      expect(stderr.mock.calls.flat().join('')).toContain('Rolled back termBot');
    } finally { stderr.mockRestore(); }
  });

  it('rejects a version mismatch and missing staged server before stopping the running service', async () => {
    for (const bad of ['version', 'server']) {
      const opts = setup();
      const svc = runningServer(opts.root);
      await stageBackgroundUpdate(opts);
      if (bad === 'server') fs.rmSync(path.join(stagingRoot(opts.root), '0.4.0', 'server'), { recursive: true });
      const res = await applyStagedUpdate({
        ...opts, server: svc.server,
        ...(bad === 'version' ? { probe: async () => ({ ok: false, actual: '0.3.0', reason: 'version mismatch' }) } : {}),
      });
      expect(res.status).not.toBe('applied');
      expect(svc.events).toEqual([]);
      expect(readInstallRecord(opts.root)?.version).toBe('0.3.0');
    }
  });

  it('restores the live multicall app and previous legacy rollback target after rollback restart failure', async () => {
    const opts = setup();
    const svc = runningServer(opts.root);
    await runUpdate({ ...opts, server: svc.server });
    const start = svc.server.start;
    svc.server.start = async (env) => {
      if (serverPaths(env).launch.kind === 'legacy-binary') throw new Error('old service failed');
      return start(env);
    };
    await expect(runUpdate({ ...opts, rollback: true, server: svc.server })).rejects.toMatchObject({ code: 'io' });
    expect(svc.running()).toBe(true);
    expect(readInstallRecord(opts.root)?.version).toBe('0.4.0');
    expect(readInstallRecord(path.join(opts.root, 'previous'))?.version).toBe('0.3.0');
    expect(svc.events.at(-1)).toBe('start:multicall:7781');
  });

  it('uses the UI config for manual checks, and rejects a previously staged latest release after switching to stable', async () => {
    const opts = setup('0.4.0', true);
    const config = path.join(opts.root, 'config.json');
    fs.writeFileSync(config, JSON.stringify({ ...DEFAULT_CONFIG, updateChannel: 'latest' }));
    expect(await runUpdate({ ...opts, checkOnly: true })).toMatchObject({ channel: 'latest', available: true });
    expect(await runUpdate({ ...opts, checkOnly: true, env: { ...opts.env, TERMBOT_UPDATE_CHANNEL: 'stable' } })).toMatchObject({ available: false });
    expect(await stageBackgroundUpdate({ ...opts, policy: { ...policy, channel: 'latest' } })).toMatchObject({ status: 'staged' });
    fs.writeFileSync(config, JSON.stringify(DEFAULT_CONFIG));
    expect(await applyStagedUpdate({ ...opts, channel: 'stable', server: fakeServer })).toMatchObject({ status: 'skipped' });
    expect(readStagedUpdate(opts.root)).toBeNull();
    expect(readInstallRecord(opts.root)?.version).toBe('0.3.0');
  });

  it('serializes manual install, rollback, stage and apply before any changes, even with a long-running live lock', async () => {
    const opts = setup();
    await stageBackgroundUpdate(opts);
    const lock = acquireUpdateLock(opts.root, { now: 1 })!;
    try {
      await expect(runUpdate({ ...opts, server: fakeServer })).rejects.toThrow(/lock|in progress/i);
      await expect(runUpdate({ ...opts, rollback: true, server: fakeServer })).rejects.toThrow(/lock|in progress/i);
      expect((await stageBackgroundUpdate(opts)).status).toBe('locked');
      expect((await applyStagedUpdate({ ...opts, server: fakeServer, channel: 'latest' })).status).toBe('locked');
      expect(readStagedUpdate(opts.root)?.version).toBe('0.4.0');
      expect(readInstallRecord(opts.root)?.version).toBe('0.3.0');
    } finally { lock.release(); }
  });

  it.each(['manual', 'staged'])('keeps a legacy client-only installation client-only across %s updates and rollback', async (mode) => {
    const opts = setup();
    const { root } = opts;
    fs.rmSync(path.join(root, 'server'), { recursive: true });
    fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify({ kind: 'binary', version: '0.3.0', server: { version: '', ref: 'release termbot-linux-x64.tar.gz' } }));
    const server = { ...fakeServer, status: async () => { throw new Error('no server lifecycle for client-only install'); } };
    if (mode === 'manual') {
      expect((await runUpdate({ ...opts, server })).changed).toBe(true);
    } else {
      expect((await stageBackgroundUpdate(opts)).status).toBe('staged');
      expect(readStagedUpdate(root)?.hasServer).toBe(false);
      expect((await applyStagedUpdate({ ...opts, server })).status).toBe('applied');
    }
    expect(readInstallRecord(root)?.noServer).toBe(true);
    expect(fs.existsSync(path.join(root, 'server'))).toBe(false);
    expect((await runUpdate({ ...opts, server, rollback: true })).changed).toBe(true);
    expect(readInstallRecord(root)?.noServer).toBe(true);
    expect(fs.existsSync(path.join(root, 'server'))).toBe(false);
    expect(fs.readFileSync(path.join(root, 'data', 'maestro.db'), 'utf8')).toBe('unchanged');
  });
});

describe('MT-16 TUI update status badge and Settings/palette controls', () => {
  const env = process.env;
  afterEach(() => { process.env = env; });

  function settings(kind: InstallKind, config: Config = { ...DEFAULT_CONFIG }, cols = 80, rows = 24) {
    const root = mkTmp('tui-updates-');
    process.env = { HOME: root, TERMBOT_ROOT: root };
    if (kind !== 'git') fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify({ kind, version: '0.3.0' }));
    const bot = agent('Updates');
    const m = onlineModel([bot], { cols, rows, open: bot.id });
    m.cfg = config;
    m.view = 'settings';
    m.focus = 'chat';
    m.panels.idx = panelItems(m).findIndex(row => row.key === ':upd-auto');
    const file = path.join(root, 'config.json');
    const ctx = fakeCtx(() => m);
    ctx.saveConfig = c => saveConfig(file, c);
    const enter = () => update(m, { type: 'key', key: key('enter') }, ctx);
    return { root, m, ctx, enter, saved: () => loadConfig(file) };
  }

  it('renders 80x24 and 120x36 footer badges, 7 Settings Updates rows, and palette commands', () => {
    for (const [cols, rows] of [[80, 24], [120, 36]] as const) {
      const { m } = settings('binary', { ...DEFAULT_CONFIG, autoUpdate: 'apply' }, cols, rows);
      m.update = { latest: '0.4.1', status: 'staged', channel: 'stable' };
      const text = view(m).toText();
      expect(text).toContain('↑ v0.4.1 ready');

      m.update = { latest: '0.4.1', status: 'available', channel: 'stable' };
      expect(view(m).toText()).toContain('↑ v0.4.1');

      m.view = 'settings';
      const items = panelItems(m);
      expect(items.some((x) => x.key === ':upd-auto')).toBe(true);
      expect(items.some((x) => x.key === ':upd-channel')).toBe(true);

      m.update = { status: 'rolled-back', failedVersion: '0.4.1', reason: 'probe failed' };
      const rollbackItems = panelItems(m);
      const updAutoItem = rollbackItems.find((x) => x.key === ':upd-auto');
      expect(updAutoItem).toBeDefined();
      expect(updAutoItem!.cols.map((c) => c.text).join('')).toContain('(! rollback)');
    }

    const { m, ctx, saved } = settings('git');
    const cmds = commands(m);
    expect(cmds.some((c) => c.id === 'update-auto')).toBe(true);
    expect(cmds.some((c) => c.id === 'update-channel')).toBe(true);

    act(m, 'update-auto', ctx);
    expect(m.cfg.autoUpdate).toBe('notify');
    act(m, 'update-channel', ctx);
    expect(m.cfg.updateChannel).toBe('latest');
    expect(saved().config).toMatchObject({ autoUpdate: 'notify', updateChannel: 'latest' });
  });

  it.each([
    ['binary', undefined, 'notify', 'off', 'apply'],
    ['binary', 'apply', 'apply', 'notify', 'off'],
    ['source', undefined, 'notify', 'off', 'notify'],
    ['source', 'apply', 'notify', 'off', 'notify'],
    ['git', undefined, 'off', 'notify', 'off'],
    ['git', 'apply', 'notify', 'off', 'notify'],
  ] as const)('shows and saves effective %s settings (older autoUpdate=%s)', (installKind, autoUpdate, current, next, following) => {
    const { m, ctx, enter, saved } = settings(installKind, migrateConfig({ autoUpdate }).config);
    expect(view(m).toText()).toContain(`Auto-update ${current}`);
    expect(view(m).toText()).toContain(`enter: ${next}`);
    expect(saved().exists).toBe(false);
    enter();
    expect(saved().config.autoUpdate).toBe(next);
    expect(view(m).toText()).toContain(`Auto-update ${next}`);
    act(m, 'update-auto', ctx);
    const config = saved().config;
    expect(config.autoUpdate).toBe(following);
    expect(resolveUpdatePolicy({ installKind, config, env: {} })).toMatchObject({
      mode: following, shouldCheck: following !== 'off', shouldApply: following === 'apply',
    });
  });

  it.each([
    [{ CI: '1' }, 'off', 'CI'],
    [{ TERMBOT_NO_UPDATE_CHECK: '1' }, 'off', 'TERMBOT_NO_UPDATE_CHECK'],
    [{ TERMBOT_AUTO_UPDATE: 'off' }, 'off', 'TERMBOT_AUTO_UPDATE'],
    [{ TERMBOT_AUTO_UPDATE: 'notify' }, 'notify', 'TERMBOT_AUTO_UPDATE'],
    [{ TERMBOT_AUTO_UPDATE: 'apply' }, 'apply', 'TERMBOT_AUTO_UPDATE'],
  ] as const)('honors temporary overrides without writing them to config (%j)', (overrides, mode, reason) => {
    const { m, ctx, enter, saved } = settings('binary');
    Object.assign(process.env, overrides, { TERMBOT_UPDATE_CHANNEL: 'latest' });
    const screen = view(m).toText();
    expect(screen).toContain(`Auto-update ${mode}  (${reason})`);
    expect(screen).toMatch(/Channel\s+latest  \(TERMBOT_UPDATE_CHANNEL\)/);
    enter();
    act(m, 'update-auto', ctx);
    act(m, 'update-channel', ctx);
    expect(saved().exists).toBe(false);
  });

  it('does not quietly opt a legacy disabled config back in', () => {
    const { m, enter, saved } = settings('binary', migrateConfig({ updateCheck: false, autoUpdate: 'apply' }).config);
    expect(view(m).toText()).toContain('Auto-update off  (config.updateCheck=false)');
    enter();
    expect(saved().exists).toBe(false);
  });

  it.each(['--no-auto-update', '--no-update-check'])('does not persist the one-run %s override', flag => {
    const { m, ctx, enter, saved, root } = settings('binary');
    const args = process.argv;
    try {
      process.argv = [...args, flag];
      m.cfg = parse([flag], { TERMBOT_HOME: root }).cfg;
      expect(view(m).toText()).toContain(`Auto-update off  (${flag})`);
      enter();
      act(m, 'update-channel', ctx);
      expect(saved().exists).toBe(false);
    } finally {
      process.argv = args;
    }
  });

  it('only stages a binary after the user selects apply and saves the setting', async () => {
    const { m, root, enter, saved } = settings('binary');
    const key = makeKeyPair();
    const release = makeSignedBundle({ version: '0.4.0', key, binScript: '#!/bin/sh\necho 0.4.0\n' });
    const feed = makeMemoryFeed([release]);
    const check = () => stageBackgroundUpdate({
      root, feed, keys: [key.trusted], platform: 'linux', arch: 'x64', forceCheck: true,
      policy: resolveUpdatePolicy({ env: {}, config: saved().config, installKind: 'binary' }),
    });
    expect(view(m).toText()).toContain('Auto-update notify');
    expect(await check()).toMatchObject({ status: 'available', version: '0.4.0' });
    expect(readStagedUpdate(root)).toBeNull();
    enter();
    expect(view(m).toText()).toContain('Auto-update off');
    expect(await check()).toMatchObject({ status: 'disabled' });
    expect(readStagedUpdate(root)).toBeNull();
    enter();
    expect(view(m).toText()).toContain('Auto-update apply');
    expect(await check()).toMatchObject({ status: 'staged', version: '0.4.0' });
    expect(readStagedUpdate(root)?.version).toBe('0.4.0');
    expect(readInstallRecord(root)?.version).toBe('0.3.0');
  });

  it('drops stale ready and wrong-channel notices when switching the delivery policy', () => {
    const { m, enter, ctx } = settings('binary', { ...DEFAULT_CONFIG, autoUpdate: 'apply' });
    m.update = { latest: '0.4.1', status: 'staged', channel: 'stable' };
    enter();
    expect(view(m).toText()).not.toContain('v0.4.1 ready');
    expect(view(m).toText()).toContain('v0.4.1');
    act(m, 'update-channel', ctx);
    expect(view(m).toText()).not.toContain('v0.4.1');
  });
});
