import fc from 'fast-check';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_SUPPORTED_API_VERSION, negotiateCapabilities } from '../../src/api/capabilities.js';
import { MIN_SERVER } from '../../src/api/client.js';
import type { Health } from '../../src/api/types.js';
import { resolveMulticallMode, resolveServerAssetRoot } from '../../src/multicall.js';
import { serverPaths } from '../../src/server.js';
import { createModel, onHealth } from '../../src/state/update.js';
import { DEFAULT_CONFIG } from '../../src/config.js';
import { emptyLocal } from '../../src/localstate.js';
import { detectCaps } from '../../src/term/caps.js';
import { Logger } from '../../src/log.js';
import { Api } from '../../src/api/client.js';

const tmps: string[] = [];
function mkTmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmps.push(d);
  return d;
}
afterEach(() => {
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

const semverArb = fc
  .tuple(fc.nat({ max: 10 }), fc.nat({ max: 30 }), fc.nat({ max: 50 }))
  .map(([a, b, c]) => `${a}.${b}.${c}`);

describe('MT-38 multicall mode dispatch', () => {
  it('property: resolveMulticallMode is total, deterministic, and strictly routes server forms', () => {
    const dirPrefix = fc.constantFrom('', '/usr/local/bin/', '/home/u/.termbot/bin/', 'C:\\termbot\\bin\\', 'D:/apps/');
    const serverName = fc.constantFrom('maestro', 'MAESTRO', 'maestro.exe', 'Maestro.EXE', 'local-grokbot', 'local-grokbot.exe');
    const clientName = fc.constantFrom('termbot', 'termbot.exe', 'node', 'bun', 'custom-cli');
    const argArb = fc.string({ maxLength: 24 });

    fc.assert(
      fc.property(dirPrefix, serverName, fc.array(argArb, { maxLength: 6 }), (prefix, bin, args) => {
        const argv0 = prefix + bin;
        const r1 = resolveMulticallMode(argv0, args, {});
        const r2 = resolveMulticallMode(argv0, args, {});
        expect(r1).toEqual(r2);
        expect(r1.mode).toBe('server');
        expect(r1.reason).toBe('argv0');
        expect(r1.argv).toEqual(args);
      }),
      { numRuns: 100 },
    );

    fc.assert(
      fc.property(dirPrefix, clientName, fc.array(argArb, { maxLength: 6 }), (prefix, bin, rest) => {
        const argv0 = prefix + bin;
        const r = resolveMulticallMode(argv0, ['__maestro-server', ...rest], {});
        expect(r.mode).toBe('server');
        expect(r.reason).toBe('subcommand');
        expect(r.argv).toEqual(rest);
        expect(r.argv[0]).not.toBe('__maestro-server');
      }),
      { numRuns: 100 },
    );

    fc.assert(
      fc.property(
        dirPrefix,
        clientName,
        fc.array(fc.constantFrom('--version', '--help', 'doctor', 'server', 'start', '-s', 'http://127.0.0.1:7777'), { maxLength: 5 }),
        (prefix, bin, args) => {
          const r = resolveMulticallMode(prefix + bin, args, {});
          expect(r.mode).toBe('client');
          expect(r.reason).toBe('default');
          expect(r.argv).toEqual(args);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('routes MAESTRO_MULTICALL_MODE=server to server mode', () => {
    const r = resolveMulticallMode('termbot', ['--port', '7777'], { MAESTRO_MULTICALL_MODE: 'server' });
    expect(r).toEqual({ mode: 'server', argv: ['--port', '7777'], reason: 'env' });
  });

  it('resolves server asset root from MAESTRO_PACKAGE_ROOT or sibling server/', () => {
    const root = mkTmp('mc-assets-');
    const srv = path.join(root, 'server');
    fs.mkdirSync(srv, { recursive: true });
    fs.writeFileSync(path.join(srv, 'package.json'), JSON.stringify({ name: 'maestro', version: '0.4.0' }));
    const binPath = path.join(root, 'bin', 'termbot');
    expect(resolveServerAssetRoot(binPath, mkTmp('mc-cwd-'), {})).toBe(srv);
    expect(resolveServerAssetRoot('/nonexistent/bin/termbot', mkTmp('mc-cwd2-'), { MAESTRO_PACKAGE_ROOT: srv })).toBe(srv);
  });
});

describe('MT-38 versioned capability contract negotiation', () => {
  it('property: pure, never throws, ignores unknown features, and enforces version bounds', () => {
    const featureArb = fc.string({ maxLength: 24 });
    fc.assert(
      fc.property(
        semverArb,
        semverArb,
        fc.option(fc.integer({ min: -2, max: 10 }), { nil: undefined }),
        fc.option(semverArb, { nil: undefined }),
        fc.array(featureArb, { maxLength: 10 }),
        (serverVersion, clientVersion, apiVersion, minClientVersion, features) => {
          const health: Health = {
            ok: true,
            version: serverVersion,
            uptimeSec: 1,
            schemaVersion: 2,
            provider: 'mock',
            model: '',
            checks: {},
            ...(apiVersion !== undefined ? { apiVersion } : {}),
            ...(minClientVersion !== undefined ? { minClientVersion } : {}),
            features,
          };
          const out = negotiateCapabilities(health, clientVersion);
          const svParts = serverVersion.split('.').map(Number);
          const msParts = MIN_SERVER.split('.').map(Number);
          const serverTooOld =
            svParts[0]! < msParts[0]!
            || (svParts[0] === msParts[0] && svParts[1]! < msParts[1]!)
            || (svParts[0] === msParts[0] && svParts[1] === msParts[1] && svParts[2]! < msParts[2]!);

          if (serverTooOld) {
            expect(out.kind).toBe('server-too-old');
            return;
          }
          if (apiVersion !== undefined && apiVersion > MAX_SUPPORTED_API_VERSION) {
            expect(out.kind).toBe('client-too-old');
            return;
          }
          if (minClientVersion !== undefined) {
            const cvParts = clientVersion.split('.').map(Number);
            const mcParts = minClientVersion.split('.').map(Number);
            const clientTooOld =
              cvParts[0]! < mcParts[0]!
              || (cvParts[0] === mcParts[0] && cvParts[1]! < mcParts[1]!)
              || (cvParts[0] === mcParts[0] && cvParts[1] === mcParts[1] && cvParts[2]! < mcParts[2]!);
            if (clientTooOld) {
              expect(out.kind).toBe('client-too-old');
              return;
            }
          }
          if (apiVersion !== undefined && apiVersion >= 1) {
            expect(out.kind).toBe('compatible');
            if (out.kind === 'compatible') {
              expect(out.apiVersion).toBe(apiVersion);
            }
          } else {
            expect(out.kind).toBe('legacy-compatible');
            if (out.kind === 'legacy-compatible') {
              expect(out.apiVersion).toBe(0);
            }
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('onHealth marks incompatible screen on apiVersion > MAX_SUPPORTED or minClientVersion mismatch', () => {
    const makeCtx = () => ({
      api: new Api({ baseUrl: 'http://127.0.0.1:7777' }),
      dispatch: () => {},
      persist: () => {},
      saveConfig: () => {},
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
      log: new Logger(path.join(mkTmp('log-'), 'test.log'), 'error'),
      openUrl: async () => {},
      host: { display: false, ssh: false },
      browser: { open: () => {}, send: () => {}, close: () => {} },
    });

    const m = createModel({ cfg: DEFAULT_CONFIG, caps: detectCaps({}), cols: 80, rows: 24, local: emptyLocal(), url: 'http://127.0.0.1:7777', firstRun: false });
    const ok = onHealth(m, { ok: true, version: '9.0.0', apiVersion: 99, schemaVersion: 9, provider: 'mock', model: '', checks: {} }, makeCtx());
    expect(ok).toBe(false);
    expect(m.conn.state).toBe('incompatible');
    expect(m.conn.error).toContain('termbot update');

    const m2 = createModel({ cfg: DEFAULT_CONFIG, caps: detectCaps({}), cols: 80, rows: 24, local: emptyLocal(), url: 'http://127.0.0.1:7777', firstRun: false });
    const ok2 = onHealth(m2, { ok: true, version: '0.3.0', schemaVersion: 2, provider: 'mock', model: '', checks: {}, features: ['scheduled-backups', 'future-unknown-flag'] }, makeCtx());
    expect(ok2).toBe(true);
    expect(m2.features.scheduledBackups).toBe(true);
  });
});

describe('MT-38 serverPaths launch resolution', () => {
  it('resolves multicall, legacy-binary, node, and none layouts accurately', () => {
    const ext = process.platform === 'win32' ? '.exe' : '';

    // 1. Multicall layout (install.json binary + app/bin/termbot + server/package.json)
    const mcRoot = mkTmp('sp-mc-');
    fs.mkdirSync(path.join(mcRoot, 'app', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(mcRoot, 'server'), { recursive: true });
    const mcBin = path.join(mcRoot, 'app', 'bin', `termbot${ext}`);
    fs.writeFileSync(mcBin, '#!/bin/sh\n', { mode: 0o755 });
    fs.writeFileSync(path.join(mcRoot, 'server', 'package.json'), JSON.stringify({ name: 'maestro', version: '0.4.0' }));
    fs.writeFileSync(path.join(mcRoot, 'install.json'), JSON.stringify({ kind: 'binary', version: '0.4.0' }));
    const mc = serverPaths({ TERMBOT_ROOT: mcRoot });
    expect(mc.launch.kind).toBe('multicall');
    expect(mc.launch.cmd).toBe(mcBin);
    expect(mc.launch.args).toEqual(['__maestro-server']);

    // 2. Legacy binary layout (server/maestro)
    const legRoot = mkTmp('sp-leg-');
    fs.mkdirSync(path.join(legRoot, 'server'), { recursive: true });
    const legBin = path.join(legRoot, 'server', `maestro${ext}`);
    fs.writeFileSync(legBin, '#!/bin/sh\n', { mode: 0o755 });
    const leg = serverPaths({ TERMBOT_ROOT: legRoot });
    expect(leg.launch.kind).toBe('legacy-binary');
    expect(leg.launch.cmd).toBe(legBin);
    expect(leg.launch.args).toEqual([]);

    // 3. Source node layout (server/dist/server/index.js)
    const srcRoot = mkTmp('sp-src-');
    fs.mkdirSync(path.join(srcRoot, 'server', 'dist', 'server'), { recursive: true });
    const srcEntry = path.join(srcRoot, 'server', 'dist', 'server', 'index.js');
    fs.writeFileSync(srcEntry, '// entry\n');
    const src = serverPaths({ TERMBOT_ROOT: srcRoot });
    expect(src.launch.kind).toBe('node');
    expect(src.launch.args).toEqual([srcEntry]);

    // 4. Empty / missing server
    const emptyRoot = mkTmp('sp-empty-');
    expect(serverPaths({ TERMBOT_ROOT: emptyRoot }).launch.kind).toBe('none');
  });
});
