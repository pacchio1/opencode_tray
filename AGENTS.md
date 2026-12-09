# AGENTS.md — OpenCode Tray (repo root)

This repository contains **OpenCode Tray**, a status and cost indicator linked to OpenCode. It is not the OpenCode application and does not install or configure its models.

> **Layout note**: the project used to live inside `silentnotification_opencode/`. That subfolder has been flattened into the repository root: all sources, scripts, the plugin and the GNOME extension now sit at the root level (for example `plugin/opencode-tray.js`, `src/OpencodeTray.cs`, `gnome-extension/`). This file is the single source of agent instructions; the former `silentnotification_opencode/AGENTS.md` no longer exists. All paths below are relative to the repository root.

## Orientation

- `plugin/opencode-tray.js`: bridge between OpenCode events and the local listener. The v2 API must export a definition with `id` and `setup(ctx)`; `server()` maintains compatibility with v1 plugins. The plugin sends state to port `47110` (override with `OPENCODE_TRAY_PORT`).
- `src/OpencodeTray.cs`: Windows tray application (icon, states, menu, TCP server).
- `install.ps1`, `uninstall.ps1`, `build.ps1`: installation, removal and compilation for Windows; `Install.cmd` / `Uninstall.cmd` are convenience wrappers.
- `gnome-extension/`: GNOME Shell extension, Python listener and cost window for Linux.
- `install-linux.sh`, `linux-start.sh`: installation and manual startup of the Linux variant.
- `readme.md`: requirements, installation and usage; `gnome-extension/README.md`: GNOME variant details.

## Work rules

- Before changing a component, read the relevant README and identify the source files and installation scripts.
- Keep the shared bridge (`plugin/`) separate from the two platform indicators (Windows and GNOME). Do not change the HTTP protocol or the state format without updating **both** listeners.
- If you touch the plugin, verify compatibility with the actually required OpenCode API: v2 registers events and hooks via `setup(ctx)`; just adding `id` to a v1 export is not enough.
- Do not modify or remove OpenCode, providers, models, credentials or user data when the task concerns OpenCode Tray. Global installations in `~/.config/opencode/` and `~/.local/share/` are outside the repository: act there only if explicitly requested (e.g. an explicit request to update the installation).
- Do not copy or print credentials and authentication file contents. In shared logs include only relevant lines, redacting any secrets.
- Do not delete backups, untracked files or existing modifications without first identifying their origin and necessity.
- For plugin modifications, distinguish plugin loading errors from authentication or model availability problems: check server logs and the model catalog before attributing the cause.
- After changing code that is already running (tray exe, GNOME extension, Python listener, plugin), restart it before verifying: none of them hot-reloads. See **Restart** below.

## Architecture (operational details)

- **Single bridge**: `plugin/opencode-tray.js`. Exports v2 (`id`, `setup(ctx)`) with `ctx.event.subscribe()` and `ctx.tool.hook("execute.before")`; keeps `server()` for v1. Uses POST JSON to `127.0.0.1:47110` (env `OPENCODE_TRAY_PORT`). If you change the protocol/format, update both listeners (Windows + GNOME).
- **Windows tray**: `src/OpencodeTray.cs` (.NET Framework 4.x, zero external dependencies). Compiled by `build.ps1` into the destination folder; installed by `install.ps1` in `%LOCALAPPDATA%\Programs\opencode-tray`. Reads prices from `~/.cache/opencode/models.json` (same path on Linux).
- **Linux GNOME**: Python listener (`gnome-extension/listener/opencode-tray-listener.py`) listens on the same port and writes an atomic `/tmp/opencode-tray-state.json` (`os.replace`; `OPENCODE_TRAY_STATE_FILE` overrides it for tests). `extension.js` reads the file; `cost-info-window.py` opens the cost window. The plugin does NOT change between platforms.
- **GNOME parity model**: `gnome-extension/lib/core.js` is a pure-JS port of the aggregation in `src/OpencodeTray.cs` (`ModelStat`, `SessionStat`, `Instance`, `Recompute`, `BuildCostReport`). It has no GNOME imports so Node tests can compare both platforms on the same fixtures. `extension.js` must stay shell-only (icon, menu, notifications, autostart, position) and delegate state/cost logic to it. Persistent state on Linux: `~/.config/opencode-tray/cost-totals.json` and `cost-base.json` (JSON equivalents of `cost-totals.txt` / `cost-base.txt`). Keep the two implementations in sync when the protocol changes. The "Istanze opencode" list in both menus shows only live non-idle instances and no per-project money: costs stay in the top cost line and in the Cost info report.
- **GNOME test harness**: `node --test "tests/**/*.test.mjs"` runs the model tests (`tests/core.test.mjs`), the extension with mocked GNOME modules (`tests/gnome-shell.test.mjs`, mocks in `tests/mocks/gnome`), the real-listener HTTP test (`tests/listener.test.mjs`, skipped without Python 3), static extension checks and plugin end-to-end tests. `bash tests/gnome/nested-session.sh` runs the extension in a real nested GNOME Shell (Linux only; `--keep` keeps screenshot and logs). Fake payload without opencode: `python3 gnome-extension/tools/send-test-state.py attention`.
- **Extension — "Exit" (menu)**: label updated to `Esci` in `extension.js`; calls `this._ext.disable()`. It does not log out or remove global files.
- **Extension — configurable index on left**: `POSITIONS.left` uses `section: 'right', index: 0`. The index can be overridden in `settings.json` (`"index": N`) and is read by `_moveTo`, so the left position is configurable even on GNOME. After changes to `extension.js`/`lib/core.js`: restart the extension (see **Restart**).
- **Extension — fixed color (no blink)**: no flash timer is started; the icon stays a solid color (black/green/yellow/red) even in attention. The `flash` switch is kept for menu parity with Windows but has no visual effect.
- **Session state**: the plugin keeps in memory `sessionID` -> `{state, reason, pending, quotaUntil, cwd, project, activity, timer, lastModel}`. It groups by project folder (`cwd`). `pending` (question/permission) forces `attention` even at the end of a turn until satisfied. IMPORTANT: the `pending` guard in `setState` must allow both `attention` **and** `quota` (if it only allows `attention`, questions stop turning yellow). Home/root is never a project: the plugin does not invent `process.cwd()`, and plugin, C# tray and GNOME core all discard sessions whose folder is the home directory (sub-folders of home are real projects).
- **Red / quota state**: when an error payload contains credit/quota wording (e.g. `provider.free-limit` 429 with `Free usage limit reached`, `AI.Error.QuotaExceeded`, `payment required`), the plugin sets `state = "quota"` (severity 3, above `attention`) and a `quotaUntil` deadline (`QUOTA_HOLD_MS` = 30s). During the hold NO other state can override red (`setState` guard + stale watchdog skip), so recovery events arriving right after the error (`session.step.started`, `step-finish`, `execution.started`) cannot make it disappear in milliseconds. `clearQuota()` is called only on a genuine new user message (`message.updated` role=user) — never on `session.inbox.*` / `execution.started`. After the hold expires normal activity resumes. Protocol value is `quota`; Windows uses `#EF4444` + a red icon, GNOME uses `assets/icon-quota.svg`. Generic timeouts stay yellow; detection depends on opencode's error wording (see `QUOTA_RE`).
- **Time tracking**: the plugin accumulates milliseconds in three buckets per session — `thinking` (model reasoning/response and read-only tools), `command` (shell tools) and `edit` (file writing tools). Time spent waiting for the user is not counted. Totals are persisted in `plugin-state.txt` (the `S` line) and sent in the `timing` field as `thinkingMs|commandMs|editMs`; both menus render it as percentages: `tempo: thinking N% - comando N% - edit N%`. A bucket with elapsed time but a rounded share of 0 is shown as `<1%` (never as `0%`). The Python GNOME listener passes the new field through unchanged.
- **Cost estimation**: only token providers `opencode` / `opencode-go`; `openrouter` ones are excluded. Free models (`-free`) are evaluated with their paid twin (e.g. `minimax-m3.1-flash-free` -> `minimax-m3`). Prices are reloaded when `~/.cache/opencode/models.json` updates.
- **Installation**: requires opencode already installed (`https://opencode.ai/v2/install`). The plugin is copied to `~/.config/opencode/plugins/`; **after installing, restart opencode** (plugins are loaded once at startup). No admin rights required (`HKCU`, `%LOCALAPPDATA%`, `~/.local/share/`).
- **Key Windows commands**: `powershell -ExecutionPolicy Bypass -File build.ps1`; `powershell -ExecutionPolicy Bypass -File install.ps1 -Port 47110 -NoStartWithWindows -NoPlugin -Force`. **Linux commands**: `bash install-linux.sh` (copies the extension, installs the plugin to `~/.config/opencode/plugins/`, creates settings; keeps existing settings unless `--force`; `--uninstall [--keep-plugin] [--keep-settings]`); `bash linux-start.sh` (starts the listener on the configured port, enables the GNOME extension). For a manual reload: `Alt+F2 r` on X11; on Wayland disconnect/reconnect.
- **Plugin backup**: `plugin/opencode-tray.js.bak` exists; do not delete it without verifying its origin.
- **Port/heartbeat**: the plugin sends a POST every `HEARTBEAT_MS` (4000); the Windows listener handles timeout with `heartbeatTimeoutSec` (default 25s). If the tray is not running the POST fails and is ignored.

## Verification

- For documentation or script changes, check the diff and use `git diff --check`.
- For plugin changes, verify syntax, loading in the OpenCode server and event reception before declaring a runtime error resolved.
- For Linux variant changes, check consistency between the installer, the listener and the GNOME extension directory, then run `node --test "tests/**/*.test.mjs"`. The nested GNOME test (`bash tests/gnome/nested-session.sh`) needs a Linux desktop and is the only check of the real shell APIs.
- After an installation update, verify the process is running, the installed plugin matches `plugin/opencode-tray.js`, and the installed executable is newer than `src/OpencodeTray.cs`.
- Do not install or remove global software as part of a *normal* repository change — only when explicitly requested.

## Restart

**Rule: after every change, restart the component you changed.** The tests run the code in separate processes and say nothing about the copy already running: tray exe, plugin, GNOME extension and Python listener all read their code once at startup and never reload it by themselves. Running `node --test "tests/**/*.test.mjs"` is not a restart.

- **Windows tray exe**: rebuild with `powershell -ExecutionPolicy Bypass -File build.ps1`, close the running `OpencodeTray.exe` (tray icon -> Esci, or stop the process) and start the new `dist\OpencodeTray.exe` (or rerun `install.ps1`). A rebuilt exe is not picked up while the old process is running.
- **Plugin (`plugin/opencode-tray.js`)**: `opencode service restart`. Plugins are loaded once at startup: without this, OpenCode keeps running the old in-memory version.
- **GNOME extension (`gnome-extension/extension.js`, `lib/core.js`, assets)**: `gnome-extensions disable opencode-tray@local` then `gnome-extensions enable opencode-tray@local`. On X11 `Alt+F2` + `r` also works; on Wayland disconnect/reconnect the GNOME session if the indicator does not update.
- **Python listener (`gnome-extension/listener/opencode-tray-listener.py`)**: stop the running listener process and start it again (`bash linux-start.sh`, or `python3 gnome-extension/listener/opencode-tray-listener.py`); `extension.js` keeps reading the state file, so only the listener needs the restart.

After the restart, verify the running copy, not just the source: check the tray icon/menu, `gnome-extensions info opencode-tray@local`, or the plugin version line in `plugin-versions.log`. If GNOME still does not update, check the state with `gnome-extensions info opencode-tray@local`; on Wayland, if the status is active but the indicator does not update, disconnect and reconnect to the GNOME session.
