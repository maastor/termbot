# Paired operator journey

## Sub-features

- Open a termBot task link in Web and review the same local change in both clients.
- Keep drafts separate while Nova asks which of two tasks to stop.
- Return to Atlas through search and send the restored draft after Maestro restarts.

## How to get to it (user POV)

1. Use `/chat` in termBot to create Atlas under Grok. In Web, send `Hello cobalt52` to Atlas. Start a repository task and save a review note.
2. Inspect the task with `/operator`. Open its link in Web from Nova and check the note.
3. Leave a draft in Atlas. In Web, start two overlapping Nova tasks and send `/stop`. Type `yYnNpP` in both composers. Only the explicit `no` in Nova should resolve the question.
4. Use `/search cobalt52` in termBot to return to Atlas. Restart the disposable server with both clients open. Check both drafts, history and the isolated checkout.
5. In Web, search for the original Atlas message and open it. Press Enter once in termBot. Check the reply in both clients. Open `/repo` and check the original diff and Web note.

## Driving it with Pty

Run both [verification builds](../SKILL.md#launch) first. Use the matching Maestro checkout without `.env`, local Git and Chrome. From termBot, run:

```sh
export TERMBOT_SERVER_DIR="${TERMBOT_SERVER_DIR:-$PWD/../maestro}"
export CHROME_PATH="${CHROME_PATH:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
./node_modules/.bin/tsx test/e2e/operator-journey.ts
```

The driver starts a 144×54 PTY and headless Chrome on one disposable Maestro with a synthetic Git checkout. Keep the printed `.tmp/operator-journey/run-*` directory. Check `build.json`, `actions.json`, the paired PTY frames and Web snapshots, `overlap.json` and `cleanup.json`.

Require `Grok · Atlas`, the draft and `esc bots` in `reconnected.pty.txt` before Enter. Match the bot and thread IDs in `side.json` with `stored.json`. Require exactly one new user message and its reply in Atlas, empty Grok Main and unchanged Nova history. Compare `checkout.json` with `restored.json`.

## Gotchas

`enter open · / filter` means the bot list has focus. A second Enter for diagnostics does not count as a pass. A nonzero exit is a failure. See `failure.txt` and the last frames. This restarts only Maestro; use [local draft recovery](local-drafts.md) to relaunch the client. The mock provider does not prove live integrations, approvals or GitHub delivery.
