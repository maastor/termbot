# grokbot-tui: design

A terminal client for [local-grokbot](../local-grokbot). It owns no assistant logic: every agent,
message, tool call, approval, task, routine, memory, skill, file and setting lives on the server and is
read and changed through its HTTP API and `/api/events` stream. The TUI keeps only view state and a few
client-only preferences (pins, sections, last-read marks, input history).

## 1. Stack, and why

| Option | Verdict |
| --- | --- |
| **TypeScript + own cell renderer (chosen)** | Same language and toolchain as the server (Node 22.13+, tsc, vitest). Wire types mirror `web/src/types.ts`. A cell buffer gives exact control over what the mockup needs and Ink makes awkward: text inside borders (`enter send · ^j new line`), half-block truecolor sprites, double-width emoji, a 1-col vertical rule. Diff flushing writes only changed cells, so streaming tokens costs a few hundred bytes per frame. |
| TypeScript + Ink | Familiar React model, but Yoga layout + full-tree reconciliation per token, borders can't carry titles, and wide-char/half-block placement fights the layout engine. Virtualising a 10k-line transcript means fighting `<Static>`. |
| Go + Bubble Tea | Excellent runtime and a single static binary, but a second language and a second set of wire types for one person to maintain. The single-binary goal is met instead with Node SEA (see Packaging). |

Architecture is Elm-style (the Bubble Tea shape, in TypeScript):

```
 stdin bytes ─► term/input.ts (parse keys, paste, mouse, focus) ─► Msg
 SSE events  ─► api/events.ts (reconnect + Last-Event-ID replay)  ─► Msg
 API results ─► effects                                            ─► Msg
                       Msg ─► state/update.ts (the only mutator of Model) ─► Effect[]
                     Model ─► ui/view.ts (pure) ─► Frame (cells) ─► term/output.ts (diff) ─► stdout
```

- `Model` (state/model.ts) has one owner: the runtime (app.ts). `update()` is the only code that changes it.
- Views are pure functions `(Model, Size) → Frame`; snapshot tests render frames to plain text.
- Effects (`api`, `copy`, `editor`, `notify`, `persist`, `quit`) are data-ish objects the runtime executes;
  results come back as `Msg`s. No view code talks to the network.
- Rendering is scheduled (coalesced to ≤ 60 fps); deltas never block input.

## 2. Server contract used

| Need | Endpoint |
| --- | --- |
| Handshake / version | `GET /api/health` → `{ ok, version, schemaVersion, provider, model }` (min supported server 0.1.0) |
| Agents | `GET/POST /api/agents`, `PATCH/DELETE /api/agents/:id` |
| Transcript | `GET /api/agents/:id/messages/page?limit=&before=` (envelope with `hasMore`, `oldestId`) |
| Send / stop / clear | `POST /api/agents/:id/messages`, `POST /api/agents/:id/stop`, `DELETE /api/agents/:id/messages` |
| Approvals | `GET /api/approvals`, `POST /api/approvals/:id {approved}` |
| Panels | `/api/tasks`, `/api/routines` (+`/run`), `/api/memory`, `/api/skills`, `/api/workspace`, `/api/files`, `/api/settings`, `/api/providers` |
| Live | `GET /api/events` SSE: `hello`, `reset`, `message`, `message_updated`, `message_deleted`, `delta`, `run_state`, `approval_*`, `task`, `routine*`, `agents_changed`, `memory_changed` |
| Agent messaging (optional) | Rendered when the server advertises it (capability check), see §9 |

Every request sends `x-grokbot: 1` and, for bodies, `content-type: application/json`. Node's fetch sends no
`Origin`, and `Host` is the URL host, so the server's Host/Origin checks pass for `localhost` and IP literals.

## 3. Client-only state (`~/.config/grokbot-tui/`)

- `config.json` — server URL, theme, notify, avatars style, update check. Versioned (`"version": 1`) with migrations.
- `state.json` — per-server (keyed by URL): `pins[]`, `primary`, `sections{agentId: name}`, `sectionOrder[]`,
  `lastRead{agentId: ms}`, input `history[]` (last 200, never secrets typed into masked prompts).
Why local: the server has no notion of pins, sections or unread; these are per-person view preferences,
and keeping them out of the server keeps the server untouched. Defaults: no pins → the first 4 agents are
shown in the grid; no sections → one section "Agents".

Unread = assistant replies newer than `lastRead[agent]` (counted from the latest page; shown as `20+` past the page).

## 4. Layout

```
╭──────────────────────────────────────────────────────────────────────────────────────────────╮
│ Grok Bot                     9 unread │ ▟█▙  Shopping                            ● connected   │
│ [big sprite][big sprite][big sprite]  │ ──────────────────────────────────────────────────── │
│  Shopping★   Research…    Writer      │ Shopping 12:40 PM                                     │
│ PERSONAL ORGANIZATION                 │ markdown…                                             │
│ ▗▖ Calendar                  9:47 AM  │                               12:42 PM You            │
│ ▝▘ preview…                        •  │                           ▐ user bubble ▌             │
│ RESEARCH …                            │ ↓ 51 more lines · end to jump down                    │
│                                       │ ╭ Message Shopping ─────────── enter send · ^j new line ╮ │
│                                       │ ╰──────────────────────────────────────────────────────╯ │
│ esc bots · ^g attach pane · ^r run code · ^o editor · ^k commands · ? help                    │
╰──────────────────────────────────────────────────────────────────────────────────────────────╯
```

- Left pane width: 34–48 cols (≈ 32% of width). Right pane takes the rest. Optional attach pane (^g) takes 40% of the right pane.
- `< 100` cols: single pane; `esc` toggles bots ↔ chat. `< 50×14`: a "terminal too small" screen.

## 5. Focus model and keymap

Focus is one of `bots`, `chat` (transcript), `input`. Overlays (help, palette, approvals, dialogs) take
all keys while open; `esc` closes the top one. Footer hints are derived from the same keymap table the
help overlay lists, so they can't drift.

| Context | Key | Action |
| --- | --- | --- |
| global | `^c` | stop the running reply in the open chat; otherwise "press ^c again to quit" (1.5 s) |
| global | `^k`, `:` (not typing) | command palette (every action below is also there) |
| global | `?` (not typing) | full keymap overlay |
| global | `^a` | approvals overlay (all pending, all agents) |
| global | `tab` / `shift-tab` | cycle focus bots → chat → input |
| global | `^g` | toggle the **attach pane** (tool output + tasks of this agent) |
| global | `^t` | toggle dark / light theme |
| global | `1`–`7` (not typing) | chat, tasks, routines, memory, skills, files, settings |
| bots | `↑↓ jk`, `←→ hl` (grid) | move |
| bots | `enter` | open chat, focus input |
| bots | `/` | filter bots by name/title (type, `enter` keep, `esc` clear) |
| bots | `g`/`G`, `home`/`end` | first / last |
| bots | `n` `r` `x` | new / rename / delete (confirm) agent |
| bots | `p` `*` `s` | pin/unpin, set primary ★, move to section |
| chat | `↑↓ jk`, `pgup/pgdn`, `^u/^d` | scroll |
| chat | `g`/`G`, `home`/`end` | top (loads older pages) / bottom |
| chat | `[` `]` | select previous / next block (message, tool card, code block) |
| chat | `enter` / `space` | expand / collapse selected tool card |
| chat | `y` / `Y` | copy selected block / last reply (OSC 52) |
| chat | `^r` | run selected code block through the agent's shell tool (needs approval as usual) |
| chat | `^o` | open the selected block in `$PAGER` (`less -R`) |
| input | `enter` | send |
| input | `^j`, `alt-enter` | new line |
| input | `↑↓` on first/last line | input history |
| input | `^o` | edit the message in `$EDITOR` |
| input | `^f` | attach an image (path prompt; png/jpg/gif/webp ≤ 8 MB) |
| input | `^a ^e ^w ^u ^k`, `alt-←→` | line editing |
| input | `/clear /retry /copy /stop /attach <path> /theme` | slash commands |
| approval bar | `y` / `n` / `esc` | approve / deny / later (bar appears when the open chat has a pending approval) |

Mouse (SGR 1006): wheel scrolls the pane under the pointer; click selects a bot / focuses a pane.

### Decisions on the mockup's footer
- **`^g` attach pane**: a third pane attached to the chat showing what the agent is *doing* — the selected
  (or latest) tool call's full arguments and output, then this agent's background tasks. It answers
  "what did that command print?" without expanding cards inline.
- **`^r` run code**: sends `run: <code>` (shell) or a `python3 - <<'EOF'` / `node -` wrapper to the open
  agent. Execution goes through the server's shell tool and its approval policy; the TUI never runs code
  locally. The message is visible in the transcript, so nothing is hidden.
- **`^o`**: `$EDITOR` for composing in the input; `$PAGER` for a selected block in the transcript.

## 6. Rendering details

- Colour depth: `NO_COLOR`/`--no-color` → none; `COLORTERM=truecolor|24bit` → 24-bit; `*256color` → 256; else 16.
  All colours are hex in the theme and downgraded once in the output layer.
- Themes: `navy` (default, mockup), `light`, `high-contrast`. `NO_COLOR` uses bold/inverse/underline only.
- Pixel avatars: deterministic from `agent.id` (+ emoji, + `agent.color` as hue when set). 6 body types
  (blob, mushroom, ghost, cat, robot, slime), palettes with highlight/shadow/outline, eyes, cheeks, spots,
  antenna. 12×12 sprite → 12×6 cells with `▀▄`; small 4×4 → 4×2 cells. 16-colour: nearest ANSI. No colour
  or `--ascii`: shaded ASCII (`@%#*+=-`).
- Markdown: `marked` lexer → styled spans → wrapping. Headings, bold/italic/strike, lists (nested, ordered,
  tasks), quotes, tables, hr, inline code, fenced code with highlight.js colours and a language label,
  links underlined + OSC 8 hyperlinks (disabled under tmux without passthrough / `--no-links`).
- Width: graphemes via `Intl.Segmenter`, width via `string-width`; wide cells occupy 2 cells, never split.
- Transcript virtualisation: each message renders to lines once per (id, content length, width, expanded,
  theme) and is cached; the viewport slices lines. Older pages load on scroll to top.
- Output: alternate screen, hidden cursor (real cursor placed in the input), synchronised output
  (`CSI ?2026`), bracketed paste, focus reporting, SGR mouse. Everything is restored on exit, on signals and
  on uncaught errors (and the error is printed after restore and logged).

## 7. Connection lifecycle

1. Resolve the server URL: `--server` > `GROKBOT_URL` > config > discovery (try `127.0.0.1:7777..7787`, the
   range `PORT=auto` uses). First run with nothing found → onboarding screen explaining how to start the server.
2. `GET /api/health` handshake; refuse with a clear message if the server is not local-grokbot or too old.
3. Load agents, approvals, previews; open SSE. Header shows `● connected`, `◌ reconnecting (n)`, `✕ offline`.
4. SSE drops → backoff 0.5 s → 8 s with `Last-Event-ID`. `hello.replay = exact` → nothing to do;
   `catchup`/`reset`/new `bootId` → refetch agents, approvals, the open thread and previews.
5. Offline mode: the last-loaded data stays browsable read-only; writes are refused with a toast.

## 8. Robustness

Ctrl-C double-press, SIGTERM/SIGHUP cleanup, resize (SIGWINCH) re-layout, min size screen, long lines
hard-wrapped, control characters in server text replaced (a reply can't inject escape sequences),
log file `~/.local/state/grokbot-tui/tui.log` (no message content, no keys; rotated at 1 MB).

## 9. Agent-to-agent messages (capability-gated)

When the server exposes agent messaging (detected by `GET /api/agent-messages` answering 200, or messages
with `meta.kind === 'agent_message'`), messages between agents render as a distinct card: sender's small
sprite, `from → to`, status (`sent`, `delivered`, `replied`, `failed`), the body, and a collapsible reply.
Incoming ones ping the target bot (unread dot + count). Without the capability nothing changes.
