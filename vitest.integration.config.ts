import { defineConfig } from 'vitest/config';
// Integration (real server, in-process client) and e2e (real server, TUI in a pty). Files run one at a time:
// every file starts its own servers on free ports, but pty timing is steadier without CPU contention.
export default defineConfig({ test: { include: ['test/integration/**/*.test.ts', 'test/e2e/**/*.test.ts'], environment: 'node', globalSetup: ['test/harness/build.ts'], testTimeout: 60_000, hookTimeout: 60_000, fileParallelism: false } });
