# Choose where a bot runs tools

Open the bot you want to change. In the command palette, choose **Assign computer to this bot**.
The picker shows the current target. Select a different one, press Enter, check the bot and destination, then press `y`.
Press `n` or Esc to cancel. termBot reads the assignment back before reporting success.

**This machine** means the Maestro server's host, not necessarily the terminal's machine. Unassigned bots use it by default.
The target applies across that bot's chats to Maestro's shell, file tools, `run_code` and supported browser.
Files do not move when you change targets. The model, Maestro process and other tools do not move into a VM.
Coding CLIs still run on the host. Maestro requests read-only mode and requires its MCP bridge for assigned bots.
Only bridged computer tools reach the guest. Choose an API model if you do not want a local CLI.

## Add a computer
Choose **Computers** in the command palette. Select the feature switch and press Enter to enable it. Press `n` to add a target.

- **Docker / Podman** and **Apple Container** create managed containers on first start. Set the CLI to `podman` for Podman.
- **Cua** connects to an existing computer-server URL. For a cloud target, supply its container name and masked API key. For an existing Lume VM, enter its name and server port instead. Maestro can start or stop that VM but does not create it. The browser tool does not support Cua.
- **SSH** needs a reachable host, user and saved key. Maestro cannot start or stop it.

Use Tab to move between fields and Enter to save. Press `a` to choose the open bot's target.
Press Enter on a computer for details, `e` to edit, `s` for available power and status actions, or `t` to test.
Test can start a target, run a command and write a temporary file. Reset wipes a container and its volume for all bots using it.
Move every bot before deleting a computer with `d`. Removing a Cua or SSH connection leaves the machine intact.

## If the target is unavailable
On current Maestro servers, disabling Computers keeps assignments and blocks assigned bots. Failed tools do not retry on the host.
Re-enable Computers or explicitly choose **This machine**, even while disabled. Wait for running or queued work to finish before switching.
If a target changes while the picker is open or a save cannot be verified, reconnect and reopen the picker before sending work.

Older Maestro servers can list assignments separately but may move bots to the host when disabled and cannot reject concurrent edits.
Update Maestro for these server-side checks.
