#!/bin/bash
# linux-start.sh
# Starts the listener and enables the frontend of the running session
# (GNOME extension, or KDE plasmoid already in the panel).
#
#   bash linux-start.sh
#   python3 gnome-extension/tools/send-test-state.py attention   # fake payload

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions/opencode-tray@local"
PLASMOID_DIR="$HOME/.local/share/plasma/plasmoids/org.opencode.tray"
LISTENER_GNOME="$EXT_DIR/listener/opencode-tray-listener.py"
LISTENER_KDE="$PLASMOID_DIR/contents/scripts/listener/opencode-tray-listener.py"
SETTINGS="$HOME/.config/opencode-tray/settings.json"

# Same choice as install-linux.sh: the frontend of the running session.
case "${XDG_CURRENT_DESKTOP:-}" in
    *KDE*|*Plasma*) LISTENER="$LISTENER_KDE" ;;
    *GNOME*) LISTENER="$LISTENER_GNOME" ;;
    *) if [ -f "$LISTENER_KDE" ] && [ ! -f "$LISTENER_GNOME" ]; then LISTENER="$LISTENER_KDE"; else LISTENER="$LISTENER_GNOME"; fi ;;
esac
if [ ! -f "$LISTENER" ]; then
    echo "[start] Listener non trovato ($LISTENER): esegui prima install-linux.sh" >&2
    exit 1
fi

PORT=47110
if [ -f "$SETTINGS" ] && command -v python3 &>/dev/null; then
    PORT="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("port", 47110))' "$SETTINGS" 2>/dev/null || echo 47110)"
fi

port_running() {
    if command -v ss &>/dev/null; then
        ss -tln 2>/dev/null | grep -q ":$PORT "
    else
        pgrep -f 'opencode-tray-listener.py' &>/dev/null
    fi
}

# 1. Listener (if not already active)
if ! port_running; then
    echo "[start] Starting listener on $PORT..."
    OPENCODE_TRAY_PORT="$PORT" nohup python3 "$LISTENER" > /tmp/opencode-tray-listener.log 2>&1 &
    sleep 1
else
    echo "[start] Listener already on $PORT"
fi

# 2. Frontend of the session
if [ -d "$EXT_DIR" ] && command -v gnome-extensions &>/dev/null && [[ "${XDG_CURRENT_DESKTOP:-}" != *KDE* ]]; then
    echo "[start] Enabling GNOME extension..."
    gnome-extensions enable opencode-tray@local || true
elif [ -d "$PLASMOID_DIR" ]; then
    echo "[start] Plasmoid installed: add 'OpenCode Tray' to the panel if it is not there yet."
fi

echo "[start] Done. Check the indicator in the panel."
echo "        GNOME: if not visible reload the shell (Alt+F2 r on X11, reconnect on Wayland)."
echo "        Fake state for testing:"
echo "          python3 $SCRIPT_DIR/gnome-extension/tools/send-test-state.py attention"
