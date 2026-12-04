/**
 * Pin the local-grokbot commit that termBot is verified against.
 *
 *   npm run pin -- <local-grokbot checkout> [ref]     (ref defaults to HEAD; use a full commit after the server suites pass)
 *
 * Writes server.pin and the PINNED_SERVER_REF in install.sh / install.ps1. CI and the release workflow read
 * server.pin; test/unit/pin.test.ts fails when the files disagree.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const [dir, ref = 'HEAD'] = process.argv.slice(2);
if (!dir) { console.error('usage: npm run pin -- <local-grokbot checkout> [ref]'); process.exit(2); }
const sha = execFileSync('git', ['-C', dir, 'rev-parse', '--verify', `${ref}^{commit}`], { encoding: 'utf8' }).trim();
if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`not a commit: ${sha}`);

const edit = (file: string, re: RegExp, to: string) => {
  const p = path.join(root, file);
  const s = fs.readFileSync(p, 'utf8');
  if (!re.test(s)) throw new Error(`${file}: no pin line found`);
  fs.writeFileSync(p, s.replace(re, to));
};
edit('server.pin', /^[0-9a-f]{40}$/m, sha);
edit('install.sh', /^PINNED_SERVER_REF="[^"]*"/m, `PINNED_SERVER_REF="${sha}"`);
edit('install.ps1', /^\$PinnedServerRef = '[^']*'/m, `$PinnedServerRef = '${sha}'`);
console.log(`pinned local-grokbot ${sha}`);
