# termBot test report

> Historical snapshot from 2026-12-04. These results and instructions describe that run only.
> They do not approve a current build or identify the revision now selected by `server.compat.json`.
> `python3 scripts/test-report.py` writes fresh results to `.tmp/TEST-REPORT.md` alongside the input reports.

Run on 2026-12-04 (Europe/London) on the Linux box (Node 24, Bun 1.4.4) against Maestro **main 7154853** (the commit in `server.pin`; mock provider, temporary `DATA_DIR`, random port). The same suites also ran against the older main **d2cfd8e** (no layered settings, CLI providers or identity) to check the feature detection. Regenerate: `npx vitest run --reporter=json --outputFile=.tmp/unit.json`, `TERMBOT_SERVER_DIR=<server> npx vitest run -c vitest.integration.config.ts --reporter=json --outputFile=.tmp/int-main.json`, then `python3 scripts/test-report.py`.

## Summary

| Suite | File | Pass | Fail | Skip |
|---|---|---|---|---|
| unit + snapshot | `test/unit/identity.test.ts` | 21 | 0 | 0 |
| unit + snapshot | `test/unit/pin.test.ts` | 3 | 0 | 0 |
| unit + snapshot | `test/unit/render.test.ts` | 12 | 0 | 0 |
| unit + snapshot | `test/unit/runsettings.test.ts` | 10 | 0 | 0 |
| unit + snapshot | `test/unit/state.test.ts` | 20 | 0 | 0 |
| unit + snapshot | `test/unit/term.test.ts` | 19 | 0 | 0 |
| unit + snapshot | `test/unit/text.test.ts` | 16 | 0 | 0 |
| unit + snapshot | `test/unit/update.test.ts` | 31 | 0 | 0 |
| integration + e2e | `test/e2e/autostart.test.ts` | 4 | 0 | 0 |
| integration + e2e | `test/e2e/b2b.test.ts` | 2 | 0 | 0 |
| integration + e2e | `test/e2e/identity.test.ts` | 5 | 0 | 1 |
| integration + e2e | `test/e2e/install.test.ts` | 4 | 0 | 0 |
| integration + e2e | `test/e2e/installer.test.ts` | 2 | 0 | 0 |
| integration + e2e | `test/e2e/keys.test.ts` | 19 | 0 | 0 |
| integration + e2e | `test/e2e/robust.test.ts` | 12 | 0 | 0 |
| integration + e2e | `test/e2e/scale.test.ts` | 2 | 0 | 0 |
| integration + e2e | `test/integration/server.test.ts` | 12 | 0 | 0 |
| **total** | | **194** | **0** | **1** |

Against 7154853 nothing is skipped except the identity suite's "server without identity" case (it runs on the older server instead). The layered run-settings test passes.

Against the older main d2cfd8e: **56 pass, 0 fail, 7 skip**. The skips are the tests for features that server doesn't have (layered settings, identity, onboarding through `/api/cli`), which check for them and skip.

The installer suite (`test/e2e/installer.test.ts`) builds the linux-x64 release archive with Bun, runs `install.sh` in a clean temporary HOME from it and from an `npm pack` tarball plus the server source, launches the installed `termbot` in a pty, checks that it starts the bundled server and connects, that `termbot server status` and `doctor` see it, that the server keeps running after termBot quits, that re-running upgrades in place (one PATH line, old server stopped, data kept) and that `--uninstall` removes `~/.termbot`, the PATH line and the server process. The real one-line command (`curl … install.sh | sh` from GitHub with a token) was also run by hand in a clean HOME: it took the source path (no release yet) and installed in ~9 s.

## Performance

Measured by `test/e2e/scale.test.ts` with `--perf` (model → frame → diff → write, real binary in a pty, 140×40):

| Scenario | Frames | Avg | p50 | p95 | Slowest | Load |
|---|---|---|---|---|---|---|
| 120 bots | 20 | 8.08 ms | 7.6 ms | 17.82 ms | 17.82 ms | first paint 847 ms |
| 10,000 messages, all loaded | 168 | 12.66 ms | 8.15 ms | 30.39 ms | 40.61 ms | open 205 ms |

In-process: building a 10k transcript once is ~370 ms, then ~3–5 ms a frame; streaming into a 10k chat is 15–45 ms a frame (before the memo: ~550 ms a frame). The suite asserts p95 < 50 ms and open < 5 s.

## Every scenario

### Unit and snapshot

**`test/unit/identity.test.ts`**

- ✅ pass: turns identity on when /api/templates answers, and off (tab hidden, key explains) when it does not
- ✅ pass: lists the files with source, size, prompt and workspace rows
- ✅ pass: e edits in $EDITOR and saves with the file hash as baseHash; no change = no request
- ✅ pass: on a 409 conflict it never overwrites silently: mine / theirs / merge
- ✅ pass: reports a 413 (over 64 KB) plainly
- ✅ pass: x removes an optional file after confirming, and refuses SOUL.md and files that do not exist
- ✅ pass: the prompt row shows the exact system prompt; the workspace row flips own/shared
- ✅ pass: reloads when the bot edits its own files (identity_changed over SSE)
- ✅ pass: shows a type badge and who sees each memory
- ✅ pass: f cycles the type filter and v cycles who sees it; both show in the title
- ✅ pass: t changes the type and s moves a memory between this bot and shared
- ✅ pass: adds a memory with a type, and rejects an unknown type
- ✅ pass: on a server without typed memory: no badges, no type field, t and s explain
- ✅ pass: lists the bot's skills first-class beside shared ones, with the off switch visible
- ✅ pass: space switches a shared skill on or off for this bot only; the bot's own skills are always on
- ✅ pass: x deletes the bot's own skill, and warns before deleting a shared one for everybody
- ✅ pass: n creates a skill for this bot by default, or a shared one when told
- ✅ pass: e edits a bot skill through the bot endpoint and a shared skill through the shared one
- ✅ pass: without identity it is the old shared list
- ✅ pass: n offers Blank plus each template; a template asks for a name and creates from it
- ✅ pass: Blank goes to the usual form, and a server without templates goes straight to it

**`test/unit/pin.test.ts`**

- ✅ pass: is one full commit SHA
- ✅ pass: is what install.sh and install.ps1 install by default (TERMBOT_SERVER_REF still overrides)
- ✅ pass: is what CI tests and the release bundles, never a moving branch

**`test/unit/render.test.ts`**

- ✅ pass: main view with grid, sections, unread and an open chat
- ✅ pass: bot list only (nothing open)
- ✅ pass: help overlay
- ✅ pass: command palette
- ✅ pass: approval overlay and inline approval bar
- ✅ pass: bot-to-bot cards: outgoing, incoming and reply
- ✅ pass: narrow terminal shows one pane
- ✅ pass: too-small terminal asks to resize
- ✅ pass: can't-reach and first-run screens
- ✅ pass: ascii + no colour keeps the layout and uses no box or block glyphs
- ✅ pass: panels: tasks, memory and settings
- ✅ pass: reuses the built transcript but still reflects edits anywhere in the thread

**`test/unit/runsettings.test.ts`**

- ✅ pass: reads the current server shape (model only) and leaves effort disabled
- ✅ pass: enables effort and per-bot context when the server advertises them
- ✅ pass: degrades to disabled controls on 404 and formats tokens
- ✅ pass: shows current values in the header, disables effort on an older server, and changes the model
- ✅ pass: sets effort through the llm endpoint when supported, keeping the model override
- ✅ pass: sets a per-model context window on servers without per-bot context
- ✅ pass: reads layers, sources and per-model effort levels
- ✅ pass: model picker lists CLI providers after API ones and disables ones not installed
- ✅ pass: effort writes to the agent layer by default and to the chat layer after switching scope
- ✅ pass: effort is disabled with the model's reason when the model has no levels

**`test/unit/state.test.ts`**

- ✅ pass: edits by grapheme, words, lines
- ✅ pass: maps keys and refuses unknown ones
- ✅ pass: has no conflicting bindings inside a context
- ✅ pass: does not steal editing keys while typing
- ✅ pass: resolves the documented keys
- ✅ pass: migrates v0 keys
- ✅ pass: drops invalid values with a warning and keeps defaults
- ✅ pass: backs up and rewrites a migrated file; tolerates corrupt json
- ✅ pass: keeps prefs per server and survives a corrupt file
- ✅ pass: redacts secret-looking fields and truncates long strings
- ✅ pass: reads flags, env and normalises the URL
- ✅ pass: rejects bad usage
- ✅ pass: puts files under XDG dirs or TERMBOT_HOME (old GROKBOT_TUI_HOME still read)
- ✅ pass: copies config and state from the old grokbot-tui folders once
- ✅ pass: sends the write header and parses JSON
- ✅ pass: maps HTTP and network errors
- ✅ pass: treats a missing agent-messaging API as unsupported, not an error
- ✅ pass: compares versions and recognises a grokbot health payload
- ✅ pass: parses hello, events split across chunks, ids and comments; resends Last-Event-ID
- ✅ pass: reports retrying with growing backoff when the server is down

**`test/unit/term.test.ts`**

- ✅ pass: measures ascii, CJK, emoji, ZWJ and combining marks
- ✅ pass: strips escape sequences and control characters from untrusted text
- ✅ pass: truncates by display width without splitting wide chars
- ✅ pass: writes wide chars as head + continuation and clears overwritten halves
- ✅ pass: draws a titled rounded box
- ✅ pass: incremental frames equal a full redraw (unicode 11)
- ✅ pass: incremental frames equal a full redraw (unicode 6)
- ✅ pass: emits nothing but cursor state when the frame is unchanged
- ✅ pass: wraps in synchronized output when supported and downgrades colour
- ✅ pass: emits OSC 8 hyperlinks only when links are enabled
- ✅ pass: parses printable, control, arrows, function and modified keys
- ✅ pass: waits for more bytes before deciding a lone ESC
- ✅ pass: handles bracketed paste split across chunks and normalises CRLF
- ✅ pass: parses SGR mouse and focus events
- ✅ pass: keeps multi-byte text intact
- ✅ pass: honours NO_COLOR, FORCE_COLOR, COLORTERM and TERM
- ✅ pass: turns hyperlinks off under tmux unless asked
- ✅ pass: a lone ESC older than the timeout resolves to escape before the next byte is parsed
- ✅ pass: a quick ESC + key is still alt+key, and split CSI sequences still join

**`test/unit/text.test.ts`**

- ✅ pass: word-wraps styled spans to width and keeps styles
- ✅ pass: hard-breaks words longer than the width and handles wide chars
- ✅ pass: clips with an ellipsis
- ✅ pass: renders headings, emphasis, lists and links with OSC 8 targets
- ✅ pass: renders fenced code in a box with its language label and records the block
- ✅ pass: keeps prose in an unlabelled fence plain (no guessed highlighting)
- ✅ pass: renders blockquotes with a bar on every wrapped line, tables, tasks and hr
- ✅ pass: never exceeds the width, decodes entities and survives ascii mode
- ✅ pass: strips terminal escapes from model output
- ✅ pass: shows clock today, Yesterday, weekday, then date
- ✅ pass: summarises tools and previews
- ✅ pass: are deterministic per bot and differ between bots
- ✅ pass: ignore the server defaults (🤖, #6366f1) so unconfigured bots still look different
- ✅ pass: map emoji to body types and honour custom colours
- ✅ pass: render every body type at both sizes in colour and ascii
- ✅ pass: uses target_id like the server schema

**`test/unit/update.test.ts`**

- ✅ pass: stops a running reply first, then quits on a second press
- ✅ pass: clears typed input before arming quit, and disarms after 1.5 s
- ✅ pass: closes an overlay instead of quitting
- ✅ pass: moves the bot cursor, opens with enter and goes back with esc
- ✅ pass: filters with / and opens the only match
- ✅ pass: tab cycles panes; digits switch views when not typing
- ✅ pass: keeps drafts per bot
- ✅ pass: sends, records history, supports newline and history recall
- ✅ pass: restores the text when the server rejects the send (409 busy)
- ✅ pass: accepts bracketed paste as text, not keys
- ✅ pass: end jumps the transcript to the bottom once the cursor is at the end
- ✅ pass: streams deltas into the open chat and counts unread for others
- ✅ pass: pings the target bot on an agent message and shows approval badges
- ✅ pass: pins, makes primary and moves sections locally
- ✅ pass: opens the new-bot form and creates through the API
- ✅ pass: asks before deleting
- ✅ pass: opens a bot when its row is clicked and scrolls the chat with the wheel
- ✅ pass: switching to a panel view focuses the panel so its keys apply
- ✅ pass: deny from ^p, esc, `/` opens the bot filter and typed text goes into it
- ✅ pass: closing help and going back to the list leaves `/` working
- ✅ pass: closing palette and going back to the list leaves `/` working
- ✅ pass: closing approvals and going back to the list leaves `/` working
- ✅ pass: closing model settings and going back to the list leaves `/` working
- ✅ pass: closing new-bot form and going back to the list leaves `/` working
- ✅ pass: closing attach pane and going back to the list leaves `/` working
- ✅ pass: closing memory view and going back to the list leaves `/` working
- ✅ pass: an unbound alt+char acts as escape then that char
- ✅ pass: bound alt keys keep their meaning
- ✅ pass: moves with the arrow keys, tells a signed-out CLI how to sign in, and mock/decide-later work
- ✅ pass: offers installed CLIs first, disables missing ones, and sets the provider
- ✅ pass: is skipped on servers without /api/cli, when a provider is ready, and when not a first run

### Integration and e2e (main 7154853)

**`test/e2e/autostart.test.ts`**

- ✅ pass: runs the bundled server in the background, idempotently, with logs and exit codes scripts can use
- ✅ pass: says so when no server is installed (status 1, start fails, no stray process)
- ✅ pass: no server → "Starting Maestro…" → connects → picks a CLI with the arrow keys → keeps the server for next time
- ✅ pass: --no-autostart: shows the can't-reach screen and starts nothing

**`test/e2e/b2b.test.ts`**

- ✅ pass: ask: outgoing card with status and reply, ping on the target, incoming card there
- ✅ pass: ask and wait: the sender gets the answer in the same turn

**`test/e2e/identity.test.ts`**

- ✅ pass: 8 opens the identity view; e edits SOUL.md in $EDITOR and the server has it
- ✅ pass: a change on the server while editing is a conflict: Keep mine saves over it, nothing is lost silently
- ✅ pass: memory: type badges, f filters by type, t changes the type on the server
- ✅ pass: skills: the bot's own vs shared, and space switches a shared one off for this bot only
- ✅ pass: n on the bot list starts from a template
- ⏭ skip: a server without identity shows none of it

**`test/e2e/install.test.ts`**

- ✅ pass: the tarball ships only what is needed
- ✅ pass: --help and --version
- ✅ pass: non-interactive start explains itself and exits 2; bad flags exit 2
- ✅ pass: doctor fails without a server and passes with one

**`test/e2e/installer.test.ts`**

- ✅ pass: prebuilt binary archive: install, auto-start, connect, re-run, uninstall
- ✅ pass: npm tarball + server source: install with Node, auto-start, connect, uninstall

**`test/e2e/keys.test.ts`**

- ✅ pass: bots list: j/k, arrows, g/G, enter opens, esc returns
- ✅ pass: / filter narrows the list and esc clears it
- ✅ pass: send, stream and render markdown; user bubble right-aligned; history with ↑
- ✅ pass: ^j and alt+enter insert new lines; bracketed paste stays text
- ✅ pass: stop: ^c stops a running reply and says so
- ✅ pass: approvals: inline bar y approves; n denies; ^p overlay lists pending
- ✅ pass: chat focus: [ ] select blocks, enter expands a tool card, y copies (OSC 52), Y copies last reply
- ✅ pass: chat scrolling: pgup shows the more-lines indicator; end jumps down; ^u ^d g G
- ✅ pass: R retries the last message; i focuses the composer
- ✅ pass: ^r fills the composer with a run: command for the selected code block
- ✅ pass: ^o opens the pager / editor and returns cleanly
- ✅ pass: ^x attach image: asks for a path, attaches a PNG, rejects a non-image
- ✅ pass: ? help, : and ^k palette (fuzzy, runs a command), esc closes
- ✅ pass: 1–7 switch views: tasks, routines, memory (add), skills, files, settings, chat
- ✅ pass: m opens model settings: model, context window and effort (disabled on this server)
- ✅ pass: pin, primary, section, new, edit, rename and delete a bot
- ✅ pass: tab / shift-tab cycle panes, ^t cycles themes, ^g toggles the attach pane
- ✅ pass: mouse: click a bot row opens it; wheel scrolls the transcript
- ✅ pass: ^c twice quits and restores the terminal

**`test/e2e/robust.test.ts`**

- ✅ pass: server down at startup: can't-reach screen with countdown, connects by itself when the server starts
- ✅ pass: first run with no config: discovery finds nothing and shows onboarding steps; q quits cleanly
- ✅ pass: s on the can't-reach screen changes the server URL and connects
- ✅ pass: reconnect after a server kill and restart: offline label, then live again and streaming works
- ✅ pass: resize down to the minimum and below, then back
- ✅ pass: NO_COLOR: no colour escapes at all, still readable
- ✅ pass: 256 colours: palette escapes only, no truecolor
- ✅ pass: --ascii: no box drawing or block glyphs
- ✅ pass: long lines, emoji, CJK and ZWJ keep the frame aligned
- ✅ pass: Ctrl-C: clears input, then arms quit, quits on the second press and restores the terminal
- ✅ pass: a crash restores the terminal, prints where the log is and exits 70
- ✅ pass: SIGTERM restores the terminal

**`test/e2e/scale.test.ts`**

- ✅ pass: 120 bots: list renders, filter and navigation stay fast
- ✅ pass: 10,000-message transcript: opens, pages older history, scrolls smoothly

**`test/integration/server.test.ts`**

- ✅ pass: health passes the version handshake
- ✅ pass: creates, lists, renames and deletes bots
- ✅ pass: streams a reply over SSE: run_state, deltas, final message; pages history
- ✅ pass: rejects a second send while busy with 409
- ✅ pass: approval flow: request event, approve, tool finishes
- ✅ pass: stop ends a running reply
- ✅ pass: bot-to-bot: ask creates a record, cards on both sides, unread and mark-read
- ✅ pass: ask and wait returns the reply in the same turn
- ✅ pass: run settings: model override and context window via the capability check
- ✅ pass: layered run settings (chat → agent → global) when the server has /api/llm/capabilities
- ✅ pass: reconnect: server restart gives a new boot, the client gets hello again and refetches
- ✅ pass: headless app: the reducer loads everything, opens a chat and renders a streamed reply

### Older server (main d2cfd8e)

**`test/e2e/autostart.test.ts`**

- ✅ pass: runs the bundled server in the background, idempotently, with logs and exit codes scripts can use
- ✅ pass: says so when no server is installed (status 1, start fails, no stray process)
- ⏭ skip: no server → "Starting Maestro…" → connects → picks a CLI with the arrow keys → keeps the server for next time
- ✅ pass: --no-autostart: shows the can't-reach screen and starts nothing

**`test/e2e/b2b.test.ts`**

- ✅ pass: ask: outgoing card with status and reply, ping on the target, incoming card there
- ✅ pass: ask and wait: the sender gets the answer in the same turn

**`test/e2e/identity.test.ts`**

- ⏭ skip: 8 opens the identity view; e edits SOUL.md in $EDITOR and the server has it
- ⏭ skip: a change on the server while editing is a conflict: Keep mine saves over it, nothing is lost silently
- ⏭ skip: memory: type badges, f filters by type, t changes the type on the server
- ⏭ skip: skills: the bot's own vs shared, and space switches a shared one off for this bot only
- ⏭ skip: n on the bot list starts from a template
- ✅ pass: a server without identity shows none of it

**`test/e2e/install.test.ts`**

- ✅ pass: the tarball ships only what is needed
- ✅ pass: --help and --version
- ✅ pass: non-interactive start explains itself and exits 2; bad flags exit 2
- ✅ pass: doctor fails without a server and passes with one

**`test/e2e/installer.test.ts`**

- ✅ pass: prebuilt binary archive: install, auto-start, connect, re-run, uninstall
- ✅ pass: npm tarball + server source: install with Node, auto-start, connect, uninstall

**`test/e2e/keys.test.ts`**

- ✅ pass: bots list: j/k, arrows, g/G, enter opens, esc returns
- ✅ pass: / filter narrows the list and esc clears it
- ✅ pass: send, stream and render markdown; user bubble right-aligned; history with ↑
- ✅ pass: ^j and alt+enter insert new lines; bracketed paste stays text
- ✅ pass: stop: ^c stops a running reply and says so
- ✅ pass: approvals: inline bar y approves; n denies; ^p overlay lists pending
- ✅ pass: chat focus: [ ] select blocks, enter expands a tool card, y copies (OSC 52), Y copies last reply
- ✅ pass: chat scrolling: pgup shows the more-lines indicator; end jumps down; ^u ^d g G
- ✅ pass: R retries the last message; i focuses the composer
- ✅ pass: ^r fills the composer with a run: command for the selected code block
- ✅ pass: ^o opens the pager / editor and returns cleanly
- ✅ pass: ^x attach image: asks for a path, attaches a PNG, rejects a non-image
- ✅ pass: ? help, : and ^k palette (fuzzy, runs a command), esc closes
- ✅ pass: 1–7 switch views: tasks, routines, memory (add), skills, files, settings, chat
- ✅ pass: m opens model settings: model, context window and effort (disabled on this server)
- ✅ pass: pin, primary, section, new, edit, rename and delete a bot
- ✅ pass: tab / shift-tab cycle panes, ^t cycles themes, ^g toggles the attach pane
- ✅ pass: mouse: click a bot row opens it; wheel scrolls the transcript
- ✅ pass: ^c twice quits and restores the terminal

**`test/e2e/robust.test.ts`**

- ✅ pass: server down at startup: can't-reach screen with countdown, connects by itself when the server starts
- ✅ pass: first run with no config: discovery finds nothing and shows onboarding steps; q quits cleanly
- ✅ pass: s on the can't-reach screen changes the server URL and connects
- ✅ pass: reconnect after a server kill and restart: offline label, then live again and streaming works
- ✅ pass: resize down to the minimum and below, then back
- ✅ pass: NO_COLOR: no colour escapes at all, still readable
- ✅ pass: 256 colours: palette escapes only, no truecolor
- ✅ pass: --ascii: no box drawing or block glyphs
- ✅ pass: long lines, emoji, CJK and ZWJ keep the frame aligned
- ✅ pass: Ctrl-C: clears input, then arms quit, quits on the second press and restores the terminal
- ✅ pass: a crash restores the terminal, prints where the log is and exits 70
- ✅ pass: SIGTERM restores the terminal

**`test/e2e/scale.test.ts`**

- ✅ pass: 120 bots: list renders, filter and navigation stay fast
- ✅ pass: 10,000-message transcript: opens, pages older history, scrolls smoothly

**`test/integration/server.test.ts`**

- ✅ pass: health passes the version handshake
- ✅ pass: creates, lists, renames and deletes bots
- ✅ pass: streams a reply over SSE: run_state, deltas, final message; pages history
- ✅ pass: rejects a second send while busy with 409
- ✅ pass: approval flow: request event, approve, tool finishes
- ✅ pass: stop ends a running reply
- ✅ pass: bot-to-bot: ask creates a record, cards on both sides, unread and mark-read
- ✅ pass: ask and wait returns the reply in the same turn
- ✅ pass: run settings: model override and context window via the capability check
- ⏭ skip: layered run settings (chat → agent → global) when the server has /api/llm/capabilities
- ✅ pass: reconnect: server restart gives a new boot, the client gets hello again and refetches
- ✅ pass: headless app: the reducer loads everything, opens a chat and renders a streamed reply
