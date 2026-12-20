/**
 * Update Maestro compatibility metadata and source fallback ref.
 *
 *   npm run pin -- <Maestro checkout> [ref]     (reads commit SHA from checkout)
 *   npm run pin -- --ref <tag|branch|sha>       (sets sourceRef directly)
 *
 * Writes server.compat.json (sourceRef) and DEFAULT_SERVER_REF in install.sh / install.ps1.
 * Runtime compatibility is enforced via /api/health apiVersion negotiation (src/api/capabilities.ts).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
let sourceRef = '';

if (args[0] === '--ref') {
  sourceRef = (args[1] ?? '').trim();
} else if (args[0]) {
  const ref = args[1] ?? 'HEAD';
  sourceRef = execFileSync('git', ['-C', args[0], 'rev-parse', '--verify', `${ref}^{commit}`], { encoding: 'utf8' }).trim();
} else {
  console.error('usage: npm run pin -- <Maestro checkout> [ref] | --ref <tag|branch|sha>');
  process.exit(2);
}

if (!/^[0-9A-Za-z._/-]+$/.test(sourceRef) || sourceRef.includes('..')) {
  throw new Error(`Invalid sourceRef: ${sourceRef}`);
}

const compatPath = path.join(root, 'server.compat.json');
const compat = JSON.parse(fs.readFileSync(compatPath, 'utf8')) as {
  apiVersion: number;
  maxApiVersion: number;
  minServer: string;
  sourceRef: string;
};
compat.sourceRef = sourceRef;
fs.writeFileSync(compatPath, JSON.stringify(compat, null, 2) + '\n');

const edit = (file: string, re: RegExp, to: string) => {
  const p = path.join(root, file);
  const s = fs.readFileSync(p, 'utf8');
  if (!re.test(s)) throw new Error(`${file}: no default server ref line found`);
  fs.writeFileSync(p, s.replace(re, to));
};
edit('install.sh', /^DEFAULT_SERVER_REF="[^"]*"/m, `DEFAULT_SERVER_REF="${sourceRef}"`);
edit('install.ps1', /^\$DefaultServerRef = '[^']*'/m, `$DefaultServerRef = '${sourceRef}'`);
console.log(`updated server.compat.json sourceRef=${sourceRef}`);
