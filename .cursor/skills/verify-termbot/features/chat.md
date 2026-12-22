# Send a message

A user opens a bot and submits one draft. The bot replies in the same conversation.

## Sub-features

- `chat-type` types a greeting in Main chat.
- `chat-paste` inserts text without sending it.
- `chat-send` submits exactly once.

## How to get to it (user POV)

Highlight **Grok** and press Enter. In **Message Grok**, type or paste a greeting. Press Enter to send it.

## Driving it with Pty

Preconditions:

- The doctor shows one bot with no messages.

- **Type.** Run `./.cursor/skills/verify-termbot/verify.ts chat`. Check the run-specific text in `draft.txt`.
- **Paste.** Run `./.cursor/skills/verify-termbot/verify.ts chats`. The driver uses `KEYS.paste` in a side chat. Neither typing nor pasting may write a message until Enter.
- **Proof.** Match the user line and the `▎` quote in `after.txt`. Check that `stored.json` contains exactly the user and assistant messages for the intended bot.

## Gotchas

The sidebar preview alone does not prove the transcript updated. Long sentences wrap across rows. Match the short, unique quoted text. The response can appear before the server stores the final message.
