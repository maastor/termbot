# Recover text drafts on this terminal

## Sub-features

Opt in per server and terminal profile. Recover unsent text on relaunch, preserve an open editor when turning recovery off, and erase the saved copy.

## How to get to it (user POV)

Open Grok. Press Esc, `7`, then move down to **This terminal · current server → Recover text drafts**. Select the row and confirm with `y`. Return to the composer, type a draft and press Ctrl+C twice to quit without discarding. Relaunch with the same profile and server. Reopen the chat, turn recovery off, confirm erasure and relaunch again.

## Driving it with Pty

Run both [verification builds](../SKILL.md#launch) first. The paired check needs Chrome and local Git. From termBot:

```sh
export CHROME_PATH="${CHROME_PATH:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
./node_modules/.bin/tsx .cursor/skills/verify-termbot/paired-storage.ts
./node_modules/.bin/vitest run -c vitest.config.ts --reporter=verbose test/unit/local-drafts.test.ts
```

The compiled drive uses a separate profile for three launches. Compare `typed.txt` with `restored.txt` and check `restored.aria.txt` for the independent Web draft. Require three zero exits and no messages in `stored.json`. Keep both receipts in `build.json` and check `cleanup.json`. The same drive checks a [binary download](files.md).

## Gotchas

Restarting only Maestro does not test relaunch. Recovery is off by default. The local copy is plain text, not a shared server draft. With a recovered caption, Enter must not send without its image. Reattach with Ctrl+X or dismiss the reminder and review before sending. The focused cases also cover stale sessions, group ownership and archived chats.
