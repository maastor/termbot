/**
 * Self-contained release archives: termBot and the Maestro server compiled with `bun build --compile`
 * (Node is not needed on the user's machine; node:sqlite works in Bun). bwrap stays external.
 *
 *   npm run build && bun scripts/build-binaries.ts --server <Maestro checkout, built> [--targets linux-x64,...] [--out release]
 *
 * Archive layout (termbot-<version>-<target>.tar.gz, .zip on Windows):
 *   termbot/bin/termbot[.exe]               the client
 *   termbot/server/maestro[.exe]            the server (cwd = this folder)
 *   termbot/server/package.json             { name: "maestro", version } (the server finds its root by it)
 *   termbot/server/dist/web/, skills/       web UI and bundled skills
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { signMachOFile, verifyMachOAdhoc } from './lib/macho-adhoc-sign.ts';

const ROOT = path.resolve(import.meta.dir, '..');
const arg = (n: string, d?: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const ALL = ['linux-x64', 'linux-arm64', 'darwin-arm64', 'darwin-x64', 'windows-x64'];
const targets = (arg('--targets') ?? ALL.join(',')).split(',').map((t) => t.trim()).filter(Boolean);
const out = path.resolve(arg('--out', path.join(ROOT, 'release'))!);
const serverDir = arg('--server') ? path.resolve(arg('--server')!) : null;
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version as string;
const serverPkg = serverDir ? JSON.parse(fs.readFileSync(path.join(serverDir, 'package.json'), 'utf8')) : null;
const run = (cmd: string, args: string[], cwd = ROOT) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });

if (!fs.existsSync(path.join(ROOT, 'dist', 'cli.js'))) throw new Error('Run npm run build first.');
fs.mkdirSync(out, { recursive: true });
const made: string[] = [];
for (const t of targets) {
  if (!ALL.includes(t)) throw new Error(`Unknown target ${t} (${ALL.join(', ')})`);
  const win = t.startsWith('windows');
  const darwin = t.startsWith('darwin');
  const exe = win ? '.exe' : '';
  const stage = path.join(out, `stage-${t}`, 'termbot');
  fs.rmSync(path.dirname(stage), { recursive: true, force: true });
  fs.mkdirSync(path.join(stage, 'bin'), { recursive: true });
  const termbotBin = path.join(stage, 'bin', `termbot${exe}`);
  run('bun', ['build', '--compile', `--target=bun-${t}`, '--minify', `--define`, `__TERMBOT_VERSION__=${JSON.stringify(version)}`, 'bin/termbot.js', '--outfile', termbotBin]);
  if (darwin) {
    const res = signMachOFile(termbotBin, 'dev.maastor.termbot');
    const check = verifyMachOAdhoc(fs.readFileSync(termbotBin));
    if (!check.ok) throw new Error(`Mach-O verification failed for ${t} termbot: ${check.error}`);
    console.log(`signed ${t} termbot (${res.ident}, ${res.pages} pages, ${res.mismatches} mismatches)`);
  }
  if (serverDir) {
    const sdir = path.join(stage, 'server');
    fs.mkdirSync(sdir, { recursive: true });
    const maestroBin = path.join(sdir, `maestro${exe}`);
    run('bun', ['build', '--compile', `--target=bun-${t}`, 'server/index.ts', '--outfile', maestroBin], serverDir);
    if (darwin) {
      const res = signMachOFile(maestroBin, 'dev.maastor.maestro');
      const check = verifyMachOAdhoc(fs.readFileSync(maestroBin));
      if (!check.ok) throw new Error(`Mach-O verification failed for ${t} maestro: ${check.error}`);
      console.log(`signed ${t} maestro (${res.ident}, ${res.pages} pages, ${res.mismatches} mismatches)`);
    }
    fs.writeFileSync(path.join(sdir, 'package.json'), JSON.stringify({ name: 'maestro', version: serverPkg.version, private: true }, null, 2) + '\n');
    for (const d of ['dist/web', 'skills']) if (fs.existsSync(path.join(serverDir, d))) fs.cpSync(path.join(serverDir, d), path.join(sdir, d), { recursive: true });
    for (const f of ['LICENSE', 'README.md']) if (fs.existsSync(path.join(serverDir, f))) fs.copyFileSync(path.join(serverDir, f), path.join(sdir, f));
  }
  for (const f of ['LICENSE', 'README.md']) fs.copyFileSync(path.join(ROOT, f), path.join(stage, f));
  fs.writeFileSync(path.join(stage, 'build.json'), JSON.stringify({ termbot: version, server: serverPkg?.version ?? null, target: t, builtAt: new Date().toISOString() }, null, 2) + '\n');
  const name = `termbot-${t}.${win ? 'zip' : 'tar.gz'}`;
  const file = path.join(out, name);
  fs.rmSync(file, { force: true });
  if (win) run('python3', ['-c', `import shutil,sys; shutil.make_archive(sys.argv[1], 'zip', sys.argv[2], 'termbot')`, file.replace(/\.zip$/, ''), path.dirname(stage)]);
  else run('tar', ['--format=posix', '-czf', file, '-C', path.dirname(stage), 'termbot']);
  fs.rmSync(path.dirname(stage), { recursive: true, force: true });
  made.push(file);
  console.log('built', path.relative(ROOT, file), `${(fs.statSync(file).size / 1048576).toFixed(1)} MB`);
}
// checksums for the installer
const sums = made.map((f) => `${execFileSync('sha256sum', [f]).toString().split(' ')[0]}  ${path.basename(f)}`).join('\n') + '\n';
fs.writeFileSync(path.join(out, 'SHA256SUMS'), sums);
