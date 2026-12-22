import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const { TERMBOT_ROOT: root, VERSION: version, GITHUB_SHA: app, TERMBOT_SERVER_REVISION: server } = process.env;
const target = process.argv[2];
assert(root && version && app && server && target, 'Missing expected build information');
const read = (...parts) => JSON.parse(fs.readFileSync(path.join(root, ...parts), 'utf8'));
const install = read('install.json');
const build = read(install.appDir ?? 'app', 'build.json');
const pkg = read('server', 'package.json');
assert.equal(install.version, version);
assert.equal(build.termbot, version);
assert.equal(build.server, pkg.version);
assert.equal(build.appRevision, app);
assert.equal(build.serverRevision, server);
assert.equal(build.target, target);
assert.equal(build.multicall, true);
// The signed release gate must check the installed files even if both binary markers disappeared.
if (process.env.TERMBOT_REQUIRE_SIGNATURE === '1' || install.kind === 'binary' || pkg.termbotMulticall) {
  assert.equal(install.kind, 'binary');
  assert.equal(pkg.termbotMulticall, true);
  const dir = path.join(root, 'server', 'templates');
  assert(fs.lstatSync(dir).isDirectory(), 'Expected installed templates directory');
  const ids = ['assistant', 'coder', 'researcher', 'trading-journal', 'writer'];
  const expected = [
    ...ids.flatMap(id => ['bot.json', 'SOUL.md', 'AGENTS.md'].map(file => path.join(id, file))),
    path.join('coder', 'skills', 'code-review', 'SKILL.md'),
    path.join('researcher', 'skills', 'source-check', 'SKILL.md'),
  ];
  const files = fs.readdirSync(dir, { recursive: true }).filter(file => !fs.lstatSync(path.join(dir, file)).isDirectory());
  assert.deepEqual(files.sort(), expected.sort(), 'Unexpected installed template files');
  for (const file of files) {
    const full = path.join(dir, file);
    assert(fs.lstatSync(full).isFile() && fs.readFileSync(full, 'utf8').trim(), `Invalid template file: ${file}`);
    if (path.basename(file) === 'bot.json') {
      const bot = read('server', 'templates', file);
      assert(bot.format === 'maestro-bot' && bot.formatVersion === 1 && bot.template?.id === path.dirname(file),
        `Invalid template manifest: ${file}`);
    }
  }
}
console.log(`Verified ${target} termBot ${app} with Maestro ${server}`);
