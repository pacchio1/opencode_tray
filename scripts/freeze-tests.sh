#!/bin/bash
# freeze-tests.sh - registra l'impronta dei test verdi in tests.sha256.
#
#   bash scripts/freeze-tests.sh
#
# Da eseguire SOLO dopo `bash scripts/verify.sh` verde e il commit dei test.
# Esclude tests/artifacts (output di staging, non versionato).
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT"

find tests -type f \
    -not -path "tests/artifacts/*" \
    \( -name "*.mjs" -o -name "*.qml" -o -name "*.py" -o -name "*.sh" \) \
    | LC_ALL=C sort | xargs sha256sum > tests.sha256
echo "tests.sha256: $(wc -l < tests.sha256) file registrati"
