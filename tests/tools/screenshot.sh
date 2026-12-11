#!/bin/bash
# Screenshot dell'area pannello per verificare lo stato dell'icona (Linux/GNOME).
#
#   bash tests/tools/screenshot.sh [uscita.png]
#
# GNOME: il pannello è nella parte SUPERIORE dello schermo.
# Cattura la striscia superiore con il primo strumento disponibile:
#   grim (Wayland), maim, gnome-screenshot, import (ImageMagick, X11).
# Richiede ImageMagick per il ritaglio; senza, salva lo schermo intero.
set -euo pipefail
OUT="${1:-$(dirname "$0")/../artifacts/screen.png}"
HEIGHT=40
mkdir -p "$(dirname "$OUT")"

full="$(dirname "$OUT")/.full-$$.png"
trap 'rm -f "$full"' EXIT

if command -v grim >/dev/null 2>&1; then
    grim "$full"
elif command -v maim >/dev/null 2>&1; then
    maim "$full"
elif command -v gnome-screenshot >/dev/null 2>&1; then
    gnome-screenshot -f "$full"
elif command -v import >/dev/null 2>&1; then
    import -window root "$full"
else
    echo "nessuno strumento di cattura disponibile (grim/maim/gnome-screenshot/import)" >&2
    exit 1
fi

if command -v convert >/dev/null 2>&1; then
    w="$(identify -format '%w' "$full")"
    # Linux: pannello in alto -> striscia superiore
    convert "$full" -crop "${w}x${HEIGHT}+0+0" +repage "$OUT"
else
    cp "$full" "$OUT"
fi
echo "screenshot: $OUT"
