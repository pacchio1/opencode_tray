# opencode-tray

Tray indicator that shows what OpenCode is doing, at a glance.
Stealth by default: no popup, sound or animation — only the icon color.

| Color | Meaning |
| --- | --- |
| 🟢 Green | working (model or tool running) |
| 🟣 Purple | shell command or subagent still running |
| 🟡 Yellow | needs you: question, permission, error or retry |
| 🔴 Red | credits exhausted (`Free usage limit reached`) |
| ⚫ Black | finished, waiting for your next message (or OpenCode closed) |

Priority when several sessions are open: red > yellow > green > purple > black.
Purple shows only while no main model is working.

## Requirements

- OpenCode installed: `curl -fsSL https://opencode.ai/v2/install | bash`
- Windows 10/11 (.NET Framework 4.x, built-in) — no admin rights needed
- Linux GNOME: `python3` + `gnome-extensions`
- Linux KDE Plasma 6: `python3` + `kpackagetool6`

## Install

**Windows** (double-click `Install.cmd`, or):

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1
# options: -Port 47110 · -NoStartWithWindows · -NoPlugin · -Force (reset settings)
```

Installs to `%LOCALAPPDATA%\Programs\opencode-tray`, settings in
`%APPDATA%\opencode-tray\settings.json`, plugin in `~/.config/opencode/plugins/`.

**Linux** (GNOME extension and/or KDE widget; desktop is auto-detected):

```bash
bash install-linux.sh                    # auto-detect
bash install-linux.sh --desktop kde      # or: gnome | both
bash linux-start.sh                      # manual start / restart listener
```

Copies the plugin to `~/.config/opencode/plugins/`, settings to
`~/.config/opencode-tray/settings.json` (port `47110`), creates autostart,
starts the Python listener. Then reload GNOME (`Alt+F2` → `r` on X11;
disconnect/reconnect on Wayland) or add the **OpenCode Tray** widget on KDE.

> ⚠️ After installing (or changing the plugin) **restart OpenCode**: plugins load once at startup.

## Usage

Left-click the icon for the menu:

| Item | What it does |
| --- | --- |
| `status: …` | current state + number of active instances |
| `opencode: ca. …$` | estimated cost (what you would pay if the model were not free) |
| `tempo: …` | share of time: thinking / shell commands / edits (waiting time excluded; tiny slices show `<1%`) |
| `OpenCode instances (N)` | live non-idle projects only, with the active routing bucket (`search/info`, `coding`, `code review`) of their live sessions; per-project cost is in Cost info |
| `Reset cost count` | restart cost counting from zero |
| `Cost info` | window: cost per project/model, today/7-day totals, weekly/monthly projection |
| `Tier modelli: …` | toggles OpenCode routing between free OpenCode (`opencode`) and OpenRouter (`openrouter`), via `~/.config/opencode/routing/active`; disabled if the routing layout is missing |
| `Modelli per slot: …` | usage share of `search/info`, `coding`, `code review` from the local OpenCode history (tokens, all history); submenu per bucket with the active model per tier and the 2 most used models (free / OpenRouter); clicking one writes `~/.config/opencode/routing/<tier>/<slot>` and runs `opencode reload` (GNOME/KDE; Windows shows no row yet) |
| `Notification popup` / `Warning sound` / `Blinking icon` | off by default |
| `Start with Windows/session` | toggle autostart |
| `Open … config` | opens config/install folders |
| `Exit` / `Esci` | closes the indicator (does not log out) |

On Windows the icon sits in the hidden-icons tray (`^` arrow) — drag it out to pin it.
On GNOME it can be placed left/center/right from the menu (`index` in
`settings.json` overrides it). Details: `gnome-extension/README.md`,
`plasma-applet/README.md`.

### Settings

`%APPDATA%\opencode-tray\settings.json` (Windows) or
`~/.config/opencode-tray/settings.json` (Linux):

```json
{ "port": 47110, "balloon": false, "sound": false, "flash": false,
  "heartbeatTimeoutSec": 25, "startWithWindows": true }
```

`heartbeatTimeoutSec`: if no signal arrives for that long, the icon turns black.

### Cost estimation

- Answers: *what would this cost if the model were not free?*
- Only `opencode` / `opencode-go` tokens count; OpenRouter tokens are excluded.
- Free models (`…-free`) are priced with their paid twin (e.g. `minimax-m3.1-flash-free` → `minimax-m3`).
- Prices come from `~/.cache/opencode/models.json`, reloaded when OpenCode updates it.
- Costs are per session/project, so restarts never go backwards or double-count.
  The home folder itself is never treated as a project.
- Totals persist across restarts (`plugin-state.txt`, `cost-totals.txt` on Windows;
  `cost-totals.json`, `cost-base.json` on Linux).

## How it works

```
OpenCode ──events──▶ plugin/opencode-tray.js ──POST 127.0.0.1:47110──▶ tray / listener
                                                                      └─▶ icon color + menu
```

The plugin (`plugin/opencode-tray.js`, same file on all platforms) tracks each
session, sends a heartbeat every 4 s, and reports the most urgent state.
The tray honours that reported state while the heartbeat is fresh, so sessions
running from home (not shown as projects) still colour the icon.
Yellow stays until your question/permission/error is handled; red (quota)
holds at least 30 s and clears on your next message. Purple covers background
shells/subagents, including after the turn ends — but green (a model working)
wins over purple when sessions overlap.

Files/logs: Windows tray log `%APPDATA%\opencode-tray\tray.log`;
Linux listener log `/tmp/opencode-tray-listener.log`, state `/tmp/opencode-tray-state.json`.

## Uninstall

Windows: double-click `Uninstall.cmd`, *Programs and Features*, or
`uninstall.ps1` (`-KeepPlugin -KeepSettings` to keep parts). Restart OpenCode afterwards.

Linux:

```bash
bash install-linux.sh --uninstall   # add: --keep-plugin --keep-settings
```

## Diagnostics & tests

```powershell
Get-Process OpencodeTray; Get-NetTCPConnection -LocalPort 47110 -State Listen
& "$env:LOCALAPPDATA\Programs\opencode-tray\OpencodeTray.exe" --test-attention  # --show-costs / --show-menu
powershell -ExecutionPolicy Bypass -File smoke.ps1                              # all Windows checks
```

```bash
node --test "tests/**/*.test.mjs"     # model + GNOME mocks + listener + plugin e2e
bash tests/plasma/run-tests.sh        # KDE controller in the QML engine
bash tests/gnome/nested-session.sh    # real nested GNOME Shell (Linux only)
python3 gnome-extension/tools/send-test-state.py attention   # fake state, no OpenCode needed
```

If port `47110` is busy, change `port` in `settings.json` **and** set
`OPENCODE_TRAY_PORT` for the OpenCode process. Some antivirus products may
block the freshly built exe — exclude the install folder if so.

## Project layout

```
plugin/opencode-tray.js     shared OpenCode plugin (Windows + Linux)
src/OpencodeTray.cs         Windows tray app
gnome-extension/            GNOME indicator (extension.js, lib/core.js, listener/)
plasma-applet/              KDE Plasma 6 widget (shares lib/core.js and the listener)
install.ps1 / install-linux.sh   installers   ·   tests/  test suites
```
