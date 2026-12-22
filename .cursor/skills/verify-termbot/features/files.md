# Transfer files and inspect chat images

## Sub-features

Upload and download arbitrary bytes in the selected bot's folder, replace only a reviewed version, and preview or save an image from the selected message.

## How to get to it (user POV)

1. Open Lumen. Press Esc, `6`, then Enter on `specimens/`. Press `u`, paste a local path, optionally Tab to change the name, and press Enter.
2. Upload different bytes under the same name. Press `n` at **Replace workspace file?**. Press Esc, then Enter to preview the file. Use `d` first with an existing local path, then a new path.
3. In Chat, focus the transcript with Shift+Tab from the composer. Select the image message with `[` or `]`, press `v` for its JPEG preview and `s` to save the original.

## Driving it with Pty

After [launch](../SKILL.md#launch), run from termBot with the matching Maestro checkout:

```sh
node --import tsx test/e2e/workspace-files.ts
./node_modules/.bin/vitest run -c vitest.config.ts --reporter=verbose test/unit/file-transfer.test.ts
```

The 80×24 PTY runs the source CLI. Require the `PASS:` line: `payload #1.bin` survives cancellation, the local sentinel is unchanged, the new download matches all nine bytes and the saved 64×32 JPEG matches its source. The focused tests separately check late reads, versioned edits and owner changes. Require actual passing cases for each.

For the compiled CLI, run the [paired storage recipe](local-drafts.md#driving-it-with-pty). Web uploads `payload #1.bin` and both clients download it. Check `download.pty.txt`, `download.aria.txt` and `stored.json` for the same bot and `00ff80c01b0d0a0001`.

## Gotchas

Preview text is not download evidence. With a second client, change the same file after the replace prompt, then press `y`. Expect **Workspace file changed**, the form still open and the other client's bytes intact. Never retry a conflict as an unconditional write. `v` need not decode PNG; `s` should still save its bytes.
