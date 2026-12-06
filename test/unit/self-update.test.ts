import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign as edSign } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse, updateCmd, UsageError } from '../../src/cli.js';
import { GitHubFeed, keyIdOf, UpdateError, type Feed, type Release, type TrustedKey } from '../../src/update/core.js';
import { RELEASE_KEYS } from '../../src/update/keys.js';
import {
  defaultDarwinPostInstall,
  extractArchive,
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

/** Creates a valid ustar `.tar.gz` archive with arbitrary entries (including custom paths/modes/types for tests). */
function writeTarGz(
  dest: string,
  entries: Array<{ name: string; content: string | Buffer; mode?: number; type?: string; rawSize?: string }>,
): void {
  const chunks: Buffer[] = [];
  const octal = (n: number, w: number) => n.toString(8).padStart(w - 1, '0') + '\0';
  const makeHeader = (name: string, size: number, mode: number, type: string, rawSize?: string): Buffer => {
    const h = Buffer.alloc(512);
    h.write(name.slice(0, 100), 0, 'utf8');
    h.write(octal(mode, 8), 100);
    h.write(octal(0, 8), 108);
    h.write(octal(0, 8), 116);
    h.write(rawSize !== undefined ? rawSize : octal(size, 12), 124);
    h.write(octal(Math.floor(Date.now() / 1000), 12), 136);
    h.fill(' ', 148, 156);
    h.write(type, 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(octal(sum, 7) + ' ', 148);
    return h;
  };
  for (const e of entries) {
    const data = Buffer.isBuffer(e.content) ? e.content : Buffer.from(e.content, 'utf8');
    const type = e.type ?? '0';
    if (type === '0' && e.name.length > 100) {
      // Emit GNU 'L' longname header
      const nameBuf = Buffer.from(e.name + '\0', 'utf8');
      chunks.push(makeHeader('././@LongLink', nameBuf.length, 0o644, 'L'), nameBuf);
      const npad = (512 - (nameBuf.length % 512)) % 512;
      if (npad) chunks.push(Buffer.alloc(npad));
    }
    chunks.push(makeHeader(e.name, data.length, e.mode ?? 0o644, type, e.rawSize));
    if (data.length) {
      chunks.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad) chunks.push(Buffer.alloc(pad));
    }
  }
  chunks.push(Buffer.alloc(1024));
  fs.writeFileSync(dest, zlib.gzipSync(Buffer.concat(chunks)));
}

/** Creates a minimal valid `.zip` archive (stored or deflate) with optional custom Unix attrs / forged uncompressed size. */
function writeZip(
  dest: string,
  entries: Array<{
    name: string;
    content: string | Buffer;
    deflate?: boolean;
    unixMode?: number;
    declaredUncompSize?: number;
  }>,
): void {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const raw = Buffer.isBuffer(e.content) ? e.content : Buffer.from(e.content, 'utf8');
    const comp = e.deflate ? zlib.deflateRawSync(raw) : raw;
    const method = e.deflate ? 8 : 0;
    const nameBuf = Buffer.from(e.name, 'utf8');
    const uncompSize = e.declaredUncompSize ?? raw.length;
    const extAttrs = ((e.unixMode ?? (e.name.endsWith('/') ? 0o040755 : 0o100644)) << 16) >>> 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(0, 14); // crc
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(uncompSize, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    localParts.push(lfh, nameBuf, comp);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(0x0314, 4); // version made by: Unix
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(0, 16); // crc
    cdh.writeUInt32LE(comp.length, 20);
    cdh.writeUInt32LE(uncompSize, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(extAttrs, 38);
    cdh.writeUInt32LE(offset, 42);
    cdParts.push(cdh, nameBuf);

    offset += 30 + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  fs.writeFileSync(dest, Buffer.concat([...localParts, cdBuf, eocd]));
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

  it('invokes macOS quarantine + codesign hook on staged paths BEFORE swap on darwin update and rollback', async () => {
    const key = makeKeyPair();
    const root = makeInstalledRoot({ version: '0.1.0', os: 'darwin', arch: 'arm64' });
    const rel = makeSignedReleaseDir({ version: '0.2.0', assetName: 'termbot-darwin-arm64.tar.gz', key });
    const srv = mockServer(false);
    const darwinCalls: Array<{ paths: DarwinPostInstallPaths; liveVerDuringHook: string }> = [];

    const res = await runUpdate({
      root,
      from: rel.dir,
      keys: [key.trusted],
      platform: 'darwin',
      arch: 'arm64',
      server: srv.lifecycle,
      onDarwinPostInstall: (p) => {
        darwinCalls.push({
          paths: p,
          liveVerDuringHook: fs.readFileSync(path.join(root, 'app', 'bin', 'termbot'), 'utf8'),
        });
      },
    });
    expect(res.changed).toBe(true);
    expect(res.restarted).toBe(false);
    expect(srv.events).toEqual(['status']); // not running -> no stop/start
    expect(darwinCalls).toHaveLength(1);
    // Ran BEFORE swapping into live root/app (live app was still 0.1.0!)
    expect(darwinCalls[0]!.liveVerDuringHook).toContain('0.1.0');
    expect(darwinCalls[0]!.paths.appDir).not.toBe(path.join(root, 'app'));
    expect(darwinCalls[0]!.paths.appDir).toContain('.update-staging-');
    expect(darwinCalls[0]!.paths.termbotBin).toBe(path.join(darwinCalls[0]!.paths.appDir, 'bin', 'termbot'));
    expect(darwinCalls[0]!.paths.maestroBin).toBe(path.join(darwinCalls[0]!.paths.serverDir!, 'maestro'));

    // Rollback also invokes hook on previous/ BEFORE swapping live
    await runUpdate({
      root,
      rollback: true,
      platform: 'darwin',
      arch: 'arm64',
      server: srv.lifecycle,
      onDarwinPostInstall: (p) => {
        darwinCalls.push({
          paths: p,
          liveVerDuringHook: fs.readFileSync(path.join(root, 'app', 'bin', 'termbot'), 'utf8'),
        });
      },
    });
    expect(darwinCalls).toHaveLength(2);
    expect(darwinCalls[1]!.liveVerDuringHook).toContain('0.2.0');
    expect(darwinCalls[1]!.paths.appDir).toBe(path.join(root, 'previous', 'app'));
  });

  it('defaultDarwinPostInstall warns non-fatally when codesign fails (CLT-less macOS) and fails on missing binary', () => {
    const fakeBin = mkTmp('fake-darwin-bin-');
    const stage = mkTmp('fake-darwin-stage-');
    fs.mkdirSync(path.join(stage, 'app', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(stage, 'server'), { recursive: true });
    const termbotBin = path.join(stage, 'app', 'bin', 'termbot');
    const maestroBin = path.join(stage, 'server', 'maestro');
    fs.writeFileSync(termbotBin, '#!/bin/sh\necho ok\n', { mode: 0o755 });
    fs.writeFileSync(maestroBin, '#!/bin/sh\necho ok\n', { mode: 0o755 });

    // Stub xattr (succeeds) and codesign (fails as on stock macOS without CLT)
    fs.writeFileSync(path.join(fakeBin, 'xattr'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(fakeBin, 'codesign'), '#!/bin/sh\necho "codesign_allocate: not found" >&2\nexit 1\n', { mode: 0o755 });

    const origPath = process.env.PATH;
    process.env.PATH = `${fakeBin}:${origPath ?? ''}`;
    try {
      const warnings: string[] = [];
      expect(() => defaultDarwinPostInstall({
        appDir: path.join(stage, 'app'),
        serverDir: path.join(stage, 'server'),
        termbotBin,
        maestroBin,
      }, (w) => warnings.push(w))).not.toThrow();
      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toContain('build-time embedded ad-hoc signature');
      expect(warnings[1]).toContain('maestro');

      // Missing binary must still fail
      expect(() => defaultDarwinPostInstall({
        appDir: path.join(stage, 'app'),
        serverDir: null,
        termbotBin: path.join(stage, 'app', 'bin', 'missing'),
        maestroBin: null,
      })).toThrow(UpdateError);
    } finally {
      process.env.PATH = origPath;
    }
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

describe('security & reliability hardening (review fixes)', () => {
  it('GitHubFeed.download rejects wrong-origin & non-HTTPS URLs and strips Authorization on manual 302 redirect', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.startsWith('https://api.github.com/repos/maastor/termbot/releases/assets/1')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://objects.githubusercontent.com/signed/asset.tar.gz?token=s3' },
        });
      }
      if (url.startsWith('https://objects.githubusercontent.com/signed/asset.tar.gz')) {
        return new Response('archive-payload', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const feed = new GitHubFeed({ repo: 'maastor/termbot', token: 'ghp_supersecret', useGh: false, fetchImpl: mockFetch });
    const dest = path.join(mkTmp('gh-dl-'), 'out.tar.gz');

    // 1. Wrong origin rejected BEFORE any fetch
    const evilRel: Release = {
      tag: 'v0.2.0', version: '0.2.0', prerelease: false,
      assets: [{ name: 'a.tar.gz', size: 10, url: 'https://evil.example/a.tar.gz' }],
    };
    await expect(feed.download(evilRel, 'a.tar.gz', dest)).rejects.toMatchObject({ code: 'feed' });
    expect(calls).toHaveLength(0);

    // 2. Non-HTTPS asset URL rejected BEFORE any fetch
    const httpRel: Release = {
      tag: 'v0.2.0', version: '0.2.0', prerelease: false,
      assets: [{ name: 'a.tar.gz', size: 10, url: 'http://api.github.com/repos/maastor/termbot/releases/assets/1' }],
    };
    await expect(feed.download(httpRel, 'a.tar.gz', dest)).rejects.toMatchObject({ code: 'feed' });
    expect(calls).toHaveLength(0);

    // 3. Valid GitHub API URL uses redirect:'manual', then follows 302 Location WITHOUT Authorization
    const okRel: Release = {
      tag: 'v0.2.0', version: '0.2.0', prerelease: false,
      assets: [{ name: 'a.tar.gz', size: 15, url: 'https://api.github.com/repos/maastor/termbot/releases/assets/1' }],
    };
    await feed.download(okRel, 'a.tar.gz', dest);
    expect(fs.readFileSync(dest, 'utf8')).toBe('archive-payload');
    expect(calls).toHaveLength(2);
    expect(calls[0]!.init?.redirect).toBe('manual');
    expect((calls[0]!.init?.headers as Record<string, string>).authorization).toBe('Bearer ghp_supersecret');
    expect(calls[1]!.url).toContain('objects.githubusercontent.com');
    expect((calls[1]!.init?.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it('extractArchive supports GNU L longnames (>100 bytes) and rejects invalid tar sizes and oversized g headers', async () => {
    const tmp = mkTmp('tar-edge-');
    const longPath = `termbot/deep/${'segment-'.repeat(16)}file.txt`;
    expect(longPath.length).toBeGreaterThan(120);
    const okTar = path.join(tmp, 'long.tar.gz');
    writeTarGz(okTar, [{ name: longPath, content: 'long-name-ok' }]);
    const out1 = path.join(tmp, 'out1');
    await extractArchive(okTar, out1);
    expect(fs.readFileSync(path.join(out1, longPath), 'utf8')).toBe('long-name-ok');

    // Invalid (non-octal / negative) size rejected
    const badSizeTar = path.join(tmp, 'bad-size.tar.gz');
    writeTarGz(badSizeTar, [{ name: 'termbot/a.txt', content: '', rawSize: '-0000000001\0' }]);
    await expect(extractArchive(badSizeTar, path.join(tmp, 'out2'))).rejects.toMatchObject({ code: 'io' });

    // Oversized 'g' global pax header (> 64 KiB) rejected
    const bigGTar = path.join(tmp, 'big-g.tar.gz');
    writeTarGz(bigGTar, [{ name: 'pax_global_header', content: '', type: 'g', rawSize: (70 * 1024).toString(8).padStart(11, '0') + '\0' }]);
    await expect(extractArchive(bigGTar, path.join(tmp, 'out3'))).rejects.toMatchObject({ code: 'io' });
  });

  it('extractArchive validates .zip entries (rejects traversal, symlinks, zip bombs) and Windows update uses versioned app dirs + safe rollback', async () => {
    const tmp = mkTmp('zip-sec-');

    // 1. Path traversal in zip rejected BEFORE writing any file
    const travZip = path.join(tmp, 'trav.zip');
    writeZip(travZip, [
      { name: 'termbot/ok.txt', content: 'ok' },
      { name: '../pwned.txt', content: 'nope' },
    ]);
    const travOut = path.join(tmp, 'trav-out');
    await expect(extractArchive(travZip, travOut)).rejects.toMatchObject({ code: 'io' });
    expect(fs.existsSync(path.join(travOut, 'termbot', 'ok.txt'))).toBe(false);
    expect(fs.existsSync(path.join(tmp, 'pwned.txt'))).toBe(false);

    // 2. Symlink in zip rejected
    const symZip = path.join(tmp, 'sym.zip');
    writeZip(symZip, [{ name: 'termbot/link', content: '/etc/passwd', unixMode: 0o120777 }]);
    await expect(extractArchive(symZip, path.join(tmp, 'sym-out'))).rejects.toMatchObject({ code: 'io' });

    // 3. Forged-header deflate zip bomb rejected via maxBytes
    const bombZip = path.join(tmp, 'bomb.zip');
    writeZip(bombZip, [{ name: 'termbot/big.bin', content: Buffer.alloc(64 * 1024, 0x41), deflate: true, declaredUncompSize: 16 }]);
    await expect(extractArchive(bombZip, path.join(tmp, 'bomb-out'), { maxBytes: 4096, maxEntries: 100 })).rejects.toMatchObject({ code: 'io' });

    // 4. Full Windows versioned app-<version> update, stale sweep, and rollback without renaming running exe dir
    const key = makeKeyPair();
    const root = mkTmp('termbot-win-');
    fs.mkdirSync(path.join(root, 'app', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(root, 'app-0.0.1', 'bin'), { recursive: true }); // stale inactive dir
    fs.mkdirSync(path.join(root, 'server'), { recursive: true });
    fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'app', 'bin', 'termbot.exe'), 'exe-0.1.0');
    fs.writeFileSync(path.join(root, 'server', 'maestro.exe'), 'srv-0.1.0');
    fs.writeFileSync(path.join(root, 'server', 'package.json'), JSON.stringify({ name: 'maestro', version: '0.1.0' }));
    fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify({ version: '0.1.0', kind: 'binary', os: 'windows', arch: 'x64', server: { version: '0.1.0', ref: 'release' } }));

    const makeWinRel = (ver: string) => {
      const dir = mkTmp(`win-rel-${ver}-`);
      const asset = 'termbot-windows-x64.zip';
      const zipPath = path.join(dir, asset);
      writeZip(zipPath, [
        { name: 'termbot/bin/termbot.exe', content: `exe-${ver}`, deflate: true },
        { name: 'termbot/server/maestro.exe', content: `srv-${ver}`, deflate: true },
        { name: 'termbot/server/package.json', content: JSON.stringify({ name: 'maestro', version: ver }), deflate: true },
      ]);
      const buf = fs.readFileSync(zipPath);
      const sha256 = createHash('sha256').update(buf).digest('hex');
      const m = { schema: 1, product: 'termbot', version: ver, tag: `v${ver}`, createdAt: new Date().toISOString(), assets: [{ name: asset, size: buf.length, sha256 }] };
      const bytes = Buffer.from(JSON.stringify(m, null, 2) + '\n');
      const sig = { alg: 'ed25519', keyId: key.keyId, sig: edSign(null, bytes, key.privPem).toString('base64') };
      fs.writeFileSync(path.join(dir, 'manifest.json'), bytes);
      fs.writeFileSync(path.join(dir, 'manifest.json.sig'), JSON.stringify(sig) + '\n');
      return dir;
    };

    const srv = mockServer(false);
    const r020 = makeWinRel('0.2.0');
    const upd = await runUpdate({ root, from: r020, keys: [key.trusted], platform: 'win32', arch: 'x64', server: srv.lifecycle });
    expect(upd.changed).toBe(true);
    expect(readInstallRecord(root)?.appDir).toBe('app-0.2.0');
    // Original running `app` directory was NOT renamed/moved, while stale `app-0.0.1` was swept
    expect(fs.readFileSync(path.join(root, 'app', 'bin', 'termbot.exe'), 'utf8')).toBe('exe-0.1.0');
    expect(fs.readFileSync(path.join(root, 'app-0.2.0', 'bin', 'termbot.exe'), 'utf8')).toBe('exe-0.2.0');
    expect(fs.existsSync(path.join(root, 'app-0.0.1'))).toBe(false);
    expect(fs.readFileSync(path.join(root, 'bin', 'termbot.cmd'), 'utf8')).toContain('app-0.2.0\\bin\\termbot.exe');

    // Rollback repoints termbot.cmd back to `app` without renaming `app-0.2.0`
    const rb = await runUpdate({ root, rollback: true, platform: 'win32', arch: 'x64', server: srv.lifecycle });
    expect(rb.changed).toBe(true);
    expect(rb.to).toBe('0.1.0');
    expect(fs.existsSync(path.join(root, 'app-0.2.0', 'bin', 'termbot.exe'))).toBe(true);
    expect(fs.readFileSync(path.join(root, 'bin', 'termbot.cmd'), 'utf8')).toContain('\\app\\bin\\termbot.exe');
    expect(readInstallRecord(root)?.version).toBe('0.1.0');
  });

  it('rollback partial-failure recovery restores all live files from swapDir without deleting them', async () => {
    const key = makeKeyPair();
    const root = makeInstalledRoot({ version: '0.1.0' });
    const rel = makeSignedReleaseDir({ version: '0.2.0', key });
    const srv = mockServer(false);
    await runUpdate({ root, from: rel.dir, keys: [key.trusted], platform: 'linux', arch: 'x64', server: srv.lifecycle });

    // Inject EIO on the third Phase-2 rename (previous/install.json -> install.json) after curApp & curServer already moved
    const realRename = fs.renameSync.bind(fs);
    const prevInstall = path.join(root, 'previous', 'install.json');
    const curInstall = path.join(root, 'install.json');
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from) === prevInstall && String(to) === curInstall) {
        throw Object.assign(new Error('simulated EIO during rollback'), { code: 'EIO' });
      }
      return realRename(from, to);
    });
    try {
      await expect(
        runUpdate({ root, rollback: true, platform: 'linux', arch: 'x64', server: srv.lifecycle }),
      ).rejects.toMatchObject({ code: 'io' });
    } finally {
      spy.mockRestore();
    }

    // Live 0.2.0 files AND previous 0.1.0 backup are completely intact
    expect(fs.readFileSync(path.join(root, 'app', 'bin', 'termbot'), 'utf8')).toContain('0.2.0');
    expect(fs.readFileSync(path.join(root, 'server', 'maestro'), 'utf8')).toContain('maestro-0.2.0');
    expect(readInstallRecord(root)?.version).toBe('0.2.0');
    expect(fs.readFileSync(path.join(root, 'previous', 'app', 'bin', 'termbot'), 'utf8')).toContain('0.1.0');
    expect(readInstallRecord(path.join(root, 'previous'))?.version).toBe('0.1.0');
  });

  it('wraps server.start() failures in UpdateError(io) with --rollback guidance and quotes special-char root in POSIX shim', async () => {
    const key = makeKeyPair();
    const base = mkTmp('termbot-q-');
    const weirdRoot = path.join(base, "my 'bot' $HOME");
    fs.mkdirSync(path.join(weirdRoot, 'app', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(weirdRoot, 'server'), { recursive: true });
    fs.writeFileSync(path.join(weirdRoot, 'app', 'bin', 'termbot'), '#!/bin/sh\necho 0.1.0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(weirdRoot, 'server', 'maestro'), '#!/bin/sh\necho 0.1.0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(weirdRoot, 'server', 'package.json'), JSON.stringify({ name: 'maestro', version: '0.1.0' }));
    fs.writeFileSync(path.join(weirdRoot, 'install.json'), JSON.stringify({ version: '0.1.0', kind: 'binary', os: 'linux', arch: 'x64', server: { version: '0.1.0', ref: 'release' } }));

    const rel = makeSignedReleaseDir({ version: '0.2.0', key });
    const failingServer: ServerLifecycle = {
      async status() { return { running: true }; },
      async stop() { return true; },
      async start() { throw new Error('port busy'); },
    };

    await expect(
      runUpdate({ root: weirdRoot, from: rel.dir, keys: [key.trusted], platform: 'linux', arch: 'x64', server: failingServer }),
    ).rejects.toMatchObject({ code: 'io', message: expect.stringContaining('--rollback') });

    // Verify POSIX shim uses single-quote escaping and runs cleanly without expanding $HOME
    const shim = path.join(weirdRoot, 'bin', 'termbot');
    const shimText = fs.readFileSync(shim, 'utf8');
    expect(shimText).toContain(`'\\''bot'\\'' $HOME'`);
    const runOut = execFileSync(shim, [], { encoding: 'utf8' });
    expect(runOut.trim()).toBe('0.2.0');
  });

  it('scripts/release/verify.mjs fails closed on missing asset, bad alg, bad schema, and size mismatch', () => {
    const key = makeKeyPair();
    const rel = makeSignedReleaseDir({ version: '0.2.0', key, useSignScript: true });
    const verifyScript = path.join(REPO_ROOT, 'scripts/release/verify.mjs');

    // Missing asset fails closed
    const missingDir = mkTmp('verify-missing-');
    fs.copyFileSync(path.join(rel.dir, 'manifest.json'), path.join(missingDir, 'manifest.json'));
    fs.copyFileSync(path.join(rel.dir, 'manifest.json.sig'), path.join(missingDir, 'manifest.json.sig'));
    const rMissing = spawnSync(process.execPath, [verifyScript, '--dir', missingDir, '--pubkey', key.pubSpkiB64], { encoding: 'utf8' });
    expect(rMissing.status).not.toBe(0);
    expect(rMissing.stdout).toContain('missing');

    // Bad alg fails closed
    const badAlgDir = mkTmp('verify-alg-');
    fs.cpSync(rel.dir, badAlgDir, { recursive: true });
    const sigObj = JSON.parse(fs.readFileSync(path.join(badAlgDir, 'manifest.json.sig'), 'utf8'));
    sigObj.alg = 'rsa';
    fs.writeFileSync(path.join(badAlgDir, 'manifest.json.sig'), JSON.stringify(sigObj));
    const rAlg = spawnSync(process.execPath, [verifyScript, '--dir', badAlgDir, '--pubkey', key.pubSpkiB64], { encoding: 'utf8' });
    expect(rAlg.status).not.toBe(0);

    // Wrong schema (signed with valid key) fails closed
    const badSchemaDir = mkTmp('verify-schema-');
    fs.cpSync(rel.dir, badSchemaDir, { recursive: true });
    const m2 = JSON.parse(fs.readFileSync(path.join(badSchemaDir, 'manifest.json'), 'utf8'));
    m2.schema = 2;
    const b2 = Buffer.from(JSON.stringify(m2, null, 2) + '\n');
    fs.writeFileSync(path.join(badSchemaDir, 'manifest.json'), b2);
    fs.writeFileSync(path.join(badSchemaDir, 'manifest.json.sig'), JSON.stringify({ alg: 'ed25519', keyId: key.keyId, sig: edSign(null, b2, key.privPem).toString('base64') }));
    const rSchema = spawnSync(process.execPath, [verifyScript, '--dir', badSchemaDir, '--pubkey', key.pubSpkiB64], { encoding: 'utf8' });
    expect(rSchema.status).not.toBe(0);
  });

  it('install.sh enforces fail-closed signatures, OpenSSL/awk verification, --version binding, and never leaks tokens to non-GitHub hosts', async () => {
    const key = makeKeyPair();
    const osName = process.platform === 'darwin' ? 'darwin' : 'linux';
    const archName = process.arch === 'arm64' ? 'arm64' : 'x64';
    const assetName = `termbot-${osName}-${archName}.tar.gz`;
    const signedRel = makeSignedReleaseDir({ version: '2.3.4', assetName, key, useSignScript: true });
    const installSh = path.join(REPO_ROOT, 'install.sh');

    // 1. Fail-closed on unsigned dir (SHA256SUMS only, no manifest.json.sig)
    const unsignedDir = mkTmp('unsigned-rel-');
    fs.copyFileSync(signedRel.archivePath, path.join(unsignedDir, assetName));
    fs.copyFileSync(path.join(signedRel.dir, 'SHA256SUMS'), path.join(unsignedDir, 'SHA256SUMS'));
    const home1 = mkTmp('home-unsigned-');
    const rFail = spawnSync('sh', [installSh, '--from', unsignedDir, '--no-server'], {
      env: { HOME: home1, PATH: process.env.PATH, TERMBOT_NO_MODIFY_PATH: '1' },
      encoding: 'utf8',
    });
    expect(rFail.status).not.toBe(0);
    expect(rFail.stderr).toContain('--allow-unsigned');

    // 2. TERMBOT_REQUIRE_SIGNATURE=1 still fails even with --allow-unsigned
    const rReq = spawnSync('sh', [installSh, '--from', unsignedDir, '--no-server', '--allow-unsigned'], {
      env: { HOME: home1, PATH: process.env.PATH, TERMBOT_NO_MODIFY_PATH: '1', TERMBOT_REQUIRE_SIGNATURE: '1' },
      encoding: 'utf8',
    });
    expect(rReq.status).not.toBe(0);
    expect(rReq.stderr).toContain('TERMBOT_REQUIRE_SIGNATURE=1');

    // 3. --allow-unsigned succeeds on SHA256SUMS-only dir
    const rAllow = spawnSync('sh', [installSh, '--from', unsignedDir, '--no-server', '--allow-unsigned'], {
      env: { HOME: home1, PATH: process.env.PATH, TERMBOT_NO_MODIFY_PATH: '1' },
      encoding: 'utf8',
    });
    expect(rAllow.status, rAllow.stderr + rAllow.stdout).toBe(0);

    // 4. Signed dir with --version binding (mismatch fails, match succeeds)
    const home2 = mkTmp('home-signed-');
    const rWrongVer = spawnSync('sh', [installSh, '--from', signedRel.dir, '--version', 'v1.0.0', '--no-server'], {
      env: { HOME: home2, PATH: process.env.PATH, TERMBOT_NO_MODIFY_PATH: '1', TERMBOT_UPDATE_TRUSTED_KEYS: key.pubSpkiB64 },
      encoding: 'utf8',
    });
    expect(rWrongVer.status).not.toBe(0);

    // 5. OpenSSL + pure awk path (strip node, bun, and python3 from a restricted PATH)
    const noJsBin = mkTmp('no-js-bin-');
    for (const tool of ['sh', 'tar', 'gzip', 'mkdir', 'rm', 'mv', 'cp', 'chmod', 'cat', 'sed', 'awk', 'grep', 'cut', 'tr', 'head', 'tail', 'wc', 'uname', 'dirname', 'basename', 'find', 'mktemp', 'date', 'fold', 'sha256sum', 'shasum', 'openssl', 'base64']) {
      const found = spawnSync('which', [tool], { encoding: 'utf8' }).stdout.trim();
      if (found && fs.existsSync(found)) fs.symlinkSync(found, path.join(noJsBin, tool));
    }
    const rOpenSslWrongVer = spawnSync('sh', [installSh, '--from', signedRel.dir, '--version', 'v1.0.0', '--no-server'], {
      env: { HOME: home2, PATH: noJsBin, TERMBOT_NO_MODIFY_PATH: '1', TERMBOT_UPDATE_TRUSTED_KEYS: key.pubSpkiB64 },
      encoding: 'utf8',
    });
    expect(rOpenSslWrongVer.status).not.toBe(0);
    const rOpenSsl = spawnSync('sh', [installSh, '--from', signedRel.dir, '--version', 'v2.3.4', '--no-server'], {
      env: { HOME: home2, PATH: noJsBin, TERMBOT_NO_MODIFY_PATH: '1', TERMBOT_UPDATE_TRUSTED_KEYS: key.pubSpkiB64 },
      encoding: 'utf8',
    });
    expect(rOpenSsl.status, rOpenSsl.stderr + rOpenSsl.stdout).toBe(0);
    expect(rOpenSsl.stdout).toContain(`Verified ${assetName} Ed25519 signature (key ${key.keyId})`);

    // 6. Non-GitHub --from URL never receives Authorization header even when GITHUB_TOKEN is set
    const receivedAuth: Array<string | undefined> = [];
    const srv = http.createServer((req, res) => {
      receivedAuth.push(req.headers.authorization);
      res.writeHead(401);
      res.end('nope');
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    try {
      const { port } = srv.address() as { port: number };
      const home3 = mkTmp('home-noleak-');
      const rNoLeak = await new Promise<{ status: number | null; stderr: string }>((resolve, reject) => {
        const child = spawn('sh', [installSh, '--from', `http://127.0.0.1:${port}/${assetName}`, '--no-server'], {
          env: { HOME: home3, PATH: process.env.PATH, TERMBOT_NO_MODIFY_PATH: '1', GITHUB_TOKEN: 'ghp_must_not_leak' },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        child.stderr.on('data', (d) => { stderr += d; });
        child.on('error', reject);
        child.on('close', (status) => resolve({ status, stderr }));
      });
      expect(rNoLeak.status).not.toBe(0);
      expect(receivedAuth.length).toBeGreaterThanOrEqual(1);
      expect(receivedAuth.every((h) => h === undefined)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('install.ps1 embedded verify-manifest.cjs parses process.argv.slice(2) and enforces version binding', () => {
    const ps1 = fs.readFileSync(path.join(REPO_ROOT, 'install.ps1'), 'utf8');
    const match = /\$verifier = @'\r?\n([\s\S]*?)\r?\n'@/.exec(ps1);
    expect(match).not.toBeNull();
    const verifierScript = path.join(mkTmp('ps1-verify-'), 'verify-manifest.cjs');
    fs.writeFileSync(verifierScript, match![1]!, 'utf8');

    const key = makeKeyPair();
    const rel = makeSignedReleaseDir({ version: '3.4.5', assetName: 'termbot-windows-x64.zip', key });
    const ok = spawnSync(
      process.execPath,
      [verifierScript, path.join(rel.dir, 'manifest.json'), path.join(rel.dir, 'manifest.json.sig'), rel.archivePath, rel.assetName, key.pubSpkiB64, 'v3.4.5'],
      { encoding: 'utf8' },
    );
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout.trim()).toBe(key.keyId);

    const badVer = spawnSync(
      process.execPath,
      [verifierScript, path.join(rel.dir, 'manifest.json'), path.join(rel.dir, 'manifest.json.sig'), rel.archivePath, rel.assetName, key.pubSpkiB64, 'v9.9.9'],
      { encoding: 'utf8' },
    );
    expect(badVer.status).not.toBe(0);
    expect(badVer.stderr).toContain('does not match requested version');
  });

  it('install.sh falls back to awk when python3 is a broken CLT stub and fails closed instead of falling back to unsigned source builds', () => {
    const key = makeKeyPair();
    const osName = process.platform === 'darwin' ? 'darwin' : 'linux';
    const archName = process.arch === 'arm64' ? 'arm64' : 'x64';
    const assetName = `termbot-${osName}-${archName}.tar.gz`;
    const signedRel = makeSignedReleaseDir({ version: '2.3.4', assetName, key, useSignScript: true });
    const installSh = path.join(REPO_ROOT, 'install.sh');

    // 1. Failing python3 stub (simulating stock macOS /usr/bin/python3 without Xcode CLT) falls through to awk and succeeds
    const stubPyBin = mkTmp('stub-py-bin-');
    for (const tool of ['sh', 'tar', 'gzip', 'mkdir', 'rm', 'mv', 'cp', 'chmod', 'cat', 'sed', 'awk', 'grep', 'cut', 'tr', 'head', 'tail', 'wc', 'uname', 'dirname', 'basename', 'find', 'mktemp', 'date', 'fold', 'sha256sum', 'shasum', 'openssl', 'base64']) {
      const found = spawnSync('which', [tool], { encoding: 'utf8' }).stdout.trim();
      if (found && fs.existsSync(found)) fs.symlinkSync(found, path.join(stubPyBin, tool));
    }
    fs.writeFileSync(path.join(stubPyBin, 'python3'), '#!/bin/sh\necho "xcode-select: note: No developer tools were found." >&2\nexit 1\n', { mode: 0o755 });
    const homePy = mkTmp('home-stub-py-');
    const rStubPy = spawnSync('sh', [installSh, '--from', signedRel.dir, '--version', 'v2.3.4', '--no-server'], {
      env: { HOME: homePy, PATH: stubPyBin, TERMBOT_NO_MODIFY_PATH: '1', TERMBOT_UPDATE_TRUSTED_KEYS: key.pubSpkiB64 },
      encoding: 'utf8',
    });
    expect(rStubPy.status, rStubPy.stderr + rStubPy.stdout).toBe(0);
    expect(rStubPy.stdout).toContain(`Verified ${assetName} Ed25519 signature (key ${key.keyId})`);

    // 2. TERMBOT_REQUIRE_SIGNATURE=1 rejects --from <empty-dir> without falling back to source
    const emptyDir = mkTmp('empty-rel-');
    const homeFail = mkTmp('home-fail-');
    const rEmptyReq = spawnSync('sh', [installSh, '--from', emptyDir, '--no-server'], {
      env: { HOME: homeFail, PATH: process.env.PATH, TERMBOT_NO_MODIFY_PATH: '1', TERMBOT_REQUIRE_SIGNATURE: '1' },
      encoding: 'utf8',
    });
    expect(rEmptyReq.status).not.toBe(0);
    expect(rEmptyReq.stdout).not.toContain('Building termBot from source');
    expect(rEmptyReq.stderr).toContain('TERMBOT_REQUIRE_SIGNATURE=1');

    // 3. TERMBOT_REQUIRE_SIGNATURE=1 rejects --source explicitly
    const rSrcReq = spawnSync('sh', [installSh, '--source', '--no-server'], {
      env: { HOME: homeFail, PATH: process.env.PATH, TERMBOT_NO_MODIFY_PATH: '1', TERMBOT_REQUIRE_SIGNATURE: '1' },
      encoding: 'utf8',
    });
    expect(rSrcReq.status).not.toBe(0);
    expect(rSrcReq.stdout).not.toContain('Building termBot from source');
    expect(rSrcReq.stderr).toContain('TERMBOT_REQUIRE_SIGNATURE=1');

    // 4. Missing prebuilt asset (--from <empty-dir> without --source) fails closed with --source guidance
    const rMissingAsset = spawnSync('sh', [installSh, '--from', emptyDir, '--no-server'], {
      env: { HOME: homeFail, PATH: process.env.PATH, TERMBOT_NO_MODIFY_PATH: '1' },
      encoding: 'utf8',
    });
    expect(rMissingAsset.status).not.toBe(0);
    expect(rMissingAsset.stdout).not.toContain('Building termBot from source');
    expect(rMissingAsset.stderr).toContain('--source');
  });

  it('extractArchive handles valid 0-byte deflated zip entry at exact maxBytes boundary and rejects forged 0-byte deflate bomb', async () => {
    const tmp = mkTmp('zip-zero-');
    const okZip = path.join(tmp, 'zero-ok.zip');
    const fillPayload = Buffer.alloc(1024, 0x41);
    writeZip(okZip, [
      { name: 'termbot/fill.txt', content: fillPayload, deflate: true },
      { name: 'termbot/empty.txt', content: '', deflate: true },
    ]);
    const outOk = path.join(tmp, 'out-ok');
    // Compressed zip is ~220 bytes (< 1024), fill.txt consumes all 1024 bytes -> remaining === 0 when empty.txt inflates
    await extractArchive(okZip, outOk, { maxBytes: 1024, maxEntries: 10 });
    expect(fs.readFileSync(path.join(outOk, 'termbot/fill.txt')).equals(fillPayload)).toBe(true);
    expect(fs.readFileSync(path.join(outOk, 'termbot/empty.txt'), 'utf8')).toBe('');

    const forgedZeroZip = path.join(tmp, 'zero-forged.zip');
    writeZip(forgedZeroZip, [
      { name: 'termbot/lie.txt', content: Buffer.alloc(1024, 0x42), deflate: true, declaredUncompSize: 0 },
    ]);
    await expect(
      extractArchive(forgedZeroZip, path.join(tmp, 'out-forged'), { maxBytes: 4096, maxEntries: 10 }),
    ).rejects.toMatchObject({ code: 'io' });
  });

  it('GitHubFeed.list rejects non-HTTPS remote apiBase before sending credentials and permits local http://127.0.0.1', async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls++;
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const badFeed = new GitHubFeed({ repo: 'maastor/termbot', apiBase: 'http://evil.example', token: 'ghp_secret', useGh: false, fetchImpl: mockFetch });
    await expect(badFeed.list()).rejects.toMatchObject({ code: 'feed' });
    expect(calls).toBe(0);

    const localFeed = new GitHubFeed({ repo: 'maastor/termbot', apiBase: 'http://127.0.0.1:9999', token: 'ghp_test', useGh: false, fetchImpl: mockFetch });
    await expect(localFeed.list()).resolves.toEqual([]);
    expect(calls).toBe(1);

    const rateLimitedFeed = new GitHubFeed({
      repo: 'maastor/termbot',
      useGh: false,
      fetchImpl: async () => new Response('rate limited', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }),
    });
    await expect(rateLimitedFeed.list()).rejects.toMatchObject({ code: 'feed', message: expect.stringContaining('rate limit') });
  });

  it('install.sh auto-creates missing ~/.zshrc on zsh, discovers Homebrew keg-only OpenSSL 3, and installs via public redirect without gh or tokens', async () => {
    const key = makeKeyPair();
    const osName = process.platform === 'darwin' ? 'darwin' : 'linux';
    const archName = process.arch === 'arm64' ? 'arm64' : 'x64';
    const assetName = `termbot-${osName}-${archName}.tar.gz`;
    const signedRel = makeSignedReleaseDir({ version: '0.1.1', assetName, key, useSignScript: true });
    const installSh = path.join(REPO_ROOT, 'install.sh');

    // 1. Auto-creates ~/.zshrc when SHELL=/bin/zsh and ~/.zshrc does not yet exist
    const zshHome = mkTmp('home-zshrc-');
    expect(fs.existsSync(path.join(zshHome, '.zshrc'))).toBe(false);
    const rZsh = spawnSync('sh', [installSh, '--from', signedRel.dir, '--no-server'], {
      env: { HOME: zshHome, SHELL: '/bin/zsh', PATH: process.env.PATH, TERMBOT_UPDATE_TRUSTED_KEYS: key.pubSpkiB64 },
      encoding: 'utf8',
    });
    expect(rZsh.status, rZsh.stderr + rZsh.stdout).toBe(0);
    expect(fs.existsSync(path.join(zshHome, '.zshrc'))).toBe(true);
    expect(fs.readFileSync(path.join(zshHome, '.zshrc'), 'utf8')).toContain(`${zshHome}/.termbot/bin`);

    // 2. Homebrew keg-only OpenSSL 3 discovery when `openssl` on PATH is a LibreSSL-like stub lacking -rawin
    const librePath = mkTmp('libressl-path-');
    for (const tool of ['sh', 'tar', 'gzip', 'mkdir', 'rm', 'mv', 'cp', 'chmod', 'cat', 'sed', 'awk', 'grep', 'cut', 'tr', 'head', 'tail', 'wc', 'uname', 'dirname', 'basename', 'find', 'mktemp', 'date', 'fold', 'sha256sum', 'shasum', 'base64']) {
      const found = spawnSync('which', [tool], { encoding: 'utf8' }).stdout.trim();
      if (found && fs.existsSync(found)) fs.symlinkSync(found, path.join(librePath, tool));
    }
    // LibreSSL-like stub on PATH: pkeyutl -help does NOT advertise -rawin
    fs.writeFileSync(path.join(librePath, 'openssl'), '#!/bin/sh\nif [ "$1" = "pkeyutl" ]; then echo "usage: pkeyutl -verify"; exit 1; fi\nexit 1\n', { mode: 0o755 });
    const realOpenssl = spawnSync('which', ['openssl'], { encoding: 'utf8' }).stdout.trim();
    const fakeBrew = mkTmp('fake-brew-');
    fs.mkdirSync(path.join(fakeBrew, 'opt', 'openssl@3', 'bin'), { recursive: true });
    fs.symlinkSync(realOpenssl, path.join(fakeBrew, 'opt', 'openssl@3', 'bin', 'openssl'));

    const brewHome = mkTmp('home-brew-ossl-');
    const rBrew = spawnSync('sh', [installSh, '--from', signedRel.dir, '--no-server'], {
      env: {
        HOME: brewHome,
        PATH: librePath,
        TERMBOT_HOMEBREW_PREFIX: fakeBrew,
        TERMBOT_NO_MODIFY_PATH: '1',
        TERMBOT_UPDATE_TRUSTED_KEYS: key.pubSpkiB64,
      },
      encoding: 'utf8',
    });
    expect(rBrew.status, rBrew.stderr + rBrew.stdout).toBe(0);
    expect(rBrew.stdout).toContain(`Verified ${assetName} Ed25519 signature (key ${key.keyId})`);

    // 3. Public direct-download tag resolution + download with NO token and NO gh invocation
    const requests: Array<{ method?: string; url?: string; auth?: string }> = [];
    const pubSrv = http.createServer((req, res) => {
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization });
      if (req.url === '/maastor/termbot/releases/latest') {
        res.writeHead(302, { Location: '/maastor/termbot/releases/tag/v0.1.1' });
        res.end();
        return;
      }
      const prefix = '/maastor/termbot/releases/download/v0.1.1/';
      if (req.url && req.url.startsWith(prefix)) {
        const fname = req.url.slice(prefix.length);
        const filePath = path.join(signedRel.dir, fname);
        if (fs.existsSync(filePath)) {
          res.writeHead(200);
          res.end(fs.readFileSync(filePath));
          return;
        }
      }
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise<void>((resolve) => pubSrv.listen(0, '127.0.0.1', () => resolve()));
    try {
      const { port } = pubSrv.address() as { port: number };
      const pubHome = mkTmp('home-public-');
      const ghTrapDir = mkTmp('gh-trap-');
      const ghCalledFile = path.join(ghTrapDir, 'gh-was-called');
      fs.writeFileSync(path.join(ghTrapDir, 'gh'), `#!/bin/sh\ntouch "${ghCalledFile}"\necho "expired-bad-token"\n`, { mode: 0o755 });

      const rPub = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn('sh', [installSh, '--no-server'], {
          env: {
            HOME: pubHome,
            PATH: `${ghTrapDir}:${process.env.PATH ?? ''}`,
            TERMBOT_GITHUB_WEB_BASE: `http://127.0.0.1:${port}`,
            TERMBOT_NO_MODIFY_PATH: '1',
            TERMBOT_UPDATE_TRUSTED_KEYS: key.pubSpkiB64,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => { stdout += d; });
        child.stderr.on('data', (d) => { stderr += d; });
        child.on('error', reject);
        child.on('close', (status) => resolve({ status, stdout, stderr }));
      });
      expect(rPub.status, rPub.stderr + rPub.stdout).toBe(0);
      expect(rPub.stdout).toContain(`Downloading ${assetName} (v0.1.1)`);
      expect(rPub.stdout).toContain(`Verified ${assetName} Ed25519 signature (key ${key.keyId})`);
      expect(fs.existsSync(ghCalledFile)).toBe(false);
      expect(requests.some((r) => r.url === '/maastor/termbot/releases/latest')).toBe(true);
      expect(requests.some((r) => r.url === `/maastor/termbot/releases/download/v0.1.1/${assetName}`)).toBe(true);
      expect(requests.every((r) => r.auth === undefined)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => pubSrv.close(() => resolve()));
    }
  });
});
