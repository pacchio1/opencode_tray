# Smoke test unico (Fase 3): un solo comando, verde o rosso.
#
#   powershell -ExecutionPolicy Bypass -File smoke.ps1
#
# 1. test Node (modello condiviso, estensione GNOME mockata, listener HTTP, plugin)
# 2. test di caratterizzazione C# (tray)
# 3. smoke test end-to-end sulla tray Windows in esecuzione
#
# -SkipTray: salta il punto 3 (es. macchina senza tray installata).
param([switch] $SkipTray)
$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$failed = @()

Write-Host "== 1/3 test Node ==" -ForegroundColor Cyan
Push-Location $Root
try { node --test "tests/**/*.test.mjs" }
finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { $failed += "node" }

Write-Host "== 2/3 test C# ==" -ForegroundColor Cyan
powershell -ExecutionPolicy Bypass -File (Join-Path $Root "tests\csharp\run-tests.ps1")
if ($LASTEXITCODE -ne 0) { $failed += "csharp" }

if (-not $SkipTray) {
    Write-Host "== 3/4 smoke tray ==" -ForegroundColor Cyan
    powershell -ExecutionPolicy Bypass -File (Join-Path $Root "tests\smoke-tray.ps1")
    if ($LASTEXITCODE -ne 0) { $failed += "tray" }
}

Write-Host "== 4/4 screenshot area tray ==" -ForegroundColor Cyan
if (Test-Path (Join-Path $Root "tests\tools\screenshot.ps1")) {
    powershell -ExecutionPolicy Bypass -File (Join-Path $Root "tests\tools\screenshot.ps1")
    if ($LASTEXITCODE -ne 0) { $failed += "screenshot" }
} else {
    Write-Host "  screenshot.ps1 assente (solo Windows): salto"
}

if ($failed.Count -gt 0) {
    Write-Host ("SMOKE FALLITO: " + ($failed -join ", ")) -ForegroundColor Red
    exit 1
}
Write-Host "SMOKE VERDE" -ForegroundColor Green
