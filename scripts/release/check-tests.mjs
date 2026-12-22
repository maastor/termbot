import fs from 'node:fs';

// Require whole files, with a floor for truncated reports and named lifecycle checks
// that an unrelated new test cannot replace.
const windows = process.platform === 'win32';
const posixInstaller = [
  'refuses to install while another updater holds a live lock',
  'leaves the running app and server in place when stop fails',
  'leaves the service running when verification fails',
  'rejects the wrong staged version before stopping the service',
  'restores the prior launcher, metadata and running service after failed start',
  'restores the prior launcher, metadata and running service after failed health',
  'preserves the service running state (true) across a separate-server to multicall install',
  'preserves the service running state (false) across a separate-server to multicall install',
  'lets an old updater restart the new app via the separate-server path',
  'records client-only intent, removes the stale launcher target and retains it on reinstall',
];
const powershell = 'parses the entire Windows installer without executing it';
const reexec = 'reports a failed re-exec and restores only the just-applied install';
const suites = {
  unit: {
    'unit/installer-lifecycle': {
      min: windows ? 4 : 13, required: windows ? [powershell] : posixInstaller,
      optional: windows ? posixInstaller : [powershell],
    },
    'unit/phase4-wave1-autoupdate': {
      min: windows ? 42 : 43, optional: windows ? [reexec] : [],
      required: [
        'migrates a running separate server to multicall and back (manual)',
        'migrates a running separate server to multicall and back (staged)',
        ...['start', 'health', 'compatibility'].map(reason =>
          `restores the running old service after failed ${reason}, with no false success or retry`),
        ...['stop', 'start', 'health', 'compatibility'].map(reason =>
          `fails a manual update on ${reason} and preserves the launchable pair`),
        'reports a failed recovery instead of claiming the previous service restarted',
        'restores the live multicall app and previous legacy rollback target after rollback restart failure',
      ],
    },
    'unit/bundled-readiness': { min: 7, required: [
      'rolls back a replacement reporting a failed database over HTTP 200',
      'accepts a healthy offline server with a provider warning',
    ] },
  },
  server: {
    'integration/server': { min: 12, required: ['health passes the version handshake'] },
    'integration/parity': { min: 7, required: ['the policy screen renders the real options and rules'] },
    'e2e/maestro-real': { min: 10, required: ['health advertises the flags termBot reads'] },
    'e2e/installer': { min: 2, required: [
      'prebuilt binary: install, auto-start, re-run, reject mismatch, force, roll back and uninstall',
      'npm tarball + server source: install with Node, auto-start, connect, uninstall',
    ] },
  },
  maestro: {
    'contracts/http-sse.contract': { min: 9 },
    'contracts/http-sse.property': { min: 9 },
    'operator': { min: 8 },
    'operator-actions': { min: 17 },
    'repository-tasks': { min: 7 },
    'repository-delivery': { min: 16 },
  },
};
const [suite, file] = process.argv.slice(2);
if (!Object.hasOwn(suites, suite) || !file) throw new Error('Usage: check-tests.mjs unit|server|maestro report.json');
const report = JSON.parse(fs.readFileSync(file, 'utf8'));
if (report.success !== true || report.numFailedTests !== 0 || report.numFailedTestSuites !== 0) {
  throw new Error(`Failed ${suite} test report.`);
}
for (const [name, { min, required = [], optional = [] }] of Object.entries(suites[suite])) {
  const suffix = `/test/${name}.test.ts`;
  const matches = report.testResults.filter(result => result.name.replaceAll('\\', '/').endsWith(suffix));
  if (matches.length !== 1 || matches[0].status !== 'passed') throw new Error(`Missing, duplicate or failed ${suffix}`);
  const passed = new Set();
  for (const { title, status } of matches[0].assertionResults) {
    if (status === 'skipped' && optional.includes(title)) continue;
    if (status !== 'passed' || typeof title !== 'string' || !title.trim() || passed.has(title)) {
      throw new Error(`Incomplete or duplicate scenario in ${suffix}`);
    }
    passed.add(title);
  }
  if (passed.size < min || required.some(title => !passed.has(title))) {
    throw new Error(`Required tests did not run: ${suffix}`);
  }
  console.log(`${suffix}: ${passed.size} passed`);
}
