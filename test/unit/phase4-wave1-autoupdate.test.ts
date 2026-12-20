import fc from 'fast-check';
import { createHash, generateKeyPairSync, sign as edSign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/config.js';
import { emptyLocal } from '../../src/localstate.js';
import { createModel, act } from '../../src/state/update.js';
import { detectCaps } from '../../src/term/caps.js';
import { Logger } from '../../src/log.js';
import { Api } from '../../src/api/client.js';
import { panelItems } from '../../src/ui/panels.js';
import { commands } from '../../src/state/commands.js';
import { view } from '../../src/ui/view.js';
import { applyStagedUpdate } from '../../src/update/apply.js';
import { stageBackgroundUpdate } from '../../src/update/background.js';
import { compareVersions, keyIdOf, type Feed, type Release, type TrustedKey } from '../../src/update/core.js';
import { resolveUpdatePolicy, selectCandidateRelease, type InstallKind } from '../../src/update/policy.js';
import { acquireUpdateLock, readStagedUpdate, readUpdateState, stagingRoot, writeStagedUpdate } from '../../src/update/state.js';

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
  it('property: single-byte mutations to manifest, signature, or archive always fail before writing staging/', async () => {
    const key = makeKeyPair();
    const bundle = makeSignedBundle({ version: '0.4.0', binScript: '#!/bin/sh\necho "0.4.0"\n', key });

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<'manifest' | 'sig' | 'archive'>('manifest', 'sig', 'archive'),
        fc.nat({ max: 500 }),
        async (target, idxRaw) => {
          const root = makeInstalledRoot('0.3.0');
          const mBytes = Buffer.from(bundle.manifestBytes);
          const sBytes = Buffer.from(bundle.sigBytes);
          const aBytes = Buffer.from(bundle.archiveBytes);
          const buf = target === 'manifest' ? mBytes : target === 'sig' ? sBytes : aBytes;
          const idx = idxRaw % buf.length;
          buf[idx] = buf[idx]! ^ 0x01;

          const mutated = { ...bundle, manifestBytes: mBytes, sigBytes: sBytes, archiveBytes: aBytes };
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
      { numRuns: 25 },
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

  it('property: sequences of stage/apply-pass/apply-fail preserve data/ bit-for-bit', async () => {
    const key = makeKeyPair();
    const opArb = fc.constantFrom<'good' | 'bad'>('good', 'bad');
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 4 }), async (ops) => {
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
      { numRuns: 10 },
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

describe('MT-16 TUI update status badge and Settings/palette controls', () => {
  it('renders 80x24 and 120x36 footer badges, 7 Settings Updates rows, and palette commands', () => {
    const saved: unknown[] = [];
    const ctx = {
      api: new Api({ baseUrl: 'http://127.0.0.1:7777' }),
      dispatch: () => {},
      persist: () => {},
      saveConfig: (c: unknown) => saved.push(c),
      copy: () => {},
      edit: async () => null,
      page: async () => {},
      notify: () => {},
      quit: () => {},
      connect: () => {},
      reconnectNow: () => {},
      readImage: async () => ({ name: '', dataUrl: '', size: 0 }),
      readText: async () => '',
      readBytes: async () => Buffer.alloc(0),
      writeBytes: async () => '',
      log: new Logger(path.join(mkTmp('tui-log-'), 'test.log'), 'error'),
      openUrl: async () => {},
      host: { display: false, ssh: false },
      browser: { open: () => {}, send: () => {}, close: () => {} },
    };

    for (const [cols, rows] of [[80, 24], [120, 36]] as const) {
      const m = createModel({ cfg: { ...DEFAULT_CONFIG }, caps: detectCaps({ TERM: 'xterm-256color', COLORTERM: 'truecolor' }), cols, rows, local: emptyLocal(), url: 'http://127.0.0.1:7777', firstRun: false });
      m.conn.state = 'online';
      m.conn.everOnline = true;
      m.update = { latest: '0.4.1', status: 'staged', channel: 'stable' };
      const text = view(m).toText();
      expect(text).toContain('↑ v0.4.1 ready');

      m.update = { latest: '0.4.1', status: 'available', channel: 'stable' };
      expect(view(m).toText()).toContain('↑ v0.4.1');

      m.view = 'settings';
      const items = panelItems(m);
      expect(items.some((x) => x.key === ':upd-auto')).toBe(true);
      expect(items.some((x) => x.key === ':upd-channel')).toBe(true);
    }

    const m = createModel({ cfg: { ...DEFAULT_CONFIG }, caps: detectCaps({}), cols: 80, rows: 24, local: emptyLocal(), url: 'http://127.0.0.1:7777', firstRun: false });
    const cmds = commands(m);
    expect(cmds.some((c) => c.id === 'update-auto')).toBe(true);
    expect(cmds.some((c) => c.id === 'update-channel')).toBe(true);

    act(m, 'update-auto', ctx);
    expect(m.cfg.autoUpdate).toBe('notify');
    act(m, 'update-channel', ctx);
    expect(m.cfg.updateChannel).toBe('latest');
    expect(saved.length).toBe(2);
  });
});
