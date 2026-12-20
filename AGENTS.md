# AGENTS.md — OpenCode Tray (repo root)

This repository contains **OpenCode Tray**, a status and cost indicator linked to OpenCode. It is not the OpenCode application and does not install or configure its models.

> **Layout note**: the project used to live inside `silentnotification_opencode/`. That subfolder has been flattened into the repository root: all sources, scripts, the plugin and the GNOME extension now sit at the root level (for example `plugin/opencode-tray.js`, `src/OpencodeTray.cs`, `gnome-extension/`). This file is the single source of agent instructions; the former `silentnotification_opencode/AGENTS.md` no longer exists. All paths below are relative to the repository root.

## Definition of done (check before every final answer)

Writing the code is not the end of a task. A task is done only when:

1. The change is verified (diff/tests/installed copy) — see **Verification**.
2. Every component you changed **and that is already running** has been restarted — see **Restart**. Tests run in a separate process and do not count as a restart.
3. Your final message states what you restarted (or that nothing was running).

Never write "fixed"/"resolved" while an old copy is still running. If a restart is not possible (for example it would kill the user's session or a process you must not touch), say so explicitly and ask the user instead of silently skipping it.

## Orientation

- `plugin/opencode-tray.js`: bridge between OpenCode events and the local listener. The v2 API must export a definition with `id` and `setup(ctx)`; `server()` maintains compatibility with v1 plugins. The plugin sends state to port `47110` (override with `OPENCODE_TRAY_PORT`).
- `src/OpencodeTray.cs`: Windows tray application (icon, states, menu, TCP server).
- `install.ps1`, `uninstall.ps1`, `build.ps1`: installation, removal and compilation for Windows; `Install.cmd` / `Uninstall.cmd` are convenience wrappers.
- `gnome-extension/`: GNOME Shell extension, Python listener and cost window for Linux.
- `plasma-applet/`: KDE Plasma 6 applet (widget) for Linux; shares the listener, icons and `lib/core.js` model with GNOME (staged by `plasma-applet/tools/stage.sh`).
- `install-linux.sh`, `linux-start.sh`: installation and manual startup of the Linux variant.
- `readme.md`: requirements, installation and usage; `gnome-extension/README.md`: GNOME variant details.

## Work rules

- After changing code that is already running (tray exe, GNOME extension, Python listener, plugin), restart it before verifying: none of them hot-reloads. This is the rule most often skipped: see **Definition of done** and **Restart**.
- Before changing a component, read the relevant README and identify the source files and installation scripts.
- Keep the shared bridge (`plugin/`) separate from the platform indicators (Windows, GNOME and KDE). Do not change the HTTP protocol or the state format without updating **all** listeners.
- If you touch the plugin, verify compatibility with the actually required OpenCode API: v2 registers events and hooks via `setup(ctx)`; just adding `id` to a v1 export is not enough.
- Do not modify or remove OpenCode, providers, models, credentials or user data when the task concerns OpenCode Tray. Global installations in `~/.config/opencode/` and `~/.local/share/` are outside the repository: act there only if explicitly requested (e.g. an explicit request to update the installation).
- Do not copy or print credentials and authentication file contents. In shared logs include only relevant lines, redacting any secrets.
- Do not delete backups, untracked files or existing modifications without first identifying their origin and necessity.
- For plugin modifications, distinguish plugin loading errors from authentication or model availability problems: check server logs and the model catalog before attributing the cause.
- After changing code that is already running (tray exe, GNOME extension, Python listener, plugin), restart it before verifying: none of them hot-reloads. See **Restart** below.

## Architecture (operational details)

- **Single bridge**: `plugin/opencode-tray.js`. Exports v2 (`id`, `setup(ctx)`) with `ctx.event.subscribe()` and `ctx.tool.hook("execute.before")`; keeps `server()` for v1. Uses POST JSON to `127.0.0.1:47110` (env `OPENCODE_TRAY_PORT`). If you change the protocol/format, update all listeners (Windows + GNOME + KDE).
- **Windows tray**: `src/OpencodeTray.cs` (.NET Framework 4.x, zero external dependencies). Compiled by `build.ps1` into the destination folder; installed by `install.ps1` in `%LOCALAPPDATA%\Programs\opencode-tray`. Reads prices from `~/.cache/opencode/models.json` (same path on Linux).
- **Linux GNOME**: Python listener (`gnome-extension/listener/opencode-tray-listener.py`) listens on the same port and writes an atomic `/tmp/opencode-tray-state.json` (`os.replace`; `OPENCODE_TRAY_STATE_FILE` overrides it for tests). `extension.js` reads the file; `cost-info-window.py` opens the cost window. The plugin does NOT change between platforms.
- **Linux KDE**: Plasma 6 plasmoid `org.opencode.tray` (`plasma-applet/contents/ui/`). `main.qml` is shell-only glue (icon, popup, file IO via `Plasma5Support.DataSource` engine `executable` - QML cannot read local files with XMLHttpRequest by default); all logic lives in `contents/lib/tray.mjs` (controller) + the shared `core.mjs`. `tools/stage.sh` builds the installable package by copying `core.js` (as `core.mjs`), the icons, the listener and the cost window into it - `kpackagetool6` does not follow symlinks, so never symlink shared files into the package. `core.js` must stay runnable in the QML JS engine: no object spread, no `catch {}` without binding, no `??=`/`||=`, no `replaceAll`. Test with `bash tests/plasma/run-tests.sh`.
- **GNOME parity model**: `gnome-extension/lib/core.js` is a pure-JS port of the aggregation in `src/OpencodeTray.cs` (`ModelStat`, `SessionStat`, `Instance`, `Recompute`, `BuildCostReport`). It has no GNOME imports so Node tests can compare both platforms on the same fixtures; the KDE plasmoid imports the same file. `extension.js` must stay shell-only (icon, menu, notifications, autostart, position) and delegate state/cost logic to it. Persistent state on Linux: `~/.config/opencode-tray/cost-totals.json` and `cost-base.json` (JSON equivalents of `cost-totals.txt` / `cost-base.txt`). Keep the three implementations in sync when the protocol changes. The "Istanze opencode" list in all menus shows only live non-idle instances and no per-project money: costs stay in the top cost line and in the Cost info report.
- **GNOME test harness**: `node --test "tests/**/*.test.mjs"` runs the model tests (`tests/core.test.mjs`), the extension with mocked GNOME modules (`tests/gnome-shell.test.mjs`, mocks in `tests/mocks/gnome`), the real-listener HTTP test (`tests/listener.test.mjs`, skipped without Python 3), static extension checks and plugin end-to-end tests. `bash tests/gnome/nested-session.sh` runs the extension in a real nested GNOME Shell (Linux only; `--keep` keeps screenshot and logs). `bash tests/plasma/run-tests.sh` runs the shared model and the KDE controller in the QML engine (`qmltestrunner`, staged package). Fake payload without opencode: `python3 gnome-extension/tools/send-test-state.py attention`.
- **Extension — "Exit" (menu)**: label updated to `Esci` in `extension.js`; calls `this._ext.disable()`. It does not log out or remove global files.
- **Extension — configurable index on left**: `POSITIONS.left` uses `section: 'right', index: 0`. The index can be overridden in `settings.json` (`"index": N`) and is read by `_moveTo`, so the left position is configurable even on GNOME. After changes to `extension.js`/`lib/core.js`: restart the extension (see **Restart**).
- **Extension — fixed color (no blink)**: no flash timer is started; the icon stays a solid color (black/green/yellow/red) even in attention. The `flash` switch is kept for menu parity with Windows but has no visual effect.
- **Session state**: the plugin keeps in memory `sessionID` -> `{state, reason, pending, quotaUntil, cwd, project, activity, timer, lastModel, child}`. It groups by project folder (`cwd`). `pending` (question/permission) forces `attention` even at the end of a turn until satisfied. IMPORTANT: the `pending` guard in `setState` must allow both `attention` **and** `quota` (if it only allows `attention`, questions stop turning yellow). Home/root is never a project: the plugin does not invent `process.cwd()`, and plugin, C# tray and GNOME core all discard sessions whose folder is the home directory (sub-folders of home are real projects).
- **Purple / shell state**: `effectiveState()` derives protocol state `shell` at output time (the internal state stays `working`) while a session runs a shell command or a subagent tool, or while a child session (payload carries `parentID`, tracked in `entry.child`) is working. Severity order: idle 0, shell 1, working 2, attention 3, quota 4 - green beats purple, yellow/red win over both. Background shells outlive the turn: they are tracked in the shared bg-shell state (`globalThis`, namespaced by configDir) via the `shell.created`/`shell.exited`/`shell.deleted` events (real shapes: created carries `info.metadata.sessionID` + `info.id`; exited/deleted carry only `{"id": ...}`, resolved through the shell owner map learned at created) and via the tool part (`input.background` / `metadata.status` running -> completed); sessions with live background shells are re-seeded after a plugin reload. Purple icon: `#A855F7` on Windows, `assets/icon-shell.svg` on GNOME/KDE. Limitation: a background shell started before a plugin reload is not retroactively detected (its `shell.created` fired under the old instance); shells launched after the reload are tracked end to end.
- **Red / quota state**: when an error payload contains credit/quota wording (e.g. `provider.free-limit` 429 with `Free usage limit reached`, `AI.Error.QuotaExceeded`, `payment required`), the plugin sets `state = "quota"` (severity 4, above `attention`) and a `quotaUntil` deadline (`QUOTA_HOLD_MS` = 30s). During the hold NO other state can override red (`setState` guard + stale watchdog skip), so recovery events arriving right after the error (`session.step.started`, `step-finish`, `execution.started`) cannot make it disappear in milliseconds. `clearQuota()` is called only on a genuine new user message (`message.updated` role=user) — never on `session.inbox.*` / `execution.started`. After the hold expires normal activity resumes. Protocol value is `quota`; Windows uses `#EF4444` + a red icon, GNOME uses `assets/icon-quota.svg`. Generic timeouts stay yellow; detection depends on opencode's error wording (see `QUOTA_RE`).
- **Time tracking**: the plugin accumulates milliseconds in three buckets per session — `thinking` (model reasoning/response and read-only tools), `command` (shell tools) and `edit` (file writing tools). Time spent waiting for the user is not counted. Totals are persisted in `plugin-state.txt` (the `S` line) and sent in the `timing` field as `thinkingMs|commandMs|editMs`; both menus render it as percentages: `tempo: thinking N% - comando N% - edit N%`. A bucket with elapsed time but a rounded share of 0 is shown as `<1%` (never as `0%`). The Python GNOME listener passes the new field through unchanged.
- **Cost estimation**: only token providers `opencode` / `opencode-go`; `openrouter` ones are excluded. Free models (`-free`) are evaluated with their paid twin (e.g. `minimax-m3.1-flash-free` -> `minimax-m3`). Prices are reloaded when `~/.cache/opencode/models.json` updates.
- **Tier modelli toggle (GNOME + KDE)**: menu switch ON = free OpenCode tier (`routing/active -> opencode`), OFF = OpenRouter (`routing/active -> openrouter`). Shared pure helpers (`tierFromLink`, `nextTier`, `tierLabel`) live in `core.js`. It reads `~/.config/opencode/routing/active` and switches through `~/.local/bin/oc-tier <next>` when executable (symlink + `opencode reload`), else flips the symlink and runs `opencode reload`; disabled/no-op when the routing layout is missing. The tray never edits model lists or providers.
- **Installation**: requires opencode already installed (`https://opencode.ai/v2/install`). The plugin is copied to `~/.config/opencode/plugins/`; **after installing, restart opencode** (plugins are loaded once at startup). No admin rights required (`HKCU`, `%LOCALAPPDATA%`, `~/.local/share/`).
- **Key Windows commands**: `powershell -ExecutionPolicy Bypass -File build.ps1`; `powershell -ExecutionPolicy Bypass -File install.ps1 -Port 47110 -NoStartWithWindows -NoPlugin -Force`. **Linux commands**: `bash install-linux.sh` (auto-detects the session; `--desktop gnome|kde|both` forces a frontend, copies the extension and/or installs the plasmoid with `kpackagetool6`, installs the plugin to `~/.config/opencode/plugins/`, creates settings; keeps existing settings unless `--force`; `--uninstall [--keep-plugin] [--keep-settings]`); `bash linux-start.sh` (starts the listener on the configured port, enables the frontend of the running session). For a manual GNOME reload: `Alt+F2 r` on X11; on Wayland disconnect/reconnect. For KDE: `kquitapp6 plasmashell` then `kstart plasmashell`.
- **Plugin backup**: `plugin/opencode-tray.js.bak` exists; do not delete it without verifying its origin.
- **Port/heartbeat**: the plugin sends a POST every `HEARTBEAT_MS` (4000); the Windows listener handles timeout with `heartbeatTimeoutSec` (default 25s). If the tray is not running the POST fails and is ignored.

## Verification

- For documentation or script changes, check the diff and use `git diff --check`.
- For plugin changes, verify syntax, loading in the OpenCode server and event reception before declaring a runtime error resolved.
- For Linux variant changes, check consistency between the installer, the listener and the frontend directories (GNOME extension and/or KDE plasmoid), then run `node --test "tests/**/*.test.mjs"` and, for KDE changes, `bash tests/plasma/run-tests.sh`. The nested GNOME test (`bash tests/gnome/nested-session.sh`) needs a Linux desktop and is the only check of the real GNOME shell APIs; `main.qml` needs a real plasmashell to load.
- After an installation update, verify the process is running, the installed plugin matches `plugin/opencode-tray.js`, and the installed executable is newer than `src/OpencodeTray.cs`.
- Do not install or remove global software as part of a *normal* repository change — only when explicitly requested.

## Restart

**Rule: after every change, restart the component you changed.** The tests run the code in separate processes and say nothing about the copy already running: tray exe, plugin, GNOME extension and Python listener all read their code once at startup and never reload it by themselves. Running `node --test "tests/**/*.test.mjs"` is not a restart.

| Changed component | Restart | Verify the running copy |
| --- | --- | --- |
| Windows tray exe (`src/OpencodeTray.cs`) | `powershell -ExecutionPolicy Bypass -File build.ps1`, then `Stop-Process -Name OpencodeTray -ErrorAction SilentlyContinue`, then start `dist\OpencodeTray.exe` (or rerun `install.ps1`) | tray icon/menu visible; exe newer than the source |
| Plugin (`plugin/opencode-tray.js`) | `opencode service restart` (plugins load once at startup) | plugin version line in `plugin-versions.log` |
| GNOME extension (`gnome-extension/extension.js`, `lib/core.js`, assets) | `gnome-extensions disable opencode-tray@local` then `gnome-extensions enable opencode-tray@local` | `gnome-extensions info opencode-tray@local` |
| KDE plasmoid (`plasma-applet/`, staged `core.mjs`/icons/listener) | reinstall (`bash install-linux.sh`, `--upgrade` inside), then `kquitapp6 plasmashell` + `kstart plasmashell` | widget visible in panel and reacting to state changes |
| Python listener (`gnome-extension/listener/opencode-tray-listener.py`) | `pkill -f opencode-tray-listener.py; bash linux-start.sh` (or `python3 gnome-extension/listener/opencode-tray-listener.py`) | `/tmp/opencode-tray-listener.log`, state file updates |

Notes:
- A rebuilt exe is not picked up while the old `OpencodeTray.exe` process is running; on Windows it can also be locked, so stop it before rebuilding if the build fails.
- `opencode service restart` restarts the server that hosts this conversation: if that would interrupt the user, run it as the last action and tell them, or ask first.
- On X11 `Alt+F2` + `r` also reloads GNOME; on Wayland disconnect/reconnect if the indicator does not update.
- If GNOME still does not update, check the state with `gnome-extensions info opencode-tray@local`; if the status is active but the indicator does not update, disconnect and reconnect the GNOME session.
