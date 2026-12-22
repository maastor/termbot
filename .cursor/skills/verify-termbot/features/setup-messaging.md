# First-run setup and peer messaging

## Sub-features

Choose Mock, schedule one daily brief, revisit setup, manage a peer group, allow a sender without granting chat access and change one global messaging limit.

## How to get to it (user POV)

1. In a fresh profile choose **Mock**, then **Set up now**. Tab through the fields. Set UTC, a new bot name, time and prompt. Choose the Assistant template, review the bot and time, then press `y`.
2. Use Ctrl+K → **Bot messaging settings** on the new bot. Set **Accept messages** to `chosen` with nobody selected. Confirm with `y`.
3. Open Grok. Use Ctrl+K → **Peer groups**, `n`, a name and Space to select the new bot. Enter reviews, `y` saves. Enter on the group drafts `ask @reviewers: `; add text and press Enter to send.
4. Review the rejection. Use Ctrl+K → **Bot connections**, `y` then `y` for that sender and recipient. Send a new request via `@all`. Review **Global messaging limits** and **Run setup again** separately in Ctrl+K.

## Driving it with Pty

After [launch](../SKILL.md#launch), run from termBot:

```sh
node --import tsx test/e2e/setup-messaging.ts
./node_modules/.bin/vitest run -c vitest.config.ts --reporter=verbose test/unit/onboarding-brief.test.ts test/unit/messaging-controls.test.ts test/unit/update.test.ts
```

Require `Passed: 80x24 Mock setup` from the source CLI. The driver reads `/api/onboarding`, `/api/routines`, `/api/agent-messages`, `/api/agent-connections`, the recipient's messaging policy and the global settings. Require one enabled daily brief, one rejected message with no replay, one new reply and only the reviewed limit changed. The focused tests also cover stale confirmations and installed/missing CLI choices using fixtures.

## Gotchas

The Assistant template's disabled weekday brief is not a second enabled routine. A connection permits future messages, not transcript access. Change the reviewed hop limit in Web before pressing `y`: expect **Limit changed**, a refresh and no overwrite. Reset and completion require separate confirmations. Leave the brief time blank on the second pass to avoid another routine.
