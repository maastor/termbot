# Changelog

All notable changes to termBot. The format follows [Keep a Changelog](https://keepachangelog.com/), and the
project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.6.2] - 2026-12-28

### Added
- Connectors slice 1 (token/PAT fallback, vault, per-bot grants, read/write approvals): GitHub, Slack, Linear, Notion, Sentry, Vercel.
- Progress events: live run progress (started/tool/finished/failed), sanitized, elapsed rendering.
- Evidence store and state summaries/compaction UI (`/evidence`, `/state`, Web State tab), redacted.
- Antigravity delegation via maestro-tools bridge (list_agents/send_to_agent), honest interrupted replies.

### Fixed
- Timeout caps: CLI idle CPU heartbeat, activity-based bot-message caps, honest errors.
- EADDRINUSE e2e isolation from live server port; installer tar ownership; doctor exit code; cheap provider pong probe.

### Added
- **Timeout caps parity**: documented the Maestro server's `CLI_IDLE_TIMEOUT_SEC` (900, CPU heartbeat), `CLI_MAX_RUN_SEC` (3600 hard), `AGENT_MESSAGE_MAX_MINUTES` (60 quiet) and `AGENT_MESSAGE_HARD_MAX_MINUTES` (240 hard) in README and `termbot(1)`. termBot already forwards its environment to the bundled server; no code change.
- **MT-175 parity**: `run_command` tool cards invoking `maestro-tools.mjs` display readable summaries (`✉ target: ...` for `send_to_agent`, `☰ list_agents` for `list_agents`). Multicall builds copy `scripts/maestro-mcp.mjs`, `scripts/grokbot-mcp.mjs`, and `scripts/maestro-tools.mjs` into `server/scripts/` when present.

### Fixed
- **MT-176 parity**: Interrupted tool cards render with warning styling and glyph (`⏸ interrupted` / `! interrupted`). Empty/interrupted assistant replies — including legacy server `_(no text reply)_` or blank completed messages — render with a distinct warning header, warning bar, and honest explanation naming any interrupted tools.
- Pass `--no-same-owner` to `tar` extractions in `install.sh` and `install.ps1` so root and container installs do not fail on archive UID/GID ownership. (MT-173)

## [0.6.1] - 2026-12-27

### Added
- Goals, proactivity check-ins, tracked commitments (parity with Maestro/Web).
- Connectors catalog, Telegram fleet routes, vaults/evals parity.
- Telemetry settings (opt-in, default off); failover settings and notices.
- Inline approval provenance and `/audit` approval-audit viewer.
- Dedicated **2 Side chats** tab with a table of side chats (title, last activity, running state; `n` creates one, Enter or click opens it), plus openable, closable side-chat tabs beside Main (`+` opens another, `×` closes).
- Workspace registration guidance and starting repository tasks directly from discovered repositories in `/workspaces` and `/repo`.
- Manual context compaction controls (`/compact`, compaction action, and before/after token result).
- Per-run traces overlay showing run traces and failure classes, with graceful fallback on older servers.
- Settings display whether each coding-agent CLI is installed, its version and sign-in status, and warn when the chosen CLI is missing.
- Internal event triggers for routines, including trigger badges and trace visibility.
- Remote Maestro server update overlay (status, manual check, channel, and auto-check controls) and an agent-run auto-approval toggle in global messaging limits.

### Changed
- Fresh-install defaults align with Maestro's **Chief** default bot and use honest mock/offline-demo provider defaults across Settings and onboarding.
- Usage and context meters show `unknown` instead of invented numbers when the provider reports nothing, and Usage explains CLI token overhead.
- Command palette ranks fuzzy matches by relevance tier.
- First-run header and operator workspace polish.

### Fixed
- Unknown slash commands are rejected locally and cleared from the composer.
- Blanked viewports behind modals to prevent overlay bleed, kept overlays above the footer, moved toasts to the footer row, and added overflow scrolling for full tab names.
- Visible focus state, key routing, settings cursor, and `Esc` navigation across overlays and panels.
- Welcome modals no longer interrupt active navigation, secret prompts cancel cleanly on stop, and API key isolation, palette toast, and perf help edge cases are fixed.
- Thread history is recorded synchronously before send acknowledgment.
- Windows self-update stops the bundled server process tree, waits for PID and port exit, and retries `EBUSY` directory renames before failing.

## [0.6.0] - 2026-12-23

### Added
- Drag across chat text to select it. Releasing copies the selection through OSC 52. Wheel, clicks, and the existing `y` / `Y` / `/copy` paths still work. `--no-mouse` still leaves selection to the terminal.
- `/side [title]` creates a new chat for the open bot and switches to it. The header `+` does the same in one click. `/main` or the header `Main` control returns to Main chat. `/btw` stays the one-off side question.
- Scan installed Claude Code, Cursor, and Codex MCP servers and skills on the Maestro host. Preview shows names and sources, masks secret values, and imports only after confirmation.
- In `/repo`, `w` registers or removes a local repository workspace. New tasks can use a worktree or a clone, and `c` cleans up a finished worktree.
- Proactive check-ins can be turned on globally or per bot, with an interval and a test run. Suggestions arrive as toasts and leave the open chat in place.
- Set a global or per-bot worker model and effort. Tasks show the resolved worker model, effort, and source.

### Fixed
- Chat text can be selected with the mouse while mouse capture is on. Capture previously swallowed the drag, and the chat ignored drag events.

## [0.5.0] - 2026-12-22

### Added
- Open `/operator` to review requests and recent work across bots. Use `/search` to return to a message or copy a task link to open in Web.
- Steer active tasks, queue follow-ups, and ask side questions with `/btw`. Use `/repo` to review local changes, save notes, and check a linked pull request.
- Enable **Recover text drafts** in Settings to keep unsent text across restarts. Recovery is off by default. Images require reattachment.
- Transfer binary files, preview JPEGs, and save original images. Downloads never replace existing local files.
- Track parallel tasks in group chats, work with shared tables, and inspect recalled memories and the context budget.

### Fixed
- Typing in a chat no longer answers an approval. Pause and approval actions stay with the intended bot when selection or layout changes.
- Bundled installs include the starter templates and their skills. Updates check server health and compatibility before accepting the new version.

## [0.4.0] - 2026-12-21

### Added
- **Single multicall Bun binary & capability contract (`MT-38` / `D-5`)**: compiled `termbot` and Maestro (`__maestro-server`) into one self-contained binary per platform, replaced `server.pin` with `server.compat.json`, and enforced `/api/health` `apiVersion: 1` / `minClientVersion: '0.3.0'` negotiation.
- **Signed background auto-update (`MT-16` / `#2`)**: Ed25519 + SHA-256 verified background update pipeline with `updateChannel`, `autoUpdate` (`apply`/`notify`/`off`), `O_EXCL` `update.lock`, atomic swap/rollback, `7 Settings` UI, `^k` update controls, and `80x24` footer notifications.
- **Windows Authenticode pipeline (`MT-39` / `D-3`)**: added `scripts/release/sign-windows.mjs` and fail-closed `Test-AuthenticodePolicy` in `install.ps1` (live Windows CA Authenticode signing remains host-gated `BLOCKED` on headless Linux).
- **Web + TUI parity (`MT-28`, `MT-27`, `MT-40`)**: synced SQLite v3 sidebar pins/sections/order, deterministic colored `@bot` mentions in 1-on-1 chats and Rooms, `@` mention popup, unified `/` Commands + Skills + MCPs popup, and mid-prompt `$` Skills autocomplete.

### Changed
- Bundled Maestro `v0.4.0` (`7c867c2`) in all 5 platform multicall archives and updated `GAPS.md` (`MT-17` desktop tray wrapper and Mobile PWA noted as Maestro-only surfaces).

## [0.3.0] - 2026-12-15

### Added
- **Live context usage & compaction meter**: displays token usage and active compaction status in the `80x24` and `120x36` header.
- **Masked write-only API key management (`7 Settings`)**: set, update (`K`), and clear (`x`) provider API keys with write-only masked input, buffer wipe on submit, offline guard, rollback on error, and secret redaction.
- **Surfaced `^k` admin screens**: exposes `Policy`, `MCP`, `Secrets`, `Triggers`, `Usage`, `Backups`, `Computers`, `Channels`, and `Rooms` directly in `7 Settings` and `?` help.
- **Safe editable `6 Files`**: create (`n`), edit in `$EDITOR` (`e`), and delete (`x`) workspace files with path-traversal, bidi/control-character, binary/NUL, size (`<= 200 KB`), and offline guards.
- **Property-based test backfill**: added `fast-check` property tests covering all 12 historical `fix` commits and Wave 3 fixes (`test/unit/property-backfill.test.ts`, `test/unit/wave3-parity.test.ts`), plus `DELETE` CSRF `x-maestro: 1` header verification.

### Changed
- Pinned `server.pin`, `install.sh`, and `install.ps1` to Maestro `v0.3.0` (`8e18108`).
- Reconciled `GAPS.md` to remove shipped Wave 2–3 items and reflect the `v0.3.0` parity baseline.

### Fixed
- **Pinned-grid scroll clipping at `80x24` / `120x36`**: whole-row `TILE_H` snapping (`effectiveBotScroll`) and edge-clip guard eliminate sliced pinned tiles.
- Cleared stale `contextUsage` state on chat and agent deletion.

## [0.2.0] - 2026-12-13

### Added
- **Memory recall, upkeep & `MEMORY.md` I/O**: automatic memory recall toggle (`GET/PUT /api/memory/settings`),
  per-bot upkeep settings and manual run (`GET/PUT /api/agents/:id/memory-upkeep`,
  `POST /api/agents/:id/memory-upkeep/run`), and `MEMORY.md` export (`wx`, `0o600`) / import with mandatory
  dry-run preview and danger confirmation.
- **Identity extras (`8 Identity`)**: edit shared `USER.md` in `$EDITOR` with `baseHash` optimistic locking and
  3-way `409` conflict picker (`Merge in $EDITOR` / `Keep mine` / `Load theirs`), browse/view/restore identity
  file history (with confirmation and live `baseHash`), and toggle identity-edit approval settings.
- **Backups & restore overlay**: configure scheduled on-disk backups (daily/weekly, time, weekday, keep count,
  workspace toggle), trigger immediate on-disk backups, list and delete saved archives (danger confirm), download
  manual `.tar.gz` backups (never `secrets=1`, never overwrites existing files), and restore with mandatory
  `dryRun=1` manifest preview + danger confirm; falls back gracefully on older servers without
  `scheduled-backups` in `/api/health`.
- **Computers overlay (text-only)**: global feature toggle, Docker/SSH/Cua/Apple Container CRUD with masked
  `sshKey` / `cuaApiKey` fields (strip CR/LF, omitted from `PATCH` when blank), start/stop/reset/refresh/test
  actions, and per-bot assignment.
- **Channels (Telegram) overlay**: account CRUD with masked write-only bot token (strip CR/LF, omitted from
  `PATCH` when blank, never echoed in UI/toasts/logs), test/restart, pairing-code approval, and per-channel chat
  allow/block/trust/add/delete management.

### Changed
- `server.pin`, `install.sh`, and `install.ps1` synced to Maestro `v0.2.0` (`fed4269`, Phase 2 Ops Hygiene).
- Refreshed `GAPS.md` to reflect `v0.1.0–v0.2.0` parity and verified baselines.

### Security & Fixed
- Extended `sanitize()` in `src/term/width.ts` to strip Unicode bidi controls (`\u061C`, `\u200E-\u200F`,
  `\u202A-\u202E`, `\u2066-\u2069`) and sanitized `$PAGER` (`less -R`) input.
- Added `stat()` regular-file check, null-byte rejection, and explicit byte-size caps before buffering local
  imports (`MEMORY.md` <= 2 MB, `.tar.gz` restore <= 512 MB).
- Enforced 80x24-safe footer truncation across all admin overlays.

## [0.1.2] - 2026-12-13

### Added
- Mouse hit-targets, per-bot `7 Settings`, sticky menus, and source cues (`794a85b`).

### Changed
- Pinned Maestro `4b83e17` (local CLI config defaults) and bumped termBot to `0.1.2` (`4bfa401`).

### Fixed
- Roll back failed LLM `PUT`s, guard offline writes, and filter mouse button / sensitive footer hits (`38dafa7`).

## [0.1.1] - 2026-12-06

### Added
- Grok Bot visual palette, 4-column pinned grid, chunky 3-tone avatars, and chrome polish (`5f8ed71`).
- Signed release manifests (`RELEASE_SIGNING_KEY`), ad-hoc darwin Mach-O signing, and signed `termbot update`
  (`fc4e301`, `8ca717d`).
- Public zero-token installer downloads and macOS `zshrc` / Homebrew OpenSSL 3 UX (`5fa36ac`).

### Fixed
- Fail closed on installer source fallback, guard macOS `python3` stub, and harden zip/curl/list handling
  (`85df4a8`, `3fe7854`).

## [Unreleased] (pre-0.1.1 history)

### Changed
- The server is now **Maestro** (`maastor/maestro`, formerly local-grokbot): workflows, installers, docs and messages say so;
  requests send `x-maestro: 1` (and `x-grokbot: 1`, for servers from before the rename); `MAESTRO_URL` and the
  other `MAESTRO_*` names are read after `TERMBOT_*`, with `GROKBOT_*` still working as aliases; the bundled
  server binary is `maestro` (an installed `local-grokbot` is still found). `server.pin` is a Maestro commit.
- Avatars: 🤖 robot is the default for every bot (unset or 🤖), with hue, antenna, head, eyes, mouth and ear
  bolts derived from the id hash, so no two bots look alike and the same id looks the same in the web app
  (see `docs/AVATARS.md`). Only an explicit non-robot emoji (🍄 👻 🐱 🫧 or any other) picks another
  creature. The edit dialog's hint now reads "🤖 default robot; 🍄 👻 🐱 🫧 pick a creature".

### Changed (verified against Maestro `fde81e9`)
- `server.pin` is Maestro `fde81e9` (browser takeover, bot messaging v2 and approval levels on main).
- On bot messaging v2 servers the incoming bot-to-bot card is in the work thread, not the target's chat: read it
  with `C` then `t`. Tests that expected it in the target's chat now check the work thread on such servers.

### Added (Maestro 912ddb9 and later)
- **Secret requests** (`S`, or the card on the asking bot's chat): who asks, the label, the origin it is limited to and
  why; `enter` opens a masked field (dots only), `x` declines, `esc` leaves it pending. The value goes only into the
  `POST /api/secret-requests/:id` body: never the composer, drafts, history, toasts, notifications or the screen. A
  request answered elsewhere closes the prompt.
- **Group chats** (`M`): list, open, send, `@name` completion (tab), live replies with an "… is replying" line, system
  notes (red for errors), "asked by", `^x` stop, `^d` clear, `n` new / `e` edit / `d` delete.
- **Usage, caps and pause** (`U`; `P` pauses or resumes the current bot): today and month totals, per-bot rows, caps
  (`c` all bots, `b` one bot), a paused marker in the bot list and header, and explanations for runs refused by a
  pause or a cap.
- **First-run setup**: a fresh server (`GET /api/onboarding` says `needed`) offers "Set up now" or "Skip"; the form asks
  name, time zone, answer style, about you and a first bot, validated before posting. `esc` asks again next launch.
- Approvals: `approval_policy_changed` refreshes the level line; remembered decisions and bulk use the
  `/decide` and `/bulk` routes (verified against Maestro 912ddb9).
### Fixed
- `esc` in the chain tree (and inside a group chat) steps back to the list instead of closing the overlay.

- Bot messaging v2, feature-detected (`bot-messaging-v2` in `/api/health` features; falls back to
  `/api/capabilities`, then a probe of `/api/agent-messages/chains`; `TERMBOT_MESSAGING=1|0` overrides): `C`
  opens the **chains** view (who asked whom, as a tree by `parentId`), with status glyphs for all seven
  statuses and intent / priority badges. `x` cancels a message and everything it caused, `t` reads the work
  thread, `a` answers a clarifying question, `g` goes to the bot. `x` on a bot-message card in the chat cancels
  it, and `Q` answers a bot that is waiting on a question (it opens that bot's chat with "Answer for <bot>: "
  in the composer). The header shows peer status (working, busy with you, paused, over its cap, queued count).
  Older servers look exactly as before. Built against Maestro `docs/BOT-MESSAGING.md`.
- Approval levels, feature-detected (`approval-policy`; probe `GET /api/approvals/policy`;
  `TERMBOT_APPROVALS=1|0`): the header and the approval card show the level in effect ("Balanced (set for this
  bot)"). On the card `y`/`a` allows once, `A` always for this bot, `g` always for every bot, `n`/`d` denies,
  `Y`/`N` allow or deny every pending approval of the same bot and tool; in `^p` `B`/`D` decide everything at
  once. Always-ask kinds (payments, pushes, …) are never remembered or bulk-allowed. Decisions use
  `POST /api/approvals/:id/decide` and `/bulk`; older servers keep `POST /api/approvals/:id`. An
  `approval_digest` event rings one notification for a burst of cards.
- Browser takeover, feature-detected (`browser-takeover` in `/api/health` or `/api/capabilities`): a card in
  the chat and in `^p` with a bell, reason, URL and lock marker; `o` system browser, `h` headed window (local
  server with a display), `c` link + QR code, `d` done, `x` cancel; "waiting for you in the browser" in the
  bot header. Built against the proposed contract in `docs/BROWSER-CLIENT.md`.
- Live browser view (`v` on the card, `b` to watch a bot's browser): the server's screencast drawn with kitty
  graphics, iTerm2 images, sixel, truecolor half blocks or ASCII; ~10 fps with stale frames dropped; keys,
  SGR / SGR-pixel mouse and bracketed paste forwarded; `^]` returns to termBot keys (`^l` URL bar, back,
  forward, reload, done, cancel). Frames and keystrokes are never logged.
- Bot identity, feature-detected (local-grokbot with `/api/templates`): the `8 Identity` view (files, sizes,
  exact system prompt, own/shared workspace), `$EDITOR` editing with the server's conflict check (merge in
  `$EDITOR`, keep mine, load theirs; your text also goes to the clipboard), type badges and `f`/`v` filters in
  Memory with `t` retype and `s` move, the bot's own vs shared skills with a per-bot on/off switch, and a
  template picker for new bots. Older servers show none of it.
- `server.pin`: the installer, CI and the release build the local-grokbot commit termBot was verified against;
  `npm run pin` moves it, and a unit test keeps all of them in sync.
- E2E suites for auto-start (`termbot server start|stop|status|logs|restart`, exit codes, the starting screen,
  `--no-autostart`) and the first-run picker driven with arrow keys against the real `/api/cli`.

### Changed
- The tab strip abbreviates the other tabs (`2 Task`, `3 Rout`…) instead of dropping the last ones on narrower
  panes (7 Settings used to disappear at 120 columns).

### Fixed
- Onboarding read CLI sign-in from fields the server doesn't send; it now uses `auth.state` (a signed-out CLI
  says "sign in first" and the toast shows its login command).
- Moving a memory from a bot to shared was refused.

## [0.1.0] - 2026-12-04

First release.

### Added
- Two-pane UI from the mockup: pinned bots as pixel-avatar tiles, sections, unread dots, previews; chat header
  with big avatar, separator and tab strip; rounded composer with hints; footer.
- Streaming chat with Markdown, syntax highlighting, OSC 8 links, collapsible tool cards, day separators,
  "↓ N more lines", block selection, copy (OSC 52), `^r` run code, `^o` pager/editor, `^x` image attachments.
- Approvals: inline bar and the `^p` overlay for all bots.
- Bot-to-bot message cards (outgoing, incoming, reply, status) and unread pings, capability-gated.
- Model, context window and reasoning-effort menu (`m`, `M-m`, palette), with chat › bot › server layers and
  CLI providers on servers that have `/api/llm/capabilities`, and graceful fallbacks on older servers.
- Views 1–7 (chat, tasks, routines, memory, skills, files, settings), bot management, pins, primary bot,
  sections, command palette, help, three themes, `--ascii`, `NO_COLOR`, mouse.
- Server discovery, can't-reach and first-run screens, reconnect with event resume, offline drafts.
- `termbot doctor`, a JSON-lines log with redaction, config migration, daily update check, man page.
- Tests: unit and snapshot, integration against a real server, pty e2e, install, 10k-message and 120-bot
  performance; CI on Linux, macOS and Windows.

- One-line installers (`install.sh`, `install.ps1`): prebuilt self-contained binaries from the GitHub release
  (termBot and the server compiled with Bun, no Node.js needed) or a source/npm install with a private Node;
  PATH setup, upgrade in place, `--uninstall`, offline installs from the handoff zips.
- termBot starts the bundled server when it finds none ("Starting local-grokbot…"), and leaves it running for
  the web UI; `termbot server start|stop|restart|status|logs`, `--no-autostart`.
- First-run onboarding: pick a detected coding-agent CLI (claude, cursor-agent, gemini, codex, grok, agy) or
  the mock provider.
- `termbot doctor` checks the install and the bundled server.
- Release workflow for linux-x64/arm64, darwin-arm64/x64 and windows-x64, verified on native runners.

### Changed
- Renamed from grokbot-tui to termBot. `GROKBOT_TUI_*`, `GROKBOT_URL` and the old config folders are still read.

### Fixed (found by the tests)
- Glyphs vanishing next to emoji when only part of a row changed (diff renderer).
- ESC followed quickly by a key under load was read as alt+key, so `esc /` then typing ran list commands.
- 10,000-message chats took ~550 ms per frame (now ~4 ms).
- Agent replies rendered as a user bubble; missing reply header after tool cards; "mock · mock" in headers.
