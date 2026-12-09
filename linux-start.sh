#!/bin/bash
# linux-start.sh
# Starts the listener + enables the GNOME extension (if the session is active).
#
#   bash linux-start.sh
#   python3 gnome-extension/tools/send-test-state.py attention   # fake payload

set -euo pipefail

EXT_DIR="$HOME/.local/share/gnome-shell/extensions/opencode-tray@local"
LISTENER="$EXT_DIR/listener/opencode-tray-listener.py"
SETTINGS="$HOME/.config/opencode-tray/settings.json"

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

# 2. Enable GNOME extension (if available)
if command -v gnome-extensions &>/dev/null; then
    echo "[start] Enabling extension..."
    gnome-extensions enable opencode-tray@local || true
fi

echo "[start] Done. Check the indicator in the panel."
echo "        If not visible: reload the shell (Alt+F2 r on X11, reconnect on Wayland)."
echo "        Fake state for testing:"
echo "          python3 $EXT_DIR/tools/send-test-state.py attention"
