/**
 * Environment variables are TERMBOT_*. The pre-release names (GROKBOT_TUI_*, GROKBOT_*) are still read
 * so early setups keep working; the new name wins when both are set.
 */
export function envVar(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return env[`TERMBOT_${name}`] ?? env[`GROKBOT_TUI_${name}`] ?? env[`GROKBOT_${name}`];
}
