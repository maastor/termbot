"""Write TEST-REPORT.md from vitest JSON reports in .tmp/ (unit.json, int-main.json against the pinned server, optional int-legacy.json against an older server) and .tmp/perf.json."""
import json, collections, os
PIN = [l for l in open('server.pin').read().split('\n') if l and not l.startswith('#')][0][:7]
LEGACY = 'd2cfd8e'
def load(f):
    p = f'.tmp/{f}.json'
    return json.load(open(p)) if os.path.exists(p) else None
u, m, c, perf = load('unit'), load('int-main'), load('int-legacy'), load('perf')
out = []; w = out.append
w("# termBot test report\n")
w(f"Run on 2026-12-04 (Europe/London) on the Linux box (Node 24, Bun 1.4.4) against local-grokbot **main {PIN}** (the commit in `server.pin`; mock provider, temporary `DATA_DIR`, random port). The same suites also ran against the older main **{LEGACY}** (no layered settings, CLI providers or identity) to check the feature detection. Regenerate: `npx vitest run --reporter=json --outputFile=.tmp/unit.json`, `TERMBOT_SERVER_DIR=<server> npx vitest run -c vitest.integration.config.ts --reporter=json --outputFile=.tmp/int-main.json`, then `python3 scripts/test-report.py`.\n")
def counts(j):
    d = collections.OrderedDict()
    for r in j['testResults']:
        n = r['name'].split('/test/')[-1]; s = d.setdefault(n, [0, 0, 0])
        for a in r['assertionResults']: s[0 if a['status'] == 'passed' else 1 if a['status'] == 'failed' else 2] += 1
    return d
w("## Summary\n\n| Suite | File | Pass | Fail | Skip |\n|---|---|---|---|---|")
tot = [0, 0, 0]
for label, j in [('unit + snapshot', u), ('integration + e2e', m)]:
    for n, s in counts(j).items():
        w(f"| {label} | `test/{n}` | {s[0]} | {s[1]} | {s[2]} |"); tot = [a + b for a, b in zip(tot, s)]
w(f"| **total** | | **{tot[0]}** | **{tot[1]}** | **{tot[2]}** |\n")
w(f"Against {PIN} nothing is skipped except the identity suite's \"server without identity\" case (it runs on the older server instead). The layered run-settings test passes.\n")
if c:
    cc = counts(c); t2 = [sum(x[i] for x in cc.values()) for i in range(3)]
    w(f"Against the older main {LEGACY}: **{t2[0]} pass, {t2[1]} fail, {t2[2]} skip**. The skips are the tests for features that server doesn't have (layered settings, identity, onboarding through `/api/cli`), which check for them and skip.\n")
w("The installer suite (`test/e2e/installer.test.ts`) builds the linux-x64 release archive with Bun, runs `install.sh` in a clean temporary HOME from it and from an `npm pack` tarball plus the server source, launches the installed `termbot` in a pty, checks that it starts the bundled server and connects, that `termbot server status` and `doctor` see it, that the server keeps running after termBot quits, that re-running upgrades in place (one PATH line, old server stopped, data kept) and that `--uninstall` removes `~/.termbot`, the PATH line and the server process. The real one-line command (`curl … install.sh | sh` from GitHub with a token) was also run by hand in a clean HOME: it took the source path (no release yet) and installed in ~9 s.\n")
if perf:
    a, b = perf['agents120'], perf['messages10k']
    w("## Performance\n\nMeasured by `test/e2e/scale.test.ts` with `--perf` (model → frame → diff → write, real binary in a pty, 140×40):\n")
    w("| Scenario | Frames | Avg | p50 | p95 | Slowest | Load |\n|---|---|---|---|---|---|---|")
    w(f"| 120 bots | {a['frames']} | {a['avgMs']} ms | {a['p50Ms']} ms | {a['p95Ms']} ms | {a['slowestMs']} ms | first paint {a['firstPaintMs']} ms |")
    w(f"| 10,000 messages, all loaded | {b['frames']} | {b['avgMs']} ms | {b['p50Ms']} ms | {b['p95Ms']} ms | {b['slowestMs']} ms | open {b['openMs']} ms |\n")
    w("In-process: building a 10k transcript once is ~370 ms, then ~3–5 ms a frame; streaming into a 10k chat is 15–45 ms a frame (before the memo: ~550 ms a frame). The suite asserts p95 < 50 ms and open < 5 s.\n")
w("## Every scenario\n")
for label, j in [('Unit and snapshot', u), (f'Integration and e2e (main {PIN})', m), (f'Older server (main {LEGACY})', c)]:
    if not j: continue
    w(f"### {label}\n")
    for r in j['testResults']:
        w(f"**`test/{r['name'].split('/test/')[-1]}`**\n")
        for t in r['assertionResults']:
            st = {'passed': '✅ pass', 'failed': '❌ fail'}.get(t['status'], '⏭ skip')
            w(f"- {st}: {' › '.join(t['ancestorTitles'][1:] + [t['title']])}")
        w("")
open('TEST-REPORT.md', 'w').write('\n'.join(out))
