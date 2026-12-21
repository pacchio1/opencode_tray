#!/bin/bash
# check-test-integrity.sh - i test verdi committati sono congelati.
#
#   bash scripts/check-test-integrity.sh
#
# Verifica tests.sha256 (righe "sha256  path" relative alla radice del repo,
# generate da scripts/freeze-tests.sh). Se il file manca lo segnala e
# fallisce: la pipeline non deve passare senza impronte.
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT"

if [ ! -f tests.sha256 ]; then
    echo "tests.sha256 assente: esegui scripts/freeze-tests.sh dopo il verde" >&2
    exit 1
fi
sha256sum -c tests.sha256
