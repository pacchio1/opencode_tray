#!/bin/bash
# install-linux.sh - Linux installer for opencode-tray (GNOME extension and/or KDE plasmoid)
# Uses its own path as base (works from any cwd).
#
#   bash install-linux.sh                     # desktop detected from the session
#   bash install-linux.sh --desktop kde       # force KDE Plasma
#   bash install-linux.sh --desktop both      # GNOME extension + KDE plasmoid
#   bash install-linux.sh --port 47110 --no-autostart
#   bash install-linux.sh --force             # reset settings to defaults
#   bash install-linux.sh --uninstall         # remove frontends + autostart
#   bash install-linux.sh --uninstall --keep-plugin --keep-settings

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
NC='\033[0m'

EXT_UUID="opencode-tray@local"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"
PLASMOID_ID="org.opencode.tray"
PLASMOID_DIR="$HOME/.local/share/plasma/plasmoids/$PLASMOID_ID"
LISTENER_GNOME="$EXT_DIR/listener/opencode-tray-listener.py"
LISTENER_KDE="$PLASMOID_DIR/contents/scripts/listener/opencode-tray-listener.py"
PLUGIN_SRC="$SCRIPT_DIR/plugin/opencode-tray.js"
PLUGIN_DST="$HOME/.config/opencode/plugins/opencode-tray.js"
SETTINGS_DIR="$HOME/.config/opencode-tray"
SETTINGS_FILE="$SETTINGS_DIR/settings.json"
AUTOSTART_FILE="$HOME/.config/autostart/opencode-tray.desktop"

PORT=47110
NO_AUTOSTART=0
FORCE=0
UNINSTALL=0
KEEP_PLUGIN=0
KEEP_SETTINGS=0
DESKTOP=auto

while [ $# -gt 0 ]; do
    case "$1" in
        --desktop) DESKTOP="$2"; shift 2 ;;
        --port) PORT="$2"; shift 2 ;;
        --no-autostart) NO_AUTOSTART=1; shift ;;
        --force) FORCE=1; shift ;;
        --uninstall) UNINSTALL=1; shift ;;
        --keep-plugin) KEEP_PLUGIN=1; shift ;;
        --keep-settings) KEEP_SETTINGS=1; shift ;;
        -h|--help)
            sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
            exit 0 ;;
        *) echo "Opzione sconosciuta: $1" >&2; exit 1 ;;
    esac
done

if ! [[ "$PORT" =~ ^[0-9]+$ ]] || [ "${#PORT}" -gt 5 ]; then
    echo -e "${RED}--port non valido: $PORT (usa 1-65535)${NC}" >&2
    exit 1
fi
PORT=$((10#$PORT))
if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
    echo -e "${RED}--port non valido: $PORT (usa 1-65535)${NC}" >&2
    exit 1
fi

# --- which frontend(s): auto = the running session, --desktop forces it ---
WANT_GNOME=0
WANT_KDE=0
case "$DESKTOP" in
    gnome) WANT_GNOME=1 ;;
    kde|plasma) WANT_KDE=1 ;;
    both) WANT_GNOME=1; WANT_KDE=1 ;;
    auto)
        case "${XDG_CURRENT_DESKTOP:-}" in
            *KDE*|*Plasma*) WANT_KDE=1 ;;
            *GNOME*) WANT_GNOME=1 ;;
            *)
                command -v gnome-extensions &>/dev/null && WANT_GNOME=1
                command -v kpackagetool6 &>/dev/null && WANT_KDE=1
                ;;
        esac ;;
    *) echo -e "${RED}--desktop sconosciuto: $DESKTOP (usa gnome, kde, both, auto)${NC}" >&2; exit 1 ;;
esac

# Listener used by autostart / manual start: the frontend of this session.
if [ "$WANT_KDE" -eq 1 ]; then LISTENER_ACTIVE="$LISTENER_KDE"; else LISTENER_ACTIVE="$LISTENER_GNOME"; fi

stop_listener() {
    pkill -f 'opencode-tray-listener.py' 2>/dev/null || true
}

if [ "$UNINSTALL" -eq 1 ]; then
    echo -e "${GREEN}=== Opencode Tray - Uninstall Linux ===${NC}"
    # Remove every frontend actually installed, whichever session runs this.
    if [ -d "$EXT_DIR" ]; then
        if command -v gnome-extensions &>/dev/null; then
            gnome-extensions disable "$EXT_UUID" 2>/dev/null || true
        fi
        rm -rf "$EXT_DIR"
        echo "[uninstall] Estensione GNOME rimossa"
    fi
    if [ -d "$PLASMOID_DIR" ]; then
        if command -v kpackagetool6 &>/dev/null; then
            kpackagetool6 --type Plasma/Applet --remove "$PLASMOID_ID" >/dev/null 2>&1 || true
        fi
        rm -rf "$PLASMOID_DIR"
        echo "[uninstall] Plasmoid KDE rimosso"
    fi
    rm -f "$AUTOSTART_FILE"
    stop_listener
    echo "[uninstall] Autostart e listener rimossi"
    if [ "$KEEP_SETTINGS" -eq 0 ]; then
        rm -rf "$SETTINGS_DIR"
        echo "[uninstall] Impostazioni rimosse ($SETTINGS_DIR)"
    fi
    if [ "$KEEP_PLUGIN" -eq 0 ]; then
        rm -f "$PLUGIN_DST"
        echo "[uninstall] Plugin opencode rimosso ($PLUGIN_DST)"
    fi
    echo "Frontend rimosso: su GNOME ricarica la shell (Alt+F2 r / riconnetti), su KDE il widget sparisce subito."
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
if [ "$WANT_GNOME" -eq 0 ] && [ "$WANT_KDE" -eq 0 ]; then
    echo -e "${RED}Nessun frontend rilevato: usa --desktop gnome|kde|both${NC}"; exit 1
fi

# 2a. GNOME extension (clean copy: no stale files from older versions)
if [ "$WANT_GNOME" -eq 1 ]; then
    mkdir -p "$EXT_DIR"
    rm -rf "$EXT_DIR"
    mkdir -p "$EXT_DIR"
    cp -r "$SCRIPT_DIR/gnome-extension/"* "$EXT_DIR/"
    if [ -f "$EXT_DIR/manifest.json" ]; then
        mv "$EXT_DIR/manifest.json" "$EXT_DIR/metadata.json" || true
    fi
    # Ensure metadata declares the running GNOME Shell version: otherwise GNOME
    # marks the extension "Out of date" and never loads it (e.g. Shell 51).
    if command -v gnome-shell &>/dev/null; then
        SHELL_MAJOR="$(gnome-shell --version 2>/dev/null | grep -oE '[0-9]+' | head -1 || true)"
        if [ -n "$SHELL_MAJOR" ]; then
            python3 - "$EXT_DIR/metadata.json" "$SHELL_MAJOR" <<'PY'
import json, sys
path, version = sys.argv[1], sys.argv[2]
try:
    with open(path) as f:
        meta = json.load(f)
    versions = meta.setdefault('shell-version', [])
    if version not in versions:
        versions.append(version)
        with open(path, 'w') as f:
            json.dump(meta, f, indent=2)
            f.write('\n')
        print(f"[install] Added shell version {version} to metadata")
except Exception as exc:
    print(f"[install] Could not update shell-version: {exc}")
PY
        fi
    fi
    chmod +x "$LISTENER_GNOME" 2>/dev/null || true
    chmod +x "$EXT_DIR"/tools/*.py 2>/dev/null || true
    echo "[install] Estensione GNOME installata in $EXT_DIR"
fi

# 2b. KDE plasmoid: staged package (shared model, icons and scripts copied in)
if [ "$WANT_KDE" -eq 1 ]; then
    if ! command -v kpackagetool6 &>/dev/null; then
        echo -e "${RED}kpackagetool6 mancante: installa plasma-workspace o usa --desktop gnome${NC}"
        exit 1
    fi
    STAGE_DIR="$(mktemp -d)"
    trap 'rm -rf "$STAGE_DIR"' EXIT
    bash "$SCRIPT_DIR/plasma-applet/tools/stage.sh" "$STAGE_DIR/pkg" >/dev/null
    if [ -d "$PLASMOID_DIR" ]; then
        kpackagetool6 --type Plasma/Applet --upgrade "$STAGE_DIR/pkg" >/dev/null
    else
        kpackagetool6 --type Plasma/Applet --install "$STAGE_DIR/pkg" >/dev/null
    fi
    echo "[install] Plasmoid KDE installato in $PLASMOID_DIR"
    echo "[install] Esegui 'bash linux-start.sh' per aggiungere il widget 'OpenCode Tray' al pannello"
fi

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
  "position": "right-right"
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
Exec=bash -c "python3 $LISTENER_ACTIVE &"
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
        if ss -H -ltn "sport = :$PORT" 2>/dev/null | awk '{f=1} END{exit !f}'; then
            return 0
        fi
        ss -ltn 2>/dev/null | awk -v p="$PORT" '$4 ~ ("[:.]" p "$") {f=1} END{exit !f}'
    else
        pgrep -f 'opencode-tray-listener.py' &>/dev/null
    fi
}
if ! port_running; then
    nohup python3 "$LISTENER_ACTIVE" > /tmp/opencode-tray-listener.log 2>&1 &
    echo "[install] Listener avviato (PID $!) su $PORT"
else
    echo "[install] Listener già attivo su $PORT"
fi

# 7. Enable the GNOME extension (if a GNOME session is active)
if [ "$WANT_GNOME" -eq 1 ] && command -v gnome-extensions &>/dev/null; then
    gnome-extensions enable "$EXT_UUID" 2>/dev/null || true
    echo "[install] Estensione abilitata (se non è visibile: Alt+F2 r su X11, logout/login su Wayland)"
fi

echo -e "${GREEN}[install] Done.${NC}"
[ "$WANT_GNOME" -eq 1 ] && echo "    Estensione GNOME: $EXT_DIR"
[ "$WANT_KDE" -eq 1 ] && echo "    Plasmoid KDE:     $PLASMOID_DIR"
echo "    Listener:         $LISTENER_ACTIVE"
echo "    Plugin:           $PLUGIN_DST"
echo "    Settings:         $SETTINGS_FILE"
echo "    Autostart:        $AUTOSTART_FILE"
