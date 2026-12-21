#!/bin/bash
# linux-start.sh
# Starts the listener and the frontend of the running session:
#   GNOME -> enables (or reloads) the GNOME Shell extension
#   KDE   -> ensures the plasmoid is in a panel and starts/restarts plasmashell
#            when the installed plasmoid is newer than the running process.
#
#   bash linux-start.sh [--no-restart]
#   python3 gnome-extension/tools/send-test-state.py attention   # fake payload

set -euo pipefail

NO_RESTART=0
while [ $# -gt 0 ]; do
    case "$1" in
        --no-restart) NO_RESTART=1 ;;
        -h|--help)
            sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
            exit 0 ;;
        *) echo "[start] Opzione sconosciuta: $1" >&2; exit 1 ;;
    esac
    shift
done

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
EXT_UUID="opencode-tray@local"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"
PLASMOID_ID="org.opencode.tray"
PLASMOID_DIR="$HOME/.local/share/plasma/plasmoids/$PLASMOID_ID"
LISTENER_GNOME="$EXT_DIR/listener/opencode-tray-listener.py"
LISTENER_KDE="$PLASMOID_DIR/contents/scripts/listener/opencode-tray-listener.py"
SETTINGS="$HOME/.config/opencode-tray/settings.json"
LOG="/tmp/opencode-tray-listener.log"
STATE="${OPENCODE_TRAY_STATE_FILE:-/tmp/opencode-tray-state.json}"

session_is_kde() {
    if [ -n "${XDG_CURRENT_DESKTOP:-}" ]; then
        case "$XDG_CURRENT_DESKTOP" in
            *KDE*|*Plasma*) return 0 ;;
            *) return 1 ;;
        esac
    fi
    pgrep -x plasmashell &>/dev/null
}

session_is_gnome() {
    if [ -n "${XDG_CURRENT_DESKTOP:-}" ]; then
        case "$XDG_CURRENT_DESKTOP" in
            *GNOME*) return 0 ;;
            *) return 1 ;;
        esac
    fi
    pgrep -x gnome-shell &>/dev/null
}

# Same choice as install-linux.sh: the listener of the running session, with
# a fallback to the other installed frontend.
if session_is_kde; then
    LISTENER="$LISTENER_KDE"
    [ -f "$LISTENER" ] || LISTENER="$LISTENER_GNOME"
elif session_is_gnome; then
    LISTENER="$LISTENER_GNOME"
    [ -f "$LISTENER" ] || LISTENER="$LISTENER_KDE"
else
    LISTENER="$LISTENER_GNOME"
    [ -f "$LISTENER" ] || LISTENER="$LISTENER_KDE"
fi
if [ ! -f "$LISTENER" ]; then
    echo "[start] Listener non trovato ($LISTENER): esegui prima install-linux.sh" >&2
    exit 1
fi
if ! command -v python3 &>/dev/null; then
    echo "[start] python3 mancante" >&2
    exit 1
fi

PORT=47110
if [ -f "$SETTINGS" ]; then
    READ_PORT="$(python3 -c 'import json, sys
try:
    print(int(json.load(open(sys.argv[1])).get("port", 47110)))
except Exception:
    print(47110)' "$SETTINGS" 2>/dev/null || true)"
    if [ -n "$READ_PORT" ] && [ "$READ_PORT" -gt 0 ] && [ "$READ_PORT" -le 65535 ] 2>/dev/null; then
        PORT="$READ_PORT"
    fi
fi

# Linux start time (epoch seconds) of a process, from /proc/<pid>/stat's
# starttime ticks and /proc/stat btime (not the /proc/<pid> dentry mtime).
proc_start_epoch() {
    local pid="$1" ticks clk btime
    ticks="$(sed 's/.*) //' "/proc/$pid/stat" 2>/dev/null | awk '{print $20}')"
    clk="$(getconf CLK_TCK 2>/dev/null || echo 100)"
    btime="$(awk '/^btime /{print $2}' /proc/stat 2>/dev/null || true)"
    [ -n "$ticks" ] && [ -n "$btime" ] || return 1
    awk -v b="$btime" -v t="$ticks" -v c="$clk" 'BEGIN { printf "%.3f", b + t / c }'
}

port_running() {
    if command -v ss &>/dev/null; then
        # awk consumes all input (no SIGPIPE with pipefail); fallback for ss
        # implementations without the "sport =" filter.
        if ss -H -ltn "sport = :$PORT" 2>/dev/null | awk '{f=1} END{exit !f}'; then
            return 0
        fi
        ss -ltn 2>/dev/null | awk -v p="$PORT" '$4 ~ ("[:.]" p "$") {f=1} END{exit !f}'
    else
        pgrep -f 'opencode-tray-listener.py' &>/dev/null
    fi
}

# 1. Listener (if not already active)
if ! port_running; then
    echo "[start] Starting listener on $PORT..."
    OPENCODE_TRAY_PORT="$PORT" nohup python3 "$LISTENER" > "$LOG" 2>&1 &
    LISTENER_PID=$!
    for _ in $(seq 1 30); do
        port_running && break
        sleep 0.1
    done
    if ! port_running; then
        echo "[start] Listener non in ascolto su $PORT (log: $LOG)" >&2
        tail -n 5 "$LOG" >&2 2>/dev/null || true
        exit 1
    fi
    echo "[start] Listener started (PID $LISTENER_PID) on $PORT"
else
    echo "[start] Listener already on $PORT"
fi

# 2. GNOME Shell extension: enable, or disable+enable to reload the code.
start_gnome() {
    if [ ! -d "$EXT_DIR" ]; then
        echo "[start] Estensione GNOME non installata ($EXT_DIR): esegui install-linux.sh --desktop gnome" >&2
        return 1
    fi
    if ! command -v gnome-extensions &>/dev/null; then
        echo "[start] gnome-extensions non trovato: esegui il login GNOME e riprova" >&2
        return 1
    fi
    local enabled
    enabled="$(gnome-extensions list --enabled 2>/dev/null || true)"
    if printf '%s\n' "$enabled" | awk -v id="$EXT_UUID" '$0 == id {f=1} END{exit !f}'; then
        echo "[start] Reloading GNOME extension $EXT_UUID..."
        gnome-extensions disable "$EXT_UUID" >/dev/null 2>&1 || true
    else
        echo "[start] Enabling GNOME extension $EXT_UUID..."
    fi
    if ! gnome-extensions enable "$EXT_UUID" >/dev/null 2>&1; then
        echo "[start] Impossibile abilitare $EXT_UUID: verifica la sessione GNOME" >&2
        return 1
    fi
    local info
    for _ in $(seq 1 20); do
        info="$(LC_ALL=C gnome-extensions info "$EXT_UUID" 2>/dev/null || true)"
        if printf '%s\n' "$info" | awk '/^[[:space:]]*State:[[:space:]]*ACTIVE([[:space:]]|$)/ {f=1} END{exit !f}'; then
            echo "[start] GNOME extension active"
            echo "        (if the indicator is not visible: Alt+F2 r on X11, reconnect on Wayland)"
            return 0
        fi
        sleep 0.25
    done
    echo "[start] Estensione $EXT_UUID abilitata ma non ACTIVE (controlla: gnome-extensions info $EXT_UUID)" >&2
    return 1
}

restart_plasmashell() {
    echo "[start] Restarting plasmashell to load the updated plasmoid..."
    if command -v systemctl &>/dev/null && systemctl --user is-active --quiet plasma-plasmashell.service 2>/dev/null; then
        if ! systemctl --user restart plasma-plasmashell.service; then
            echo "[start] Riavvio di plasma-plasmashell.service fallito" >&2
            return 1
        fi
    elif command -v kquitapp6 &>/dev/null; then
        local old_pid
        old_pid="$(pgrep -x plasmashell | head -n 1 || true)"
        kquitapp6 plasmashell >/dev/null 2>&1 || true
        if [ -n "$old_pid" ]; then
            for _ in $(seq 1 20); do
                kill -0 "$old_pid" 2>/dev/null || break
                sleep 0.25
            done
            if kill -0 "$old_pid" 2>/dev/null; then
                echo "[start] plasmashell (PID $old_pid) non si chiude: riavvia la sessione KDE" >&2
                return 1
            fi
        fi
        if command -v kstart &>/dev/null; then
            nohup kstart plasmashell >/dev/null 2>&1 &
        else
            nohup plasmashell >/dev/null 2>&1 &
        fi
    else
        echo "[start] Impossibile riavviare plasmashell: riavvia la sessione KDE" >&2
        return 1
    fi
    for _ in $(seq 1 40); do
        if command -v qdbus6 &>/dev/null; then
            qdbus6 org.kde.plasmashell /PlasmaShell &>/dev/null && return 0
        elif pgrep -x plasmashell &>/dev/null; then
            return 0
        fi
        sleep 0.25
    done
    echo "[start] plasmashell non risponde dopo il riavvio" >&2
    return 1
}

# 3. KDE Plasma widget: restart plasmashell if the installed plasmoid is newer
#    than the running process, then add the widget to the first panel if
#    missing (idempotent: never adds a duplicate).
start_kde() {
    if [ ! -d "$PLASMOID_DIR" ]; then
        echo "[start] Plasmoid KDE non installato ($PLASMOID_DIR): esegui install-linux.sh --desktop kde" >&2
        return 1
    fi
    local pid
    pid="$(pgrep -x plasmashell | head -n 1 || true)"
    if [ -z "$pid" ]; then
        local started=0
        if command -v systemctl &>/dev/null && systemctl --user cat plasma-plasmashell.service >/dev/null 2>&1; then
            if systemctl --user start plasma-plasmashell.service; then
                started=1
            else
                echo "[start] systemctl --user start plasma-plasmashell.service fallito, provo kstart" >&2
            fi
        fi
        if [ "$started" -eq 0 ]; then
            if command -v kstart &>/dev/null; then
                nohup kstart plasmashell >/dev/null 2>&1 &
            elif command -v plasmashell &>/dev/null; then
                nohup plasmashell >/dev/null 2>&1 &
            else
                echo "[start] plasmashell non attivo e kstart/plasmashell non trovati" >&2
                return 1
            fi
        fi
        for _ in $(seq 1 40); do
            pid="$(pgrep -x plasmashell | head -n 1 || true)"
            [ -n "$pid" ] && break
            sleep 0.25
        done
        if [ -z "$pid" ]; then
            echo "[start] plasmashell non si avvia" >&2
            return 1
        fi
    fi
    local start_epoch newer=""
    start_epoch="$(proc_start_epoch "$pid" || true)"
    if [ -n "$start_epoch" ]; then
        newer="$(find "$PLASMOID_DIR" -type f ! -path '*/__pycache__/*' ! -name '*.pyc' \
            -newermt "@$start_epoch" -print -quit 2>/dev/null || true)"
    else
        newer="$(find "$PLASMOID_DIR" -type f ! -path '*/__pycache__/*' ! -name '*.pyc' \
            -newer "/proc/$pid" -print -quit 2>/dev/null || true)"
    fi
    if [ -n "$newer" ]; then
        if [ "$NO_RESTART" -eq 1 ]; then
            echo "[start] Plasmoid più nuovo di plasmashell (PID $pid): salto il riavvio (--no-restart)"
        else
            echo "[start] Plasmoid più nuovo di plasmashell (PID $pid): riavvio plasmashell (usa --no-restart per saltarlo)"
            restart_plasmashell || return 1
        fi
    fi
    if ! command -v qdbus6 &>/dev/null; then
        echo "[start] qdbus6 non trovato: aggiungi il widget 'OpenCode Tray' al pannello a mano" >&2
        return 0
    fi
    local script result
    script='
var list = panels();
var present = false;
for (var i = 0; i < list.length; i++) {
    var ws = list[i].widgets();
    for (var j = 0; j < ws.length; j++) {
        if (ws[j].type === "org.opencode.tray") present = true;
    }
}
if (present) {
    print("present");
} else if (list.length > 0) {
    list[0].addWidget("org.opencode.tray");
    print("added");
} else {
    print("nopanel");
}
'
    if ! result="$(qdbus6 org.kde.plasmashell /PlasmaShell org.kde.PlasmaShell.evaluateScript "$script" 2>&1)"; then
        echo "[start] Impossibile aggiungere il widget KDE: $result" >&2
        return 1
    fi
    result="$(printf '%s\n' "$result" | tail -n 1)"
    case "$result" in
        present) echo "[start] KDE widget already in the panel" ;;
        added)   echo "[start] KDE widget added to the panel" ;;
        nopanel) echo "[start] Nessun pannello KDE: aggiungi il widget 'OpenCode Tray' a mano" >&2; return 0 ;;
        *)       echo "[start] Risposta inattesa da plasmashell: $result" >&2; return 1 ;;
    esac
}

DETECTED=0
FRONTEND_OK=0
if session_is_gnome; then
    DETECTED=1
    if start_gnome; then FRONTEND_OK=1; fi
fi
if session_is_kde; then
    DETECTED=1
    if start_kde; then FRONTEND_OK=1; fi
fi
if [ "$DETECTED" -eq 0 ]; then
    echo "[start] Nessun frontend GNOME/KDE rilevato: listener avviato, icona non mostrata" >&2
elif [ "$FRONTEND_OK" -eq 0 ]; then
    echo "[start] Frontend rilevato ma non avviato: vedi i messaggi sopra" >&2
    exit 1
fi

echo "[start] Done. Check the indicator in the panel."
echo "        State file: $STATE"
echo "        Fake state for testing:"
echo "          python3 $SCRIPT_DIR/gnome-extension/tools/send-test-state.py attention"
