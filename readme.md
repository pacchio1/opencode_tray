# opencode-tray

Icon in the **Windows notification area** (the hidden icon tray, the arrow `^`
at the bottom right) that shows at a glance what opencode is doing.

| OpenCode status | Icon | Color |
| --- | --- | --- |
| working (model or tool running) | `O` with broken square | **green** |
| shell command or subagent still running | `O` with broken square | **purple** |
| needs your response (question, permission, error, retry) | `O` with broken square | **yellow** |
| opencode credits exhausted (free usage limit reached) | `O` with broken square | **red** |
| finished writing, waiting for your next message | `O` with broken square | **black** |

The "strange" component inside the `O` is a square with interrupted outline.

**Stealth by default**: no popup, no sound, no animation, no window.
The signal is **only the icon color**. Other options are activated from the menu.

---

## Requirements

- Windows 10 / 11 (uses only .NET Framework 4.x, already present on every Windows)
- opencode installed with the official script:
  ```sh
  curl -fsSL https://opencode.ai/v2/install | bash
  ```
  (the plugin is copied to `~/.config/opencode/plugins/`)
- No administrator rights required: everything in `HKCU` and `%LOCALAPPDATA%`
- **Linux (GNOME)**: Shell extension + Python listener; requires `python3`, `gnome-extensions` and active GNOME session
- **Linux (KDE)**: Plasma 6 applet + Python listener; requires `python3`, `kpackagetool6` (package `plasma-workspace`) and active KDE session

## Installation

Double-click `Install.cmd`, or:

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1
```

Useful options:

```powershell
# change port or disable auto-start
powershell -ExecutionPolicy Bypass -File install.ps1 -Port 47110 -NoStartWithWindows

# install only the app, without the opencode plugin
powershell -ExecutionPolicy Bypass -File install.ps1 -NoPlugin

# reset settings to defaults
powershell -ExecutionPolicy Bypass -File install.ps1 -Force
```

The installer:

1. compiles `OpencodeTray.exe` (source in `src/`, no external dependency);
2. installs it in `%LOCALAPPDATA%\Programs\opencode-tray`;
3. writes settings to `%APPDATA%\opencode-tray\settings.json`;
4. creates the Start menu shortcut and (optional) the auto-start shortcut;
5. registers the entry in **Programs and Features** (with uninstaller);
6. installs plugin `opencode-tray.js` to `~/.config/opencode/plugins/`;
7. starts the app.

> **After installation restart opencode**: configuration, like all plugins, is loaded
> once at startup.

## Linux Installation (GNOME and KDE)

The tray component on Linux is a **GNOME Shell extension** (indicator in the panel) or a
**KDE Plasma 6 applet** (widget in the panel) + a **Python listener** that listens to the
same HTTP POST from plugin `opencode-tray.js`.
The JS plugin does not change: it is the same `plugin/opencode-tray.js` used on Windows.
Both frontends share the model in `gnome-extension/lib/core.js` and the settings/cost files
in `~/.config/opencode-tray/`, so they can even swap without losing totals.

### Quick commands

```bash
# from this folder (the desktop is auto-detected from the session)
bash install-linux.sh
# force a frontend:
bash install-linux.sh --desktop kde    # or gnome, or both
```

The script:

1. copies `gnome-extension/` to `~/.local/share/gnome-shell/extensions/opencode-tray@local/`
   (GNOME) and/or installs the plasmoid `org.opencode.tray` with `kpackagetool6`
   (KDE; the shared model, icons and listener are staged from the GNOME port);
2. copies `plugin/opencode-tray.js` to `~/.config/opencode/plugins/` (if present);
3. writes `~/.config/opencode-tray/settings.json` (port `47110`, default like Windows);
4. creates autostart file `~/.config/autostart/opencode-tray.desktop`;
5. starts listener in background (`python3 listener/opencode-tray-listener.py`);
6. enables the GNOME extension (if `gnome-extensions` is available). On KDE, add the
   **OpenCode Tray** widget to the panel (right-click the panel → *Add Widgets*).

Then on GNOME **reload GNOME Shell** (`Alt+F2` → `r` on X11; on Wayland disconnect / reconnect) and activate
the extension from **GNOME Tweaks / Extensions** (or `gsettings`). On KDE the widget appears
as soon as it is added to the panel.

### Restart / manual start

```bash
bash linux-start.sh
```

This checks if the listener is already on `47110`; if not it starts it (`nohup`) and enables
the frontend of the running session. To disable instead:

```bash
# GNOME
gnome-extensions disable opencode-tray@local
# or remove the extension folder:
rm -rf ~/.local/share/gnome-shell/extensions/opencode-tray@local

# KDE: remove the widget from the panel, then optionally the package:
kpackagetool6 --type Plasma/Applet --remove org.opencode.tray
```

### Linux paths

| Component | Path |
| --- | --- |
| GNOME Extension | `~/.local/share/gnome-shell/extensions/opencode-tray@local/` |
| KDE Plasmoid | `~/.local/share/plasma/plasmoids/org.opencode.tray/` |
| Listener | `.../listener/opencode-tray-listener.py` |
| Atomic state (tmp) | `/tmp/opencode-tray-state.json` |
| opencode Plugin | `~/.config/opencode/plugins/opencode-tray.js` |
| Settings | `~/.config/opencode-tray/settings.json` |
| Cost totals | `~/.config/opencode-tray/cost-totals.json` |
| Cost baseline | `~/.config/opencode-tray/cost-base.json` |
| Cost report | `~/.config/opencode-tray/cost-report.txt` |
| Tray log | `~/.config/opencode-tray/tray.log` |
| Listener log | `/tmp/opencode-tray-listener.log` |

For details on indicator index (left of clock) or cost window,
see `gnome-extension/README.md`; for the KDE widget see `plasma-applet/README.md`.

The GNOME and KDE ports use the same model as the Windows tray (states, cost deltas,
reset baseline, persistence and cost report), in `gnome-extension/lib/core.js` (KDE imports
it as `core.mjs` in the staged package).
A fake state can be sent without opencode:

```bash
python3 ~/.local/share/gnome-shell/extensions/opencode-tray@local/tools/send-test-state.py attention
```

Verification (Node part runs on any platform, nested GNOME session and KDE QML tests on Linux):

```bash
node --test "tests/**/*.test.mjs"
bash tests/gnome/nested-session.sh
bash tests/plasma/run-tests.sh
```

Windows: all checks with one command (Node tests, C# tray tests, end-to-end smoke on the
running tray - it saves/restores your cost data and restarts the tray):

```powershell
powershell -ExecutionPolicy Bypass -File smoke.ps1
# or skip the tray part:
powershell -ExecutionPolicy Bypass -File smoke.ps1 -SkipTray
```

The C# tray tests compile `src/OpencodeTray.cs` with a test entry point (no changes to
the production code): `powershell -ExecutionPolicy Bypass -File tests/csharp/run-tests.ps1`.
A pre-commit hook (syntax, Node tests, C# tests) is installed with
`git config core.hooksPath hooks`.

## Usage

**Windows**: the icon is in the hidden icon tray. If you don't see it, drag it out from
the `^` arrow at the bottom right to pin it in the bar (Windows remembers).

**Linux**: the indicator is in the panel. On GNOME (default right, `index: 4`; choose
left / center / right from the menu, and `index` in `settings.json` overrides the
position). If it doesn't appear after `Alt+F2 r`, check that the extension is active
(GNOME Tweaks / Extensions) and that the listener is running (`ps aux | grep listener`).
On KDE the widget sits wherever you drag it in the panel; if it does not appear, add
**OpenCode Tray** from *Add Widgets* and check the listener as above.
- **Left click** on the icon = menu (status, costs, projects, toggle, exit).
- The menu and states are the same as Windows (black / green / yellow); the cost window
opens with `cost-info-window.py` (see `gnome-extension/README.md` and `plasma-applet/README.md`).
- **Double click** on the icon = menu:

| Item | Effect |
| --- | --- |
| status: … | current status + number of active opencode instances |
| opencode: ca. …$ | cost estimate (how much you would pay if the model were not free) |
| tempo: thinking / comando / edit | cumulative time of the model, shell commands and file edits |
| OpenCode instances (N) | only open projects that are running (working, waiting, credits exhausted); per-project cost is shown only in Cost info |
| Reset cost count | resets cost counting (estimate restarts from zero) |
| Cost info (model - token) | window with estimate per project/model and weekly projection |
| Notification popup | **disabled** by default; when active a "attention" balloon appears |
| Warning sound | **disabled** by default |
| Blinking icon when waiting | **disabled** by default; when active blinks yellow for 7 seconds (Windows; on GNOME the colour is fixed) |
| Start with Windows / session | creates/removes the Startup shortcut (Windows) or the autostart `.desktop` entry (Linux) |
| Open opencode config / installation / tray config | opens folders |
| Exit | closes app |

### Working time

The `tempo: ...` menu line shows, as percentages, how the working time (kept across opencode restarts) was split:

- **thinking**: the model reasoning/writing its response (and read-only tools);
- **comando**: commands executed in the shell;
- **edit**: file modifications.

A category that took some time but rounds to less than one percent is shown as `<1%` instead of `0%`. Time spent waiting for your answer is not counted.

### Cost estimation

- The estimate answers a single question: **how much would I pay if the model were not free**.
- Free models (e.g. `minimax-m3.1-flash-free`) are evaluated with the price list of the
  closest paid twin (e.g. `minimax-m3`): the window always shows
  `price of <model>` when the estimate does not use the model's own price list.
- Prices are read from opencode's local registry (`~/.cache/opencode/models.json`)
  and reloaded when opencode updates it.
- **Only opencode provider tokens enter the estimate** (`opencode`, `opencode-go`):
  tokens passed by **openrouter** (or other providers) are excluded, because they have a
  different price list.
- The "Cost info" window shows, for each project, tokens and cost per model, today's/7-day total
  and a **weekly and monthly projection** calculated on the observed daily average.
- Costs are attributed to **session** (not process): each opencode session is followed separately
  and tokens are summed per project, so two opencode on the same project are not counted twice
  and a closed opencode does not erase the total.
- The **home folder is not a project**: if opencode is launched from your home directory, that
  session is not listed as an instance named after your user. Sub-folders of home are regular
  projects and are shown normally.

Settings can also be written manually in
`%APPDATA%\opencode-tray\settings.json` (Windows) or `~/.config/opencode-tray/settings.json` (Linux):

```json
{
  "port": 47110,
  "balloon": false,
  "sound": false,
  "flash": false,
  "heartbeatTimeoutSec": 25,
  "startWithWindows": true
}
```

`heartbeatTimeoutSec` is how long the icon stays colored after the last opencode signal:
when timeout expires (opencode closed) the icon turns black.

## Uninstallation

Double-click `Uninstall.cmd`, or:

- **Programs and Features** → *Opencode Tray* → *Uninstall*
- or from the installation folder:

```powershell
powershell -ExecutionPolicy Bypass -File uninstall.ps1
```

Process, shortcuts (Start and Startup), registry entry, installation folder, settings and
opencode plugin are removed. To keep something:

```powershell
powershell -ExecutionPolicy Bypass -File uninstall.ps1 -KeepPlugin -KeepSettings
```

After uninstallation **restart opencode**, otherwise the plugin stays loaded in the
current session (and sends only failed POSTs, ignored).

### Linux Uninstallation

```bash
# disable/remove the frontends (installed ones) and remove listener/autostart
rm -rf ~/.local/share/gnome-shell/extensions/opencode-tray@local
kpackagetool6 --type Plasma/Applet --remove org.opencode.tray 2>/dev/null || true
rm -rf ~/.local/share/plasma/plasmoids/org.opencode.tray
rm -rf ~/.config/autostart/opencode-tray.desktop
# option: also remove plugin and settings
rm -rf ~/.config/opencode/plugins/opencode-tray.js
rm -rf ~/.config/opencode-tray
# kill listener if still active
kill $(pgrep -f 'opencode-tray-listener.py') 2>/dev/null || true
# or simply:
bash install-linux.sh --uninstall
```

Then reload GNOME Shell (`Alt+F2 r`) if you want to remove the indicator immediately.

## How it works

```
opencode  --(events)-->  opencode-tray.js plugin
                             |
                             |  HTTP POST http://127.0.0.1:47110/state
                             |  { state, reason, cost, models, sessions, pid, project, cwd, ts }
                             v
                      OpencodeTray.exe  --(icon + color)-->  notification area
```

- The plugin listens to session events (`session.status`, `session.idle`,
  `message.updated`, `message.part.updated`, `permission.updated`, `permission.replied`,
  `session.error`, `session.created/deleted`) and hooks `tool.execute.*` / `permission.ask`.
  It keeps a state per session and sends the most "urgent" one.
- The plugin sends one line per **session** (`sessions`): id, project, folder, status,
  activity (tool running), 24h/7d cost and tokens per model. The tray groups by
  project and calculates totals as difference from last received value: if opencode restarts,
  total never goes backward.
- **Purple means background work still running**: while a shell command or a subagent
  tool is executing (or a subagent child session is still working), the icon is purple
  instead of green. Purple beats green across sessions, but yellow (your action needed)
  and red (credits exhausted) still win over it.
- **Yellow is an open request, not a "I finished"**: it stays on until the question, permission
  or error has been satisfied. If opencode has simply finished writing and is waiting for the
  next message, the icon stays **black**; yellow turns on only when your action is really needed.
- **Red means out of credits**: when opencode reports `Free usage limit reached` /
  `QuotaExceeded` (HTTP 429, "Free limit reached"), the icon turns red and stays red for at
  least 30 seconds — recovery/retry events arriving right after the error cannot hide it.
  Sending a new message clears it immediately; after the 30 seconds normal activity resumes.
  Generic timeouts and connection errors remain yellow.
- Every 4 seconds the plugin sends a heartbeat: it tells the tray app that opencode is alive.
  If heartbeats disappear (opencode closed) for `heartbeatTimeoutSec`, the icon turns black.
- The tray app is a minimal TCP server on `127.0.0.1` (no `HttpListener`, so no URL ACL and no admin)
  and a single instance (mutex).
- If there are multiple opencode open, the icon shows the worst state and the menu shows how
  many instances are connected.

### Project structure

```
opencode_tray/
├── Install.cmd / Uninstall.cmd     convenient wrappers
├── install.ps1                     Windows installer
├── uninstall.ps1                   Windows uninstaller (also copied to install folder)
├── build.ps1                       build (csc.exe of .NET Framework)
├── install-linux.sh                Linux installer (GNOME and/or KDE, --uninstall supported)
├── linux-start.sh                  manual listener + frontend start
├── plugin/opencode-tray.js          opencode plugin (same on Windows and Linux)
├── src/OpencodeTray.cs             Windows tray app: icon, states, menu, server
├── gnome-extension/
│   ├── extension.js                GNOME Shell indicator, menu, alerts, autostart
│   ├── lib/core.js                 shared model: sessions, costs, report
│   ├── listener/                   Python HTTP listener (state file)
│   ├── tools/send-test-state.py    fake payload for testing
│   └── cost-info-window.py         cost report window
├── plasma-applet/
│   ├── metadata.json               KDE Plasma 6 widget (org.opencode.tray)
│   ├── contents/ui/                plasmoid glue: icon, popup, file IO
│   ├── contents/lib/tray.mjs       KDE controller (settings, freshness, commands)
│   └── tools/stage.sh              builds the installable package (shared model/icons/listener)
├── tests/                          Node harness + mocked GNOME + nested session + KDE QML
├── dist/                           compiled executable (build.ps1)
├── AGENTS.md                       instructions for coding agents
└── readme.md                       this file
```

Log: `%APPDATA%\opencode-tray\tray.log` (state changes and connections/disconnections).

### State files (why costs don't get lost)

| File | Content | Pruning |
| --- | --- | --- |
| `%APPDATA%\opencode-tray\plugin-state.txt` | opencode sessions, tokens and costs per model, hourly baskets, already counted steps | sessions > 45 days, baskets > 31 days, steps > 14 days |
| `%APPDATA%\opencode-tray\cost-base.txt` | reset bases for "Reset cost count" | manual (rewritten on each reset) |
| `%APPDATA%\opencode-tray\cost-totals.txt` | tray totals per project/model and last cumulative values per session | rewritten at every state update |

The plugin saves `plugin-state.txt` every 20 seconds (atomic write) and reads it back
at startup: **restarting opencode does NOT reset the total to zero** and already counted
steps are not counted twice. The tray app saves reset bases and, in `cost-totals.txt`,
the accumulated totals and the last cumulative values received: restarting the tray does
not lose the estimate and does not count the same tokens twice.

On Linux the tray (GNOME extension) keeps the same data in JSON:
`~/.config/opencode-tray/cost-totals.json` and `cost-base.json`, written by
`gnome-extension/lib/core.js`.

Models with no paid twin in the registry (e.g. `iceman-free`) have no price from opencode;
the plugin estimates their cost from token counts using built-in rates
(`ESTIMATED_RATES` in `plugin/opencode-tray.js`; legacy fallback in `src/OpencodeTray.cs`;
the report marks them with `(costo stimato)`). OpenRouter tokens are excluded.

## Diagnostics

```powershell
# process and port
Get-Process OpencodeTray
Get-NetTCPConnection -LocalPort 47110 -State Listen

# current state
Get-Content $env:APPDATA\opencode-tray\tray.log -Tail 20

# test icons without opencode (attention for 15 seconds)
& "$env:LOCALAPPDATA\Programs\opencode-tray\OpencodeTray.exe" --test-attention
```

If the port is occupied by another instance the app reports it in log and tooltip
(`port 47110 occupied`): to change it, modify `port` in `settings.json` **and** the
`OPENCODE_TRAY_PORT` environment variable of the process running opencode.

## Notes / known issues

- **Plugin must be reloaded**: after every change to `opencode-tray.js` restart opencode.
- **Antivirus**: some products (e.g. Sophos Intercept X) block the executable right after
  compilation. For this `build.ps1` does not use `/optimize+` and checks that the file is
  readable; if it stays blocked, add the installation folder to exclusions.
- **Windows popup**: if in future you activate the balloon and it doesn't appear, check
  *Settings → System → Notifications*.
- **Multiple instances**: the tray app allows only one (mutex `Local\OpencodeTray.SingleInstance`).

## Quick diagnostics

```powershell
# open cost window without going through menu
& "$env:LOCALAPPDATA\Programs\opencode-tray\OpencodeTray.exe" --show-costs

# open icon menu
& "$env:LOCALAPPDATA\Programs\opencode-tray\OpencodeTray.exe" --show-menu
```
