# Create a side chat

A user gives a second conversation a name and exchanges messages there without changing Main.

## Sub-features

- `chats-new` opens Chats from the list with `c`.
- `chats-slash` opens Chats from the composer with `/chat`.
- `chats-route` keeps the exchange out of Main.

## How to get to it (user POV)

Open Grok. Either press Esc then `c`, or type `/chat` in the composer and press Enter. In Chats, press `n`, type `Side notes` and press Enter. Paste a greeting, then press Enter to send it.

## Driving it with Pty

Preconditions:

- The server supports multiple chats. Main is empty.

- **List shortcut.** Run `./.cursor/skills/verify-termbot/verify.ts chats`. Check `Grok · Side notes` in `draft.txt` before the program presses Enter.
- **Slash command.** Run `./.cursor/skills/verify-termbot/verify.ts chats-slash`. Check `/chat` in the input in `slash.txt`.
- **Proof for both.** Require `Chats · Grok` in `chats.txt` and the quoted greeting in `after.txt`. In `stored.json`, both messages must belong to Grok's ID from `doctor.json` and the Side notes thread. Main must stay empty.

## Gotchas

`c` and `n` are literal text in the composer. A server without multiple chats cannot prove this journey. A `/chats` autocomplete suggestion alone does not prove `/chat` ran.
