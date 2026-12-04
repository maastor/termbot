#!/usr/bin/env node
import { main } from '../dist/cli.js';

main().then((code) => process.exit(code), (e) => { process.stderr.write(`${e?.stack ?? e}\n`); process.exit(1); });
