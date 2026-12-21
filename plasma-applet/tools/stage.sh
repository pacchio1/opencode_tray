#!/bin/bash
# stage.sh - builds a complete KDE plasmoid package in <dest>.
#
# The Plasma applet shares the cost model (core.js), the icons, the listener
# and the cost window with the GNOME port. kpackagetool6 does not follow
# symlinks, so those files are copied into the package here; the installer and
# the QML tests both call this script so there is a single staging logic.
#
#   bash plasma-applet/tools/stage.sh /tmp/plasmoid-stage
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DEST="${1:?usage: stage.sh <dest>}"

rm -rf "$DEST"
mkdir -p "$DEST"
cp -r "$ROOT/plasma-applet/metadata.json" "$ROOT/plasma-applet/contents" "$DEST/"
mkdir -p "$DEST/contents/lib" "$DEST/contents/icons" "$DEST/contents/scripts/listener"

# Shared model: same file the GNOME extension imports (QML needs the .mjs
# extension to treat it as an ES module).
cp "$ROOT/gnome-extension/lib/core.js" "$DEST/contents/lib/core.mjs"
# Shared icons and scripts.
cp "$ROOT/gnome-extension/assets/"*.svg "$DEST/contents/icons/"
cp "$ROOT/gnome-extension/cost-info-window.py" "$DEST/contents/scripts/"
cp "$ROOT/gnome-extension/tools/slot-usage.py" "$DEST/contents/scripts/slot-usage.py"
cp "$ROOT/gnome-extension/listener/opencode-tray-listener.py" "$DEST/contents/scripts/listener/"
chmod +x "$DEST/contents/scripts/cost-info-window.py" \
    "$DEST/contents/scripts/slot-usage.py" \
    "$DEST/contents/scripts/listener/opencode-tray-listener.py"

echo "$DEST"
