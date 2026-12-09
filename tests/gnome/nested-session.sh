#!/bin/bash
# Nested GNOME Shell smoke test for opencode-tray.
#
# Runs a real GNOME Shell in a nested session (Wayland nested or X11 nested),
# enables the extension from a throw-away XDG tree, sends a fake plugin
# payload through the Python listener, asks the Shell for a screenshot and
# checks the extension is reported as ACTIVE.
#
# This must run on a Linux desktop (or headless with xvfb-run). It is the
# "harness" for the parts Node tests cannot cover: panel indicator, GNOME API
# versions, real shell process. The Node tests (tests/*.test.mjs) cover the
# model and the extension with mocked GNOME modules.
#
# Usage:
#   bash tests/gnome/nested-session.sh            # run and clean up
#   bash tests/gnome/nested-session.sh --keep     # keep artifacts
#
# Prerequisites: gnome-shell, dbus-run-session, python3, gdbus,
# gnome-extensions (part of gnome-shell), and either a DISPLAY or xvfb-run.
set -uo pipefail

ROOT="$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)"
KEEP=0
[ "${1:-}" = "--keep" ] && KEEP=1

fail() { echo "FAIL: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || fail "missing prerequisite: $1"; }

need gnome-shell
need dbus-run-session
need python3
need gdbus
need gnome-extensions

if [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
    command -v xvfb-run >/dev/null 2>&1 || fail "no display: install xvfb or run inside a desktop session"
    exec xvfb-run -a "$0" "$@"
fi

TMP="$(mktemp -d "${TMPDIR:-/tmp}/opencode-tray-gnome.XXXXXX")"
cleanup() {
    [ -n "${LISTENER_PID:-}" ] && kill "$LISTENER_PID" 2>/dev/null
    if [ "$KEEP" -eq 1 ]; then
        echo "artifacts kept in $TMP"
    else
        rm -rf "$TMP"
    fi
}
trap cleanup EXIT

export HOME="$TMP/home"
export XDG_DATA_HOME="$TMP/data"
export XDG_CONFIG_HOME="$TMP/config"
export XDG_CACHE_HOME="$TMP/cache"
export XDG_STATE_HOME="$TMP/state"
export XDG_RUNTIME_DIR="$TMP/run"
mkdir -p "$HOME" "$XDG_DATA_HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" \
         "$XDG_STATE_HOME" "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"

EXT_UUID="opencode-tray@local"
EXT_DIR="$XDG_DATA_HOME/gnome-shell/extensions/$EXT_UUID"
mkdir -p "$EXT_DIR"
cp -r "$ROOT/gnome-extension/." "$EXT_DIR/"
mkdir -p "$XDG_CONFIG_HOME/opencode-tray"
cat > "$XDG_CONFIG_HOME/opencode-tray/settings.json" <<'EOF'
{
  "port": 47111,
  "balloon": false,
  "sound": false,
  "flash": false,
  "heartbeatTimeoutSec": 25,
  "startWithSession": false,
  "position": "right"
}
EOF

STATE_FILE="$TMP/state/opencode-tray-state.json"
SHOT="$TMP/nested-shell.png"
INFO="$TMP/extension-info.txt"
export OPENCODE_TRAY_PORT=47111
export OPENCODE_TRAY_STATE_FILE="$STATE_FILE"
export OPENCODE_TRAY_CONFIG_DIR="$XDG_CONFIG_HOME/opencode-tray"

# Fake plugin payload: one working session in a project, one model with cost.
cat > "$TMP/post.py" <<'PY'
import json, sys, time, urllib.request
port = sys.argv[1]
models = "opencode|minimax-m3|minimax-m3|1000|200|0|0|0|0.42"
sessions = "ses_test|progetto-test|/tmp/progetto-test|working|modello||0.1|0.3|0|" + models
body = json.dumps({
    "state": "working", "reason": "", "cost": 0.42,
    "models": models, "sessions": sessions, "timing": "900|90|10",
    "pid": "test", "project": "progetto-test", "cwd": "/tmp/progetto-test",
    "ts": int(time.time() * 1000),
}).encode()
req = urllib.request.Request("http://127.0.0.1:%s/state" % port, data=body,
                             headers={"content-type": "application/json"})
print(urllib.request.urlopen(req).read().decode())
PY

python3 "$ROOT/gnome-extension/listener/opencode-tray-listener.py" \
    >"$TMP/listener.log" 2>&1 &
LISTENER_PID=$!
sleep 0.5
kill -0 "$LISTENER_PID" 2>/dev/null || fail "listener did not start (see $TMP/listener.log)"

# Inner session: start the nested Shell, enable the extension, send a payload,
# screenshot, check the extension state, disable.
cat > "$TMP/inner.sh" <<INNER
set -u
export LANG=C
gnome-shell --nested --wayland >"$TMP/shell.log" 2>&1 &
SHELL_PID=\$!
trap 'kill \$SHELL_PID 2>/dev/null' EXIT
for i in \$(seq 1 60); do
    gdbus introspect --session --dest org.gnome.Shell --object-path /org/gnome/Shell >/dev/null 2>&1 && break
    sleep 1
done
gnome-extensions enable "$EXT_UUID" || true
sleep 3
python3 "$TMP/post.py" "$OPENCODE_TRAY_PORT"
sleep 3
gnome-extensions info "$EXT_UUID" >"$INFO" 2>&1 || true
cat "$INFO"
gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
    --method org.gnome.Shell.Extensions.GetExtensionInfo "$EXT_UUID" 2>/dev/null || true
gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
    --method org.gnome.Shell.Screenshot.Screenshot false false "$SHOT" || true
gnome-extensions disable "$EXT_UUID" || true
INNER

dbus-run-session -- bash "$TMP/inner.sh" || fail "nested session failed"

[ -s "$SHOT" ] || fail "no screenshot produced (see $TMP/shell.log)"
grep -q "ACTIVE" "$INFO" || fail "extension not ACTIVE (see $INFO)"
echo "PASS: nested GNOME Shell, extension ACTIVE, screenshot $SHOT"
echo "state payload:"
cat "$STATE_FILE"
echo
echo "tray log:"
cat "$XDG_CONFIG_HOME/opencode-tray/tray.log" 2>/dev/null || true
