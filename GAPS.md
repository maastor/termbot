# Known gaps

What termBot doesn't do yet, or does differently from the web UI. Each has a reason.

## Not verified in this environment

- **Graphics in real terminals.** kitty, iTerm2 and sixel output is checked byte for byte in unit tests and the
  half-block view end to end in a PTY, but not by eye in kitty, Ghostty, WezTerm, iTerm2 or a sixel terminal.
  SGR-pixel mouse (1016) is used only when the terminal reports it.
- **macOS and Windows terminals by hand.** Automated screen checks do not verify native key encodings,
  emoji widths, clipboard or link handling in Windows Terminal, conhost or iTerm2.
- **Real LLM providers and live external services.** Server tests use the mock provider (and a local mock HTTP
  server for Telegram); live LLM APIs, live Telegram Bot API polling/webhooks, and local Docker daemon sockets
  are not exercised in automated runs.
- **Browser takeover.** The fake-browser suite exercises the terminal protocol. The separate real-browser
  suite requires a compatible Maestro checkout and Chrome. A fake-browser pass does not verify a real browser.
- **Setup and peer messaging.** The [80×24 Mock check](test/e2e/setup-messaging.ts) uses the client
  source and a built Maestro checkout. It checks the stored routine, not its later execution. It does
  not test the release archive or how a live provider handles a group request or clarification.

## Behaviour gaps

- **Operator is a queue, not a full history.** Maestro includes open requests and active work, plus up to
  60 recent finished tasks, 20 recent bot messages, 40 recent queued-instruction or side-question records
  and the last visible message from up to 30 unarchived chats. `/search` covers chat transcripts including
  archives, not room history, task threads or file contents. It accepts up to 200 characters and returns
  at most 40 hits per page. Use `n` for older matches. Copied handoff links need access to the same Maestro.
- **Task retry is restricted.** `f` asks before retrying a failed or interrupted top-level chat task.
  Maestro checks the original text request, model and computer. Repository, delegated, external and CLI
  tasks, prior tool activity, partial output, steering, previous resumes and requests for input require
  manual review. A retry starts a new attempt, not a continuation. `R` in the transcript retries a message.
- **Repository review is a preview.** `/repo` requires Maestro's repository routes. Starting work requires
  a configured local repository and **This machine**. The checkout excludes uncommitted changes.
  Review shows up to 200 changed paths, 64,000 characters of diff and the last 10 recorded shell commands
  (500 characters per command and 1,200 of output). Inspect the checkout if the preview is truncated.
  Test evidence is not a pass verdict. PR status is a saved snapshot of the linked PR head, not proof that
  local edits were pushed, checked or merged. Linking and refreshing require a server-side GitHub mapping.
- **[Computers](docs/computers.md)** use a text overlay. The browser viewer shows a page, not a
  graphical desktop. An assignment shown in the picker does not prove tools ran in a guest.
- **Release packaging.** The [archive builder](scripts/build-binaries.ts) compiles termBot and Maestro
  into one executable with the Bun runtime. Archive size depends on the platform and assets. `bwrap`
  and coding-agent CLIs are external. Bundled builds include the web UI, skills and five first-party
  bot templates under `server/templates/`. With an external server, Identity and the first-run and
  new-bot pickers depend on that server supplying templates.
- **Group sends and clarification answers are drafts.** Maestro exposes `send_to_agent` and
  `answer_agent` as model tools, not direct HTTP actions. `Q` and chain `a` require a live clarification
  with a verified main or named chat. They cannot answer inside an isolated bot work thread.
- **Setup and peer controls.** `^k` → **Run setup again** clears a completed or skipped decision
  after confirmation. Finishing replaces the setup section of shared `USER.md`. It does not rerun
  provider selection or remove old routines. A new brief time adds a routine. Check `3` Routines
  after a timeout. **Global messaging limits** changes one numeric limit at a time, not auto-approval.
  **Bot messaging settings** controls one bot's senders and chat readers. Maestro returns up to 200
  connection records, including decided requests. A simultaneous edit in another client can still
  race the check before a setup or messaging write.
- **Sidebar sync depends on Maestro.** Pins, sections and the primary bot sync when the server advertises
  `sidebar-sync`. Older servers use local preferences in `state.json`.
- **Drafts are local.** `7` Settings → **Recover text drafts** is off by default. Opting in saves
  unsent chat and group text in plain text on this device for this server. Reopen the same chat
  after relaunch and reattach images with `^x`. Drafts do not sync with Web. Slash commands,
  failed sends and image bytes are not recovered.
- **[Chat images](docs/files.md#chat-images).** `v` previews supported JPEGs with half blocks or
  ASCII, not a graphical viewer. For PNG, GIF, WebP or a JPEG without a preview, `s` saves the
  original to view locally. External links are not fetched. The limit is 10 MiB.
- **[Files](docs/files.md)** uses typed local paths instead of a graphical picker. `6` → `u` uploads
  text or binary files up to 10 MiB. `d` downloads up to 200 MiB to a new local path. Choose a new
  workspace name if the server cannot check the version before replacing a file.
- **Notifications** are a bell or OSC 9/777; there are no desktop notifications outside the terminal.
- **Scheduled backups on older servers.** When connected to a Maestro server without `scheduled-backups` in
  `/api/health`, the Backups overlay gracefully falls back to manual download and dry-run restore.

## Remaining web-only features

- **Desktop tray wrapper & Mobile PWA:** Maestro's desktop tray shell (`desktop/`), browser Web Notification API
  settings, and Mobile PWA (`manifest.webmanifest`, static-only `sw.js`, `offline.html`) are Maestro-only surfaces.
  termBot keeps terminal bell / OSC 9/777 notifications and remains compatible with Maestro `apiVersion: 1`
  (`server.compat.json`).

## Compatibility

[`server.compat.json`](server.compat.json) describes the API contract, not a tested server commit.
`termbot doctor` reports the connected version and checks the event stream. A compatible API version
does not guarantee `operator-workspace`, repository tasks or other optional features.

## Not planned

- Running without a Maestro server (termBot is a pure client by design).
- Mouse text selection inside the app: use `--no-mouse` or your terminal's modifier (shift/option) to select.
