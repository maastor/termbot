# termBot

![termBot: pinned bots with pixel avatars, sections, and a streaming chat](docs/screenshots/main.png)

**termBot is a terminal bot client.** All your bots
live on one screen: favourites as pixel-art tiles, the rest in sections, unread dots, and a chat with real
Markdown, tool cards, approvals and bot-to-bot messages. It is a pure client: chats, tools, memory and
settings stay on the server, so termBot and the web UI can be used side by side.

## Features

- **Two panes like the mockup.** Pinned bots as big pixel avatars (a robot by default, each one different;
  🍄 👻 🐱 🫧 pick a creature), sections with small sprites, previews,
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
- **Bot identity** (servers that have it): `8 Identity` lists the bot's `SOUL.md`, `AGENTS.md`, `TOOLS.md` and
  `USER.md` with sizes and the exact system prompt; `e` opens a file in `$EDITOR` and saves it with the server's
  conflict check (if the bot changed it meanwhile you choose merge, keep mine or load theirs). Memory shows
  type badges (fact, preference, workstream, journal) with `f` / `v` filters, `t` to retype and `s` to move it
  between the bot and shared. Skills show the bot's own beside shared ones (`space` switches a shared one off
  for this bot). `n` starts a new bot from a template.
- **Secrets, group chats, usage and first-run setup** (servers that have them): a bot that needs a key shows a card;
  `enter` opens a masked prompt (the value is never echoed or kept), `x` declines. `M` opens group chats (`@name`
  completion, live replies), `U` the usage and caps screen, `P` pauses or resumes the current bot. A fresh server
  offers a short setup (name, time zone, style) on first launch.
- **Bot chains and approval levels** (servers that have them): `C` shows who asked whom as a tree, with
  priority and question badges, cancel (`x`), the work thread (`t`) and answering clarifying questions
  (`Q` in the chat). Approval cards show the level in effect and offer *always allow* for this bot (`A`) or
  every bot (`g`), plus bulk allow/deny for a digest. Both switch on by themselves and stay hidden on older
  servers; `TERMBOT_MESSAGING` and `TERMBOT_APPROVALS` (1/0) override.
- **Browser takeover** (servers that have it): when a bot's browser needs you (a login, a 2FA code, a captcha)
  a card appears in the chat with a bell: `o` opens the page in your browser, `h` a window on the server's
  machine, `c` a link and QR code, `d` done, `x` cancel. `v` shows the **live page in the terminal** (kitty,
  iTerm2 or sixel graphics, else coloured half blocks) with your keys, mouse and paste going to it; `^]` gives
  termBot the keys back. `b` watches a bot's browser. See [docs/BROWSER-CLIENT.md](docs/BROWSER-CLIENT.md).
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
| ![Approvals](docs/screenshots/approvals.png) | ![Model picker](docs/screenshots/model-picker.png) |
| **Narrow terminal** | **Can't reach the server** |
| ![Narrow](docs/screenshots/narrow.png) | ![Can't reach](docs/screenshots/cant-reach.png) |
| **Identity (`8`)** | **Memory types and filters** |
| ![Identity view](docs/screenshots/identity.png) | ![Memory with type badges](docs/screenshots/memory-types.png) |
| **This bot's skills vs shared** | **New bot from a template** |
| ![Skills](docs/screenshots/skills-scoped.png) | ![Template picker](docs/screenshots/templates.png) |
| **First run: pick a brain** | **Edit a bot: 🤖 robot by default** |
| ![Onboarding](docs/screenshots/onboarding.png) | ![Edit bot with the avatar hint](docs/screenshots/edit-bot.png) |
| **A bot needs you in the browser** | **Live view, half-block fallback (`v`)** |
| ![Takeover card](docs/screenshots/takeover-card.png) | ![Live browser view in half blocks](docs/screenshots/browser-halfblock.png) |

## Quick start

macOS / Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/maastor/termbot/main/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/maastor/termbot/main/install.ps1 | iex
```

That installs self-contained `termbot` and the bundled Maestro server into `~/.termbot` and puts `termbot` on your PATH — no Node.js, no `gh`, and no GitHub token needed. Open a new terminal and run `termbot`: it starts the server in the background, connects, and on first run offers the coding-agent CLIs it finds (Claude Code, Cursor, Gemini, Codex, Grok, agy) as your bots' brain, with an offline mock as the fallback. The server keeps running for the web UI (`termbot server status` prints its URL).

The installer builds or downloads the Maestro commit in [`server.pin`](server.pin), the one this termBot was tested
against (CI and the release use it too). `TERMBOT_SERVER_REF=main` installs the newest server instead.
After the server suites pass on a newer commit, `npm run pin -- ../maestro <commit>` moves the pin.

## Updating

Binary installs verify Ed25519-signed releases and update in place while keeping `~/.termbot/data` intact:

```sh
termbot update --check          # check whether a newer signed release is available
termbot update                  # verify signature + SHA-256, swap binaries, restart server if running
termbot update --channel latest # follow prereleases (default: stable)
termbot update --version 0.2.0  # install a specific version (add --force to downgrade)
termbot update --rollback       # restore the previous version from ~/.termbot/previous
```

Every prebuilt release is verified against the built-in Ed25519 release signing key before unpacking, and on macOS
the installer and updater strip `com.apple.quarantine` and refresh the ad-hoc signature automatically.

## Install

**What the installer does.** It downloads the prebuilt binaries for your platform directly from the latest public
GitHub release over HTTPS (termBot and the server compiled into single files with the runtime included, so no
Node.js, `gh`, or GitHub token is needed), verifies `SHA256SUMS` and the Ed25519-signed `manifest.json` before
extracting, and on macOS removes `com.apple.quarantine` and refreshes the ad-hoc code signature. Binary installs
fail closed on missing signatures or missing release assets — pass `--source` (or `-Source` on Windows) to opt
into building from unsigned source (uses Node.js 22.13+ or downloads a checksum-verified private Node into
`~/.termbot/node`). Re-running upgrades in place and keeps your data (`~/.termbot/data`). For private forks, set
`GITHUB_TOKEN` / `GH_TOKEN` or sign in with `gh auth login`; tokens are only sent to GitHub and never printed or
stored.

| Option (`install.sh` / `install.ps1`) | Environment | Meaning |
|---|---|---|
| `--from FILE` / `-From` | `TERMBOT_SOURCE` | Install from a signed release folder/archive, an `npm pack` tarball, a source zip, or a checkout |
| `--server-from FILE` / `-ServerFrom` | `TERMBOT_SERVER_SOURCE` | Maestro source zip, tarball or checkout (with `--source`) |
| `--version TAG` / `-Version` | `TERMBOT_VERSION` | Release to install (default: latest) |
| `--source` / `-Source` | `TERMBOT_FROM_SOURCE=1` | Explicitly opt into building from unsigned source |
| `--allow-unsigned` / `-AllowUnsigned` | `TERMBOT_ALLOW_UNSIGNED=1` | Allow SHA-256-only install when Ed25519 verification is unavailable |
| `--no-server` / `-NoServer` | `TERMBOT_NO_SERVER=1` | Client only |
| `--uninstall [--keep-data]` / `-Uninstall [-KeepData]` | | Stop the server, remove `~/.termbot` and the PATH entry |
| | `TERMBOT_ROOT` | Install folder (default `~/.termbot`) |
| | `GITHUB_TOKEN`, `TERMBOT_GITHUB_TOKEN`, `GH_TOKEN`, or `gh auth login` | Optional: private forks only (public installs need none) |
| | `TERMBOT_NO_MODIFY_PATH=1` | Don't edit shell profiles / the user PATH |
| | `TERMBOT_REQUIRE_SIGNATURE=1` | Require a verified Ed25519 signature (overrides `--allow-unsigned`) |

Offline, from the handoff files:

```sh
sh install.sh --source --from /path/to/termbot.zip --server-from /path/to/maestro.zip
```

**With npm** (you run the server yourself): `npm install -g github:maastor/termbot`.
**From source:** `git clone https://github.com/maastor/termbot.git && cd termbot && npm ci && npm link`.

### The bundled server

| Command | Does |
|---|---|
| `termbot` | Finds a running server (127.0.0.1:7777–7787), or starts the bundled one and connects |
| `termbot server start` / `stop` / `restart` | Manage it by hand (it keeps running after termBot quits, for the web UI) |
| `termbot server status` | Running? URL (open it in a browser for the web UI), pid, log path |
| `termbot server logs [-f]` | Last 200 lines of `~/.termbot/logs/server.log`, `-f` to follow |
| `termbot --no-autostart` | Never start it (also `TERMBOT_NO_AUTOSTART=1`); `--server URL` uses another server |

The server listens on 127.0.0.1 only (first free port of 7777–7787, or `TERMBOT_SERVER_PORT`) and keeps its
data in `~/.termbot/data`. Its pid and URL are in `~/.termbot/run/server.json`. The shell sandbox (`bwrap`) and
the coding-agent CLIs stay external: install them as usual.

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
`%APPDATA%\termbot` and `%LOCALAPPDATA%\termbot`. Maestro's own names work as aliases (`MAESTRO_URL`; `TERMBOT_*` wins), and the pre-release names
(`GROKBOT_TUI_*`, `GROKBOT_URL`, the `grokbot-tui` folders) are still read.

## Keys

| Where | Key | Does |
|---|---|---|
| Anywhere | `^k` or `:` | Command palette |
| | `^p` | Pending approvals (all bots) |
| | `M-m` (`m` in the chat) | Model, context window, effort |
| | `^g` | Attach pane: tool output and tasks |
| | `tab` / `S-tab` | Next / previous pane |
| | `1`–`8` | Chat, Tasks, Routines, Memory, Skills, Files, Settings, Identity |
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
| | `A g` | Always allow for this bot / every bot (servers with approval levels) |
| | `Y N` | Allow / deny all pending of the same bot and tool |
| Approvals list `^p` | `B D` | Allow / deny everything pending (always-ask ones are skipped) |
| Secret card | `enter x esc` | Type the secret (masked), decline, later |
| Everywhere | `S M U P` | Answer a secret request, group chats, usage and caps, pause / resume this bot |
| Group chat | `enter`, `tab`, `^x`, `^d`, `esc` | Send, complete @name, stop, clear, back |
| Usage | `c b p P r` | Global caps, bot caps, pause bot, pause all, refresh |
| Bots, chat | `C` | Bot chains (servers with bot messaging v2) |
| Chat | `x`, `Q` | Cancel the selected bot message, answer a bot's question |
| Chains view | `↑ ↓ enter`, `x t a g r esc` | Open, cancel, work thread, answer, go to bot, refresh, back |
| Takeover card | `o h v c` | Open in your browser, headed window, live view, link + QR |
| | `d x esc` | Done, cancel, later |
| Bots | `b` | Watch the bot's browser (when it has one) |
| Live view | `^]` | termBot keys (everything else goes to the page) |
| | then `d x`, `^l`, `[ ] r`, `w`, `i`, `q` | Done, cancel, URL bar, back/forward/reload, give back, take the page, close |
| Panels | `n e x`, `enter` | New, edit, delete; open |
| Memory | `f`, `v` | Filter by type; show this bot / shared / all |
| | `t`, `s` | Change the type; move between this bot and shared |
| Skills | `space` | Shared skill on/off for this bot |
| Identity | `e`, `x` | Edit in `$EDITOR` (conflict-checked); remove an optional file |
| | `p`, `w` | Show the exact system prompt; own / shared workspace folder |

The mouse works too: click a bot, click into the composer, wheel to scroll.

## Themes

`navy` (the mockup), `light` and `contrast`. `^t` cycles and saves. With `NO_COLOR` or `--no-color` the UI uses
bold and reverse video only; `--ascii` replaces box drawing and the pixel avatars.

## Bot-to-bot messages

When a bot uses Maestro's agent messaging (for example "ask Shopping: find the cheapest Bambino Plus"),
the sender's chat shows an outgoing card (`Research → Shopping`, status, `▸ reply from Shopping`, expandable
with `enter`), the target gets an incoming card and an unread dot, and "ask and wait" replies land in the same
turn. The feature is detected from the server; older servers just don't show cards.

## Troubleshooting

Run `termbot doctor`. It checks Node, the terminal (colour, Unicode width, tmux), the config and state files,
finds the server, its version, provider and data, the agent-messaging feature and the live event stream, and
prints a fix for each problem. It exits 1 if anything failed.

- **Can't reach Maestro:** start it (`npm start` in Maestro) or point termBot at it with `-s`.
- **Boxes or emoji look misaligned:** use a font with good Unicode coverage, or `--ascii`.
- **Links don't open in tmux:** `TERMBOT_LINKS=1` with `set -as terminal-features ',*:hyperlinks'`.
- **Copy doesn't work:** your terminal needs OSC 52 (in tmux: `set -g set-clipboard on`).
- `termbot doctor` also checks the install (`~/.termbot`, PATH) and the bundled server; `termbot server logs` shows the server's log.
- Exit codes: 0 normal, 1 quit before connecting / doctor failed, 2 usage error or incompatible server,
  70 crash (the log has details). See `man ./docs/termbot.1`.

## Development and testing

```sh
npm ci
npm run dev                 # run from source (tsx)
npm run typecheck
npm test                    # unit + snapshot tests, no server needed
npm run test:integration    # integration + pty e2e against a real Maestro
npm run screenshots         # regenerate docs/screenshots
npm run build:binaries -- --server ../maestro --targets linux-x64   # self-contained archives (needs Bun)
```

Releases: run the Release workflow by hand (Actions → Release → Run workflow; tags don't trigger it, to save
Actions minutes). `.github/workflows/release.yml` compiles termBot and the server with
`bun build --compile` for linux-x64, linux-arm64, darwin-arm64, darwin-x64 and windows-x64, installs each on
its own runner (install, start the server, health check, uninstall) and publishes the archives,
`SHA256SUMS`, `install.sh` and `install.ps1` to the GitHub release.

The integration and e2e suites start a real Maestro (mock provider, temporary `DATA_DIR`, random port)
from `../maestro` or `TERMBOT_SERVER_DIR`, and skip when it isn't built. They always rebuild `dist/`
first. The e2e suites drive the real binary in a pseudo-terminal and read the screen with xterm.js.

CI (`.github/workflows/ci.yml`) is sized for a limited Actions budget. Pushes to main and pull requests run
typecheck and unit tests on Ubuntu with Node 22 only, skip changes that touch only `docs/` or Markdown, and a
newer push cancels the running one. The full matrix (Ubuntu, macOS and Windows on Node 22 and 24), the
`install.ps1` test on Windows (install from an npm tarball, PATH, upgrade, uninstall) and the server suites
run every Monday and on demand (Actions → CI → Run workflow). Run `npm test && npm run test:integration`
locally before pushing. The installer
e2e test (`test/e2e/installer.test.ts`) runs `install.sh` in a clean temporary HOME from a local release
archive and from an npm tarball, starts termBot, checks that it starts the bundled server and connects, and
that uninstall removes everything. The server-dependent suites check out the private `maastor/maestro`, which needs a repository
secret **`SERVER_REPO_TOKEN`** (a fine-grained token with read access to that repo's contents); without it
those jobs skip with a notice.

Design notes: [DESIGN.md](DESIGN.md) · known gaps: [GAPS.md](GAPS.md) · results:
[TEST-REPORT.md](TEST-REPORT.md) · [CHANGELOG.md](CHANGELOG.md)

## License

MIT © 2026 Max. See [LICENSE](LICENSE).
