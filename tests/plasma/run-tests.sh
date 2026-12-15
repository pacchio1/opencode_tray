#!/bin/bash
# run-tests.sh - QML tests for the KDE Plasma applet.
#
#   bash tests/plasma/run-tests.sh
#
# Stages the plasmoid (plasma-applet/tools/stage.sh) and runs qmltestrunner:
# the shared core.mjs inside the QML JS engine plus the controller logic.
# Exits 0 (with a notice) when qmltestrunner is not available, so the Node
# suite stays the only mandatory entrypoint on non-Plasma machines.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
STAGE="$ROOT/tests/artifacts/plasmoid"

RUNNER="${QMLTESTRUNNER:-}"
if [ -z "$RUNNER" ]; then
    for candidate in qmltestrunner /usr/lib/qt6/bin/qmltestrunner /usr/lib/qt5/bin/qmltestrunner; do
        if command -v "$candidate" >/dev/null 2>&1; then RUNNER="$candidate"; break; fi
    done
fi
if [ -z "$RUNNER" ]; then
    echo "qmltestrunner non trovato: test QML del plasmoid saltati (install qmltestrunner)."
    exit 0
fi

bash "$ROOT/plasma-applet/tools/stage.sh" "$STAGE" >/dev/null
echo "Plasmoid staged in $STAGE"
QT_QPA_PLATFORM="${QT_QPA_PLATFORM:-offscreen}" "$RUNNER" -input "$SCRIPT_DIR"
