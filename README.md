# termBot

![termBot: pinned bots with pixel avatars, sections, and a streaming chat](docs/screenshots/main.png)

**termBot is a terminal client for [local-grokbot](https://github.com/maastor/local-grokbot).** All your bots
live on one screen: favourites as pixel-art tiles, the rest in sections, unread dots, and a chat with real
Markdown, tool cards, approvals and bot-to-bot messages. It is a pure client: chats, tools, memory and
settings stay on the server, so termBot and the web UI can be used side by side.

## Features

- **Two panes like the mockup.** Pinned bots as big pixel avatars, sections with small sprites, previews,
  times and unread dots on the left; the open chat on the right with a big header and a tab strip.
- **Streaming chat.** Markdown (headings, lists, tables, quotes, links as OSC 8 hyperlinks), syntax-highlighted
  code, collapsible tool cards with status and timing, "↓ N more lines · end to jump down".
- **Approvals inline and global.** An approval bar under the chat (`y` / `n` / `esc` later) and `^p` for every
  pending approval across all bots.
- **Bot-to-bot messages.** "Research → Shopping" cards with status and the collapsible reply, an incoming card
  on the other bot, and an unread ping on the target.
- **Model, context window and effort per bot** (`m` / `M-m`), with layers (chat › bot › server) and CLI
  providers (Claude Code, Cursor, Gemini, Codex, Grok, agy) when the server has them, and disabled controls
  with a reason when it doesn't.
- **Everything else from the web UI:** tasks, routines, memory, skills, files and settings views (`1`–`7`),
  new / edit / rename / delete bots, pins, a primary bot and sections, a fuzzy command palette (`^k`),
  image attachments (`^x`), `$EDITOR` / `$PAGER` (`^o`), copy via OSC 52 (`y`).
- **Robust.** Finds the server on its own, a friendly "can't reach" screen, reconnects and resumes the event
  stream, keeps your draft while offline, survives resizes down to 40×10, and always restores the terminal.
- **Fast.** ~7 ms frames with 120 bots or a 10,000-message chat (see [TEST-REPORT.md](TEST-REPORT.md)).
- **Accessible output:** three themes, `NO_COLOR`, 16/256/truecolor, `--ascii`, wide-character-safe rendering.

| Chat with tool cards | Bot-to-bot |
|---|---|
| ![Chat](docs/screenshots/chat.png) | ![Bot-to-bot messages](docs/screenshots/bot-to-bot.png) |
| **Approvals (`^p`)** | **Model picker with CLI providers** |
| ![Approvals](docs/screenshots/approvals.png) | ![Model picker](docs/screenshots/model-picker-layered.png) |
| **Narrow terminal** | **Can't reach the server** |
| ![Narrow](docs/screenshots/narrow.png) | ![Can't reach](docs/screenshots/cant-reach.png) |

## Install

Requires Node.js 22.13 or newer and a terminal with UTF-8 (any modern one; tmux works).

**From GitHub (npm global):**

```sh
npm install -g github:maastor/termbot   # builds on install
termbot --version
```

**From source:**

```sh
git clone https://github.com/maastor/termbot.git
cd termbot
npm ci          # also builds dist/
npm link        # puts `termbot` on your PATH (or run: node bin/termbot.js)
```

The package is marked private so it can't be published to the npm registry by accident; `npm pack` and
installing the tarball work (that path is tested).

## Quick start

1. Start the server in your local-grokbot checkout:

   ```sh
   npm start          # serves http://127.0.0.1:7777 by default
   ```

2. Run `termbot`. It looks for the server on 127.0.0.1 ports 7777–7787. Anywhere else:
   `termbot --server http://host:port` or press `s` on the "Looking for local-grokbot…" screen; the URL is
   saved.
3. Pick a bot with the arrow keys, `enter` to open, type, `enter` to send. `?` lists every key.

## Configuration

Precedence: flags › environment › config file › defaults.

| Flag | Environment | Config key | Meaning |
|---|---|---|---|
| `-s, --server <url>` | `TERMBOT_URL` | `server` | Server URL (empty = discover) |
| `-t, --theme <name>` | | `theme` | `navy` (default), `light`, `contrast`; `^t` cycles |
| `--no-color`, `--color <16\|256\|truecolor>` | `NO_COLOR`, `FORCE_COLOR`, `COLORTERM` | | Colour depth |
| `--ascii` | `TERMBOT_ASCII=1` | `avatars: "ascii"` | No box drawing or pixel avatars |
| `--no-mouse` | | `mouse` | Leave the mouse to the terminal |
| `--notify[=bell\|osc\|all\|off]` | | `notify` | Notify when a reply or approval arrives while you're elsewhere |
| `--no-links` | `TERMBOT_LINKS=1` forces them on in tmux | `links` | OSC 8 hyperlinks |
| `--no-update-check` | `TERMBOT_NO_UPDATE_CHECK=1`, `CI` | `updateCheck` | Daily check for a newer release |
| `--log-level <lvl>` | | `logLevel` | `error`, `warn`, `info`, `debug` |
| `--config <file>` | `TERMBOT_HOME` (one folder for everything) | | Where files live |
| `--perf` | | | Log frame timings |

Files: `~/.config/termbot/config.json` (settings, mode 0600, migrated from older versions with a `.bak`),
`~/.local/state/termbot/state.json` (pins, sections, read marks, input history per server) and
`~/.local/state/termbot/termbot.log` (JSON lines, rotated at 1 MB, secrets redacted). On Windows:
`%APPDATA%\termbot` and `%LOCALAPPDATA%\termbot`. The pre-release names (`GROKBOT_TUI_*`, `GROKBOT_URL`, the
`grokbot-tui` folders) are still read.

## Keys

| Where | Key | Does |
|---|---|---|
| Anywhere | `^k` or `:` | Command palette |
| | `^p` | Pending approvals (all bots) |
| | `M-m` (`m` in the chat) | Model, context window, effort |
| | `^g` | Attach pane: tool output and tasks |
| | `tab` / `S-tab` | Next / previous pane |
| | `1`–`7` | Chat, Tasks, Routines, Memory, Skills, Files, Settings |
| | `^t` | Next theme |
| | `?` | Help |
| | `^c` | Close / stop the reply / clear input; twice to quit |
| Bots | `↑↓ ←→`, `j k h l`, `g G` | Move |
| | `enter` | Open the chat |
| | `/` | Filter |
| | `n e r x` | New, edit, rename, delete |
| | `p * s` | Pin, make primary, move to a section |
| Chat | `↑↓ pgup pgdn ^u ^d` | Scroll |
| | `g` / `G`, `end` | Top (loads older) / bottom |
| | `[ ]`, `enter` | Select a block, expand or collapse it |
| | `y` / `Y` | Copy the block / the last reply |
| | `^r` | Put the selected code block in the composer as `run:` (you review first) |
| | `^o` | Open the block in `$PAGER` |
| | `R`, `i` | Retry, type |
| | `esc` | Back to the bots |
| Composer | `enter`, `^j` / `M-enter` | Send, new line |
| | `↑ ↓` | History |
| | `^o`, `^x` | `$EDITOR`, attach an image |
| Approval bar | `y n esc` | Approve, deny, later |

The mouse works too: click a bot, click into the composer, wheel to scroll.

## Themes

`navy` (the mockup), `light` and `contrast`. `^t` cycles and saves. With `NO_COLOR` or `--no-color` the UI uses
bold and reverse video only; `--ascii` replaces box drawing and the pixel avatars.

## Bot-to-bot messages

When a bot uses local-grokbot's agent messaging (for example "ask Shopping: find the cheapest Bambino Plus"),
the sender's chat shows an outgoing card (`Research → Shopping`, status, `▸ reply from Shopping`, expandable
with `enter`), the target gets an incoming card and an unread dot, and "ask and wait" replies land in the same
turn. The feature is detected from the server; older servers just don't show cards.

## Troubleshooting

Run `termbot doctor`. It checks Node, the terminal (colour, Unicode width, tmux), the config and state files,
finds the server, its version, provider and data, the agent-messaging feature and the live event stream, and
prints a fix for each problem. It exits 1 if anything failed.

- **Can't reach local-grokbot:** start it (`npm start` in local-grokbot) or point termBot at it with `-s`.
- **Boxes or emoji look misaligned:** use a font with good Unicode coverage, or `--ascii`.
- **Links don't open in tmux:** `TERMBOT_LINKS=1` with `set -as terminal-features ',*:hyperlinks'`.
- **Copy doesn't work:** your terminal needs OSC 52 (in tmux: `set -g set-clipboard on`).
- Exit codes: 0 normal, 1 quit before connecting / doctor failed, 2 usage error or incompatible server,
  70 crash (the log has details). See `man ./docs/termbot.1`.

## Development and testing

```sh
npm ci
npm run dev                 # run from source (tsx)
npm run typecheck
npm test                    # unit + snapshot tests, no server needed
npm run test:integration    # integration + pty e2e against a real local-grokbot
npm run screenshots         # regenerate docs/screenshots
```

The integration and e2e suites start a real local-grokbot (mock provider, temporary `DATA_DIR`, random port)
from `../local-grokbot` or `TERMBOT_SERVER_DIR`, and skip when it isn't built. They always rebuild `dist/`
first. The e2e suites drive the real binary in a pseudo-terminal and read the screen with xterm.js.

CI (`.github/workflows/ci.yml`) runs typecheck and unit tests on Ubuntu, macOS and Windows with Node 22 and
24. The server-dependent suites check out the private `maastor/local-grokbot`, which needs a repository
secret **`SERVER_REPO_TOKEN`** (a fine-grained token with read access to that repo's contents); without it
those jobs skip with a notice.

Design notes: [DESIGN.md](DESIGN.md) · known gaps: [GAPS.md](GAPS.md) · results:
[TEST-REPORT.md](TEST-REPORT.md) · [CHANGELOG.md](CHANGELOG.md)

## License

MIT © 2026 Max. See [LICENSE](LICENSE).
