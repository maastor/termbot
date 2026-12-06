#!/usr/bin/env node
// Writes manifest.json, manifest.json.sig and SHA256SUMS for every file in a release folder.
// Same script in maastor/maestro and maastor/termbot (the format is in server/update/core.ts / src/update/core.ts).
//
//   RELEASE_SIGNING_KEY="$(cat key.pem)" node scripts/release/sign.mjs --dir release --product maestro --version 0.2.0 [--commit <sha>]
//   node scripts/release/sign.mjs --dir release --product termbot --version 0.2.0 --key-file ~/.maastor-release/release-signing-key.pem
//
// The key comes from RELEASE_SIGNING_KEY (PEM text) or --key-file; it is never printed.
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const dir = path.resolve(val('--dir') ?? 'release');
const product = val('--product');
const version = (val('--version') ?? '').replace(/^v/, '');
if (!product || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) { console.error('usage: sign.mjs --dir DIR --product maestro|termbot --version X.Y.Z [--commit SHA] [--key-file PEM]'); process.exit(2); }
const pem = val('--key-file') ? fs.readFileSync(val('--key-file'), 'utf8') : process.env.RELEASE_SIGNING_KEY;
if (!pem?.trim()) { console.error('✖ No signing key: set RELEASE_SIGNING_KEY or pass --key-file.'); process.exit(1); }
const key = createPrivateKey(pem);
if (key.asymmetricKeyType !== 'ed25519') { console.error('✖ The signing key must be Ed25519.'); process.exit(1); }

const SKIP = new Set(['manifest.json', 'manifest.json.sig', 'SHA256SUMS']);
const files = fs.readdirSync(dir).filter((f) => !SKIP.has(f) && fs.statSync(path.join(dir, f)).isFile()).sort();
if (!files.length) { console.error(`✖ ${dir} has no files to sign.`); process.exit(1); }
const assets = files.map((name) => {
  const buf = fs.readFileSync(path.join(dir, name));
  return { name, size: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), sha512: createHash('sha512').update(buf).digest('base64') };
});
const manifest = { schema: 1, product, version, tag: `v${version}`, commit: val('--commit') ?? process.env.GITHUB_SHA ?? undefined, createdAt: new Date().toISOString(), assets };
const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
const spki = createPublicKey(key).export({ type: 'spki', format: 'der' });
const keyId = createHash('sha256').update(spki).digest('hex').slice(0, 16);
const sig = { alg: 'ed25519', keyId, sig: sign(null, bytes, key).toString('base64') };
fs.writeFileSync(path.join(dir, 'manifest.json'), bytes);
fs.writeFileSync(path.join(dir, 'manifest.json.sig'), JSON.stringify(sig) + '\n');
fs.writeFileSync(path.join(dir, 'SHA256SUMS'), assets.map((a) => `${a.sha256}  ${a.name}`).join('\n') + '\n');
console.log(`✓ signed ${assets.length} file(s) for ${product} ${version} with key ${keyId}`);
