#!/usr/bin/env node
import { resolveMulticallMode } from '../dist/multicall.js';

const dispatch = resolveMulticallMode(process.argv[0] ?? 'termbot', process.argv.slice(2), process.env);
if (dispatch.mode === 'server') {
  process.stderr.write(
    'This termBot installation runs on Node (not the compiled multicall binary).\n' +
    'Start Maestro directly with: node dist/server/index.js\n',
  );
  process.exit(1);
}

const { main } = await import('../dist/cli.js');
main(dispatch.argv).then((code) => process.exit(code), (e) => { process.stderr.write(`${e?.stack ?? e}\n`); process.exit(1); });
