---
name: verify-action-ownership
description: Check that termBot pause and single-approval actions stay with their intended bot. Use after changes to pane focus, P, pending pause writes, Ctrl+P, typing, pending IDs, confirmations, resizing or Maestro request routing.
---

# Verify action ownership

An action started for bot A must not silently modify bot B. A stale row or an unfocused chat could otherwise cause the operator to resume the wrong bot or approve another bot's request.

## Run from the termBot root

```sh
node .cursor/skills/verify-action-ownership/verify.mjs --controls
```

Use the locked development dependencies (`npm ci --ignore-scripts` if missing). Verified with Node 26.13.0 and `tsx` 4.23.15. No build, service, guest, account or network is needed. `--controls` runs the bound, breaks seven isolated source variants, deletes the scratch copy, then repeats the full bound on the working tree. Omit the flag for a single pass, but not when changing this check or refreshing the sync record.

Read `current.log` and `inputs.json` in the printed `.tmp/verify-action-ownership-*` directory. Success requires exit 0 and `VERIFIED`. Each control must produce the named property failure and an unexpected PUT or POST in its own log. `restored.log` must match `current.log`. A crash, stale mutation anchor, missing witness, changed trace count or input change between snapshots is not a pass.

## What is checked

`check.ts` enumerates finite event histories and executes each from a fresh `onlineModel`. This checks actual TypeScript branches and callback captures without translating them into a second reducer. One step is one synchronous `update` key, `onEvent` notification, or window-size change followed by `reconcile`. After **every** step, the checker compares the entire list of non-GET requests at `Api.fetchImpl` with the expected method, path and JSON body. Fetch never connects or replies.

- **Pause.** The first eligible `P` must toggle only the highlighted bot in the bot list or the open bot in chat. While that request is pending, **no** subsequent `P` may send another write, even after changing bots. The checker remembers the first eligible key independently of `m.mutations`. It uses the pane and cursor before the key, not the implementation's target helper. Both directions of disagreement must occur in both layouts. In the composer `P` inserts text. An undersized window must never send a write.
- **Typing.** Arrivals, resolutions and preview cards must not take printable keys from the draft. The exact draft must survive each step with zero writes.
- **Review.** Ctrl+P explicitly selects the first row, Down the second. The expected ID comes from arrival order, never from the queue after it changes. Enter must focus that request in its bot's chat. `y` and `n` decide only that ID once. `A` requires `y` to remember for that bot only. Removing an earlier row preserves the target. Removing the target, consuming it, or hiding the list/card disarms it. An existing confirmation may survive a resize, but cannot send while hidden or after its request resolves.

## Exhaustive bounds

Each history starts online with A or B open in its main chat, the cursor on that bot and the composer focused. Only usage and approval policy are enabled. Height is 36. `resize` toggles between the initial width and 40 columns. Each request ID is unique, never reused, and belongs to the bot named by its first letter. All requests are unexpired and eligible for a single remembered decision.

1. Pause runs both initial widths (80 and 120), either A or B initially paused, and all four-step words over `Esc Down Up Tab Shift+Tab P resize`. All prefixes are checked. This gives `2 × 2 × 2 × 7⁴ = 19,208` traces.
2. Typing starts at 120 columns with an empty queue. It runs every ordered pair of letters from `yandAgYNBDP` with zero to two external events involving A1 and B1. This gives `2 × 11² × (1 + 3×3 + 9×6) = 15,488` traces.
3. Review starts at 120 columns. Deliver any ordered pair of distinct IDs from A1, B1, A2, then Ctrl+P and optionally Down. Interleave zero to two external events with each suffix: optional Enter followed by `yy`, `nn`, `Ayy`, `AAyy` or `An`. Also check `A Enter yy` in the list. This gives 46,344 traces. A suffix of length `k` has `1 + 4(k+1) + 14(k+2)(k+1)/2` schedules, counting placements before, between and after keys.

`schedules` branches on **every** enabled external event: arrive an unseen ID, resolve an arrived ID once, or resize. A resolution can follow a local decision as a server notification. `shuffle` takes the next key or the next external event until both streams are exhausted. No sampling, state merging or random seed. The three bounds are separate, not a Cartesian product. They cover 81,040 histories and 550,062 steps, not distinct states or arbitrary input sequences.

The clock is fixed and HTTP responses stay pending. Queue changes are insertions and removals in Maestro's pending order, not arbitrary sorting. `fakeCtx` does not persist focus or drafts. This does not verify restart, `/operator`, `/retry`, approval policy refresh or legacy fallback, HTTP completion or retries, expiry, reconnect snapshots, mouse or byte decoding, rendering, bulk/global actions, other request kinds, other chats, Web behavior or server persistence.

## Investigate a counterexample

Read the initial `open`, `cols`, `paused` and `trace` from the failing log. `+A1` means an `approval_request` for A1, `-A1` an `approval_resolved` for it. Compare the last step's `expected` and `actual`. For example, the broken index fallback receives A1 then B1, opens Ctrl+P, loses A1, and treats `y` as approval for B1. The correct request list for that step is empty.

The probes are short members of the full bounds. These are observed writes from **broken copies**, not findings against the working tree. All start with A open. The last key should send nothing except in `pause-owner`.

- `pause-owner`: Esc Down P resumes A instead of pausing B.
- `pause-pending`: Esc P Down P pauses B while A's resume is pending when `mutate` stops recording the outstanding write.
- `typing`: +A1 y approves A1 from a preview instead of typing.
- After `+A1 +B1 Ctrl+P`, `selection` approves B1 on `-A1 y` and `repeat` approves B1 on the second `y` in `yy`.
- From that same list, `confirm` remembers A1 after `A -A1 y`; `hidden` remembers A1 while hidden after `A resize y`. Both POST `approved: true, remember: "agent"`.

Reproduce a real mismatch with the same keys and events in the reducer. Confirm the initial conditions, ID ownership, event order, and Maestro contract below. If reachable, report the trace and retain the failed check. If the trace is impossible, explain the missing precondition and correct the generator. For an intended contract change, update the expectation, bounds, counts, controls and this record together. Do not relax the property just to pass.

## Coverage and sync

Sync base for MT-52 P7 on 2026-12-22: termBot `78e6c9e11fb0fe2a20aa9abb2af01dc1d1a9c990` **plus local edits** on `stabilize/operator-workspace`. This is not a pass on that clean commit. In particular, `pending.ts`, `ownership.ts` and `drafts.ts` are untracked. `verify.mjs` records the selected working-file Git blob IDs, status, HEAD and tool versions in each `inputs.json` and checks them again at exit.

Last full run: both passes matched, with 3,360 pause PUTs, 456 blocked pause keys and 22,344 decision POSTs per pass. All seven controls failed as expected. The former checker expected 3,816 PUTs: it incorrectly required a second write on `Esc P P` even though `togglePauseBot` now refuses it until `mutate` settles. No histories were removed. Compare new `inputs.json` entries to these blob prefixes:

- `src/state/`: model `d59ba70299f5`, usage `3ea6d0feddac`, update `2d154fb4768f`, pending `87e3061c42e0`, approvals `cb92c4e56a23`, keymap `0a815628ac1a`, editor `81e5b5b810ea`, ownership `5433e360da98`, composer `826d40223f06`, drafts `ca9f32aca53d`.
- `src/ui/`: view `bc6804c6efaf`, layout `315de0ffca79`. `src/term/input.ts` `9dda3ca4199a`, `src/api/client.ts` `503bd1842065`, `src/api/types.ts` `2b1a9e2cc195`, `src/config.ts` `867b87f351f4`, `src/localstate.ts` `5aca41dde33f`.
- `test/helpers/fixtures.ts` `415d50ef3f25`, `package-lock.json` `41be42815877`, `check.ts` `0d639755c32e`, `verify.mjs` `7d29314c38f1`.

P7 replay: `.tmp/verify-action-ownership-iF8eMk/`. The earlier `.tmp/verify-action-ownership-iEJbhR/` is a different source snapshot. The optional local draft store is absent from the fixture. The new file, setup and messaging controls do not change the pause or single-approval bindings, target IDs or request bodies in these histories. No checker or control anchor changed. Use the [paired journey](../verify-termbot/features/operator-journey.md) and [local recovery](../verify-termbot/features/local-drafts.md) checks for actual interruption and relaunch.

Covered paths and functions:

- Entry and focus: `test/helpers/fixtures.ts` (`onlineModel`, `fakeCtx`), `src/state/update.ts` (`createModel`, `update`, `key`, `act`, `cycleFocus`, `moveBot`, `openAgent`, `onEvent`, `overlayKey`, `reconcile`), `src/state/keymap.ts` (`lookup`, `lookupNotTyping`), `src/term/input.ts` (`key`, `printable`), `src/ui/view.ts` (`keyCtx`), `src/ui/layout.ts` (`layout`).
- Pause: `src/state/model.ts` (`focusedBotId`), `src/state/usage.ts` (`togglePauseBot`), `src/state/update.ts` (`mutate`, shared `pause` key), `src/api/client.ts` (`Api.setAgentPause`, `req`).
- Composer: `src/state/update.ts` (`inputKey`, `activeComposerPopup`), `src/state/composer.ts` (`detectComposerTrigger`), `src/state/drafts.ts` (`switchDraft` on opening a request), initialized with `DEFAULT_CONFIG` and `emptyLocal`.
- Typing and review: `src/state/editor.ts` (`editKey`, `insert`), `src/state/pending.ts` (`focusedCard`, `openRequests`, `selectRequest`, `syncRequests`, `requestsKey`, `cardAction`), `src/state/approvals.ts` (`onApprovalEvent`, `ready`, `decideApproval`, `confirmScope`, `consume`, `sendOne`), `src/api/client.ts` (`Api.decideWith`, `req`).
- Contract inspected at Maestro `b7ff3f57520865ca694940ef3eb806503f2361df`: `server/routes/usage.ts` passes `PUT /api/agents/:id/pause` to `setPaused` with that ID. `server/routes/approval-policy.ts` looks up `POST /api/approvals/:id/decide` by request ID and derives `remember: "agent"` from its owner. `server/approvals.ts` (`decide`, `settle`, `list`) supplies event and ordering semantics. These three files matched HEAD; the local change in `server/usage/meter.ts` (`dae8f03b7085`) affects totals, not `setPaused`. Only the client side runs.

Compare `git diff 78e6c9e11fb0fe2a20aa9abb2af01dc1d1a9c990 -- src test/helpers/fixtures.ts package-lock.json` and check `git status --short -uall` for new files. Re-read affected branches and the paired routes before trusting changed behavior. Move the sync commit forward only after confirming the checker still describes that commit and rerunning `--controls`. Use `/maintain-formal-verification-skill` if changes landed without that review.
