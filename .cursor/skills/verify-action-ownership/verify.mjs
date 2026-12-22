import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const skill = '.cursor/skills/verify-action-ownership';
const check = `${skill}/check.ts`;
const inputs = [
  'src/state/model.ts', 'src/state/usage.ts', 'src/state/update.ts', 'src/state/pending.ts',
  'src/state/approvals.ts', 'src/state/keymap.ts', 'src/state/editor.ts', 'src/state/ownership.ts',
  'src/state/composer.ts', 'src/state/drafts.ts', 'src/config.ts', 'src/localstate.ts',
  'src/ui/view.ts', 'src/ui/layout.ts',
  'src/term/input.ts', 'src/api/client.ts', 'src/api/types.ts', 'test/helpers/fixtures.ts',
  'package-lock.json', check, `${skill}/verify.mjs`,
];
const controls = {
  'pause-owner': [
    ['usage', 'agentId = focusedBotId(m)', 'agentId = m.openId ?? m.botCursor'],
  ],
  'pause-pending': [
    ['update', 'm.mutations.add(key);', ''],
  ],
  typing: [
    ['pending', 'const ref = m.requestFocus;', "const ref = m.requestFocus; if (!ref && m.focus === 'input') return previewCard(m);"],
  ],
  selection: [
    ['pending', 'if (idx < 0 || layout(m).tooSmall) {',
      'if (idx < 0) { selectRequest(m, o, o.idx); continue; } if (layout(m).tooSmall) {'],
  ],
  repeat: [
    ['approvals', "if (m.overlays.at(-1)?.kind === 'approvals') m.overlays.pop();",
      "const o = m.overlays.at(-1); if (o?.kind === 'approvals' && m.approvals.length) o.selected = {kind: 'approval', id: m.approvals[0].id};"],
  ],
  confirm: [
    ['approvals', 'if (ready(m, group)) send();', 'send();'],
  ],
  hidden: [
    ['update', 'if (layout(m).tooSmall) {', 'if (false) {'],
    ['approvals', "m.conn.state !== 'online' || layout(m).tooSmall", "m.conn.state !== 'online'"],
  ],
};

if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== '--controls')) {
  throw new Error(`Usage: node ${skill}/verify.mjs [--controls]`);
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd();
function snapshot() {
  const blobs = git('hash-object', ...inputs).split('\n');
  return {
    head: git('rev-parse', 'HEAD'),
    dirty: git('status', '--short', '-uall', '--', ...inputs),
    blobs: Object.fromEntries(inputs.map((file, i) => [file, blobs[i]])),
    node: process.version,
    tsx: JSON.parse(readFileSync('node_modules/tsx/package.json', 'utf8')).version,
  };
}

const before = snapshot();
mkdirSync('.tmp', { recursive: true });
const dir = mkdtempSync('.tmp/verify-action-ownership-');
console.log(`Evidence: ${dir}`);
writeFileSync(join(dir, 'inputs.json'), JSON.stringify(before, null, 2));

function run(label, script = check, probe = '') {
  const args = ['--import', 'tsx', script];
  if (probe) args.push(probe);
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  writeFileSync(join(dir, `${label}.log`), result.stdout + result.stderr);
  console.log(label, result.stdout.trim());
  if (result.stderr) console.error(result.stderr);
  if (result.status !== (probe ? 1 : 0)) throw new Error(`Unexpected exit for ${label}: ${result.status}`);
  const report = JSON.parse(result.stdout);
  if (probe && (report.property !== probe || !report.trace?.length ||
    !Array.isArray(report.actual) || !report.actual.some(([method]) => method === 'PUT' || method === 'POST'))) {
    throw new Error(`Expected a wrong write for ${probe}, not a harness failure`);
  }
  return report;
}

const baseline = run('current');
if (process.argv[2] === '--controls') {
  const scratch = join(dir, 'scratch');
  try {
    const copyDir = join(scratch, 'checks/ownership/local');
    mkdirSync(copyDir, { recursive: true });
    mkdirSync(join(scratch, 'test/helpers'), { recursive: true });
    cpSync('src', join(scratch, 'src'), { recursive: true });
    cpSync('test/helpers/fixtures.ts', join(scratch, 'test/helpers/fixtures.ts'));
    cpSync(check, join(copyDir, 'check.ts'));
    for (const [probe, edits] of Object.entries(controls)) {
      for (const [file, anchor, replacement] of edits) {
        const copy = join(scratch, `src/state/${file}.ts`);
        const original = readFileSync(copy, 'utf8');
        if (original.split(anchor).length !== 2) throw new Error(`Refresh the ${probe} control in ${file}.ts`);
        writeFileSync(copy, original.replace(anchor, replacement));
      }
      run(probe, join(copyDir, 'check.ts'), probe);
      for (const [file] of edits) {
        const path = `src/state/${file}.ts`;
        cpSync(path, join(scratch, path));
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  if (!isDeepStrictEqual(baseline, run('restored'))) throw new Error('Clean replay changed');
}
if (!isDeepStrictEqual(before, snapshot())) throw new Error('Covered inputs changed during verification. Rerun.');
console.log('VERIFIED within the documented bounds');
