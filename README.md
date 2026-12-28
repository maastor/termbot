# termBot

![termBot: pinned bots with pixel avatars, sections, and a streaming chat](docs/screenshots/main.png)

**termBot is a terminal bot client.** All your bots
live on one screen: favourites as pixel-art tiles, the rest in sections, unread dots, and a chat with real
Markdown, tool cards, approvals and bot-to-bot messages. It is a pure client: chats, tools, memory and
server settings stay on Maestro, so termBot and the web UI can be used side by side. Terminal
preferences and optional [draft recovery](#local-draft-recovery) stay on this device.

## Features

- **Two panes like the mockup.** Pinned bots as big pixel avatars (a robot by default, each one different;
  🍄 👻 🐱 🫧 pick a creature), sections with small sprites, previews,
  times and unread dots on the left; the open chat on the right with a big header and a tab strip.
- **Streaming chat.** Markdown (headings, lists, tables, quotes, links as OSC 8 hyperlinks), syntax-highlighted
  code, collapsible tool cards with status and timing, "↓ N more lines · end to jump down".
- **Approvals inline and global.** A preview never takes over the message box. Press `^p`, select a request,
  then `i` to inspect its arguments or `enter` to focus its card. `y` allows once, `n` denies and `esc` leaves it pending.
- **[Operator workspace](#operator-workspace).** `O` outside the composer or `/operator` in it opens pending
  requests and recent work across bots. Search transcripts with `/search` and review repository tasks with `/repo`.
- **[Bot-to-bot messages](#bot-to-bot-messages).** Expand replies on the sender's cards. Use `^k` to
  set global messaging limits, manage peer groups, review connection requests and choose who can
  message a bot or read its chat.
- **[Files and images](docs/files.md).** Transfer binary or text files, preview JPEGs in the
  transcript and save original images.
- **[Computers](docs/computers.md).** Use `^k` → **Computers** to manage targets or **Assign computer
  to this bot** to choose where supported tools run. **This machine** means the Maestro host.
  The browser viewer shows a page, not a graphical desktop.
- **Model, context window and effort per bot** (`m` / `M-m`), with layers (chat › bot › server) and CLI
  providers (Claude Code, Cursor, Gemini, Codex, Grok, agy) when the server has them, and disabled controls
  with a reason when it doesn't.
- **Bot identity** (servers that have it): `8 Identity` lists the bot's `SOUL.md`, `AGENTS.md`, `TOOLS.md` and
  `USER.md` with sizes and the exact system prompt; `e` opens a file in `$EDITOR` and saves it with the server's
  conflict check (if the bot changed it meanwhile you choose merge, keep mine or load theirs). Memory shows
  type badges (fact, preference, workstream, journal) with `f` / `v` filters, `t` to retype and `s` to move it
  between the bot and shared. Skills show the bot's own beside shared ones (`space` switches a shared one off
  for this bot). `n` starts a new bot from a template.
- **Secrets, group chats, usage and first-run setup** (servers that have them): `M-s` focuses a secret request;
  `enter` opens a masked prompt (termBot doesn't store the value), `x` declines. `M` opens group chats (`@name`
  completion, live replies), `U` the usage and caps screen, `P` pauses or resumes the current bot. A fresh server
  offers [first-run setup](#first-run-setup) with an optional bot template and daily brief.
- **Bot chains and approval levels** (servers that have them): `C` shows who asked whom as a tree, with
  priority and question badges, cancel (`x`), the work thread (`t`) and answer drafts for clarifying
  questions (`Q` in the chat). Approval cards show the level in effect and offer *always allow* for this bot (`A`) or
  every bot (`g`), plus bulk allow/deny for a digest. Both switch on by themselves and stay hidden on older
  servers; `TERMBOT_MESSAGING` and `TERMBOT_APPROVALS` (1/0) override.
- **Browser takeover** (servers that have it): when a bot's browser needs you (a login, a 2FA code, a captcha)
  a card appears in the chat with a bell. Focus it with `^p` then `enter`. `o` opens the page in your browser, `h` a window on the server's
  machine, `c` a link and QR code, `d` done, `x` cancel. `v` shows the **live page in the terminal** (kitty,
  iTerm2 or sixel graphics, else coloured half blocks) with your keys, mouse and paste going to it; `^]` gives
  termBot the keys back. `b` watches a bot's browser. See [docs/BROWSER-CLIENT.md](docs/BROWSER-CLIENT.md).
- **Other controls:** tasks, routines, memory, skills, files and settings views (`1`–`7`),
  new / edit / rename / delete bots, pins, a primary bot and sections, a fuzzy command palette (`^k`),
  image attachments (`^x`), `$EDITOR` / `$PAGER` (`^o`), copy via OSC 52 (`y`).
  Drag across chat text to select and copy it. `/side [title]` opens a new chat for the same bot;
  `/main` returns to Main chat. `/btw` is still a one-off side question.
- **Terminal sizes.** At 100 columns or more, the sidebar and chat share the screen. Below that, `esc` returns
  to the bot list. The minimum is 50×14. Use `--perf` to log render timings on your terminal.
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

[`server.compat.json`](server.compat.json) lists the supported Maestro API version, minimum server version
and default source reference. Optional commands depend on the features of the server you connect to.

## First-run setup

If termBot asks for a provider, choose Mock to try it offline or **Decide later** to keep the current
provider. Saving a provider changes the server default, even if you skip the next step.
Maestro offers **Set up now** when it has no conversations or previous setup decision and the wizard
is enabled (`MAESTRO_ONBOARDING=off` suppresses the automatic prompt). `esc` defers setup. **Skip**
records that choice.

Use `tab` to move through the form. The time zone applies to the whole server. Leave the bot name
and brief time blank to finish without creating a bot or scheduling anything.

- **First bot name** appears when Maestro supplies templates. Type a name, or `+` for the template's
  default name. Press `enter` to choose the template.
- **Daily brief** is off by default. Enter a 24-hour time such as `07:30` and optionally a prompt.
  Choose an existing bot if you aren't creating one. Review the bot, time and zone, then press `y`
  to schedule it. `esc` returns to the form. The routine runs while Maestro is running. Manage it
  in `3` Routines. The Assistant template also includes a disabled weekday brief.

To repeat setup, open `^k` → **Run setup again**. Check the server and status. Press `enter` to
review and `y` to clear a completed or skipped decision and reopen the form, even with existing chats.
`esc` after reset leaves setup unfinished. Confirming the form replaces the setup section of shared
`USER.md`, including fields left blank. It does not rerun provider selection. Existing routines stay
in place. Entering a brief time adds another routine. After a timeout, check the setup status, bots
and `3` Routines before retrying.

## Updating

Binary and source installs **notify** by default. Git checkouts default to **off**.
Only binary installs can apply updates in place. In **7 Settings → Updates**, press Enter to
select the mode shown next to the current one. The change takes effect on the next launch.
`apply` downloads and verifies a signed release in the background, then installs it on a later
launch. `off` disables background checks, downloads and installation.

```sh
termbot update --auto apply     # opt in on a binary install
termbot update --auto notify    # only show available releases
termbot update --auto off       # disable background updates
termbot update --check          # check whether a newer signed release is available
termbot update                  # verify signature + SHA-256, swap release, restart server if running
termbot update --channel latest # include prereleases for this update (default: stable)
termbot update --version 0.2.0  # install a specific version (add --force to downgrade)
termbot update --rollback       # restore the previous version from ~/.termbot/previous
```

Updates and rollbacks keep `~/.termbot/data` intact. To update a source install, rerun the
source installer or rebuild from your checkout. A saved `updateCheck: false` or `autoUpdate: "off"`
disables background updates even if `TERMBOT_AUTO_UPDATE` asks for them.

## Install

**What the installer does.** The release archive contains one executable for both termBot and the bundled
Maestro server, with the runtime included. The web UI and bundled skills are separate assets. The installer
downloads the archive for your platform from the latest public GitHub release over HTTPS (no Node.js, `gh`,
or GitHub token needed), verifies `SHA256SUMS` and the Ed25519-signed `manifest.json` before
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

**Run-time caps.** termBot passes its whole environment to the bundled server, so set these before `termbot` / `termbot server start` (restart the server to apply). They are read by the server as-is, not `TERMBOT_*` aliased:

| Variable | Default | Meaning |
|---|---|---|
| `CLI_IDLE_TIMEOUT_SEC` | `900` | Kill a coding-agent CLI run after this many idle seconds; CPU activity counts as a heartbeat |
| `CLI_MAX_RUN_SEC` | `3600` | Hard cap on one CLI run, busy or not |
| `AGENT_MESSAGE_MAX_MINUTES` | `60` | Quiet cap on one bot message turn |
| `AGENT_MESSAGE_HARD_MAX_MINUTES` | `240` | Hard cap on one bot message turn |

## Configuration

Precedence: flags › environment › config file › defaults.

| Flag | Environment | Config key | Meaning |
|---|---|---|---|
| `-s, --server <url>` | `TERMBOT_URL` | `server` | Server URL (empty = discover) |
| `-t, --theme <name>` | | `theme` | `navy` (default), `light`, `contrast`; `^t` cycles |
| `--no-color`, `--color <16\|256\|truecolor>` | `NO_COLOR`, `FORCE_COLOR`, `COLORTERM` | | Colour depth |
| `--ascii` | `TERMBOT_ASCII=1` | `avatars: "ascii"` | No box drawing or pixel avatars |
| `--no-mouse` | | `mouse` | Leave the mouse to the terminal (in-app drag selection needs mouse capture) |
| `--notify[=bell\|osc\|all\|off]` | | `notify` | Notify when a reply or approval arrives while you're elsewhere |
| `--no-links` | `TERMBOT_LINKS=1` forces them on in tmux | `links` | OSC 8 hyperlinks |
| `--no-update-check`, `--no-auto-update` | `TERMBOT_NO_UPDATE_CHECK=1`, `CI` | `updateCheck` | Disable background checks and automatic installation |
| `update --auto <mode>` | `TERMBOT_AUTO_UPDATE` | `autoUpdate` | `notify`, `off`, or `apply` (binary only) |
| `update --channel <name>` | `TERMBOT_UPDATE_CHANNEL` | `updateChannel` | `stable` or `latest`. Use with `--auto` to save the channel |
| `--log-level <lvl>` | | `logLevel` | `error`, `warn`, `info`, `debug` |
| `--config <file>` | `TERMBOT_HOME` (one folder for everything) | | Where files live |
| `--perf` | | | Log frame timings |

Files: `~/.config/termbot/config.json` (settings, mode 0600, migrated from older versions with a `.bak`),
`~/.local/state/termbot/state.json` (pins, sections, read marks, input history per server) and
`~/.local/state/termbot/termbot.log` (JSON lines, rotated at 1 MB, secrets redacted). On Windows:
`%APPDATA%\termbot` and `%LOCALAPPDATA%\termbot`. Maestro's own names work as aliases (`MAESTRO_URL`; `TERMBOT_*` wins), and the pre-release names
(`GROKBOT_TUI_*`, `GROKBOT_URL`, the `grokbot-tui` folders) are still read.

## Local draft recovery

Off by default. In `7` Settings, select **Recover text drafts**, press `enter` and confirm with `y`.
termBot saves unsent chat and group text in **plain text** under `state.json.drafts/` for this server
on this device. Reopen the same chat or group after relaunch to resume. Nothing sends automatically.
Slash commands, failed sends and image bytes are excluded. Reattach missing images with `^x`, or
press `enter` then `y` to dismiss the reminder without sending. Turning recovery off erases saved
drafts for this server but keeps open editors intact.

## Keys

`^` means Ctrl, `M-` means Alt and `S-tab` means Shift+Tab. Uppercase letters are distinct from lowercase.
In the composer, letters such as `P`, `O` and `?` are text. `S-tab` moves to the transcript without changing bots.

| Where | Key | Does |
|---|---|---|
| Main screen | `^k` or `:` outside the composer | Command palette (`^k` also works while composing) |
| | `^p` | Pending approvals and browser takeovers across bots |
| | `M-m` (`m` in the chat) | Model, context window, effort |
| | `^g` | Tool output and tasks for the open chat (needs 70 chat columns before the split) |
| | `tab` / `S-tab` | Next / previous pane |
| | `1`–`8` | Chat, Tasks, Routines, Memory, Skills, Files, Settings, Identity |
| | `^t` | Next theme |
| | `?` outside the composer, `F1` or `/help` in it | Help |
| | `^c` | Close / stop the reply / clear input; twice to quit |
| Bots | `↑↓ ←→`, `j k h l`, `g G` | Move |
| | `enter` | Open the chat |
| | `/` | Filter |
| | `n e r x` | New, edit, rename, delete |
| | `p * s` | Pin, make primary, move to a section |
| Chat | `↑↓ pgup pgdn ^u ^d` | Scroll |
| | `g` / `G`, `end` | Top (loads older) / bottom |
| | `[ ]`, `enter` | Select a block, expand or collapse it |
| | `v`, `s` | Inspect an image or toggle its JPEG preview, save the original to a new local path |
| | `y` / `Y` | Copy the block / the last reply |
| | `^r` | Put the selected code block in the composer as `run:` (you review first) |
| | `^o` | Open the block in `$PAGER` |
| | `R`, `i` | Retry, type |
| | `esc` | Back to the bots |
| Bots or transcript | `c`, `t`, `O` | Chats, parallel tasks, Operator (when supported) |
| Composer | `enter`, `^j` / `M-enter` | Send, new line |
| | `↑ ↓`, `M-b M-f` | This chat's history at first/last line, move by word |
| | `^o`, `^x` | `$EDITOR`, attach an image (up to 4, 8 MiB each) |
| | `/operator`, `/search [text]`, `/repo` | Open Operator, search transcripts, open this chat's repository tasks |
| | `/evidence [kind\|ticket]`, `/evidence show <id>` | List evidence newest-first (by kind or ticket), or inspect one item (redacted) |
| | `/state [ticket\|status]`, `/state show <id>`, `/state compact <id>` | List state summaries newest-first, inspect one (redacted), or compact it |
| | `/btw [#N] <question>` | Ask a standalone question and read the answer in Operator |
| Approvals list `^p` | `↑ ↓`, `i`, `enter` | Select a request, inspect an approval, focus the selected card |
| Focused approval | `i y n esc` | Inspect, allow once, deny, leave pending |
| | `A g` | Confirm an allow rule for this bot / every bot (when supported) |
| | `Y N` | Confirm allow / deny for this bot and tool across chats |
| Approvals list `^p` | `B D` | Confirm allow / deny across bots. Bulk allow skips always-ask requests. |
| Composer | `M-s` | Focus a secret request. Then `enter` to type it masked, `x` to decline or `esc` for later. |
| Outside the composer | `S M U P` | Answer a secret request, group chats, usage and caps, pause / resume one bot |
| Group chat | `enter`, `tab`, `^x`, `^d`, `esc` | Send, complete @name, stop room tasks, confirm clear, back |
| | `^e`, `^t`, `^k` | Members, room tasks (when supported), cut to end of line (`^k` stops tasks if the input is empty) |
| Usage | `c b p P r` | Global caps, bot caps, pause/resume selected bot, global pause/resume, refresh |
| Bots, chat | `C` | Bot chains (servers with bot messaging v2) |
| Chat | `x`, `Q` | Cancel the selected bot message, draft a clarification in its original chat |
| Chains view | `↑ ↓ enter`, `x t a g r esc` | Open, cancel, work thread, draft answer, go to bot, refresh, back |
| Takeover card | `o h v c` | Open in your browser, headed window, live view, link + QR |
| | `d x esc` | Done, cancel, later |
| Bots | `b` | Watch the bot's browser (when it has one) |
| Live view | `^]` | termBot keys (everything else goes to the page) |
| | then `d x`, `^l`, `[ ] r`, `w`, `i`, `q` | Done, cancel, URL bar, back/forward/reload, give back, take the page, close |
| Panels | `n e x`, `enter` | New, edit, delete; open |
| [Files](docs/files.md) `6` | `h`, `u`, `d` | Parent folder, upload up to 10 MiB, download up to 200 MiB |
| Memory | `f`, `v` | Filter by type; show this bot / shared / all |
| | `t`, `s` | Change the type; move between this bot and shared |
| Skills | `space` | Shared skill on/off for this bot |
| Identity | `e`, `x` | Edit in `$EDITOR` (conflict-checked); remove an optional file |
| | `p`, `w` | Show the exact system prompt; own / shared workspace folder |

`P` acts on the highlighted bot in the list or the open bot in the transcript. For a global pause,
press `U` then `P`. Lifting the global pause leaves individual pauses in place.

Click a bot to open it. Scroll the sidebar, transcript, an open file or a detail view with the wheel.
In Help and details, use `home`, `end`, `pgup` and `pgdn`. If a confirmation is too long, `i` opens
the full text. `esc` returns to the confirmation without accepting it.

In Files, type local paths instead of using a graphical file picker. Downloads never replace local
files. For a chat image or browser screenshot, press `S-tab` from the composer, then `[` or `]` to
select the message. `v` shows a terminal preview for supported JPEGs. For PNG, GIF, WebP or a JPEG
that cannot be previewed, press `s` and view the saved original locally. Images are limited to
10 MiB. termBot does not fetch external image links.

## Operator workspace

Open **Operator workspace**, **Search transcripts** or **Repository tasks** from `^k`. In a chat,
the equivalent slash commands run locally, even on older servers. They never send the command or
attached images as a message. The first two entries require `operator-workspace` in Maestro's health
response. Repository tasks check the selected chat's own endpoints.

- **Queue.** `O` outside the composer or `/operator` lists requests, active work and recent results.
  Use `↑ ↓` to select, `i` to inspect, `enter` to open the source, `y` to copy a handoff and web link,
  `b` to filter by the selected bot and `r` to refresh. Opening a request does not decide it.
- **Search.** Use `/search build failed` or press `/` in Operator. Bare `/search` opens a form.
  Search matches literal text (up to 200 characters) in visible messages across main, named and
  archived chats, not room or task transcripts. Results are newest first, up to 40 per page.
  `n` loads older matches, `g` returns to the newest and `b` returns to the queue. Archived hits are read-only.
- **Side questions.** In a main or named chat, try `/btw What does rebase mean?`. With one active
  task the receipt belongs to that task. With several, choose one: `/btw #2 What does rebase mean?`.
  With none, the receipt belongs to this chat. The API or mock model gets only the question, not
  chat history, memory, tools or images. Operator saves the question and answer, and usage counts.
  An unsupported server never gets a chat message. To change a running task, select it in Operator
  and press `t` instead.
- **Task actions.** On a task in the queue, `t` steers active work. `n` queues the next instruction for
  the parent chat after an ordinary task succeeds. `a` asks a standalone question without history,
  memory or tools (API or mock models only). These inputs accept 1–10,000 characters. `s` starts a
  separate chat after confirmation. `f` asks before retrying an eligible failed or interrupted task.
  Check the receipt before repeating work if delivery is uncertain.
- **Repository tasks.** `/repo` uses the open chat. From the bot list the palette uses the highlighted
  bot's selected chat. `n` offers IDs from the server's `MAESTRO_REPOSITORIES` map of IDs to absolute
  local paths. A bot on **This machine** starts from a separate copy of committed `HEAD`, without
  uncommitted edits or a configured remote. Enter a task of 1–10,000 characters. `enter` reviews the
  selected task, `t` opens its task view and `s` steers active work or saves a note on a finished task.
  `p` shows saved PR status or prompts for a PR number when a GitHub repository is configured.
  Submitting the number requests a status refresh, not a push or merge. See [review limits](GAPS.md).

## Themes

`navy` (the mockup), `light` and `contrast`. `^t` cycles and saves. With `NO_COLOR` or `--no-color` the UI uses
bold and reverse video only; `--ascii` replaces box drawing and the pixel avatars.

## Bot-to-bot messages

With Maestro's `bot-messaging-v2`, requests normally run in the receiving bot's work thread.
Replies arrive asynchronously. Use `C` outside the composer to inspect a chain, then `t` for the work
thread. In a chat, select a live clarification with `[` or `]` and press `Q`, or use `a` on its chain
entry. termBot opens the original main or named chat and drafts `answer <question-id>: `.
Add your answer and press `enter` to send it to the bot. Existing drafts and images are left alone.

Open `^k` and search for:

- **Peer groups**. `@all` means all other bots and `@idle` means available peers at send time.
  `n` creates a named group, `e` edits members and `x` deletes it. Use `space` to toggle members,
  `enter` to review and `y` to confirm. With the sender's chat open, `enter` on a group drafts
  `ask @group: `. Maestro allows up to 10 recipients per send. Avoid names that match a bot.
- **Bot messaging settings**. Select the bot in the sidebar or open its chat. Press `enter` on
  **Accept messages** or **Read chat (Main)** to set `none`, `chosen` or `all`. Reading recent Main
  chat messages is independent of sending. For `chosen`, toggle bots with `space`, then `enter` to
  review. Confirm with `y`.
- **Global messaging limits**. For all bots on this server, set chain hops, messages per bot per
  minute, reply wait in seconds, mail lifetime in hours, mailbox size or messages per conversation.
  Select one limit, press `enter`, edit the number and press `enter` to review. Check the server
  and old and new values. `y` saves only that limit. `r` refreshes the list. This does not change
  approvals or bot permissions.
- **Bot connections**. When a bot outside a `chosen` sender list first tries to message that bot,
  Maestro can request permission. Press `y` to allow or `n` to decline a pending request, then
  `y` to confirm the sender and recipient. Allowing future messages does not grant chat access
  or resend the rejected request. `r` refreshes the list.

Group requests and clarification answers are editable chat messages. Only the model can call
`send_to_agent` or `answer_agent`. Check the chain for the result.

## Troubleshooting

Run `termbot doctor` (or `termbot doctor --server URL` for a specific server). It checks the runtime,
terminal capabilities, configuration, writable state directory, server compatibility, provider status and
event-stream handshake. It exits 1 on failed checks. It doesn't run a model or verify every optional route.

- **Can't reach Maestro:** check `termbot server status` and `termbot server logs` for a bundled
  server. For a separate Maestro, start it there or point termBot at it with `-s`.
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
node --import tsx test/e2e/setup-messaging.ts  # standalone 80x24 Mock check, no client build
npm run screenshots         # regenerate docs/screenshots
npm run build:binaries -- --server ../maestro --targets linux-x64   # self-contained archives (needs Bun)
```

Run the Release workflow by hand. A tag push does not trigger it. The workflow tests the selected
termBot and Maestro revisions before building signed archives for linux-x64, linux-arm64,
darwin-arm64, darwin-x64 and windows-x64. Each target runs installation, a forced update with
a running server, rollback and uninstall. Only a successful run dispatched on a matching
`v<package version>` tag can publish.

`npm run test:integration` rebuilds the Node client in `dist/`. The PTY tests drive the CLI and
read the screen with xterm.js. Real-server tests need a built Maestro in `../maestro` or
`TERMBOT_SERVER_DIR`; some skip if it is missing. The standalone setup and messaging check runs
the client from source and requires Python 3 with PTY support, a built Maestro checkout with
templates and no `.env`. It uses a temporary profile and a local Mock server. These checks do not
verify the packaged executable, live providers or delivery of a scheduled brief.

CI (`.github/workflows/ci.yml`) is sized for a limited Actions budget. Pushes to main and pull requests run
typecheck and unit tests on Ubuntu with Node 22 only, skip changes that touch only `docs/` or Markdown, and a
newer push cancels the running one. The full matrix (Ubuntu, macOS and Windows on Node 22 and 24), the
`install.ps1` test on Windows (install from an npm tarball, PATH, upgrade, uninstall) and the server suites
run every Monday and on demand (Actions → CI → Run workflow). Run `npm test && npm run test:integration`
locally before pushing. The POSIX installer test needs Bun, npm dependencies for both projects and
free discovery ports 7777–7787. It uses a temporary HOME and local archives. The server jobs require
`SERVER_REPO_TOKEN` with read access to `maastor/maestro`. Missing access fails the requested job.

For a local report, save Vitest JSON as `.tmp/unit.json` and `.tmp/int-main.json`
(integration and end-to-end tests). Run `python3 scripts/test-report.py` to write
`.tmp/TEST-REPORT.md`. Only include `.tmp/int-legacy.json` and `.tmp/perf.json` from runs you
want to report. The configured source ref is not a record of the tested commit.

Design notes: [DESIGN.md](DESIGN.md) · known gaps: [GAPS.md](GAPS.md) · historical results:
[TEST-REPORT.md](TEST-REPORT.md) · [CHANGELOG.md](CHANGELOG.md)

## License

MIT © 2026 Max. See [LICENSE](LICENSE).
