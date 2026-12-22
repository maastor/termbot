---
name: verify-termbot
description: Verify termBot in a real PTY against isolated Maestro. Use for chat, local drafts, transfers, setup, peer messaging, bot selection, pause, usage, computer settings and Web parity.
---

# Verify termBot

Read the [feature map](features/README.md). `verify.ts` and the operator journey exercise the compiled client via `bin/termbot.js`. The standalone transfer and setup scenarios use `src/cli.ts`. Both paths use built Maestro and the offline model. Neither tests an installed multicall binary.

## Launch

Use macOS or Linux with Node 22.13 or newer and PTY device access. The driver checks `python3` on `/usr/bin:/bin` before starting Maestro. Start in the termBot repository. Use a clean Maestro checkout without `.env` beside it, or set `TERMBOT_SERVER_DIR` to the absolute path of the matching checkout.

```sh
export TERMBOT_SERVER_DIR="${TERMBOT_SERVER_DIR:-$PWD/../maestro}"
(cd "$TERMBOT_SERVER_DIR" && npm ci --ignore-scripts --no-audit --no-fund)
npm ci --ignore-scripts --no-audit --no-fund
(cd "$TERMBOT_SERVER_DIR" && ./.cursor/skills/verify-maestro/verify.ts build)
./.cursor/skills/verify-termbot/verify.ts build
./.cursor/skills/verify-termbot/verify.ts doctor
```

Install once. Both checkouts must have their matching verification skill. Use the two `build` commands above after edits, before concurrent drives. They run the repository builds offline and record successful builds only. Normal `npm run build` does not issue a receipt. Do not edit or rebuild during a drive.

Each drive starts a new server with a temporary database and a separate terminal profile. The server runs its own migrations and creates the initial bot. `verify.ts` drops ambient URL overrides and pins the profile and `--server` to the child's loopback URL. It disables update checks and skips the provider picker. The standalone setup scenario starts with the picker instead.

## Doctor

Run `./.cursor/skills/verify-termbot/verify.ts doctor` if anything looks wrong. Check both build identities, the child process's announced port and data folder, and the offline provider. Require an empty history and one initial bot. The paired pause and usage cases then seed Nova. Require a visible bot list and a **Message Grok** prompt with input focus after Enter. Never attach to an existing daemon.

## Drive

Run the relevant command from the repository root.

```sh
./.cursor/skills/verify-termbot/verify.ts chat
./.cursor/skills/verify-termbot/verify.ts chats
./.cursor/skills/verify-termbot/verify.ts chats-slash
./.cursor/skills/verify-termbot/verify.ts pause
./.cursor/skills/verify-termbot/verify.ts pause-pair
./.cursor/skills/verify-termbot/verify.ts pause-pair-wide
./.cursor/skills/verify-termbot/verify.ts usage
./.cursor/skills/verify-termbot/verify.ts computers
```

For [handoff and server restart](features/operator-journey.md), [local draft opt-in and client relaunch](features/local-drafts.md), [file and image transfers](features/files.md) and [setup and peer messaging](features/setup-messaging.md), follow the linked recipes. Use synthetic files and a disposable home, with no service URL or provider credentials in the environment. Keep the standalone commands' output and exit codes; they do not issue build receipts.

Use `Pty.keys`, `Pty.type`, `Pty.resize`, and `Pty.waitFor` in `test/harness/pty.ts` for new user actions. Wait for the intended prompt after every context switch. Do not assign model fields or bypass the terminal with a direct API mutation to prove an action.

## Evidence

Keep each run's `build.json`: versions and SHA-256 fingerprints of source inputs, launcher and compiled client, server, and Web. The driver compares these with `.tmp/verify-termbot/build.json` and Maestro's `test-results/verify-maestro/build.json` before launch and checks for drift before passing. Compare `maestro` against Web's run receipt before claiming parity. A matching version alone is insufficient.

Read the path printed after `Evidence:` under `.tmp/verify-termbot/`. Keep `actions.json`, `doctor.json`, the list and composer frames, and `cleanup.json`. Compare `draft.txt` and `after.txt` with `stored.json`. Check each recorded destination, message role, and ID. The helper records the rendered terminal, not background chat metadata alone. `failure.txt` records a failed attempt.

Only the model provider is a stand-in. No login or real guest is required. Do not infer live provider, guest, or installer behavior. For a dry run, inspect the destination before and after. Do not assume that no write occurred because of the command name.

## Cleanup

The helper sends two Ctrl+C presses and requires a clean exit. On failure it still tears down the owned terminal, stops the test server, and removes the disposable profiles. Check `cleanup.json` and read the retained proof after exit. Never stop a process by name or delete a shared installation.

## Helpers

`verify.ts` is executable from the repository root. It uses the project `tsx`, Python PTY host, terminal emulator, and `TestServer`. A missing server build is a failure, not a skipped integration run. Separate invocations can run concurrently after both builds finish.
