# Known gaps

What termBot doesn't do yet, or does differently from the mockup and the web UI. Each has a reason.

## Not verified

- **Browser takeover against a real server.** Maestro's takeover API and screencast socket haven't merged;
  termBot follows the proposed contract in `docs/BROWSER-CLIENT.md` and is tested against a fake server. The
  feature stays hidden until a server advertises it.
- **Graphics in real terminals.** kitty, iTerm2 and sixel output is checked byte for byte in unit tests and the
  half-block view end to end in a pty, but not by eye in kitty, Ghostty, WezTerm, iTerm2 or a sixel terminal.
  SGR-pixel mouse (1016) is used only when the terminal reports it.

- **macOS and Windows terminals by hand.** CI runs the unit tests there (the pty e2e suites need Python's `pty`
  and run on Linux and macOS only). Windows Terminal, conhost and iTerm2 behaviour (key encodings, emoji
  widths, OSC 52/8) is from docs, not from a human session.
- **Real LLM providers.** Every server test uses the mock provider. Streaming, tool and approval events have the
  same shapes with real providers, but timing and very long outputs are untested.
- **Layered model settings on main.** The chat/bot/server layers and CLI providers were tested against the
  `feat/cli-providers` branch (unit, integration and the key e2e suite all pass there). Maestro main
  (d2cfd8e) doesn't have `/api/llm/capabilities` yet, so termBot uses the older endpoints there: model per bot,
  context window per model, effort shown disabled ("needs a newer Maestro").

- **Prebuilt binaries other than linux-x64.** Only the linux-x64 archive was built and tested end to end on
  the box (install in a clean HOME, autostart, connect, uninstall). The other four are cross-compiled and
  verified by the release workflow on native runners, which hasn't run yet (no tag pushed; it needs the
  `SERVER_REPO_TOKEN` secret).
- **install.ps1** has only been written against the docs; CI runs it on Windows (npm tarball path). The
  binary path on Windows is covered by the release workflow only.
- **No GitHub release exists yet**, so today the one-line installer always takes the source path (builds
  termBot and the server from the private repos with your token; ~10 s with Node present).

## Behaviour gaps

- **Binaries are big** (~100 MB each for termBot and the server, ~100 MB per archive compressed) because each
  carries the Bun runtime. `bwrap` and the coding-agent CLIs are not bundled.
- **Onboarding needs `/api/cli`** (Maestro with CLI providers, in main since 52e13d7). Older servers skip
  it and keep the mock provider until you add a key in the web UI or 7 Settings.
- **Identity extras not in termBot yet:** file history browsing, the shared `USER.md` editor, identity-edit
  approval settings, memory import/export (`MEMORY.md`) and bot export/import (`.bot.zip`). Use the web UI.

- **Per-chat equals per-bot.** Maestro has one chat per bot, so "this chat" and "this bot" only differ in
  which layer is written (the chat layer sits on top).
- **Pins, sections and the primary bot are local** (state.json, per server). The server has no API for them;
  the web UI won't show termBot's sections.
- **Scrolled bot list clips pinned tiles.** When the left pane is scrolled to a bot far down, the pinned grid
  scrolls out a row at a time, so the tiles' top rows disappear before their names.
- **Images:** attachments are sent; received images show as a `[image]` link (no sixel/kitty graphics).
- **Files view** is read-only (browse and page through files; no upload or edit).
- **Settings view** shows provider status and lets you test a provider; API keys are entered in the web UI.
- **Notifications** are a bell or OSC 9/777; there are no desktop notifications outside the terminal.
- **Update check** asks GitHub's releases API once a day; the repo is private, so it is silent until there is a
  public release.

## Bot messaging and approvals (client side)

- **Not in termBot yet:** editing approval policy, rules and groups; peer groups (`@all`, `@idle`) and the
  connection requests list; per-bot messaging settings. Use the web app for those.
- **Answering a bot's question** is a normal message in the asked bot's chat (`Q` prefills it); termBot doesn't
  call `answer_agent` itself.
- **Verified against Maestro `fde81e9`** (`test/e2e/maestro-real.test.ts`: a real bot-to-bot chain, work thread,
  cancel, level line, allow once, always allow, answered-approval 404). The fake (`test/harness/fake-maestro.ts`)
  still covers what the mock provider can't produce (bursts, always-ask kinds, digests).
- **The target's own chat no longer shows who asked.** On servers with bot messaging v2 the incoming card lives in
  the work thread, so termBot shows it in the chains view (`C`, then `t`); the target's bot row still gets the
  unread dot.

## Maestro 912ddb9 features (client side)

- **Rooms:** no member picker (names, comma separated); no per-room hop limit editor; `?limit=` is not sent because
  Maestro rejects it ("limit must be integer", see the report); a room doesn't show unread counts.
- **Usage:** price table (`PUT /api/usage/prices`) and the by-day chart are web-only.
- **Secrets:** the stored-secrets list (`GET /api/bot-secrets`) and deleting one are web-only. Tool cards for
  `request_secret` and `http_request` show as ordinary tool cards.
- **Onboarding:** the first bot gets the default template; the daily brief and template picker are web-only.
- **Approvals:** the per-bot and per-chat level editors, the rules list, and `via.kind = external_event` labels are
  web-only. MCP servers and routine triggers have no termBot screens.

## Not planned

- Running without a server (termBot is a pure client by design).
- Mouse text selection inside the app: use `--no-mouse` or your terminal's modifier (shift/option) to select.
