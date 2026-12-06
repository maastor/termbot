#!/usr/bin/env node
// Checks a release folder (or a downloaded release) the way the updater does: signature, product/version, every file.
//   node scripts/release/verify.mjs --dir release --product maestro [--version 0.2.0] [--pubkey <base64 spki>]
// Without --pubkey it uses the keys built into this checkout (server/update/keys.ts or src/update/keys.ts).
import { createHash, createPublicKey, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const dir = path.resolve(val('--dir') ?? 'release');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let keys = [];
if (val('--pubkey')) keys = [val('--pubkey')];
else for (const f of ['server/update/keys.ts', 'src/update/keys.ts']) {
  const p = path.join(root, f);
  if (fs.existsSync(p)) keys = [...fs.readFileSync(p, 'utf8').matchAll(/"publicKey":\s*"([A-Za-z0-9+/=]+)"/g)].map((m) => m[1]);
}
const bytes = fs.readFileSync(path.join(dir, 'manifest.json'));
const sig = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json.sig'), 'utf8'));
if (!sig || sig.alg !== 'ed25519' || typeof sig.keyId !== 'string' || typeof sig.sig !== 'string') {
  console.error('✖ manifest.json.sig has an unknown format or unsupported alg');
  process.exit(1);
}
const key = keys.find((k) => createHash('sha256').update(Buffer.from(k, 'base64')).digest('hex').slice(0, 16) === sig.keyId);
if (!key) { console.error(`✖ signed with ${sig.keyId}, which is not a trusted key here`); process.exit(1); }
if (!verify(null, bytes, createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), Buffer.from(sig.sig, 'base64'))) { console.error('✖ bad signature'); process.exit(1); }
const m = JSON.parse(bytes.toString('utf8'));
if (!m || m.schema !== 1 || !Array.isArray(m.assets)) { console.error(`✖ unsupported manifest schema (${m?.schema})`); process.exit(1); }
if (val('--product') && m.product !== val('--product')) { console.error(`✖ product ${m.product}`); process.exit(1); }
if (val('--version') && m.version !== val('--version').replace(/^v/, '')) { console.error(`✖ version ${m.version}`); process.exit(1); }
let bad = 0;
for (const a of m.assets) {
  const f = path.join(dir, a.name);
  if (!fs.existsSync(f)) { bad++; console.log(`✖ ${a.name} (missing)`); continue; }
  const buf = fs.readFileSync(f);
  const sizeOk = Number.isInteger(a.size) && buf.length === a.size;
  const hashOk = createHash('sha256').update(buf).digest('hex') === a.sha256;
  const ok = sizeOk && hashOk;
  if (!ok) bad++;
  console.log(`${ok ? '✓' : '✖'} ${a.name}${!sizeOk ? ` (size ${buf.length} != ${a.size})` : ''}`);
}
console.log(bad ? `✖ ${bad} file(s) failed verification` : `✓ ${m.product} ${m.version}: signature and checksums ok`);
process.exit(bad ? 1 : 0);
