# GNOME test harness

Two layers, because the extension has two very different halves:

## 1. Model tests (any platform, no GNOME needed)

`gnome-extension/lib/core.js` is a pure-JS port of the aggregation in
`src/OpencodeTray.cs`, so the same fixtures can verify Windows/GNOME parity:

```bash
node --test tests/
```

- `tests/core.test.mjs` - deltas, restarts, reset baselines, worst-state
  aggregation, heartbeat timeout, persistence round-trips and the full cost
  report.
- `tests/listener.test.mjs` - starts the real Python listener on a free port,
  POSTs valid/invalid payloads and checks the atomic state file. Skipped when
  Python 3 is not installed.
- `tests/extension.test.mjs` - parses `extension.js`/`core.js` as ES modules
  and checks the Windows-parity menu/features are still wired.
- `tests/gnome-shell.test.mjs` - loads the real `extension.js` with the
  `gi://` / `resource:///` modules mocked (`tests/mocks/gnome`, resolved by
  `tests/helpers/gnome-loader.mjs`) and drives it: state file polling, menu
  labels, icon choice, reset baseline, notification, stale heartbeat,
  autostart switch and live panel repositioning.
- `tests/plugin.test.mjs` - exercises the real plugin against a mock tray
  listener (see `tests/helpers/harness.mjs`).

## 2. Nested GNOME Shell session (Linux only)

The model tests cannot see GNOME APIs (St, PanelMenu, PopupMenu, panel
position, screenshot). `nested-session.sh` runs a real GNOME Shell in a
nested Wayland session inside a throw-away XDG tree:

```bash
bash tests/gnome/nested-session.sh          # run, then clean up
bash tests/gnome/nested-session.sh --keep   # keep screenshot and logs
```

It installs the extension in a temporary `XDG_DATA_HOME`, starts the Python
listener on port 47111, sends a fake plugin payload, enables the extension,
asks GNOME Shell for the extension info and a screenshot, then disables it.
On a headless machine it re-execs itself under `xvfb-run`.

Prerequisites: `gnome-shell`, `dbus-run-session`, `python3`, `gdbus`,
`gnome-extensions` (shipped with gnome-shell) and `xvfb-run` if there is no
display. Artifacts (`shell.log`, `listener.log`, `nested-shell.png`) are in
the temporary folder printed at the end when `--keep` is used.
