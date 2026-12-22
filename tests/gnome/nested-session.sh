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
#
# The screenshot is best-effort: when the Shell runs headless, or the environment
# denies screenshots ("Screenshot is not allowed"), it is skipped and the test
# still asserts the extension state and the state payload.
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
        # alcune app creano file dentro XDG_RUNTIME_DIR: se non si rimuove, non
        # bloccare l'esito del test
        rm -rf "$TMP" 2>/dev/null || true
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
  "position": "right-right"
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

# Inner session: start the Shell (nested if possible), enable the extension, send
# a payload, take a screenshot when the Shell can, check the state, disable.
#
# GNOME Shell >= 49 ha rimosso l'opzione --nested ("Unknown option --nested"):
# da lì in poi `gnome-shell --wayland` parte già nidificato. Su alcune macchine,
# però, il Shell nidificato non riesce a prendere il controllo della sessione
# logind ("Failed to take control of the session ... EBUSY"): in quel caso si
# ripiega su --headless, che non ha bisogno di una sessione attiva (in headless
# manca invece l'interfaccia di screenshot, che in quel caso viene saltata).
export TMP SHOT INFO EXT_UUID
# "auto" = scegli le opzioni in base alla versione di gnome-shell, oppure un
# valore fisso tipo "--headless" per forzare una modalità.
export SHELL_OPTS="${SHELL_OPTS:-auto}"
cat > "$TMP/inner.sh" <<'INNER'
set -u
export LANG=C

# Avvia gnome-shell con le opzioni date e aspetta che prenda il nome di bus
# org.gnome.Shell. Ritorna 1 se il processo muore prima.
try_shell() {
    gnome-shell "$@" >"$TMP/shell.log" 2>&1 &
    SHELL_PID=$!
    for _ in $(seq 1 40); do
        if gdbus introspect --session --dest org.gnome.Shell --object-path /org/gnome/Shell >/dev/null 2>&1; then
            echo "$*" > "$TMP/shell.mode"
            return 0
        fi
        kill -0 "$SHELL_PID" 2>/dev/null || break
        sleep 1
    done
    kill "$SHELL_PID" 2>/dev/null
    wait "$SHELL_PID" 2>/dev/null
    return 1
}

if [ "$SHELL_OPTS" = "auto" ]; then
    if gnome-shell --help 2>/dev/null | grep -q -- '--nested'; then
        OPTS="--nested --wayland"
    else
        OPTS="--wayland"
    fi
else
    OPTS="$SHELL_OPTS"
fi

if ! try_shell $OPTS; then
    # fallback: --headless non ha bisogno di una sessione attiva
    if ! try_shell --headless; then
        echo "impossibile avviare gnome-shell (vedi $TMP/shell.log)" >&2
        exit 1
    fi
fi

gnome-extensions enable "$EXT_UUID" || true
sleep 3
python3 "$TMP/post.py" "$OPENCODE_TRAY_PORT"
sleep 3
gnome-extensions info "$EXT_UUID" >"$INFO" 2>&1 || true
cat "$INFO"
gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
    --method org.gnome.Shell.Extensions.GetExtensionInfo "$EXT_UUID" 2>/dev/null || true

# Screenshot: l'interfaccia esiste solo con un Shell "a video" (gdbus introspect
# su un path inesistente esce con 0 e corpo vuoto: serve il grep sull'interfaccia).
if ! gdbus introspect --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot 2>/dev/null \
        | grep -q "interface org.gnome.Shell.Screenshot"; then
    echo "unavailable" > "$TMP/screenshot.status"
elif gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
        --method org.gnome.Shell.Screenshot.Screenshot false false "$SHOT" > "$TMP/screenshot.err" 2>&1 \
     && [ -s "$SHOT" ]; then
    echo "ok" > "$TMP/screenshot.status"
else
    # Alcuni ambienti negano lo screenshot alla Shell ("Screenshot is not allowed",
    # GNOME >= 45): non è un errore del test, è un limite dell'ambiente.
    if grep -qiE "not allowed|AccessDenied|NotAllowed" "$TMP/screenshot.err" 2>/dev/null; then
        echo "denied" > "$TMP/screenshot.status"
    else
        echo "failed" > "$TMP/screenshot.status"
    fi
fi
gnome-extensions disable "$EXT_UUID" || true
INNER

dbus-run-session -- bash "$TMP/inner.sh" || fail "nested session failed"

SHOT_STATUS="$(cat "$TMP/screenshot.status" 2>/dev/null || true)"
case "$SHOT_STATUS" in
    ok) ;;
    unavailable)
        echo "SKIP: screenshot non disponibile (Shell headless): verifica estensione + stato" ;;
    denied)
        echo "SKIP: screenshot negato dall'ambiente ($(head -1 "$TMP/screenshot.err" 2>/dev/null)):" \
             "verifica estensione + stato" ;;
    *) fail "screenshot non riuscito ($SHOT_STATUS): $(head -1 "$TMP/screenshot.err" 2>/dev/null) (see $TMP/shell.log)" ;;
esac
grep -q "ACTIVE" "$INFO" || fail "extension not ACTIVE (see $INFO)"
# Stato ricevuto dal plugin finto e scritto dal listener (l'equivalente Linux
# dello smoke tray Windows): deve contenere lo stato e la sessione di progetto.
[ -s "$STATE_FILE" ] || fail "state file not written (see $TMP/listener.log)"
grep -q '"state": "working"' "$STATE_FILE" || fail "state payload without working state: $(cat "$STATE_FILE")"
grep -q "progetto-test" "$STATE_FILE" || fail "state payload without the project session: $(cat "$STATE_FILE")"
echo "shell mode: $(cat "$TMP/shell.mode" 2>/dev/null || echo sconosciuto)"
if [ "$SHOT_STATUS" = "ok" ]; then
    echo "PASS: nested GNOME Shell, extension ACTIVE, screenshot $SHOT"
else
    echo "PASS: nested GNOME Shell, extension ACTIVE (screenshot $SHOT_STATUS)"
fi
echo "state payload:"
cat "$STATE_FILE"
echo
echo "tray log:"
cat "$XDG_CONFIG_HOME/opencode-tray/tray.log" 2>/dev/null || true
