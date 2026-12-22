# Transfer files and inspect chat images

## Workspace files

Select a bot and press `6` outside the message box. **Files** uses that bot's workspace, which can be shared with other bots. Press `Enter` to open a folder or preview a file. Press `h` to go up.

- **Upload**: Press `u` and enter a local file path. To change the workspace name, press `Tab` and enter a name. Press `Enter` to upload up to 10 MiB. If a preview is open, the file goes into its parent folder.
- **Download**: Select or open a file and press `d`. Enter a new local path and press `Enter`. termBot saves the original bytes, even if the preview shows only part of the file. The download limit is 200 MiB.
- **Edit text**: Press `e` to use `$EDITOR`. If the original changed, choose a new name to keep your edit.

termBot never replaces a local file. If an upload conflicts with a workspace file, press `n` to keep the file and return to the form. Press `y` to replace only the version that caused the conflict. If the file changes, disappears, or moves to a different workspace, the replacement fails. The upload form keeps your paths. For a text edit, **Save edit as new file** keeps your draft.

Web and termBot send the version back to Maestro, which checks the bot, workspace, path and file contents just before writing. If two operators replace the same version in one Maestro process, the first change wins. This does not lock out other processes, shell commands or older clients that request an unconditional overwrite.

On older Maestro servers, or when the existing file exceeds 200 MiB, choose a new name instead. Neither client retries a failed replacement as an unconditional write.

`Esc` cancels a pending read. It cannot undo a write that has already started.

## Chat images

1. From the message box, press `Shift+Tab` to focus the transcript.
2. Press `[` or `]` to select the message or browser screenshot card.
3. Press `v` to inspect the image. If the message has multiple images, choose one and press `Enter`.
4. Press `s` to save the original image to a new local path.

`v` toggles a JPEG preview. For PNG, GIF, WebP, or a JPEG that termBot cannot preview, save the file to inspect it locally. termBot accepts Maestro image attachments and inline image data up to 10 MiB. It does not fetch external image links.
