import { execFileSync } from 'node:child_process';
import fc from 'fast-check';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildToolInvocation,
  evaluateAuthenticodeStatus,
  parseSignArgs,
  redactValue,
  runWindowsSign,
} from '../../scripts/release/sign-windows.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'release', 'sign-windows.mjs');
const tmps: string[] = [];

function mkTmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmps.push(d);
  return d;
}
function mkPe(dir: string, name = 'termbot.exe'): string {
  const file = path.join(dir, name);
  const buf = Buffer.alloc(64);
  buf[0] = 0x4d; // M
  buf[1] = 0x5a; // Z
  fs.writeFileSync(file, buf);
  return file;
}
afterEach(() => {
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

describe('MT-39 Windows Authenticode pipeline & install.ps1 policy', () => {
  it('property: zero password or PFX secret leakage in sign-windows.mjs output', () => {
    const dir = mkTmp('win-leak-');
    const exe = mkPe(dir);
    const secretArb = fc.string({ minLength: 6, maxLength: 32 }).filter((s) => !s.includes('"') && !s.includes('\\'));

    fc.assert(
      fc.property(secretArb, secretArb, (password, pfxB64) => {
        const res = runWindowsSign(['--file', exe, '--require-signing', '--json'], {
          env: { WINDOWS_CERT_PASSWORD: password, WINDOWS_CERT_PFX_B64: pfxB64 },
          whichFn: () => true,
          execFn: () => {
            throw new Error(`boom password=${password} pfx=${pfxB64}`);
          },
        });
        const serialized = JSON.stringify(res);
        expect(serialized).not.toContain(password);
        expect(serialized).not.toContain(pfxB64);
      }),
      { numRuns: 60 },
    );
  });

  it('property: Authenticode status matrix always rejects tampered states and enforces requireAuthenticode', () => {
    const statusArb = fc.constantFrom('Valid', 'NotSigned', 'HashMismatch', 'NotTrusted', 'Revoked', 'UnknownError');
    fc.assert(
      fc.property(statusArb, fc.boolean(), (status, requireAuthenticode) => {
        const res = evaluateAuthenticodeStatus(status, requireAuthenticode);
        if (status === 'Valid') {
          expect(res.ok).toBe(true);
          expect(res.action).toBe('pass');
        } else if (status === 'NotSigned') {
          expect(res.ok).toBe(!requireAuthenticode);
          expect(res.action).toBe(requireAuthenticode ? 'fail' : 'warn');
        } else {
          expect(res.ok).toBe(false);
          expect(res.action).toBe('fail');
        }
      }),
      { numRuns: 60 },
    );
  });

  it('supports --dry-run (exit 0), --require-signing missing tool/cert (exit 3), --password forbidden (exit 2), and non-PE rejection (exit 1)', () => {
    const dir = mkTmp('win-cli-');
    const exe = mkPe(dir);
    const badFile = path.join(dir, 'not-a-pe.exe');
    fs.writeFileSync(badFile, 'NOT_PE');

    // --dry-run
    const dryOut = execFileSync(process.execPath, [SCRIPT, '--file', exe, '--dry-run', '--json'], { encoding: 'utf8' });
    const dry = JSON.parse(dryOut);
    expect(dry.ok).toBe(true);
    expect(dry.dryRun).toBe(true);
    expect(dry.signed).toBe(false);

    // --require-signing without tool/cert exits 3
    let reqCode = 0;
    try {
      execFileSync(process.execPath, [SCRIPT, '--file', exe, '--require-signing', '--json'], { encoding: 'utf8', env: { PATH: '/nonexistent' } });
    } catch (e: any) {
      reqCode = e.status;
    }
    expect(reqCode).toBe(3);

    // --password forbidden exits 2
    const pwdParse = parseSignArgs(['--file', exe, '--password', 'secret'], {});
    expect(pwdParse.exitCode).toBe(2);

    // non-PE fails with exit 1
    const nonPe = runWindowsSign(['--file', badFile, '--dry-run'], { env: {} });
    expect(nonPe.exitCode).toBe(1);
  });

  it('builds osslsigncode invocation using -readpass temp file (password never in argv) and signtool RFC 3161 TSA', () => {
    const ossl = buildToolInvocation({
      tool: 'osslsigncode',
      mode: 'sign',
      filePath: '/tmp/a.exe',
      certPath: '/tmp/cert.pfx',
      outPath: '/tmp/out.exe',
      timestampUrl: 'https://timestamp.digicert.com',
      passFilePath: '/tmp/pass.txt',
    });
    expect(ossl.cmd).toBe('osslsigncode');
    expect(ossl.args).toContain('-readpass');
    expect(ossl.args).toContain('https://timestamp.digicert.com');

    const st = buildToolInvocation({
      tool: 'signtool',
      mode: 'sign',
      filePath: 'C:\\a.exe',
      certPath: 'C:\\cert.pfx',
      outPath: 'C:\\a.exe',
      timestampUrl: 'https://timestamp.digicert.com',
    });
    expect(st.cmd).toBe('signtool');
    expect(st.args).toContain('/tr');
    expect(st.args).toContain('/td');
  });

  it('property: osslsigncode writes temp output in target directory and always cleans up', () => {
    const nameArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,16}$/);
    fc.assert(
      fc.property(
        nameArb,
        nameArb,
        fc.boolean(),
        fc.boolean(),
        fc.stringMatching(/^SIGNED-[a-zA-Z0-9]{4,12}$/),
        (subDir, fileBase, shouldFail, writesPartialOut, signedTag) => {
          const base = fs.mkdtempSync(path.join(os.tmpdir(), 'win-samedir-'));
          try {
            const targetDir = path.join(base, subDir);
            fs.mkdirSync(targetDir, { recursive: true });
            const exe = path.join(targetDir, `${fileBase}.exe`);
            fs.writeFileSync(exe, Buffer.concat([Buffer.from([0x4d, 0x5a]), Buffer.from('ORIG')]));

            const res = runWindowsSign(['--file', exe, '--require-signing', '--json'], {
              platform: 'linux',
              env: {
                WINDOWS_CERT_PFX_B64: Buffer.from('fake-pfx').toString('base64'),
                WINDOWS_CERT_PASSWORD: 'pw',
              },
              whichFn: (name) => name === 'osslsigncode',
              execFn: (_cmd, args) => {
                const inIdx = args.indexOf('-in');
                const outIdx = args.indexOf('-out');
                expect(inIdx).toBeGreaterThan(-1);
                expect(outIdx).toBeGreaterThan(-1);
                const inArg = args[inIdx + 1]!;
                const outArg = args[outIdx + 1]!;
                expect(path.dirname(outArg)).toBe(path.dirname(inArg));
                expect(outArg).not.toBe(inArg);
                if (shouldFail) {
                  if (writesPartialOut) fs.writeFileSync(outArg, Buffer.from('PARTIAL'));
                  throw new Error('sign failed');
                }
                fs.writeFileSync(outArg, Buffer.concat([Buffer.from([0x4d, 0x5a]), Buffer.from(signedTag)]));
              },
            });

            expect(fs.readdirSync(targetDir)).toEqual([`${fileBase}.exe`]);
            const content = fs.readFileSync(exe, 'utf8');
            if (shouldFail) {
              expect(res.exitCode).toBe(1);
              expect(content.endsWith('ORIG')).toBe(true);
            } else {
              expect(res.exitCode).toBe(0);
              expect(res.payload.signed).toBe(true);
              expect(content).toContain(signedTag);
            }
          } finally {
            fs.rmSync(base, { recursive: true, force: true });
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  it('property: recursive redaction safely handles JSON-special secrets and preserves non-string types', () => {
    const dir = mkTmp('win-json-secret-');
    const exe = mkPe(dir);
    const specialSecretArb = fc.tuple(
      fc.stringMatching(/^[a-zA-Z0-9]{2,8}$/),
      fc.constantFrom('"', '\\', '":', '\\"'),
      fc.stringMatching(/^[a-zA-Z0-9]{2,8}$/),
    ).map(([a, sep, b]) => `${a}${sep}${b}`);

    fc.assert(
      fc.property(specialSecretArb, (secret) => {
        const res = runWindowsSign(['--file', exe, '--require-signing', '--json'], {
          env: {
            WINDOWS_CERT_PASSWORD: secret,
            WINDOWS_CERT_PFX_B64: Buffer.from('fake-pfx').toString('base64'),
          },
          whichFn: () => true,
          execFn: () => {
            throw new Error(`boom secret=${secret}`);
          },
        });
        expect(res.exitCode).toBe(1);
        expect(res.payload.ok).toBe(false);
        expect(res.payload.error).not.toContain(secret);
      }),
      { numRuns: 40 },
    );

    const redacted = redactValue(
      { ok: true, count: 42, nested: ['true', { msg: 'x " secret y', keep: false }] },
      ['true', '"', 'secret'],
    );
    expect(redacted).toEqual({
      ok: true,
      count: 42,
      nested: ['[REDACTED]', { msg: 'x [REDACTED] [REDACTED] y', keep: false }],
    });
  });

  it('install.ps1 enforces Get-AuthenticodeSignature policy and build-binaries.ts runs signing before zip', () => {
    const ps1 = fs.readFileSync(path.join(REPO_ROOT, 'install.ps1'), 'utf8');
    expect(ps1).toContain('$RequireAuthenticode');
    expect(ps1).toContain('Get-AuthenticodeSignature');
    expect(ps1).toContain('Test-AuthenticodePolicy');
    expect(ps1).toContain('Verify-AuthenticodeFile');
    expect(ps1).toContain('HashMismatch');
    expect(ps1).toContain('NotTrusted');
    expect(ps1).toContain('Revoked');

    const buildSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'build-binaries.ts'), 'utf8');
    const signIdx = buildSrc.indexOf('sign-windows.mjs');
    const zipIdx = buildSrc.indexOf('make_archive');
    expect(signIdx).toBeGreaterThan(-1);
    expect(zipIdx).toBeGreaterThan(signIdx);
  });
});
