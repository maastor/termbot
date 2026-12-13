# Known gaps

What termBot doesn't do yet, or does differently from the web UI. Each has a reason.

## Not verified in this environment

- **Graphics in real terminals.** kitty, iTerm2 and sixel output is checked byte for byte in unit tests and the
  half-block view end to end in a PTY, but not by eye in kitty, Ghostty, WezTerm, iTerm2 or a sixel terminal.
  SGR-pixel mouse (1016) is used only when the terminal reports it.
- **macOS and Windows terminals by hand.** CI runs unit tests on Linux, macOS and Windows (PTY E2E suites need
  Python's `pty` and run on Linux and macOS). Windows Terminal, conhost and iTerm2 behaviour (key encodings,
  emoji widths, OSC 52/8) is from docs, not a human session.
- **Real LLM providers and live external services.** Server tests use the mock provider (and a local mock HTTP
  server for Telegram); live LLM APIs, live Telegram Bot API polling/webhooks, and local Docker daemon sockets
  are not exercised in automated runs.
- **Browser takeover against a real headless browser.** Takeover cards and live screencast are tested against
  `FakeBrowserServer` (`test/harness/fake-browser.ts`) and stay hidden until a server advertises
  `browser-takeover`.

## Behaviour gaps

- **Computers overlay is text-only (Phase 2).** Global toggle, backend CRUD (Docker, SSH, Cua, Apple Container)
  with masked credentials, start/stop/reset/refresh/test actions, and per-bot assignment are supported; live
  computer screenshot/desktop rendering is deferred to Phase 6.
- **Binaries are big** (~100 MB each for termBot and the server, ~100 MB per archive compressed) because each
  carries the Bun runtime. `bwrap` and coding-agent CLIs are not bundled.
- **Pins, sections and the primary bot are local** (`state.json`, per server). The server has no API for them,
  so the web UI won't show termBot's sections.
- **Scrolled bot list clips pinned tiles.** When the left pane is scrolled to a bot far down, the pinned grid
  scrolls out a row at a time, so the tiles' top rows disappear before their names.
- **Images:** attachments are sent; received images show as an `[image]` link (no inline sixel/kitty graphics).
- **Files view** is read-only (browse and page through files; no upload or edit).
- **Settings view** shows provider status, per-bot settings and provider tests; API keys are entered in the web
  UI or via secret request cards.
- **Notifications** are a bell or OSC 9/777; there are no desktop notifications outside the terminal.
- **Scheduled backups on older servers.** When connected to a Maestro server without `scheduled-backups` in
  `/api/health`, the Backups overlay gracefully falls back to manual download and dry-run restore.

## Remaining web-only features

- **Approvals & policy:** editing approval policy rules/groups, per-bot/per-chat level editors, and
  `via.kind = external_event` labels.
- **Bot messaging:** peer groups (`@all`, `@idle`), connection requests list, and per-bot messaging settings.
  Answering a bot's question (`Q`) prefills a normal message rather than calling `answer_agent` directly.
- **Rooms:** no member picker (names are comma-separated), no per-room hop limit editor, no room unread counts.
- **Usage:** price table (`PUT /api/usage/prices`) and by-day charts.
- **Secrets:** stored-secrets list (`GET /api/bot-secrets`) and deletion.
- **Integrations & automation:** MCP server management, routine triggers, and onboarding daily brief / template
  picker.

## Verified baseline

- Verified against Maestro `732ae58` (`server.pin`): real-server PTY E2E suites cover parallel tasks and chats,
  bot-to-bot chains and approvals, memory recall/upkeep/`MEMORY.md` I/O, identity extras (`USER.md` 409 conflict,
  history, approval policy), scheduled backups/download/dry-run restore/delete, text-only Computers, and Telegram
  Channels with masked write-only tokens.

## Not planned

- Running without a Maestro server (termBot is a pure client by design).
- Mouse text selection inside the app: use `--no-mouse` or your terminal's modifier (shift/option) to select.
