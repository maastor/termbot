# Pause one bot

A user can pause and resume the selected bot without changing the global pause switch.

## Sub-features

- `pause-bot` pauses the highlighted bot.
- `pause-pair` distinguishes the highlighted bot from the open chat at 80×24.
- `pause-pair-wide` checks the same selection at 120×36 with both panes visible.
- `resume-bot` restores the same bot.

## How to get to it (user POV)

Open **Grok** and press Esc for the bot list. For the paired case, press Down to highlight **Nova** without pressing Enter. Press uppercase `P`. Check the named bot. Press `P` again to resume.

## Driving it with Pty

Preconditions:

- Start with one idle Grok and no pauses. Both paired checks add Nova with `POST /api/agents` before launching the PTY.

- **Pause.** Run `./.cursor/skills/verify-termbot/verify.ts pause`. Match the name in `paused.txt` to the ID in `doctor.json`. `GET /api/pause` must list only that ID.
- **Two bots.** Run `./.cursor/skills/verify-termbot/verify.ts pause-pair`. Match **Message Grok** in `before.txt` and the transferred highlight in `highlight.json`. Require **Nova is paused** in `paused.txt` and only `doctor.json`'s `second.id` in `stored.json` under `paused.bots`.
- **Split pane.** Run `./.cursor/skills/verify-termbot/verify.ts pause-pair-wide`. Apply the same checks and require **Grok · Main chat** in `highlighted.txt`. The chat header precedes the sidebar row: inspect the sidebar highlight, not the first occurrence of Grok.
- **Proof of resume.** Require the same bot's name and `resumed` in `after.txt`. Check `resumed.bots` is empty in `stored.json` and `all` stays `false` throughout.

## Gotchas

`P` in the composer inserts a letter. **Usage** has a global pause control. Pausing Grok in the paired case fails even if the next press resumes Grok. Neither check exercises cancellation of active work.
