# KDE Plasma port of opencode-tray

KDE Plasma 6 applet (widget) that mirrors the Windows tray in
`src/OpencodeTray.cs` and the GNOME extension in `../gnome-extension/`: same
states, same popup, same cost accounting. Only the shell
integration differs (panel widget instead of a GNOME panel indicator).

## Architecture

- **Plugin** (`plugin/opencode-tray.js`): unchanged on every platform. POSTs
  JSON to `127.0.0.1:47110`.
- **Listener** (`contents/scripts/listener/` in the installed package): the
  same Python listener as GNOME, copied in by `tools/stage.sh`. It writes the
  state file atomically (`/tmp/opencode-tray-state.json`).
- **Model** (`contents/lib/core.mjs`): the shared `gnome-extension/lib/core.js`,
  copied in by `tools/stage.sh`. No logic is duplicated: a fix to the model
  lands on both Linux frontends at once.
- **Controller** (`contents/lib/tray.mjs`): pure-JS logic of this frontend
  (settings, freshness, autostart text, shell commands). It has no Plasma
  imports, so qmltestrunner exercises it headless.
- **Applet** (`contents/ui/main.qml`): Plasma glue only - `PlasmoidItem`,
  file IO through `Plasma5Support.DataSource` (engine `executable`: QML cannot
  read local files with XMLHttpRequest by default), popup actions,
  notifications via `kdialog`/`notify-send`, sound via
  `canberra-gtk-play`/`paplay`.

`main.qml` cannot run outside plasmashell, which is why every decision lives
in `tray.mjs`/`core.mjs` and the QML files stay thin.

## Behaviour parity with Windows / GNOME

| Windows (`OpencodeTray.cs`) | GNOME | KDE |
| --- | --- | --- |
| Icon black / green / yellow / red | `assets/icon-*.svg` | same icons, `contents/icons/` |
| Worst state across instances | `TrayModel.recompute()` | same, via `core.mjs` |
| Cost as delta of cumulative values | same | same |
| Cost baseline (kept across restarts) | `cost-base.json` | same file |
| Totals survive a tray restart | `cost-totals.json` | same file |
| Cost report | same text, `buildReport()` | same text, `buildReport()` |
| Notification popup / warning sound | `Main.notify` / canberra | `kdialog --passivepopup` or `notify-send` / canberra or `paplay` |
| Start with Windows | autostart `.desktop` | same `.desktop` file |
| Panel position | GNOME-only extra | widget is dragged in the panel, as usual on Plasma |

Blinking is intentionally not implemented (fixed colour), as on GNOME.

The **Exit** popup entry removes the widget from the panel
(`Plasmoid.internalAction("remove")`); it does not uninstall anything.

## Routing tier

The **Tier modelli** radio entries in the popup select the OpenCode model
routing tier: solo OpenCode (`opencode/*-free`), OpenRouter or complete free (a
mix of OpenCode `*-free` and OpenRouter `:free` models). The applet reads the
symlink `~/.config/opencode/routing/active` (target `opencode`, `openrouter` or
`free`) and switches it by running `~/.local/bin/oc-tier <tier>` when present
(symlink + `opencode reload`), otherwise it flips the symlink itself and runs
`opencode reload`. If the routing layout is missing the entries are disabled;
the applet never edits model lists or providers.

## Files written

Same files as GNOME - one settings file serves both frontends:

| File | Content |
| --- | --- |
| `/tmp/opencode-tray-state.json` | last payload from the plugin (atomic) |
| `~/.config/opencode-tray/settings.json` | port, popup, sound, timeout, autostart |
| `~/.config/opencode-tray/cost-totals.json` | accumulated totals per project/model + last cumulative values per session |
| `~/.config/opencode-tray/cost-base.json` | cost baseline loaded at startup |
| `~/.config/opencode-tray/tray.log` | events (reset, autostart) |
| `~/.config/autostart/opencode-tray.desktop` | starts the listener with the session |

## Installation

```bash
bash install-linux.sh            # KDE session auto-detected
bash install-linux.sh --desktop kde
bash linux-start.sh              # starts the listener and adds the widget to the panel
```

`linux-start.sh` adds the **OpenCode Tray** widget to the first panel if it is
missing (never duplicates it) and restarts `plasmashell` when the installed
plasmoid is newer than the running process (`--no-restart` skips the restart).
You can still add/move the widget from the panel context menu
(right-click -> Add Widgets).

Fake state:

```bash
python3 ~/.local/share/gnome-shell/extensions/opencode-tray@local/tools/send-test-state.py attention
# (or the repo copy: gnome-extension/tools/send-test-state.py)
```

The **Modelli per slot** section has the same content as GNOME: usage share of
`search`, `coding` and `code review` from the local OpenCode history, and
per bucket only the active model per tier as plain lines (no check mark, no
clickable alternatives). It uses the shared
`contents/scripts/slot-usage.py` staged by `tools/stage.sh` and the JSON cache
`~/.config/opencode-tray/slot-usage.json`. The cache also carries the
`sid -> {agent, slot, bucket}` map from `session_v2` (actual model first when
it identifies a single bucket, agent fallback), so the instance labels show
the active bucket of each live session (`proj - sta lavorando (coding · modello)`).

## Tests

```bash
node --test "tests/**/*.test.mjs"     # model, plugin, GNOME, listener (Node)
bash tests/plasma/run-tests.sh        # core + controller in the QML engine
bash scripts/verify.sh                # single entrypoint (all of the above + qmllint + frozen tests)
```

The QML tests run on the staged package (`tools/stage.sh`), i.e. exactly what
gets installed.
