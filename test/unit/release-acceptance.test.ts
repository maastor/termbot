import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const scripts = path.resolve(import.meta.dirname, '../../scripts/release');
const roots: string[] = [];
function temp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termbot-acceptance-'));
  roots.push(root);
  return root;
}
afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('test report evidence', () => {
  const suite = (...statuses: string[]) => ({
    success: true,
    startTime: Date.UTC(2026, 5, 17, 10),
    testResults: [{
      name: 'C:\\work\\test\\sample.test.ts',
      assertionResults: statuses.map((status, i) => ({ status, title: `case ${i}`, ancestorTitles: ['outer', 'inner'] })),
    }],
  });

  function report(files: Record<string, unknown>, historical = false) {
    const cwd = temp();
    fs.mkdirSync(path.join(cwd, '.tmp'));
    fs.writeFileSync(path.join(cwd, 'server.compat.json'), JSON.stringify({ sourceRef: 'main' }));
    const snapshot = path.join(cwd, 'TEST-REPORT.md');
    const original = '# termBot test report\n\n> Historical snapshot from 2026-12-04.\n';
    if (historical) fs.writeFileSync(snapshot, original);
    for (const [name, data] of Object.entries(files)) {
      fs.writeFileSync(path.join(cwd, '.tmp', `${name}.json`), typeof data === 'string' ? data : JSON.stringify(data));
    }
    const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', [path.join(scripts, '../test-report.py')], {
      cwd, encoding: 'utf8', timeout: 5000,
    });
    if (result.error) throw result.error;
    expect(result.stderr).not.toContain('Traceback');
    if (historical) expect(fs.readFileSync(snapshot, 'utf8')).toBe(original);
    return { code: result.status, text: fs.readFileSync(historical ? path.join(cwd, '.tmp/TEST-REPORT.md') : snapshot, 'utf8') };
  }

  it('reports only observed outcomes and run times, not a commit inferred from the configured ref', () => {
    const { code, text } = report({ unit: suite('passed', 'pending', 'todo'), 'int-main': suite('passed', 'passed') }, true);
    expect(code).toBe(0);
    expect(text).toContain('2026-06-17T10:00:00+00:00');
    expect(text).toContain('source ref: `main`');
    expect(text).toContain('Maestro revision: not recorded');
    expect(text).toContain('`test/sample.test.ts`');
    expect(text).toContain('outer › inner › case 2');
    expect(text).toContain('**Primary total** | **3** | **0** | **2** | **0**');
    expect(text).not.toMatch(/Linux|Bun|2026-12-04|d2cfd8e|by hand|nothing is skipped|Performance|Legacy/);
  });

  it('keeps optional legacy counts separate and emits only supplied performance samples', () => {
    const revision = 'a'.repeat(40);
    const { code, text } = report({
      unit: suite('passed'), 'int-main': { ...suite('passed'), serverRevision: revision },
      'int-legacy': suite('passed', 'skipped'), perf: { agents120: { frames: 12, p95Ms: 18.25 } },
    });
    expect(code).toBe(0);
    expect(text).toContain(`Maestro revision: \`${revision}\``);
    expect(text).toContain('**Primary total** | **2** | **0** | **0** | **0**');
    expect(text).toContain('Legacy | 1 | 0 | 1 | 0');
    expect(text).toContain('p95Ms: 18.25');
    expect(text).not.toMatch(/messages10k|openMs|firstPaintMs|370 ms|50 ms/);
  });

  it.each([
    ['missing', {}, 'missing'],
    ['invalid JSON', { 'int-main': '{' }, 'invalid JSON'],
    ['zero files', { 'int-main': { success: true, testResults: [] } }, 'no executed tests'],
    ['no cases', { 'int-main': suite() }, 'no executed tests'],
    ['only skipped', { 'int-main': suite('pending', 'todo') }, 'no executed tests'],
    ['failed case', { 'int-main': suite('passed', 'failed') }, 'Integration | 1 | 1 | 0 | 0'],
    ['unknown status', { 'int-main': suite('passed', 'errored') }, 'Integration | 1 | 0 | 0 | 1'],
    ['runner error', { 'int-main': { ...suite('passed'), success: false } }, 'success'],
    ['unhandled errors', { 'int-main': { ...suite('passed'), unhandledErrors: ['error'] } }, 'unhandledErrors'],
    ['interruption', { 'int-main': { ...suite('passed'), wasInterrupted: true } }, 'wasInterrupted'],
    ['failed suite', { 'int-main': { ...suite('passed'), numFailedTestSuites: 1 } }, 'numFailedTestSuites'],
    ['failed file', { 'int-main': { ...suite('passed'), testResults: [{ ...suite('passed').testResults[0], status: 'failed' }] } }, 'file error'],
    ['skipped file', { 'int-main': { ...suite('passed'), testResults: [{ ...suite('passed').testResults[0], status: 'skipped' }] } }, 'skipped file'],
    ['inconsistent total', { 'int-main': { ...suite('passed'), numTotalTests: 9 } }, 'numTotalTests'],
    ['malformed', { 'int-main': { success: true, testResults: [null] } }, 'invalid file'],
    ['optional run failed', { 'int-main': suite('passed'), 'int-legacy': suite('failed') }, 'Legacy | 0 | 1 | 0 | 0'],
    ['empty performance report', { 'int-main': suite('passed'), perf: {} }, 'no measurements'],
  ] as const)('does not claim success for %s', (_name, data, reason) => {
    const { code, text } = report({ unit: suite('passed'), ...data });
    expect(code).toBe(1);
    expect(text).toContain('Failed or incomplete');
    expect(text).toContain(reason);
  });
});

describe('release acceptance', () => {
  it.skipIf(process.platform === 'win32')('preserves runner failures and reports only public test diagnostics', () => {
    const root = temp();
    const fixture = `
      const file = process.argv.find(a => a.startsWith('--outputFile=')).split('=')[1];
      console.error('PRIVATE runner output');
      if (process.env.REPORT) require('node:fs').writeFileSync(file, process.env.REPORT);
      process.exitCode = Number(process.env.STATUS);
    `;
    const run = (suite: string, report: string, status = 17) => {
      const result = spawnSync('sh', [path.join(scripts, 'run-tests.sh'), suite, process.execPath, '-e', fixture, '--'], {
        encoding: 'utf8', env: { PATH: process.env.PATH, RUNNER_TEMP: root, REPORT: report, STATUS: String(status) },
      });
      const output = result.stdout + result.stderr;
      expect(output).not.toMatch(/PRIVATE|::warning::/);
      expect(result.status, output).toBe(status || 1);
      return output;
    };
    const file = path.resolve(import.meta.dirname, '../integration/server.test.ts');
    const line = fs.readFileSync(file, 'utf8').split('\n').findIndex(s => s.includes('expect(isMaestroHealth(h)).toBe(')) + 1;
    const failure = {
      title: 'health passes the version handshake', status: 'failed',
      failureMessages: [`AssertionError: PRIVATE payload\n    at ${file}:${line}:7\n::warning::PRIVATE`],
    };
    const report = JSON.stringify({ success: false, testResults: [
      { name: file, status: 'failed', assertionResults: [failure, {
        title: 'PRIVATE dynamic title', status: 'failed',
        failureMessages: ['Error: Property failed\n{ seed: -24, path: "1:8", endOnFailure: true }\nCounterexample: PRIVATE'],
      }] },
      { name: '/PRIVATE/test/PRIVATE.test.ts', status: 'failed', message: 'PRIVATE setup error' },
    ] });
    expect(run('unit', '')).toContain('report');
    expect(run('unit', 'PRIVATE invalid JSON')).toContain('report');
    expect(run('unit', '{"success":true,"testResults":[]}')).toContain('17');
    const output = run('server', report);
    expect(output).toContain(`test/integration/server.test.ts:${line}:7`);
    expect(output).toContain('AssertionError: toBe');
    expect(output).toContain('seed: -24, path: "1:8"');
    expect(run('server', report, 0)).toContain('health passes the version handshake');
    expect(run('maestro', report)).not.toMatch(/handshake|server\.test|AssertionError/);
  });

  function check(suite: string, cases: Record<string, string[]>, alter?: (results: {
    name: string; status: string; assertionResults: { title: string; status: string }[];
  }[]) => void) {
    const root = temp();
    const report = path.join(root, 'report.json');
    const testResults = Object.entries(cases).map(([file, titles]) => ({
      name: `C:\\work\\test\\${file.replaceAll('/', '\\')}.test.ts`, status: 'passed',
      assertionResults: titles.map(title => ({ title, status: 'passed' })),
    }));
    alter?.(testResults);
    fs.writeFileSync(report, JSON.stringify({ success: true, numFailedTests: 0, numFailedTestSuites: 0, testResults }));
    return spawnSync(process.execPath, [path.join(scripts, 'check-tests.mjs'), suite, report], { cwd: root, encoding: 'utf8' });
  }

  it.each([
    ['unit', ['unit/installer-lifecycle', 'unit/phase4-wave1-autoupdate', 'unit/bundled-readiness'],
      'restores the prior launcher, metadata and running service after failed health'],
    ['server', ['integration/server', 'integration/parity', 'e2e/maestro-real', 'e2e/installer'],
      'prebuilt binary: install, auto-start, re-run, reject mismatch, force, roll back and uninstall'],
  ] as const)('rejects one unrelated pass per %s file with the lifecycle skipped or absent', (suite, files, skipped) => {
    const cases = Object.fromEntries(files.map(file => [file, ['unrelated smoke test']]));
    expect(check(suite, cases, results => {
      results.find(r => r.name.includes('installer'))!.assertionResults.push({ title: skipped, status: 'skipped' });
    }).status).toBe(1);
    expect(check(suite, cases).status).toBe(1);
  });

  it('accepts the current integration scenarios and fails closed on incomplete installer evidence', () => {
    const cases = Object.fromEntries(['integration/server', 'integration/parity', 'e2e/maestro-real', 'e2e/installer'].map(file => {
      const source = fs.readFileSync(path.resolve(import.meta.dirname, `../${file}.test.ts`), 'utf8');
      return [file, Array.from(source.matchAll(/^\s*it\('([^']+)',/gm), match => match[1])];
    }));
    const valid = check('server', cases);
    expect(valid.status, valid.stderr).toBe(0);
    for (const status of ['skipped', 'pending', 'todo', 'failed', 'unknown']) {
      expect(check('server', cases, results => { results.at(-1)!.assertionResults[0]!.status = status; }).status).toBe(1);
    }
    expect(check('server', cases, results => { results.at(-1)!.assertionResults.pop(); }).status).toBe(1);
    expect(check('server', cases, results => { results.at(-1)!.assertionResults[0]!.title = 'unrelated smoke test'; }).status).toBe(1);
    expect(check('server', cases, results => { results[0]!.assertionResults.at(-1)!.status = 'skipped'; }).status).toBe(1);
    expect(check('server', cases, results => { results[0]!.assertionResults.push(results[0]!.assertionResults[0]!); }).status).toBe(1);
    expect(check('server', cases, results => { results.at(-1)!.status = 'failed'; }).status).toBe(1);
    expect(check('server', cases, results => { results.push(results[0]!); }).status).toBe(1);
    expect(check('server', cases, results => { results.shift(); }).status).toBe(1);
  });

  it('requires Maestro API and application suites and never prints their assertion details', () => {
    const counts = {
      'contracts/http-sse.contract': 9, 'contracts/http-sse.property': 9, 'operator': 8,
      'operator-actions': 17, 'repository-tasks': 7, 'repository-delivery': 16,
    };
    const cases = Object.fromEntries(Object.entries(counts).map(([file, length]) =>
      [file, Array.from({ length }, (_, i) => `private scenario ${i}`)]));
    const valid = check('maestro', cases);
    expect(valid.status, valid.stderr).toBe(0);
    expect(valid.stdout).not.toContain('private scenario');
    const skipped = check('maestro', cases, results => { results[0]!.assertionResults[0]!.status = 'skipped'; });
    expect(skipped.status).toBe(1);
    expect(skipped.stderr).not.toContain('private scenario');
    expect(check('maestro', cases, results => { results[1]!.assertionResults.pop(); }).status).toBe(1);
    expect(check('maestro', cases, results => { results.pop(); }).status).toBe(1);
  });

  it('verifies the actual installed build against both tested revisions and the target', () => {
    const root = temp();
    fs.mkdirSync(path.join(root, 'app-123'));
    fs.mkdirSync(path.join(root, 'server'));
    fs.writeFileSync(path.join(root, 'server/package.json'), JSON.stringify({ version: '0.4.1' }));
    fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify({ version: '0.4.0', appDir: 'app-123' }));
    fs.writeFileSync(path.join(root, 'app-123/build.json'), JSON.stringify({
      termbot: '0.4.0', server: '0.4.1', multicall: true, target: 'windows-x64', appRevision: 'app1', serverRevision: 'server1',
    }));
    const run = (app: string, server: string, target = 'windows-x64') => spawnSync(process.execPath,
      [path.join(scripts, 'check-build.mjs'), target], {
        cwd: root, env: { TERMBOT_ROOT: root, VERSION: '0.4.0', GITHUB_SHA: app, TERMBOT_SERVER_REVISION: server },
      }).status;
    expect(run('app1', 'server1')).toBe(0);
    expect(run('app2', 'server1')).toBe(1);
    expect(run('app1', 'server2')).toBe(1);
    expect(run('app1', 'server1', 'linux-x64')).toBe(1);
  });
});
