# termBot test plan: every feature and where it is tested

Suites: **U** unit/snapshot (`test/unit`), **I** integration against a real server (`test/integration`),
**E** pty end-to-end with the real binary (`test/e2e`). Results: [TEST-REPORT.md](TEST-REPORT.md).

| Area | Feature | Tests |
|---|---|---|
| Rendering | Cell frame, wide chars, emoji/CJK/ZWJ, diff renderer = full redraw (fuzz, Unicode 11 and 6) | U term; E robust (emoji/CJK alignment) |
| | Truecolor / 256 / 16 / no colour, synchronized output, OSC 8 links | U term; E robust (NO_COLOR, 256) |
| | Themes navy/light/contrast, `^t`, `--ascii` | U render (ascii+mono); E keys (`^t`), robust (`--ascii`) |
| Layout | Two panes, pinned grid, sections, unread, previews, footer hints | U render snapshots; E keys |
| | Chat header, separator, tab strip, "↓ N more lines", compact header on narrow terminals | U render; E keys, robust (resize) |
| | Narrow one-pane, too-small screen, resize back | U render; E robust |
| Connection | Discovery, can't-reach, first run, `s` server URL saved, `r` retry | U state; E robust |
| | Handshake, version check, SSE resume, reconnect after restart (new boot id) | I server; E robust |
| | Offline draft kept, crash exit 70 with log, SIGTERM and `^c ^c` restore the terminal | E robust, keys |
| Bots | Navigation (keys, grid ←→), `/` filter, open | U update; E keys |
| | New, edit, rename, delete; pin, primary `*`, sections `s` | U update; I server (CRUD); E keys |
| Chat | Send, stream, history ↑↓, `^j`/`M-enter`/paste newlines, `^c` stop, 409 busy | U update; I server; E keys |
| | Markdown, code highlighting, tool cards (expand, status, timing), day separators | U text, render; E keys |
| | Select blocks `[ ]`, copy `y Y` (OSC 52), `^r` run code, `^o` pager/editor, `R` retry, `^x` attach | U update; E keys |
| | Scrolling (pgup/pgdn, `^u ^d`, `g` loads older, `G`/`end`) | U update; E keys, scale |
| Approvals | Inline bar `y n esc`, `^p` overlay for all bots, badges | U update; I server; E keys |
| Bot-to-bot | Outgoing card, status, reply (expandable), incoming card, ping, ask and wait | U text, render; I server; E b2b |
| Run settings | Model / context / effort menu (`m`, `M-m`, palette), header values | U runsettings; I server; E keys |
| | Capability detection: old server (disabled + reason), main (per-model context), layered (chat › bot › server, scope toggle) | U runsettings; I server (both servers) |
| | CLI providers in the model picker, not-installed disabled with install hint | U runsettings; screenshot `model-picker-layered.png` |
| Overlays | Palette `^k`/`:`, help `?`, forms, confirm, picker; closing returns focus (all overlays) | U update, render; E keys |
| Input | Keys, mouse (click, wheel), bracketed paste, ESC vs alt (stale ESC, glued ESC) | U term, update; E keys |
| Views | 1–7 tasks, routines, memory (add), skills, files, settings; attach pane `^g` | U update, render; E keys |
| Config | Flags, env (TERMBOT_* and old names), config migration and corruption, state.json, legacy dirs | U state |
| Logging | JSON lines, rotation, redaction, mode 0600 | U state |
| Doctor | Server down (exit 1), server up (exit 0) | E install |
| Packaging | `npm pack` contents, global install, `--help`, `--version`, non-TTY exit 2, bad flag exit 2 | E install |
| Performance | 120 bots, 10,000 messages (p95 < 50 ms, open < 5 s) | E scale; U render (memo) |
