#!/bin/bash
# verify.sh - single verification entrypoint.
#
#   bash scripts/verify.sh
#
# Runs, in order: whitespace check, Node test suite, Plasma staging + QML
# tests, qmllint when available, and the frozen-tests integrity check. Exits
# non-zero as soon as a step fails.
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT"

fail=0
step() {
    echo "== $*"
}
check() {
    if "$@"; then
        echo "   ok"
    else
        echo "   FALLITO"
        fail=1
    fi
}

step "git diff --check"
check git diff --check

step "Node tests (node --test \"tests/**/*.test.mjs\")"
check node --test "tests/**/*.test.mjs"

step "Plasmoid staging (plasma-applet/tools/stage.sh)"
if bash plasma-applet/tools/stage.sh tests/artifacts/plasmoid >/dev/null; then
    echo "   ok"
    if [ -f tests/artifacts/plasmoid/contents/scripts/slot-usage.py ]; then
        echo "   ok: slot-usage.py copiato nel pacchetto"
    else
        echo "   FALLITO: slot-usage.py manca dal pacchetto staged"
        fail=1
    fi
else
    echo "   FALLITO"
    fail=1
fi

step "QML tests (tests/plasma/run-tests.sh)"
check bash tests/plasma/run-tests.sh

step "qmllint"
if command -v qmllint >/dev/null 2>&1; then
    for qml in tests/artifacts/plasmoid/contents/ui/*.qml; do
        echo "   qmllint $qml"
        if ! qmllint -I tests/artifacts/plasmoid/contents/ui "$qml"; then
            fail=1
        fi
    done
else
    echo "   saltato: qmllint non installato"
fi

step "frozen tests integrity (scripts/check-test-integrity.sh)"
check bash scripts/check-test-integrity.sh

if [ "$fail" -ne 0 ]; then
    echo "VERIFY FALLITO"
    exit 1
fi
echo "VERIFY OK"
