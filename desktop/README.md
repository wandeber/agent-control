# Agent Control for macOS and Windows

The desktop app combines native Tauri 2 windows and menus with the office scene,
conversations, run inspector and settings from the local console.

Download the [latest desktop release](https://github.com/wandeber/agent-control/releases/latest).
On Apple Silicon with macOS 14 or later, open the DMG and drag Agent Control
to Applications. The app is ad hoc signed and has not been notarized by Apple.
On Windows x64, use the per-user installer. It is unsigned. Your operating
system may warn or block installation.

## Windows x64 preview

Run the per-user `*-setup.exe` installer. The default destination is
`%LOCALAPPDATA%\Agent Control`. The app uses Microsoft Edge WebView2. The
installer can download its bootstrapper if needed. Local builds are unsigned.
Node, SQLite and the console are bundled. No development tools are required
to open the installed app. Closing the main window hides it. Click the tray
icon or launch Agent Control again to bring it back. Right-click the tray
icon for navigation and **Quit Agent Control**.

The desktop shell, service and Windows runtime are built from the same
sources as macOS. The Windows target is x64. Native WebView2, tray, IPC,
microphone and harness behavior still require validation on a Windows machine.

## Build and open

Use Rust stable, Git, pnpm 11 and a native Node version matching the target
architecture. The automated builds use Node 22.24.0. On macOS use Xcode and
macOS 14 or newer. On Windows use the x64 MSVC Rust toolchain, Visual Studio
C++ build tools, a Windows SDK and WebView2. See the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).
Run these commands from the repository root.

```sh
pnpm --dir mcp/agent-control install --frozen-lockfile
pnpm --dir web install --frozen-lockfile
pnpm --dir desktop install --frozen-lockfile
pnpm --dir desktop build
```

The output is under `desktop/src-tauri/target/release/bundle/`. On macOS,
open `macos/Agent Control.app` (ad hoc signed). On Windows, run the installer
under `nsis/`. For a debug build use `pnpm --dir desktop build:debug` and
look under `target/debug/bundle/` instead. Neither build publishes or
installs the app. Each compiles the service and web export, stages the
pinned production dependencies, checks Node and exercises SQLite. It leaves
the plugin's `web-runtime` export alone. A Next.js server is unnecessary.

The [Desktop workflow](../.github/workflows/desktop.yml) builds each target
natively. It checks the installed app on Windows and the app mounted from
the DMG on macOS using `node desktop/scripts/check-app.mjs <path>`. Supply
the installed directory or the `.app`. Quit any other Windows instance first.
The check uses a temporary profile, separate ports and a test database. It
requires the webview to acknowledge Building, Conversations and reload via MCP.

## Publish a desktop release

Pull requests affecting the app and manual workflow runs produce test
artifacts only. To publish, update the desktop version in `package.json`,
`src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, refresh the package
entry in `src-tauri/Cargo.lock`, and commit the changes. From the tested
commit, run `git push origin HEAD:release`.

Only a push to `release` can publish. Both native builds and their smoke
tests must pass. One job uploads the two installers to a draft for the
exact commit, checks the uploaded SHA-256 digests, then publishes
`version-X.Y.Z`. Rerun a failed job on the same commit to finish its draft.
Published tags are never reused. The workflow uses the built-in GitHub
Actions token. It does not publish to TestFlight.

## Find a view

The sidebar, **Go** menu and status icon share these destinations.
On Windows substitute Ctrl for ⌘ and Shift for ⇧ in the navigation shortcuts.

| Shortcut | View | What is available |
| --- | --- | --- |
| ⌘1 / ⇧⌘1 | Building / Offices | Companies, departments, project selection, assignments, sessions and history, usage, new chat |
| ⌘2 | Conversations | Channel and thread navigation, individual chats, replies and dictation where available |
| ⌘3 | Activity | Managed and external sessions, status and history |
| ⌘4 | Subagents | Subagent activity and relationships |
| ⌘5 | Full Console | Runs, graphs, messages, events, artifacts and approvals |
| ⌘6 | Flows | Flow catalog, routes, steps, instructions, relations and definitions |
| ⌘7 | Agents | Saved definitions, harnesses, models, capabilities and configuration |
| ⌘8 | Usage | Account limits, token counts, API estimates and filters across clients |

Use the sidebar button to switch between labels and an icon-only rail.
Narrow windows collapse the sidebar automatically. The button then sits in
the main toolbar, beside the native window controls on macOS. Drag empty
space in the macOS office toolbar or sidebar to move the window. Windows
keeps its native title bar above the toolbar. Detached chats retain their
system title bar.

Click a character to open its conversation. Open an individual thread in a
separate window to keep it visible while navigating the main window. ⌘R reloads
the current window and can discard unsent drafts. ⌘W hides the main window or
closes a detached chat on macOS. ⌘0 shows the main window. Quitting from the
status menu or using ⌘Q on macOS stops the bundled service and can interrupt
assignments it owns.

For [dictation](../README.md#chat-and-dictation), allow microphone access when
prompted. Built-in dictation uses Qwen3-ASR on Apple silicon or multilingual
Whisper Base on the Windows x64 CPU. Both require `uv`, FFmpeg 6.1+ on PATH
and a one-time download. Windows also needs the Visual C++ x64 Redistributable.
A local transcription endpoint is optional.

## Windows connections

- The default state directory is `%USERPROFILE%\.agent-control`. Point
  clients at the same profile to share state. Windows and WSL have distinct
  profiles, paths and local transports.
- Use native `codex.exe` and `opencode.exe` executables on PATH or set
  `AGENT_CONTROL_CODEX_CLI_BIN` and `AGENT_CONTROL_OPENCODE_BIN` to their
  absolute paths. Batch launchers are not executed. Access to an existing
  Codex control socket requires a Codex build with the app-server proxy.
  External CLI threads remain read-only when the writer cannot be verified.
- OpenChamber uses its existing loopback server and the configured
  `AGENT_CONTROL_OPENCHAMBER_PORT`. Agent Control does not install these clients.
- Pi session discovery is read-only. Running Pi needs the macOS sandbox.
  Features requiring POSIX-only credential storage, including native bridges
  and action claims, remain unavailable on Windows.
- To connect a local MCP client over stdio, set its command to the installed
  `node.exe` and its single argument to the absolute path of
  `control\mcp\agent-control\dist\index.js` under that installation.
  Keep the existing caller identity and permissions. The Windows installer
  leaves other applications' settings and PATH unchanged.

## Coexistence with the browser and MCP

The app starts its own loopback UI and API on `localhost:3776` and
`localhost:3777`. To override them, launch the executable with distinct
`AGENT_CONTROL_DESKTOP_PORT` and `AGENT_CONTROL_DESKTOP_API_PORT` values.
If a port is busy the app waits. It restarts its own service on failure and
keeps open pages mounted during reconnection.

Use the same Agent Control home and database for all clients that should share
state. The desktop controller handles explicit actions and streams snapshots.
It leaves startup recovery, background wakeups and periodic agent polling to
the primary runtime. Keep that runtime running for unattended work.

The main window registers with the same user- and database-scoped console
broker as the browser. Detached chats do not receive remote navigation.
Windows uses named pipes with per-registration keys protected by Windows
DPAPI for the current user. This requires Windows PowerShell. If registration
fails, remote navigation is unavailable. The broker has no TCP fallback.
The [Office commands](../skills/agent-office/SKILL.md#control-the-open-console)
accept an optional `console` value of `desktop` or `browser`. Without it the
broker uses a single focused or visible console. Hidden windows are ineligible.
Only `applied` confirms that the target acknowledged the change.

If the plugin predates the commands or the selector, update its runtime and
reconnect MCP to refresh tool discovery. A local Codex operator thread can
also use the built checkout directly.

```sh
node skills/agent-office/scripts/office.mjs navigate building --console desktop
node skills/agent-office/scripts/office.mjs reload --console desktop
```
