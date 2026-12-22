# Per-bot usage

## Sub-features

Read tokens, estimated cost and model calls for each bot today and this month.

## How to get to it (user POV)

Send one greeting to Grok. Press Esc, Down, Enter to open Nova. Send two greetings, waiting for each reply. Press Esc, then uppercase `U`.

## Driving it with Pty

Run `./.cursor/skills/verify-termbot/verify.ts usage`. The helper adds Nova to a fresh mock workspace with no usage. Check the echoes in `Grok.txt` and `Nova.txt`, then read the bot rows in `after.txt`.

Match the rows in `stored.json` with the independent `GET /api/usage?days=30` response by `doctor.json` bot ID and name. Both periods must show positive tokens formatted from the corresponding raw count, $0.00, one Grok call and two Nova calls.

## Gotchas

`U` in the composer types a letter. The global totals do not prove attribution. A fresh run within one day has identical daily and monthly totals; it does not verify rollover or paid billing.
