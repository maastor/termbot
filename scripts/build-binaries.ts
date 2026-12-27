/**
 * Self-contained multicall release archives: termBot + Maestro server compiled into ONE binary
 * (`termbot[.exe]`) with `bun build --compile` (Node is not needed on the user's machine;
 * node:sqlite works in Bun). bwrap stays external.
 *
 *   npm run build && bun scripts/build-binaries.ts --server <Maestro checkout, built> [--targets linux-x64,...] [--out release] [--sign-windows] [--require-windows-signing]
 *
 * Archive layout (termbot-<target>.tar.gz, .zip on Windows):
 *   termbot/bin/termbot[.exe]               single multicall binary (client + `__maestro-server`)
 *   termbot/server/package.json             { name: "maestro", version } (server locates assets by it)
 *   termbot/server/dist/web/, skills/       web UI and bundled skills
 *   termbot/server/templates/               first-party bot templates and their skills
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { signMachOFile, verifyMachOAdhoc } from './lib/macho-adhoc-sign.ts';

const ROOT = path.resolve(import.meta.dir, '..');
const args = process.argv.slice(2);
const arg = (n: string, d?: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const hasFlag = (n: string) => args.includes(n);
const ALL = ['linux-x64', 'linux-arm64', 'darwin-arm64', 'darwin-x64', 'windows-x64'];
const targets = (arg('--targets') ?? ALL.join(',')).split(',').map((t) => t.trim()).filter(Boolean);
const out = path.resolve(arg('--out', path.join(ROOT, 'release'))!);
const serverDir = arg('--server') ? path.resolve(arg('--server')!) : null;
const signWindows = hasFlag('--sign-windows');
const requireWindowsSigning = hasFlag('--require-windows-signing');
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version as string;
const serverPkg = serverDir ? JSON.parse(fs.readFileSync(path.join(serverDir, 'package.json'), 'utf8')) : null;
const run = (cmd: string, cmdArgs: string[], cwd = ROOT) => execFileSync(cmd, cmdArgs, { cwd, stdio: 'inherit' });

if (!fs.existsSync(path.join(ROOT, 'dist', 'cli.js'))) throw new Error('Run npm run build first.');
fs.mkdirSync(out, { recursive: true });

// Maestro also accepts personal bot exports here. Never copy the whole templates tree.
function readTemplates(server: string) {
  const root = fs.realpathSync(server);
  const files = [
    ...['assistant', 'coder', 'researcher', 'trading-journal', 'writer'].flatMap(id =>
      ['bot.json', 'SOUL.md', 'AGENTS.md'].map(file => `${id}/${file}`)),
    'coder/skills/code-review/SKILL.md', 'researcher/skills/source-check/SKILL.md',
  ];
  return files.map(file => {
    const src = path.join(root, 'templates', file);
    if (fs.realpathSync(src) !== src || !fs.lstatSync(src).isFile()) throw new Error(`Expected regular template file: ${file}`);
    const bytes = fs.readFileSync(src);
    if (!bytes.toString('utf8').trim()) throw new Error(`Empty template file: ${file}`);
    if (file.endsWith('/bot.json')) {
      const bot = JSON.parse(bytes.toString('utf8'));
      if (bot.format !== 'maestro-bot' || bot.formatVersion !== 1 || bot.template?.id !== path.dirname(file)
          || Object.keys(bot).some(k => !['format', 'formatVersion', 'template', 'agent', 'routines'].includes(k))) {
        throw new Error(`Unexpected template manifest: ${file}`);
      }
    }
    return { file, bytes };
  });
}

const templates = serverDir ? readTemplates(serverDir) : [];

function writeMulticallEntry(entryPath: string, srvDir: string): void {
  const mcImport = JSON.stringify(path.join(ROOT, 'src', 'multicall.ts'));
  const cliImport = JSON.stringify(path.join(ROOT, 'src', 'cli.ts'));
  const srvImport = JSON.stringify(path.join(srvDir, 'server', 'index.ts'));
  const source = `
(globalThis as Record<string, unknown>).__MAESTRO_MULTICALL__ = true;
(globalThis as Record<string, unknown>).__TERMBOT_MULTICALL__ = true;

import { resolveMulticallMode, resolveServerAssetRoot } from ${mcImport};

const dispatch = resolveMulticallMode(process.argv[0] ?? 'termbot', process.argv.slice(2), process.env);

if (dispatch.mode === 'server') {
  const assetRoot = resolveServerAssetRoot(process.execPath, process.cwd(), process.env);
  if (assetRoot && !process.env.MAESTRO_PACKAGE_ROOT) {
    process.env.MAESTRO_PACKAGE_ROOT = assetRoot;
  }
  const { startMaestroServer } = await import(${srvImport});
  await startMaestroServer({ registerSignals: true });
} else {
  const { main } = await import(${cliImport});
  const code = await main(dispatch.argv);
  process.exit(code);
}
`;
  fs.writeFileSync(entryPath, source.trimStart(), 'utf8');
}

const made: string[] = [];
for (const t of targets) {
  if (!ALL.includes(t)) throw new Error(`Unknown target ${t} (${ALL.join(', ')})`);
  const win = t.startsWith('windows');
  const darwin = t.startsWith('darwin');
  const exe = win ? '.exe' : '';
  const stageParent = path.join(out, `stage-${t}`);
  const stage = path.join(stageParent, 'termbot');
  fs.rmSync(stageParent, { recursive: true, force: true });
  fs.mkdirSync(path.join(stage, 'bin'), { recursive: true });
  const termbotBin = path.join(stage, 'bin', `termbot${exe}`);

  let compileEntry = 'bin/termbot.js';
  const tempEntry = path.join(stageParent, '_multicall_entry.ts');
  if (serverDir) {
    writeMulticallEntry(tempEntry, serverDir);
    compileEntry = tempEntry;
  }

  try {
    run('bun', [
      'build',
      '--compile',
      `--target=bun-${t}`,
      '--minify',
      '--define',
      `__TERMBOT_VERSION__=${JSON.stringify(version)}`,
      compileEntry,
      '--outfile',
      termbotBin,
    ]);
  } finally {
    fs.rmSync(tempEntry, { force: true });
  }

  if (darwin) {
    const res = signMachOFile(termbotBin, 'dev.maastor.termbot');
    const check = verifyMachOAdhoc(fs.readFileSync(termbotBin));
    if (!check.ok) throw new Error(`Mach-O verification failed for ${t} termbot: ${check.error}`);
    console.log(`signed ${t} termbot (${res.ident}, ${res.pages} pages, ${res.mismatches} mismatches)`);
  }

  let authenticode = false;
  if (win && signWindows) {
    const signScript = path.join(ROOT, 'scripts', 'release', 'sign-windows.mjs');
    const signArgs = [signScript, '--file', termbotBin, '--json'];
    if (requireWindowsSigning) signArgs.push('--require-signing');
    const raw = execFileSync(process.execPath, signArgs, { cwd: ROOT, encoding: 'utf8' });
    const parsed = JSON.parse(raw) as { signed?: boolean };
    authenticode = parsed.signed === true;
  }

  if (serverDir) {
    const sdir = path.join(stage, 'server');
    fs.mkdirSync(sdir, { recursive: true });
    fs.writeFileSync(path.join(sdir, 'package.json'), JSON.stringify({ name: 'maestro', version: serverPkg.version, private: true, termbotMulticall: true }, null, 2) + '\n');
    if (!win) {
      const shim = path.join(sdir, 'maestro');
      fs.copyFileSync(path.join(ROOT, 'scripts/release/legacy-maestro.sh'), shim);
      fs.chmodSync(shim, 0o755);
    }
    for (const d of ['dist/web', 'skills']) if (fs.existsSync(path.join(serverDir, d))) fs.cpSync(path.join(serverDir, d), path.join(sdir, d), { recursive: true });
    for (const sc of ['maestro-mcp.mjs', 'grokbot-mcp.mjs', 'maestro-tools.mjs']) {
      const src = path.join(serverDir, 'scripts', sc);
      if (fs.existsSync(src)) {
        fs.mkdirSync(path.join(sdir, 'scripts'), { recursive: true });
        fs.copyFileSync(src, path.join(sdir, 'scripts', sc));
      }
    }
    for (const { file, bytes } of templates) {
      const dest = path.join(sdir, 'templates', file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, bytes);
    }
    for (const f of ['LICENSE', 'README.md']) if (fs.existsSync(path.join(serverDir, f))) fs.copyFileSync(path.join(serverDir, f), path.join(sdir, f));
  }
  for (const f of ['LICENSE', 'README.md']) fs.copyFileSync(path.join(ROOT, f), path.join(stage, f));
  fs.writeFileSync(
    path.join(stage, 'build.json'),
    JSON.stringify(
      {
        termbot: version,
        server: serverPkg?.version ?? null,
        appRevision: process.env.GITHUB_SHA,
        serverRevision: process.env.TERMBOT_SERVER_REVISION,
        multicall: Boolean(serverDir),
        authenticode,
        target: t,
        builtAt: new Date().toISOString(),
      },
      null,
      2,
    ) + '\n',
  );
  const name = `termbot-${t}.${win ? 'zip' : 'tar.gz'}`;
  const file = path.join(out, name);
  fs.rmSync(file, { force: true });
  if (win) run('python3', ['-c', `import shutil,sys; shutil.make_archive(sys.argv[1], 'zip', sys.argv[2], 'termbot')`, file.replace(/\.zip$/, ''), stageParent]);
  // macOS tar otherwise adds a second root entry (._termbot) that breaks in-place updates.
  else execFileSync('tar', ['--format=posix', '-czf', file, '-C', stageParent, 'termbot'], {
    cwd: ROOT, stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  fs.rmSync(stageParent, { recursive: true, force: true });
  made.push(file);
  console.log('built', path.relative(ROOT, file), `${(fs.statSync(file).size / 1048576).toFixed(1)} MB`);
}
// checksums for the installer
const sums = made.map((f) => {
  const output = process.platform === 'darwin' ? execFileSync('shasum', ['-a', '256', f]) : execFileSync('sha256sum', [f]);
  return `${output.toString().split(' ')[0]}  ${path.basename(f)}`;
}).join('\n') + '\n';
fs.writeFileSync(path.join(out, 'SHA256SUMS'), sums);
