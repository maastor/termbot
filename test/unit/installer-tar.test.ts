import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const repo = path.resolve(import.meta.dirname, '../..');
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('installer tar --no-same-owner', () => {
  it('invokes tar with --no-same-owner for archive and copy-pipe extractions', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-tar-owner-'));
    dirs.push(tmp);
    const home = path.join(tmp, 'home');
    const root = path.join(tmp, 'root');
    const release = path.join(tmp, 'release');
    const fakeBin = path.join(tmp, 'bin');
    const logFile = path.join(tmp, 'tar.log');
    for (const d of [home, root, path.join(release, 'termbot/bin'), path.join(release, 'termbot/server'), fakeBin]) {
      fs.mkdirSync(d, { recursive: true });
    }
    const asset = `termbot-${process.platform}-${process.arch}.tar.gz`;
    fs.writeFileSync(
      path.join(release, 'termbot/bin/termbot'),
      '#!/bin/sh\nif [ "${1:-}" = --version ]; then echo 0.4.0; exit 0; fi\nexit 0\n',
      { mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(release, 'termbot/server/package.json'),
      JSON.stringify({ name: 'maestro', version: '0.4.0' }),
    );
    execFileSync('tar', ['-czf', asset, 'termbot'], { cwd: release });

    const realTar = execFileSync('sh', ['-c', 'command -v tar'], { encoding: 'utf8' }).trim();
    const wrapper = `#!/bin/sh
echo "$*" >> ${JSON.stringify(logFile)}
is_extract=0
has_no_same_owner=0
for arg in "$@"; do
  case "$arg" in
    --no-same-owner) has_no_same_owner=1 ;;
    -*x*)
      case "$arg" in
        --*) ;;
        *) is_extract=1 ;;
      esac
      ;;
  esac
done
if [ "$is_extract" -eq 1 ] && [ "$has_no_same_owner" -eq 0 ]; then
  echo "tar wrapper: missing --no-same-owner in: $*" >&2
  exit 99
fi
exec ${JSON.stringify(realTar)} "$@"
`;
    fs.writeFileSync(path.join(fakeBin, 'tar'), wrapper, { mode: 0o755 });

    const env = {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      HOME: home,
      TERMBOT_ROOT: root,
      TERMBOT_HOME: home,
      TERMBOT_NO_MODIFY_PATH: '1',
      TERMBOT_NO_UPDATE_CHECK: '1',
    };
    const res = spawnSync(
      'sh',
      [path.join(repo, 'install.sh'), '--from', release, '--version', 'v0.4.0', '--allow-unsigned'],
      { env, cwd: home, encoding: 'utf8', timeout: 10_000 },
    );
    expect(res.status, res.stderr + res.stdout).toBe(0);
    expect(fs.existsSync(path.join(root, 'app/bin/termbot'))).toBe(true);

    const calls = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
    const extracts = calls.filter((line) => /(^|\s)-[A-Za-z]*x[A-Za-z]*(\s|$)/.test(line));
    expect(extracts.length).toBeGreaterThanOrEqual(2);
    for (const line of extracts) expect(line).toContain('--no-same-owner');
  });
});
