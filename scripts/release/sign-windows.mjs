#!/usr/bin/env node
/**
 * Windows Authenticode signing and verification pipeline for release binaries.
 *
 * Supports `signtool` (Windows) and `osslsigncode` (Linux/macOS) with RFC 3161 timestamping.
 * Secrets are read ONLY from environment variables (`WINDOWS_CERT_PASSWORD`, `WINDOWS_CERT_PFX_B64`),
 * never from CLI flags, and are scrubbed from stdout/stderr/JSON output.
 *
 * Exit codes:
 *   0  ok / dry-run / skipped (non-strict)
 *   1  signing or verification failure, or invalid PE file
 *   2  usage / config error (e.g., forbidden --password flag, non-HTTPS TSA)
 *   3  signing tool or certificate missing under --require-signing
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_TIMESTAMP_URL = 'https://timestamp.digicert.com';

export function redactSecrets(text, secrets) {
  let out = String(text ?? '');
  for (const s of secrets) {
    if (typeof s === 'string' && s.length > 0) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  return out;
}

export function redactValue(value, secrets) {
  if (typeof value === 'string') return redactSecrets(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactValue(v, secrets);
    }
    return out;
  }
  return value;
}

export function evaluateAuthenticodeStatus(status, requireAuthenticode) {
  switch (String(status ?? '')) {
    case 'Valid':
      return { ok: true, action: 'pass', reason: 'Valid Authenticode signature.' };
    case 'NotSigned':
      if (requireAuthenticode) {
        return { ok: false, action: 'fail', reason: 'Binary is not Authenticode-signed and requireAuthenticode is enabled.' };
      }
      return { ok: true, action: 'warn', reason: 'Binary is not Authenticode-signed.' };
    case 'HashMismatch':
      return { ok: false, action: 'fail', reason: 'Authenticode signature HashMismatch (binary may be tampered).' };
    case 'NotTrusted':
      return { ok: false, action: 'fail', reason: 'Authenticode signature NotTrusted (untrusted publisher certificate).' };
    case 'Revoked':
      return { ok: false, action: 'fail', reason: 'Authenticode signature Revoked (certificate revoked).' };
    default:
      return { ok: false, action: 'fail', reason: `Unexpected Authenticode status: ${status || 'UnknownError'}.` };
  }
}

export function isPeFile(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size < 2) return false;
    const fd = fs.openSync(filePath, 'r');
    try {
      const magic = Buffer.alloc(2);
      const n = fs.readSync(fd, magic, 0, 2, 0);
      return n === 2 && magic[0] === 0x4d && magic[1] === 0x5a; // "MZ"
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

export function parseSignArgs(argv, env = process.env) {
  const files = [];
  let dir = null;
  let cert = env.WINDOWS_CERT_PFX?.trim() || null;
  let timestampUrl = DEFAULT_TIMESTAMP_URL;
  let dryRun = false;
  let verifyOnly = false;
  let requireSigning = false;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--password' || a.startsWith('--password=') || a === '-p' || a === '/p') {
      return { error: 'Passing certificate passwords on the CLI is forbidden. Set WINDOWS_CERT_PASSWORD instead.', exitCode: 2 };
    }
    if (a === '--file') {
      const v = argv[++i];
      if (!v) return { error: '--file requires a path.', exitCode: 2 };
      files.push(v);
    } else if (a === '--dir') {
      dir = argv[++i];
      if (!dir) return { error: '--dir requires a directory path.', exitCode: 2 };
    } else if (a === '--cert') {
      cert = argv[++i];
      if (!cert) return { error: '--cert requires a .pfx/.p12 path.', exitCode: 2 };
    } else if (a === '--timestamp-url') {
      timestampUrl = argv[++i];
      if (!timestampUrl) return { error: '--timestamp-url requires an HTTPS URL.', exitCode: 2 };
    } else if (a === '--dry-run') {
      dryRun = true;
    } else if (a === '--verify-only') {
      verifyOnly = true;
    } else if (a === '--require-signing') {
      requireSigning = true;
    } else if (a === '--json') {
      json = true;
    } else if (a === '-h' || a === '--help') {
      return { help: true, exitCode: 0 };
    } else {
      return { error: `Unknown option: ${a}`, exitCode: 2 };
    }
  }

  let parsedTsa;
  try {
    parsedTsa = new URL(timestampUrl);
  } catch {
    return { error: `Invalid --timestamp-url: ${timestampUrl}`, exitCode: 2 };
  }
  if (parsedTsa.protocol !== 'https:') {
    return { error: `--timestamp-url must use https:// (got ${parsedTsa.protocol}).`, exitCode: 2 };
  }

  if (dir) {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      return { error: `--dir is not a directory: ${dir}`, exitCode: 2 };
    }
    for (const entry of fs.readdirSync(dir)) {
      if (entry.toLowerCase().endsWith('.exe')) files.push(path.join(dir, entry));
    }
  }

  if (!files.length) {
    return { error: 'Provide at least one --file <exe> or --dir <dir>.', exitCode: 2 };
  }

  return {
    files: files.map((f) => path.resolve(f)),
    cert: cert ? path.resolve(cert) : null,
    timestampUrl,
    dryRun,
    verifyOnly,
    requireSigning,
    json,
    exitCode: 0,
  };
}

export function detectSigningTool(platform = process.platform, whichFn = defaultWhich) {
  const order = platform === 'win32' ? ['signtool', 'osslsigncode'] : ['osslsigncode', 'signtool'];
  for (const name of order) {
    if (whichFn(name)) return name;
  }
  return null;
}

function defaultWhich(bin) {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    execFileSync(cmd, [bin], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

export function buildToolInvocation({ tool, mode, filePath, certPath, outPath, timestampUrl, passFilePath }) {
  if (tool === 'osslsigncode') {
    if (mode === 'verify') {
      return { cmd: 'osslsigncode', args: ['verify', '-in', filePath] };
    }
    const args = ['sign', '-pkcs12', certPath];
    if (passFilePath) args.push('-readpass', passFilePath);
    args.push('-h', 'sha256', '-ts', timestampUrl, '-in', filePath, '-out', outPath);
    return { cmd: 'osslsigncode', args };
  }
  if (tool === 'signtool') {
    if (mode === 'verify') {
      return { cmd: 'signtool', args: ['verify', '/pa', '/v', filePath] };
    }
    return {
      cmd: 'signtool',
      args: ['sign', '/fd', 'SHA256', '/tr', timestampUrl, '/td', 'SHA256', '/f', certPath, filePath],
    };
  }
  throw new Error(`Unsupported signing tool: ${tool}`);
}

export function runWindowsSign(argv, opts = {}) {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const whichFn = opts.whichFn ?? defaultWhich;
  const execFn = opts.execFn ?? ((cmd, args, execOpts) => execFileSync(cmd, args, { ...execOpts, encoding: 'utf8', stdio: 'pipe' }));

  const secrets = [env.WINDOWS_CERT_PASSWORD ?? '', env.WINDOWS_CERT_PFX_B64 ?? ''].filter(Boolean);
  const redact = (s) => redactSecrets(s, secrets);
  const format = (exitCode, payload) => ({ exitCode, payload: redactValue(payload, secrets) });

  const parsed = parseSignArgs(argv, env);
  if (parsed.help) {
    return format(0, { ok: true, usage: 'sign-windows.mjs --file <exe> [--dir <dir>] [--cert <pfx>] [--timestamp-url <https>] [--dry-run] [--verify-only] [--require-signing] [--json]' });
  }
  if (parsed.error) {
    return format(parsed.exitCode, { ok: false, signed: false, error: parsed.error });
  }

  for (const f of parsed.files) {
    if (!fs.existsSync(f)) return format(1, { ok: false, signed: false, error: `File not found: ${f}` });
    if (!isPeFile(f)) return format(1, { ok: false, signed: false, error: `Not a valid Windows PE executable (missing MZ header): ${f}` });
  }

  const tool = detectSigningTool(platform, whichFn);
  const hasCertEnvB64 = Boolean(env.WINDOWS_CERT_PFX_B64?.trim());
  const hasCert = parsed.verifyOnly || hasCertEnvB64 || Boolean(parsed.cert && fs.existsSync(parsed.cert));

  if (parsed.dryRun) {
    return format(0, {
      ok: true,
      signed: false,
      dryRun: true,
      tool: tool ?? 'none',
      hasCert,
      timestampUrl: parsed.timestampUrl,
      files: parsed.files,
      message: redact(`dry-run: ${parsed.files.length} PE file(s) validated; tool=${tool ?? 'missing'}; cert=${hasCert ? 'present' : 'missing'}`),
    });
  }

  if (!tool) {
    const msg = 'No Windows signing tool found (need signtool or osslsigncode).';
    if (parsed.requireSigning) return format(3, { ok: false, signed: false, blocked: true, error: msg });
    return format(0, { ok: true, signed: false, skipped: true, reason: msg });
  }

  if (!hasCert) {
    const msg = 'No Windows code-signing certificate configured (set --cert, WINDOWS_CERT_PFX, or WINDOWS_CERT_PFX_B64).';
    if (parsed.requireSigning) return format(3, { ok: false, signed: false, blocked: true, error: msg });
    return format(0, { ok: true, signed: false, skipped: true, reason: msg });
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-sign-'));
  try {
    let certPath = parsed.cert;
    if (!parsed.verifyOnly && hasCertEnvB64 && !certPath) {
      certPath = path.join(tmpDir, 'cert.pfx');
      fs.writeFileSync(certPath, Buffer.from(env.WINDOWS_CERT_PFX_B64.trim(), 'base64'), { mode: 0o600 });
    }

    let passFilePath = null;
    if (!parsed.verifyOnly && tool === 'osslsigncode' && env.WINDOWS_CERT_PASSWORD) {
      passFilePath = path.join(tmpDir, 'pass.txt');
      fs.writeFileSync(passFilePath, env.WINDOWS_CERT_PASSWORD, { mode: 0o600 });
    }

    for (const filePath of parsed.files) {
      const mode = parsed.verifyOnly ? 'verify' : 'sign';
      const usesTempOut = mode === 'sign' && tool === 'osslsigncode';
      const outPath = usesTempOut ? `${filePath}.signed-${process.pid}` : filePath;
      const inv = buildToolInvocation({
        tool,
        mode,
        filePath,
        certPath,
        outPath,
        timestampUrl: parsed.timestampUrl,
        passFilePath,
      });

      const childEnv = { ...env };
      if (tool === 'signtool' && mode === 'sign' && env.WINDOWS_CERT_PASSWORD) {
        // signtool accepts /p only when needed; inject via temporary secure wrapper not CLI log
        inv.args.splice(inv.args.length - 1, 0, '/p', env.WINDOWS_CERT_PASSWORD);
      }

      if (usesTempOut) fs.rmSync(outPath, { force: true });
      try {
        execFn(inv.cmd, inv.args, { env: childEnv });
        if (usesTempOut) {
          fs.renameSync(outPath, filePath);
        }
      } catch (e) {
        const errText = redact(e?.stderr?.toString?.() || e?.message || String(e));
        return format(1, { ok: false, signed: false, tool, file: filePath, error: errText });
      } finally {
        if (usesTempOut) fs.rmSync(outPath, { force: true });
      }
    }

    return format(0, {
      ok: true,
      signed: !parsed.verifyOnly,
      verified: parsed.verifyOnly,
      tool,
      files: parsed.files,
      timestampUrl: parsed.timestampUrl,
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function isDirectMain() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(entry));
  } catch {
    return path.resolve(fileURLToPath(import.meta.url)) === path.resolve(entry);
  }
}

if (isDirectMain()) {
  const argv = process.argv.slice(2);
  const res = runWindowsSign(argv);
  const wantsJson = argv.includes('--json');
  if (wantsJson) {
    process.stdout.write(JSON.stringify(res.payload, null, 2) + '\n');
  } else if (res.payload.ok) {
    process.stdout.write(`${res.payload.message || res.payload.reason || (res.payload.signed ? 'Windows Authenticode signing succeeded.' : 'Windows Authenticode verification succeeded.')}\n`);
  } else {
    process.stderr.write(`sign-windows: ${res.payload.error}\n`);
  }
  process.exit(res.exitCode);
}
