# Browser takeover and live view: the client side

When a bot's browser hits something only you can do (a login, a 2FA code, a captcha), Maestro pauses the
bot and asks you to take over. termBot shows that request, opens the page where you are, and can show the live
page inside the terminal so you can finish the step without leaving it.

> **Status.** The server side hasn't merged yet. termBot was built against the contract below (a proposal for
> Maestro's `docs/BROWSER.md` "Takeover") and tested against a fake server
> (`test/harness/fake-browser.ts`). The whole feature stays off until the server advertises it, so older
> servers look exactly as before. If the server ends up with different names, only `src/api/client.ts`,
> `src/state/takeover.ts` and `src/browser/protocol.ts` need changing.

## What you see

- **A card in the chat** ("✋ Needs you in the browser · in 10m"): the reason, the page URL with a lock or
  "not secure" marker, and the keys. The terminal bell rings (even with notifications off), the bot's
  pending count (⚠) goes up and its header says "⏸ waiting for you in the browser".
- **`^p`** lists takeovers beside approvals ("Waiting for you (n)").

| Key on the card | Does |
|---|---|
| `o` | Open the takeover page in your browser (`open`, `start` or `xdg-open`). Over SSH, or if that fails, shows `c` instead. |
| `h` | Ask the server to open a headed browser window on its machine (only when the server is on this machine and there is a display). |
| `v` | Live view inside termBot (below). |
| `c` | The link as text plus a QR code to scan with your phone; `y` copies it (OSC 52). A loopback link gets a warning: it only works on the server's machine. |
| `d` | Done: the bot carries on. |
| `x` | Cancel: the bot is told you declined. |
| `esc` | Later: hide the card (the request stays in `^p`). |

## Live view

`v` on the card takes control of the page; `b` on a bot with an active browser session watches it read-only
(`i` or `enter` takes control). The page fills the screen:

```
🔒 https://www.shopmart.co.uk/account/login  Sign in | ShopMart                    YOU HAVE THE PAGE
<the page>
^] termBot keys · keys, mouse and paste go to the page
```

- While you have the page, **every key, click, wheel, drag and paste goes to it**. `^]` gives termBot the keys
  back: then `d` done, `x` cancel, `^l` URL bar, `[` back, `]` forward, `r` reload, `w` give control back to
  the bot, `i`/`enter` take the page again, `q`/`esc` close the view.
- **Graphics**, best first: kitty graphics (kitty, Ghostty, WezTerm; the image is replaced in place by id),
  iTerm2 inline images, sixel (from the DA1 reply), then truecolor half blocks (`▀`), 256 colours, and ASCII
  shading without colour or Unicode. Inside tmux it uses half blocks. Force one with
  `TERMBOT_GRAPHICS=kitty|iterm|sixel|halfblock|ascii`.
- **Frames** are scaled to the pane and shown at about 10 fps. Only the newest frame is kept: older ones are
  dropped, not queued, and each one drawn is acked so the server can pace itself.
- **Mouse**: SGR mouse reports, with SGR-pixel (mode 1016) when the terminal supports it, mapped from the
  terminal to page coordinates (letterboxing and the status line accounted for).
- **Privacy**: frames, keystrokes and pasted text are never logged. The log has only connection metadata
  (opened, closed, frame counts).

## Server contract (proposal)

### Feature detection

On connect termBot reads `GET /api/health`; the feature is on when `features` contains `"browser-takeover"`.
Otherwise it tries `GET /api/capabilities` and accepts any of `{ "browserTakeover": true }`,
`{ "features": ["browser-takeover"] }` or `{ "browser": { "takeover": true } }`. `TERMBOT_TAKEOVER=1|0`
overrides both.

### Takeover object

```ts
interface Takeover {
  id: string; agentId: string; threadId?: string;
  reason: string;              // shown verbatim: what the bot needs you to do
  url: string; title?: string; // the page the bot is on
  liveUrl: string;             // the web takeover page; may be relative to the server
  shareUrl?: string;           // optional public/tunnelled link (preferred for the QR code)
  createdAt: number; expiresAt?: number;   // ms
  status: 'pending' | 'active' | 'done' | 'cancelled' | 'expired';
  headed?: boolean;            // a headed window is already open
  wsUrl?: string;              // screencast socket; default /api/browser/takeovers/:id/ws
}
```

### REST (all with `x-maestro: 1`; `x-grokbot: 1` too for servers from before the rename)

| Call | Returns |
|---|---|
| `GET /api/browser/takeovers` | pending takeovers (array, or `{ takeovers: [...] }`) |
| `POST /api/browser/takeovers/:id/done` | `{ ok: true }`; 404 when it's no longer pending |
| `POST /api/browser/takeovers/:id/cancel` | `{ ok: true }` |
| `POST /api/browser/takeovers/:id/headed` | `{ ok: true }`, or 409 `{ error }` when it can't open a window |
| `GET /api/browser/takeovers/:id/frame?format=png&width=N` | a still of the page (optional) |
| `GET /api/browser/sessions` | `[{ agentId, url, title? }]` for bots with a live browser (for `b`) |

### Events (on `/api/events`)

`takeover_request { takeover }`, `takeover_update { takeover }`, `takeover_resolved { id, status }`,
`browser_session { agentId, active, url?, title? }`. The `hello` event may carry `takeovers: Takeover[]`.

### Screencast websocket

`/api/browser/takeovers/:id/ws` (control) and `/api/agents/:id/browser/ws` (watch), same messages as the web
takeover page. A relative `wsUrl` is resolved against the server, `http` → `ws`.

Server → client (text JSON, or a binary JPEG frame using the last `meta`):

```
{ type: 'frame', data: <base64 JPEG>, seq, metadata: { deviceWidth, deviceHeight, pageScaleFactor?, offsetTop?, scrollOffsetX?, scrollOffsetY?, timestamp? } }
{ type: 'meta', seq?, metadata }            { type: 'page', url, title?, secure? }
{ type: 'status', status, reason? }         // e.g. 'done', 'cancelled', 'expired' → the view closes
```

Client → server:

```
{ type: 'hello', mode: 'watch'|'control', maxWidth, maxHeight, quality: 60, format: 'jpeg' }   // first message
{ type: 'ack', seq }                                                           // after each frame drawn
{ type: 'mouse', event: 'mousePressed'|'mouseReleased'|'mouseMoved'|'mouseWheel', x, y, button, buttons, clickCount, deltaX?, deltaY?, modifiers }
{ type: 'key', event: 'keyDown'|'keyUp', key, code, text?, windowsVirtualKeyCode, modifiers }
{ type: 'text', text }                                                         // bracketed paste
{ type: 'navigate', url }   { type: 'back' }   { type: 'forward' }   { type: 'reload' }
{ type: 'control', mode: 'watch'|'control' }
```

`mouse` and `key` are CDP `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent` parameters in page CSS pixels
(modifiers: Alt 1, Ctrl 2, Meta 4, Shift 8), so the server can pass them straight through.
