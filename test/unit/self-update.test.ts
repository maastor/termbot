import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign as edSign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { parse, updateCmd, UsageError } from '../../src/cli.js';
import { keyIdOf, UpdateError, type Feed, type Release, type TrustedKey } from '../../src/update/core.js';
import { RELEASE_KEYS } from '../../src/update/keys.js';
import {
  feedFor,
  platformTarget,
  readInstallRecord,
  runUpdate,
  trustedKeys,
  type DarwinPostInstallPaths,
  type ServerLifecycle,
} from '../../src/update/service.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
const tmps: string[] = [];

function mkTmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmps.push(d);
  return d;
}

afterEach(() => {
  while (tmps.length) {
    const d = tmps.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

interface EphemeralKey {
  privPem: string;
  pubSpkiB64: string;
  keyId: string;
  trusted: TrustedKey;
}

function makeKeyPair(): EphemeralKey {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const pubSpkiB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const keyId = keyIdOf(pubSpkiB64);
  return { privPem, pubSpkiB64, keyId, trusted: { id: keyId, publicKey: pubSpkiB64, comment: 'test-key' } };
}

/** Creates a valid ustar `.tar.gz` archive with arbitrary entries (including custom paths/modes for tests). */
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
    chunks.push(h, data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024));
  fs.writeFileSync(dest, zlib.gzipSync(Buffer.concat(chunks)));
}

function makeSignedReleaseDir(opts: {
  version: string;
  serverVersion?: string;
  assetName?: string;
  key: EphemeralKey;
  product?: string;
  extraEntries?: Array<{ name: string; content: string | Buffer; mode?: number }>;
  useSignScript?: boolean;
}): { dir: string; assetName: string; archivePath: string } {
  const dir = mkTmp(`termbot-rel-${opts.version}-`);
  const assetName = opts.assetName ?? 'termbot-linux-x64.tar.gz';
  const archivePath = path.join(dir, assetName);
  const serverVersion = opts.serverVersion ?? opts.version;

  const entries: Array<{ name: string; content: string | Buffer; mode?: number }> = [
    { name: 'termbot/bin/termbot', content: `#!/bin/sh\necho "${opts.version}"\n`, mode: 0o755 },
    { name: 'termbot/server/maestro', content: `#!/bin/sh\necho "maestro-${serverVersion}"\n`, mode: 0o755 },
    { name: 'termbot/server/package.json', content: JSON.stringify({ name: 'maestro', version: serverVersion }, null, 2) + '\n', mode: 0o644 },
    { name: 'termbot/build.json', content: JSON.stringify({ termbot: opts.version, server: serverVersion }), mode: 0o644 },
    ...(opts.extraEntries ?? []),
  ];
  writeTarGz(archivePath, entries);

  if (opts.useSignScript) {
    execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/release/sign.mjs'), '--dir', dir, '--product', opts.product ?? 'termbot', '--version', opts.version],
      { env: { ...process.env, RELEASE_SIGNING_KEY: opts.key.privPem }, stdio: 'pipe' },
    );
  } else {
    const buf = fs.readFileSync(archivePath);
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const manifest = {
      schema: 1,
      product: opts.product ?? 'termbot',
      version: opts.version,
      tag: `v${opts.version}`,
      createdAt: new Date().toISOString(),
      assets: [{ name: assetName, size: buf.length, sha256 }],
    };
    const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    const sig = { alg: 'ed25519', keyId: opts.key.keyId, sig: edSign(null, bytes, opts.key.privPem).toString('base64') };
    fs.writeFileSync(path.join(dir, 'manifest.json'), bytes);
    fs.writeFileSync(path.join(dir, 'manifest.json.sig'), JSON.stringify(sig) + '\n');
    fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${sha256}  ${assetName}\n`);
  }

  return { dir, assetName, archivePath };
}

function makeInstalledRoot(opts: { version?: string; kind?: string; os?: string; arch?: string; withServer?: boolean } = {}): string {
  const root = mkTmp('termbot-root-');
  const version = opts.version ?? '0.1.0';
  const kind = opts.kind ?? 'binary';
  fs.mkdirSync(path.join(root, 'app', 'bin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'app', 'bin', 'termbot'), `#!/bin/sh\necho "${version}"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'data', 'user.db'), 'precious-user-data');
  if (opts.withServer !== false) {
    fs.mkdirSync(path.join(root, 'server'), { recursive: true });
    fs.writeFileSync(path.join(root, 'server', 'maestro'), `#!/bin/sh\necho "maestro-${version}"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(root, 'server', 'package.json'), JSON.stringify({ name: 'maestro', version }));
  }
  fs.writeFileSync(
    path.join(root, 'install.json'),
    JSON.stringify({
      version,
      kind,
      installedAt: '2026-12-01T00:00:00Z',
      os: opts.os ?? 'linux',
      arch: opts.arch ?? 'x64',
      server: opts.withServer === false ? { version: '', ref: '' } : { version, ref: 'release termbot-linux-x64.tar.gz' },
    }),
  );
  return root;
}

function mockServer(running: boolean): { lifecycle: ServerLifecycle; events: string[] } {
  const events: string[] = [];
  let isRunning = running;
  return {
    events,
    lifecycle: {
      async status() {
        events.push('status');
        return { running: isRunning };
      },
      async stop() {
        events.push('stop');
        const was = isRunning;
        isRunning = false;
        return was;
      },
      async start() {
        events.push('start');
        isRunning = true;
        return 'http://127.0.0.1:7777';
      },
    },
  };
}

function makeFakeFeed(releases: Array<{ tag: string; prerelease?: boolean; dir: string }>): Feed {
  const rels: Release[] = releases.map((r) => ({
    tag: r.tag,
    version: r.tag.replace(/^v/, ''),
    prerelease: !!r.prerelease,
    assets: fs.readdirSync(r.dir).map((name) => ({
      name,
      size: fs.statSync(path.join(r.dir, name)).size,
      url: `https://example.test/${r.tag}/${name}`,
    })),
  }));
  const byTag = new Map(releases.map((r) => [r.tag, r.dir]));
  return {
    describe: 'fake-feed',
    async list() {
      return rels;
    },
    async download(rel, name, dest) {
      const src = path.join(byTag.get(rel.tag)!, name);
      if (!fs.existsSync(src)) throw new UpdateError(`Missing ${name}`, 'none');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
    },
  };
}

describe('release keys & target helpers', () => {
  it('trusts the maastor Ed25519 release key 2f150aaeffd15da8', () => {
    expect(RELEASE_KEYS.length).toBeGreaterThanOrEqual(1);
    const k = RELEASE_KEYS.find((x) => x.id === '2f150aaeffd15da8');
    expect(k).toBeDefined();
    expect(k!.publicKey).toBe('MCowBQYDK2VwAyEADKByr4qleMgprr2Ca0LTWVZH6nYIM3kMUbyu8Vkk7Ow=');
    expect(keyIdOf(k!.publicKey)).toBe(k!.id);
  });

  it('merges TERMBOT_UPDATE_TRUSTED_KEYS and resolves platform targets', () => {
    const kp = makeKeyPair();
    const keys = trustedKeys({ TERMBOT_UPDATE_TRUSTED_KEYS: kp.pubSpkiB64 });
    expect(keys.some((k) => k.id === kp.keyId)).toBe(true);
    expect(platformTarget('darwin', 'arm64')).toEqual({ os: 'darwin', arch: 'arm64', asset: 'termbot-darwin-arm64.tar.gz', exe: '' });
    expect(platformTarget('linux', 'x64')).toEqual({ os: 'linux', arch: 'x64', asset: 'termbot-linux-x64.tar.gz', exe: '' });
    expect(platformTarget('win32', 'x64')).toEqual({ os: 'windows', arch: 'x64', asset: 'termbot-windows-x64.zip', exe: '.exe' });
    expect(feedFor({ TERMBOT_UPDATE_URL: 'https://mirror.example.com/termbot' }).describe).toBe('https://mirror.example.com/termbot');
  });
});

describe('signed termbot update', () => {
  it('verifies & installs a signed --from release (via sign.mjs + verify.mjs), keeps data, and rolls back cleanly', async () => {
    const key = makeKeyPair();
    const root = makeInstalledRoot({ version: '0.1.0' });
    const rel = makeSignedReleaseDir({ version: '0.2.0', key, useSignScript: true });

    // Confirm verify.mjs also passes with the ephemeral public key
    const verifyOut = execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/release/verify.mjs'), '--dir', rel.dir, '--product', 'termbot', '--version', '0.2.0', '--pubkey', key.pubSpkiB64],
      { encoding: 'utf8' },
    );
    expect(verifyOut).toContain('signature and checksums ok');

    const srv = mockServer(true);
    const darwinCalls: DarwinPostInstallPaths[] = [];
    const res = await runUpdate({
      root,
      from: rel.dir,
      keys: [key.trusted],
      platform: 'linux',
      arch: 'x64',
      server: srv.lifecycle,
      onDarwinPostInstall: (p) => { darwinCalls.push(p); },
    });

    expect(res.changed).toBe(true);
    expect(res.from).toBe('0.1.0');
    expect(res.to).toBe('0.2.0');
    expect(res.restarted).toBe(true);
    expect(srv.events).toEqual(['status', 'stop', 'start']);
    expect(darwinCalls).toHaveLength(0);

    // Installed files & install.json updated; data untouched; previous saved
    expect(fs.readFileSync(path.join(root, 'app', 'bin', 'termbot'), 'utf8')).toContain('0.2.0');
    expect(fs.readFileSync(path.join(root, 'server', 'maestro'), 'utf8')).toContain('maestro-0.2.0');
    expect(readInstallRecord(root)?.version).toBe('0.2.0');
    expect(fs.readFileSync(path.join(root, 'data', 'user.db'), 'utf8')).toBe('precious-user-data');
    expect(readInstallRecord(path.join(root, 'previous'))?.version).toBe('0.1.0');
    expect(fs.readFileSync(path.join(root, 'bin', 'termbot'), 'utf8')).toContain(`${root}/app/bin/termbot`);

    // Re-running without --force is a no-op
    const again = await runUpdate({ root, from: rel.dir, keys: [key.trusted], platform: 'linux', arch: 'x64', server: srv.lifecycle });
    expect(again.changed).toBe(false);
    expect(again.message).toContain('Already on termBot 0.2.0');

    // Rollback restores 0.1.0, restarts running server, keeps data
    srv.events.length = 0;
    const rb = await runUpdate({ root, rollback: true, platform: 'linux', arch: 'x64', server: srv.lifecycle });
    expect(rb.changed).toBe(true);
    expect(rb.rollback).toBe(true);
    expect(rb.from).toBe('0.2.0');
    expect(rb.to).toBe('0.1.0');
    expect(rb.restarted).toBe(true);
    expect(srv.events).toEqual(['status', 'stop', 'start']);
    expect(fs.readFileSync(path.join(root, 'app', 'bin', 'termbot'), 'utf8')).toContain('0.1.0');
    expect(fs.readFileSync(path.join(root, 'server', 'maestro'), 'utf8')).toContain('maestro-0.1.0');
    expect(readInstallRecord(root)?.version).toBe('0.1.0');
    expect(fs.readFileSync(path.join(root, 'data', 'user.db'), 'utf8')).toBe('precious-user-data');
  });

  it('invokes macOS quarantine + codesign hook on darwin update and rollback', async () => {
    const key = makeKeyPair();
    const root = makeInstalledRoot({ version: '0.1.0', os: 'darwin', arch: 'arm64' });
    const rel = makeSignedReleaseDir({ version: '0.2.0', assetName: 'termbot-darwin-arm64.tar.gz', key });
    const srv = mockServer(false);
    const darwinCalls: DarwinPostInstallPaths[] = [];

    const res = await runUpdate({
      root,
      from: rel.dir,
      keys: [key.trusted],
      platform: 'darwin',
      arch: 'arm64',
      server: srv.lifecycle,
      onDarwinPostInstall: (p) => { darwinCalls.push(p); },
    });
    expect(res.changed).toBe(true);
    expect(res.restarted).toBe(false);
    expect(srv.events).toEqual(['status']); // not running -> no stop/start
    expect(darwinCalls).toHaveLength(1);
    expect(darwinCalls[0]).toEqual({
      appDir: path.join(root, 'app'),
      serverDir: path.join(root, 'server'),
      termbotBin: path.join(root, 'app', 'bin', 'termbot'),
      maestroBin: path.join(root, 'server', 'maestro'),
    });

    await runUpdate({
      root,
      rollback: true,
      platform: 'darwin',
      arch: 'arm64',
      server: srv.lifecycle,
      onDarwinPostInstall: (p) => { darwinCalls.push(p); },
    });
    expect(darwinCalls).toHaveLength(2);
  });

  it('rejects tampered signature, unknown key, tampered archive checksum, wrong product, and path traversal before touching install', async () => {
    const key = makeKeyPair();
    const otherKey = makeKeyPair();
    const root = makeInstalledRoot({ version: '0.1.0' });
    const srv = mockServer(false);

    // 1. Unknown signing key
    const unknownRel = makeSignedReleaseDir({ version: '0.2.0', key: otherKey });
    await expect(
      runUpdate({ root, from: unknownRel.dir, keys: [key.trusted], platform: 'linux', arch: 'x64', server: srv.lifecycle }),
    ).rejects.toMatchObject({ code: 'signature' });

    // 2. Tampered manifest bytes after signing
    const badSigRel = makeSignedReleaseDir({ version: '0.2.0', key });
    fs.appendFileSync(path.join(badSigRel.dir, 'manifest.json'), ' ');
    await expect(
      runUpdate({ root, from: badSigRel.dir, keys: [key.trusted], platform: 'linux', arch: 'x64', server: srv.lifecycle }),
    ).rejects.toMatchObject({ code: 'signature' });

    // 3. Tampered archive bytes (checksum mismatch)
    const badSumRel = makeSignedReleaseDir({ version: '0.2.0', key });
    const bytes = fs.readFileSync(badSumRel.archivePath);
    bytes[bytes.length - 1] ^= 0xff;
    fs.writeFileSync(badSumRel.archivePath, bytes);
    await expect(
      runUpdate({ root, from: badSumRel.dir, keys: [key.trusted], platform: 'linux', arch: 'x64', server: srv.lifecycle }),
    ).rejects.toMatchObject({ code: 'checksum' });

    // 4. Wrong product in manifest (maestro instead of termbot)
    const wrongProdRel = makeSignedReleaseDir({ version: '0.2.0', key, product: 'maestro' });
    await expect(
      runUpdate({ root, from: wrongProdRel.dir, keys: [key.trusted], platform: 'linux', arch: 'x64', server: srv.lifecycle }),
    ).rejects.toMatchObject({ code: 'manifest' });

    // 5. Path traversal inside signed archive
    const evilRel = makeSignedReleaseDir({
      version: '0.2.0',
      key,
      extraEntries: [{ name: '../pwned.txt', content: 'nope' }],
    });
    await expect(
      runUpdate({ root, from: evilRel.dir, keys: [key.trusted], platform: 'linux', arch: 'x64', server: srv.lifecycle }),
    ).rejects.toMatchObject({ code: 'io' });
    expect(fs.existsSync(path.join(root, 'pwned.txt'))).toBe(false);

    // Original v0.1.0 installation completely untouched
    expect(readInstallRecord(root)?.version).toBe('0.1.0');
    expect(fs.readFileSync(path.join(root, 'app', 'bin', 'termbot'), 'utf8')).toContain('0.1.0');
  });

  it('supports --check, channels (stable vs latest), --version, and --force downgrade via Feed', async () => {
    const key = makeKeyPair();
    const root = makeInstalledRoot({ version: '0.2.0' });
    const r010 = makeSignedReleaseDir({ version: '0.1.0', key });
    const r030 = makeSignedReleaseDir({ version: '0.3.0', key });
    const r040rc = makeSignedReleaseDir({ version: '0.4.0-rc.1', key });
    const feed = makeFakeFeed([
      { tag: 'v0.1.0', dir: r010.dir },
      { tag: 'v0.3.0', dir: r030.dir },
      { tag: 'v0.4.0-rc.1', prerelease: true, dir: r040rc.dir },
    ]);
    const srv = mockServer(false);

    // stable --check picks 0.3.0 (skips 0.4.0-rc.1)
    const chkStable = await runUpdate({ root, feed, keys: [key.trusted], channel: 'stable', checkOnly: true, platform: 'linux', arch: 'x64', server: srv.lifecycle });
    expect(chkStable.available).toBe(true);
    expect(chkStable.changed).toBe(false);
    expect(chkStable.to).toBe('0.3.0');

    // latest --check picks 0.4.0-rc.1
    const chkLatest = await runUpdate({ root, feed, keys: [key.trusted], channel: 'latest', checkOnly: true, platform: 'linux', arch: 'x64', server: srv.lifecycle });
    expect(chkLatest.available).toBe(true);
    expect(chkLatest.to).toBe('0.4.0-rc.1');

    // downgrade to 0.1.0 without --force does nothing
    const noForce = await runUpdate({ root, feed, keys: [key.trusted], version: '0.1.0', platform: 'linux', arch: 'x64', server: srv.lifecycle });
    expect(noForce.changed).toBe(false);
    expect(noForce.message).toContain('--force');

    // downgrade with --force succeeds
    const forced = await runUpdate({ root, feed, keys: [key.trusted], version: '0.1.0', force: true, platform: 'linux', arch: 'x64', server: srv.lifecycle });
    expect(forced.changed).toBe(true);
    expect(forced.to).toBe('0.1.0');
    expect(readInstallRecord(root)?.version).toBe('0.1.0');
  });

  it('rejects non-binary installs and missing rollback cleanly with UpdateError codes', async () => {
    const key = makeKeyPair();
    const rel = makeSignedReleaseDir({ version: '0.2.0', key });
    const srv = mockServer(false);

    // No install.json
    const emptyRoot = mkTmp('termbot-empty-');
    await expect(
      runUpdate({ root: emptyRoot, from: rel.dir, keys: [key.trusted], platform: 'linux', arch: 'x64', server: srv.lifecycle }),
    ).rejects.toMatchObject({ code: 'unsupported' });

    // Source install
    const srcRoot = makeInstalledRoot({ version: '0.1.0', kind: 'source' });
    await expect(
      runUpdate({ root: srcRoot, from: rel.dir, keys: [key.trusted], platform: 'linux', arch: 'x64', server: srv.lifecycle }),
    ).rejects.toMatchObject({ code: 'unsupported' });

    // Rollback with no previous
    const binRoot = makeInstalledRoot({ version: '0.1.0', kind: 'binary' });
    await expect(
      runUpdate({ root: binRoot, rollback: true, platform: 'linux', arch: 'x64', server: srv.lifecycle }),
    ).rejects.toMatchObject({ code: 'none' });
  });
});

describe('CLI parse & updateCmd', () => {
  it('parses termbot update flags without breaking --version', () => {
    expect(parse(['--version']).cmd).toBe('version');
    expect(parse(['-v']).cmd).toBe('version');

    const p1 = parse(['update', '--check', '--channel', 'latest', '--json']);
    expect(p1.cmd).toBe('update');
    expect(p1.updateOpts).toEqual({
      checkOnly: true,
      channel: 'latest',
      version: undefined,
      force: false,
      rollback: false,
      from: undefined,
      json: true,
    });

    const p2 = parse(['update', '--version', 'v0.2.0', '--force', '--from', '/tmp/rel']);
    expect(p2.cmd).toBe('update');
    expect(p2.updateOpts?.version).toBe('v0.2.0');
    expect(p2.updateOpts?.force).toBe(true);
    expect(p2.updateOpts?.from).toBe('/tmp/rel');

    expect(parse(['update', '--help']).cmd).toBe('update-help');
    expect(() => parse(['update', '--channel', 'nightly'])).toThrow(UsageError);
    expect(() => parse(['update', '--rollback', '--from', '/tmp/rel'])).toThrow(UsageError);
    expect(() => parse(['update', 'extra'])).toThrow(UsageError);
  });

  it('updateCmd emits JSON and proper exit codes on success and UpdateError', async () => {
    const key = makeKeyPair();
    const root = makeInstalledRoot({ version: '0.1.0' });
    const rel = makeSignedReleaseDir({ version: '0.2.0', key });
    const lines: string[] = [];
    const errs: string[] = [];
    const code = await updateCmd(
      { checkOnly: true, force: false, rollback: false, from: rel.dir, json: true },
      { ...process.env, TERMBOT_ROOT: root, TERMBOT_UPDATE_TRUSTED_KEYS: key.pubSpkiB64 },
      (s) => lines.push(s),
      (s) => errs.push(s),
    );
    expect(code).toBe(0);
    expect(errs).toHaveLength(0);
    const parsed = JSON.parse(lines.join('\n'));
    expect(parsed.available).toBe(true);
    expect(parsed.to).toBe('0.2.0');

    // Bad key -> exit code 1 with JSON error
    lines.length = 0;
    const failCode = await updateCmd(
      { checkOnly: true, force: false, rollback: false, from: rel.dir, json: true },
      { ...process.env, TERMBOT_ROOT: root, TERMBOT_UPDATE_TRUSTED_KEYS: '' },
      (s) => lines.push(s),
      (s) => errs.push(s),
    );
    expect(failCode).toBe(1);
    const errJson = JSON.parse(lines.join('\n'));
    expect(errJson.code).toBe('signature');
  });
});
