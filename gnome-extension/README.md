# Linux / GNOME port of opencode-tray

GNOME Shell extension (45-50) that mirrors the Windows tray in
`src/OpencodeTray.cs`: same states, same menu, same cost accounting and same
cost report. Only the shell integration differs (panel indicator instead of
the notification area).

## Architecture

- **Plugin** (`plugin/opencode-tray.js`): unchanged on both platforms. POSTs
  JSON to `127.0.0.1:47110`.
- **Listener** (`listener/opencode-tray-listener.py`): the Linux equivalent of
  the Windows `StateServer`. Validates the POST, adds `receivedAt` when the
  sender has no `ts`, and writes the state file atomically
  (`/tmp/opencode-tray-state.json` by default, `OPENCODE_TRAY_STATE_FILE` to
  override).
- **Model** (`lib/core.js`): pure-JS port of `ModelStat`, `SessionStat`,
  `Instance` and `TrayApp` from the C# tray. It has no GNOME imports, so it is
  tested with Node on any platform. The KDE plasmoid (`../plasma-applet/`)
  imports this same file (staged as `core.mjs`): keep it free of object
  spread, `catch {}` without a binding, logical assignment and `replaceAll`,
  which the QML JS engine does not support.
- **Extension** (`extension.js`): GNOME shell only: icon, menu, notifications,
  sound, autostart and panel position.

## Behaviour parity with Windows

| Windows (`OpencodeTray.cs`) | GNOME |
| --- | --- |
| Icon black / green / yellow / red | `assets/icon-{idle,working,shell,attention,quota}.svg` |
| Worst state across instances | `TrayModel.recompute()` in `lib/core.js` |
| Session timeout `heartbeatTimeoutSec` | same, using payload `ts`/`receivedAt` |
| Cost as delta of cumulative values | same (`deltaModel`) |
| Restart of opencode: totals never go backwards | `absolute` delta branch |
| Cost baseline (kept across restarts) | `cost-base.json` |
| Totals and last values survive a tray restart | `cost-totals.json` |
| `cost-base.txt` / `cost-totals.txt` | JSON equivalents (same data) |
| Project list sorted by last activity | same (`instanceList`), only live non-idle instances |
| Per-project cost in the project list | removed in both; it stays in the cost report |
| Home/root sessions are not projects | same filter in plugin, C# and `core.js` |
| Cost report (models, tokens, 24h, 7d, projection) | same text, `buildReport()` |
| Notification popup / warning sound | `Main.notify` / `canberra-gtk-play` |
| Start with Windows | autostart `.desktop` ("Avvia con la sessione") |
| `--test-attention` etc. | `tools/send-test-state.py` |
| Panel position | GNOME-only extra (left-left / left-right / center / right-left / right-right) |

Blinking is intentionally not implemented on GNOME: the icon keeps a fixed
colour (the "flash" switch is kept for menu parity but has no visual effect).

The **Tier modelli** menu lists the three OpenCode routing tiers as radio
entries: solo OpenCode (`opencode/*-free`), OpenRouter and complete free (a mix
of OpenCode `*-free` and OpenRouter `:free` models). It reads the symlink
`~/.config/opencode/routing/active` (target `opencode`, `openrouter` or `free`)
and switches it through `~/.local/bin/oc-tier <tier>` when present (symlink +
`opencode reload`), otherwise flips the symlink and runs `opencode reload`.
When the routing layout is missing it shows "non configurato" and does nothing.

The **Modelli per slot** section shows a non-interactive summary line followed
by three first-level submenus with how the local OpenCode history (token
usage of every assistant message in `~/.local/share/opencode/opencode.db`,
read-only) splits across the three routing buckets: `search`, `coding`
(`coding`, `coding-fast`, `coding-hard`) and `code review` (`review`,
`review-final`). The submenus stay directly under the tray menu because GNOME
Shell closes the parent when a nested submenu opens; that is also why cache
updates are applied only when the menu closes.
The agent -> slot map is derived from
`~/.config/opencode/opencode.jsonc` (`"{file:routing/active/<slot>}"`) and is
used as fallback: when the actual model of an assistant message is configured
in slots of a single bucket in `routing/`, that bucket wins (so `hy4-flash`
usage counts as `search` even if produced by `build`); models missing or
ambiguous across buckets stay with the agent. The same rule applies to the
session model from `session_v2`.
The same report reads `session_v2(id, agent, model)` from the DB and caches
`sid -> {agent, slot, bucket}`: each row of **Istanze opencode** appends the
buckets of its live, non-idle sessions before the activity, for example
`proj - sta lavorando (coding · modello)`. While the menu is open the instance
labels can refresh; only the bucket submenus wait for the menu to close.
Every bucket submenu shows only the active model per tier (solo OpenCode,
OpenRouter, complete free) as plain lines. The
`tools/slot-usage.py set <tier> <slot> <model>` command (writes only the slot
file and runs `opencode reload`, like `oc-tier`) remains available from the CLI. The report runs in the
background with a 10 s timeout (`tools/slot-usage.py report --out ~/.config/opencode-tray/slot-usage.json`,
every 60 s and each time the menu opens), the cache is re-read only when its
mtime+size changes, and the shell is never blocked (>200 ms); with no database or no routing layout the row
shows `n/d`.

## Files written

| File | Content |
| --- | --- |
| `/tmp/opencode-tray-state.json` | last payload from the plugin (atomic) |
| `~/.config/opencode-tray/settings.json` | port, popup, sound, timeout, autostart, position |
| `~/.config/opencode-tray/cost-totals.json` | accumulated totals per project/model + last cumulative values per session |
| `~/.config/opencode-tray/cost-base.json` | cost baseline loaded at startup |
| `~/.config/opencode-tray/tray.log` | state changes and autostart events |

`OPENCODE_TRAY_CONFIG_DIR` overrides the config directory (used by tests).

## Installation

```bash
bash install-linux.sh
# then reload GNOME Shell: Alt+F2 r (X11) or disconnect/reconnect (Wayland)
```

Manual start / reload (enables or reloads the extension and starts the listener):

```bash
bash linux-start.sh   # --no-restart affects only the KDE plasmashell restart
```

Modello usato vs atteso per slot (sola lettura dello storico OpenCode):

```bash
python3 gnome-extension/tools/model-routing-log.py --limit 30
python3 gnome-extension/tools/model-routing-log.py --all
python3 gnome-extension/tools/model-routing-log.py --follow
```

Fake state:

```bash
python3 ~/.local/share/gnome-shell/extensions/opencode-tray@local/tools/send-test-state.py attention
# (or the repo copy: gnome-extension/tools/send-test-state.py)
```

## Tests

```bash
node --test "tests/**/*.test.mjs"      # model, plugin, listener, static checks
bash tests/gnome/nested-session.sh     # real nested GNOME Shell (Linux only)
bash tests/plasma/run-tests.sh         # KDE: model + controller in QML engine
```

See `tests/gnome/README.md` for details.
