# Changelog

All notable changes to termBot. The format follows [Keep a Changelog](https://keepachangelog.com/), and the
project uses [Semantic Versioning](https://semver.org/).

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
