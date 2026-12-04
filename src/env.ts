/**
 * Environment variables are TERMBOT_*. The server's own names work too (MAESTRO_URL, MAESTRO_SERVER_DIR…), and the
 * pre-release names (GROKBOT_TUI_*, GROKBOT_*) are still read as aliases so older setups keep working.
 * Order: TERMBOT_X, MAESTRO_X, GROKBOT_TUI_X, GROKBOT_X.
 */
export function envVar(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return env[`TERMBOT_${name}`] ?? env[`MAESTRO_${name}`] ?? env[`GROKBOT_TUI_${name}`] ?? env[`GROKBOT_${name}`];
}
