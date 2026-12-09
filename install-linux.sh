#!/bin/bash
# install-linux.sh - Linux installer for opencode-tray (GNOME extension)
# Uses its own path as base (works from any cwd).
#
#   bash install-linux.sh
#   bash install-linux.sh --port 47110 --no-autostart
#   bash install-linux.sh --force            # reset settings to defaults
#   bash install-linux.sh --uninstall        # remove extension + autostart
#   bash install-linux.sh --uninstall --keep-plugin --keep-settings

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
NC='\033[0m'

EXT_UUID="opencode-tray@local"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"
PLUGIN_SRC="$SCRIPT_DIR/plugin/opencode-tray.js"
PLUGIN_DST="$HOME/.config/opencode/plugins/opencode-tray.js"
SETTINGS_DIR="$HOME/.config/opencode-tray"
SETTINGS_FILE="$SETTINGS_DIR/settings.json"
LISTENER_PY="$EXT_DIR/listener/opencode-tray-listener.py"
AUTOSTART_FILE="$HOME/.config/autostart/opencode-tray.desktop"

PORT=47110
NO_AUTOSTART=0
FORCE=0
UNINSTALL=0
KEEP_PLUGIN=0
KEEP_SETTINGS=0

while [ $# -gt 0 ]; do
    case "$1" in
        --port) PORT="$2"; shift 2 ;;
        --no-autostart) NO_AUTOSTART=1; shift ;;
        --force) FORCE=1; shift ;;
        --uninstall) UNINSTALL=1; shift ;;
        --keep-plugin) KEEP_PLUGIN=1; shift ;;
        --keep-settings) KEEP_SETTINGS=1; shift ;;
        -h|--help)
            sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
            exit 0 ;;
        *) echo "Opzione sconosciuta: $1" >&2; exit 1 ;;
    esac
done

stop_listener() {
    pkill -f 'opencode-tray-listener.py' 2>/dev/null || true
}

if [ "$UNINSTALL" -eq 1 ]; then
    echo -e "${GREEN}=== Opencode Tray - Uninstall Linux ===${NC}"
    if command -v gnome-extensions &>/dev/null; then
        gnome-extensions disable "$EXT_UUID" 2>/dev/null || true
    fi
    rm -rf "$EXT_DIR"
    rm -f "$AUTOSTART_FILE"
    stop_listener
    echo "[uninstall] Estensione e autostart rimossi"
    if [ "$KEEP_SETTINGS" -eq 0 ]; then
        rm -rf "$SETTINGS_DIR"
        echo "[uninstall] Impostazioni rimosse ($SETTINGS_DIR)"
    fi
    if [ "$KEEP_PLUGIN" -eq 0 ]; then
        rm -f "$PLUGIN_DST"
        echo "[uninstall] Plugin opencode rimosso ($PLUGIN_DST)"
    fi
    echo "Ricarica GNOME Shell (Alt+F2 r, oppure riconnetti la sessione su Wayland)."
    exit 0
fi

echo -e "${GREEN}=== Opencode Tray - Install Linux ===${NC}"

# 1. Prerequisiti
if [ -z "${XDG_SESSION_TYPE:-}" ]; then
    echo -e "${YELLOW}Attenzione: non in sessione desktop (XDG_SESSION_TYPE vuoto)${NC}"
fi
if ! command -v python3 &>/dev/null; then
    echo -e "${RED}python3 mancante${NC}"; exit 1
fi

# 2. Extension (clean copy: no stale files from older versions)
mkdir -p "$EXT_DIR"
rm -rf "$EXT_DIR"
mkdir -p "$EXT_DIR"
cp -r "$SCRIPT_DIR/gnome-extension/"* "$EXT_DIR/"
if [ -f "$EXT_DIR/manifest.json" ]; then
    mv "$EXT_DIR/manifest.json" "$EXT_DIR/metadata.json" || true
fi
chmod +x "$LISTENER_PY" 2>/dev/null || true
chmod +x "$EXT_DIR"/tools/*.py 2>/dev/null || true
echo "[install] Extension installed to $EXT_DIR"

# 3. Settings: keep the existing file unless --force (same as install.ps1)
mkdir -p "$SETTINGS_DIR"
if [ -f "$SETTINGS_FILE" ] && [ "$FORCE" -eq 0 ]; then
    echo "[install] Impostazioni esistenti conservate ($SETTINGS_FILE)"
else
    cat > "$SETTINGS_FILE" << EOF
{
  "port": $PORT,
  "balloon": false,
  "sound": false,
  "flash": false,
  "heartbeatTimeoutSec": 25,
  "startWithSession": $([ "$NO_AUTOSTART" -eq 1 ] && echo false || echo true),
  "position": "right"
}
EOF
    echo "[install] Impostazioni: $SETTINGS_FILE"
fi

# 4. opencode plugin (if present in the repo)
if [ -f "$PLUGIN_SRC" ]; then
    mkdir -p "$HOME/.config/opencode/plugins"
    cp "$PLUGIN_SRC" "$PLUGIN_DST"
    echo "[install] Plugin opencode: $PLUGIN_DST"
else
    echo "[install] Plugin source not found (optional, restart opencode to reload)"
fi

# 5. Autostart (equivalent of the Windows Startup shortcut)
mkdir -p "$HOME/.config/autostart"
WANT_AUTOSTART=1
if [ "$NO_AUTOSTART" -eq 1 ]; then
    WANT_AUTOSTART=0
elif grep -Eq '"(startWithSession|startWithWindows)"[[:space:]]*:[[:space:]]*false' "$SETTINGS_FILE" 2>/dev/null; then
    WANT_AUTOSTART=0
fi
if [ "$WANT_AUTOSTART" -eq 1 ]; then
    cat > "$AUTOSTART_FILE" << EOF
[Desktop Entry]
Type=Application
Name=OpenCode Tray
Exec=bash -c "python3 $LISTENER_PY &"
Hidden=false
X-GNOME-Autostart-enabled=true
EOF
    echo "[install] Autostart: $AUTOSTART_FILE"
else
    rm -f "$AUTOSTART_FILE"
    echo "[install] Autostart disattivato"
fi

# 6. Start the listener now (port from settings)
port_running() {
    if command -v ss &>/dev/null; then
        ss -tln 2>/dev/null | grep -q ":$PORT "
    else
        pgrep -f 'opencode-tray-listener.py' &>/dev/null
    fi
}
if ! port_running; then
    nohup python3 "$LISTENER_PY" > /tmp/opencode-tray-listener.log 2>&1 &
    echo "[install] Listener started (PID $!) on $PORT"
else
    echo "[install] Listener already active on $PORT"
fi

# 7. Enable extension (if a GNOME session is active)
if command -v gnome-extensions &>/dev/null; then
    gnome-extensions enable "$EXT_UUID" 2>/dev/null || true
    echo "[install] Extension enabled (reload with Alt+F2 r if not visible)"
fi

echo -e "${GREEN}[install] Done.${NC}"
echo "    Estensione: $EXT_DIR"
echo "    Listener:   $LISTENER_PY"
echo "    Plugin:     $PLUGIN_DST"
echo "    Settings:   $SETTINGS_FILE"
echo "    Autostart:  $AUTOSTART_FILE"
