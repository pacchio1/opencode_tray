#!/bin/bash
# Screenshot dell'area pannello per verificare lo stato dell'icona (Linux/GNOME).
#
#   bash tests/tools/screenshot.sh [uscita.png]
#
# GNOME: il pannello è nella parte SUPERIORE dello schermo.
# Cattura la striscia superiore con il primo strumento disponibile.
#
# X11:   maim, gnome-screenshot, import (ImageMagick)
# Wayland: grim, gnome-screenshot, D-Bus org.gnome.Shell.Screenshot
#          (import funziona SOLO su X11: su Wayland non cattura nulla e va in errore)
#
# Richiede ImageMagick (convert) per il ritaglio; senza, salva lo schermo intero.
# Uscita: 0 = cattura riuscita, 2 = nessuno strumento di cattura disponibile.
set -euo pipefail
OUT="${1:-$(dirname "$0")/../artifacts/screen.png}"
HEIGHT=40
mkdir -p "$(dirname "$OUT")"

full="$(dirname "$OUT")/.full-$$.png"
trap 'rm -f "$full"' EXIT

# Tentativo via D-Bus della shell GNOME (ultima risorsa: alcune sessioni la
# negano con "Screenshot is not allowed").
shell_shot() {
    command -v gdbus >/dev/null 2>&1 || return 1
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
        --method org.gnome.Shell.Screenshot.Screenshot false false "$1" >/dev/null 2>&1
    [ -s "$1" ]
}

capture() {
    if [ "${XDG_SESSION_TYPE:-}" = "wayland" ] || { [ -z "${XDG_SESSION_TYPE:-}" ] && [ -n "${WAYLAND_DISPLAY:-}" ]; }; then
        # --- Wayland ---
        if command -v grim >/dev/null 2>&1; then
            grim "$1"
        elif command -v gnome-screenshot >/dev/null 2>&1; then
            gnome-screenshot -f "$1"
        elif shell_shot "$1"; then
            return 0
        else
            echo "Wayland: nessuno strumento di cattura (installa grim, oppure gnome-screenshot)" >&2
            echo "         ImageMagick 'import' non funziona su Wayland" >&2
            return 2
        fi
    else
        # --- X11 ---
        if command -v maim >/dev/null 2>&1; then
            maim "$1"
        elif command -v gnome-screenshot >/dev/null 2>&1; then
            gnome-screenshot -f "$1"
        elif command -v import >/dev/null 2>&1; then
            import -window root "$1"
        else
            echo "nessuno strumento di cattura disponibile (maim/gnome-screenshot/import)" >&2
            return 2
        fi
    fi
}

if ! capture "$full"; then
    exit 2
fi
[ -s "$full" ] || { echo "cattura vuota: $full" >&2; exit 2; }

if command -v convert >/dev/null 2>&1; then
    w="$(identify -format '%w' "$full")"
    # Linux: pannello in alto -> striscia superiore
    convert "$full" -crop "${w}x${HEIGHT}+0+0" +repage "$OUT"
else
    cp "$full" "$OUT"
fi
echo "screenshot: $OUT"
