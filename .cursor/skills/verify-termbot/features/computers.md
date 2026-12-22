# Inspect computer settings

A user can inspect the server's computer settings without creating or starting a guest.

## Sub-features

- `computers-palette` opens Computers from a bot.
- `computers-state` verifies the initial disabled state and no assignments.

## How to get to it (user POV)

Leave the composer with Esc. Press Ctrl+K. Type `computers`. Select **Computers** and press Enter once. Do not toggle the global switch.

## Driving it with Pty

Preconditions:

- The server exposes Computers. No guests or assignments exist.

- **Inspect.** Run `./.cursor/skills/verify-termbot/verify.ts computers`. Check the disabled status in `after.txt`.
- **Proof.** Compare the screen with `stored.json`. It must show `enabled: false`, no computers, and no entries in the assignment map.

## Gotchas

The driver intentionally uses a restricted environment. Detection here does not describe the operator's installed runtimes. This check does not exercise guest boot, assignment, or tool execution. Record an absent disposable guest as an unmet prerequisite for those journeys.
