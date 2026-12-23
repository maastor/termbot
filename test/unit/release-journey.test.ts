import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

// Execute the actual Actions shell block, with no checkout, browser download or server.
it.skipIf(process.platform === 'win32')('requires a fresh isolated operator journey on the tested pair in CI and release', () => {
  const steps = ['ci', 'release'].map(name => {
    const yaml = fs.readFileSync(path.resolve(import.meta.dirname, `../../.github/workflows/${name}.yml`), 'utf8');
    const step = yaml.split(/^      - /m).find(s => s.includes('tsx test/e2e/operator-journey.ts'));
    expect(step).toBeDefined();
    if (name === 'release') expect(step).not.toMatch(/^\s*(if|continue-on-error):/m);
    return step!.split('        run: |\n')[1]!.split(/\n {0,8}\S/)[0]!.trim();
  });
  expect(steps[0]).toBe(steps[1]);
  const run = (mode: string) => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-journey-gate-')));
    const executable = (file: string, script: string) => {
      const dest = path.join(root, file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, `#!/bin/sh\nset -eu\n${script}\n`, { mode: 0o755 });
    };
    try {
      fs.writeFileSync(path.join(root, 'mode'), mode);
      if (mode === 'stale') fs.mkdirSync(path.join(root, '.tmp/operator-journey'), { recursive: true });
      executable('bin/node', 'echo "$PLAYWRIGHT_BROWSERS_PATH/chrome"');
      executable('bin/git', `
        case "$*" in
          "rev-parse HEAD") echo client ;;
          *"rev-parse HEAD") echo server ;;
          *"ls-files --others"*) if [ "$MODE" = ignored ]; then echo ignored.ts; fi ;;
          *"diff --quiet HEAD") ;;
          *) exit 2 ;;
        esac`);
      executable('bin/google-chrome', 'exit 0');
      executable('node_modules/.bin/playwright-core', `
        if [ "$MODE" != missing-browser ]; then
          echo fixture > "$PLAYWRIGHT_BROWSERS_PATH/chrome"
          chmod +x "$PLAYWRIGHT_BROWSERS_PATH/chrome"
        fi`);
      executable('node_modules/.bin/tsx', `
        if [ "\${2:-}" = build ]; then
          mkdir -p .tmp/verify-termbot
          echo fixture > .tmp/verify-termbot/build.json
          exit 0
        fi
        test "$1" = test/e2e/operator-journey.ts
        test -x "$CHROME_PATH"
        test "$TERMBOT_SERVER_DIR" = "$PWD/maestro"
        test -z "\${RUNNER_TEMP:-}"
        test -z "\${UNRELATED_ENV:-}"
        test "$HOME" != "$PWD"
        echo 'private output'
        test "$(cat mode)" != skipped || exit 0
        mkdir -p .tmp/operator-journey/run-fixture
        echo fixture > .tmp/operator-journey/run-fixture/stored.json
        if [ "$(cat mode)" != incomplete ]; then echo fixture > .tmp/operator-journey/run-fixture/cleanup.json; fi
        echo 'PASS operator journey. Evidence: private output'
        test "$(cat mode)" != failed`);
      const result = spawnSync('/bin/bash', ['-e', '-c', steps[1]!], {
        cwd: root, encoding: 'utf8', timeout: 5000,
        env: {
          HOME: root, TMPDIR: root, RUNNER_TEMP: root, MODE: mode, PATH: `${root}/bin:/usr/bin:/bin`,
          UNRELATED_ENV: 'must not reach the journey', PLAYWRIGHT_BROWSERS_PATH: root,
          TERMBOT_SERVER_DIR: path.join(root, 'maestro'), TERMBOT_SERVER_REVISION: mode === 'changed' ? 'other' : 'server',
          GITHUB_SHA: 'client', GITHUB_STEP_SUMMARY: path.join(root, 'summary'),
        },
      });
      if (result.error) throw result.error;
      const output = result.stdout + result.stderr;
      if (mode === 'failed') expect(output).toContain('private output');
      else expect(output).not.toContain('private output');
      return result.status;
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
  expect(run('pass')).toBe(0);
  for (const mode of ['skipped', 'failed', 'missing-browser', 'changed', 'ignored', 'stale', 'incomplete']) {
    expect(run(mode), mode).not.toBe(0);
  }
}, 30_000);
