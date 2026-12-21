import { defineConfig } from 'vitest/config';
// Fixed zone/locale so clock labels in render snapshots are stable on any machine.
process.env.TZ = 'Europe/London';
export default defineConfig({ test: { include: ['test/unit/**/*.test.ts', 'test/*.test.ts'], environment: 'node', testTimeout: 10_000, env: { TZ: 'Europe/London', LANG: 'en_US.UTF-8' } } });
