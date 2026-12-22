# termBot verification map

Use the [launch instructions](../SKILL.md) first. Keep this list current when keyboard bindings or entry points change.

## Baseline preconditions

Each check opens its own terminal and clean Maestro server. The default is 120×36 with Grok. `pause-pair` adds Nova at 80×24; `pause-pair-wide` and `usage` add Nova at 120×36. Main chat is empty. The offline model echoes a plain greeting. There is no configured guest.

## Driving conventions

Use the repository root. Send real keys. Match the active bot and conversation in the terminal before typing. Verify the result through a separate read of Maestro state.

## Proof and skip reporting

Keep each invocation's evidence directory and exit code. State which paths passed, failed, or were not run. Never count a different shortcut or an API-only journey as proof of a missing terminal route.

## Features

- [Send a message](chat.md) covers typing and bracketed paste.
- [Create a side chat](chats.md) covers `c`, `/chat`, and isolation from Main.
- [Paired operator journey](operator-journey.md) checks Web and PTY handoff, drafts, task questions, restart and local repository review on one server.
- [Recover local drafts](local-drafts.md) covers `7` Settings, opt-in, terminal relaunch, missing images and erasure.
- [Transfer files and inspect images](files.md) covers `6` Files, `u`, `d`, version conflicts and `v` / `s` in the transcript.
- [Setup and peer messaging](setup-messaging.md) covers the first-run picker, daily brief, setup reset, groups, connections, policy and limits.
- [Pause and resume](pause.md) checks a single bot and a different highlighted bot in both layouts.
- [Per-bot usage](usage.md) checks `U` against separate Grok and Nova totals.
- [Inspect Computers](computers.md) covers the command palette and empty placement state.
