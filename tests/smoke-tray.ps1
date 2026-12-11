# Smoke test end-to-end sulla tray Windows in esecuzione (Fase 3).
#
#   powershell -ExecutionPolicy Bypass -File tests/smoke-tray.ps1
#
# Percorsi critici verificati sulla APP REALE (non sui mock):
#   1. ricezione HTTP e parsing del protocollo plugin -> tray
#   2. registrazione delle sessioni per progetto e del costo del modello
#   3. transizioni di stato (working / attention / quota) e icona
#   4. la home non diventa un'istanza
#   5. persistenza: i totali sopravvivono al riavvio dell'app
#
# I dati dell'utente (cost-totals / cost-base) vengono salvati prima e
# ripristinati alla fine: il test non lascia tracce nei totali.
param(
    [int] $Port = 47110,
    [string] $Exe = (Join-Path $env:LOCALAPPDATA "Programs\opencode-tray\OpencodeTray.exe")
)
$ErrorActionPreference = "Stop"
$configDir = Join-Path $env:APPDATA "opencode-tray"
$totalsFile = Join-Path $configDir "cost-totals.txt"
$baseFile = Join-Path $configDir "cost-base.txt"
$logFile = Join-Path $configDir "tray.log"
$backupDir = Join-Path $env:TEMP ("opencode-tray-smoke-" + (Get-Date -Format "yyyyMMdd-HHmmss"))

$script:pass = 0
$script:fail = 0
function Check($name, $ok, $detail = "") {
    if ($ok) { $script:pass++; Write-Host "  ok   $name" -ForegroundColor Green; return }
    $script:fail++
    Write-Host "  FAIL $name $detail" -ForegroundColor Red
}

function TrayProcess { Get-Process -Name OpencodeTray -ErrorAction SilentlyContinue | Select-Object -First 1 }
function PortListening {
    (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) -ne $null
}
function WaitUntil($condition, $timeoutMs = 15000) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
        if (& $condition) { return $true }
        Start-Sleep -Milliseconds 200
    }
    return $false
}
function StopTray {
    Get-Process -Name OpencodeTray -ErrorAction SilentlyContinue | Stop-Process -Force
    WaitUntil { -not (TrayProcess) } | Out-Null
}
function StartTray {
    if (-not (Test-Path -LiteralPath $Exe)) { throw "eseguibile non trovato: $Exe" }
    if (-not (TrayProcess)) { Start-Process -FilePath $Exe -WindowStyle Hidden }
    if (-not (WaitUntil { PortListening })) { throw "la tray non si mette in ascolto su $Port" }
}
function PostState($state, $cwd, $sid = "ses_smoke", $model = $null) {
    $models = ""
    if ($model) { $models = $model }
    $sessions = "$sid|smoke-proj|$cwd|$state|motivo smoke|attivita smoke|0|0|0|$models"
    $body = @{
        state = $state; reason = "smoke"; sessions = $sessions; timing = "1000|500|250"
    } | ConvertTo-Json
    Invoke-RestMethod -Uri "http://127.0.0.1:$Port/state" -Method Post -Body $body `
        -ContentType "application/json" -TimeoutSec 5 | Out-Null
    Start-Sleep -Milliseconds 400
}
function LogContains($text, $sinceLine) {
    $lines = @(Get-Content -LiteralPath $logFile -ErrorAction SilentlyContinue)
    $tail = if ($sinceLine -lt $lines.Count) { $lines[$sinceLine..($lines.Count - 1)] } else { @() }
    ($tail -join "`n").Contains($text)
}
function LogLineCount { @(Get-Content -LiteralPath $logFile -ErrorAction SilentlyContinue).Count }

# La tray aggrega il PEGGIORE stato tra le istanze: during the smoke test a real
# opencode session may already be working/attention, so the transition line for
# the expected state can be missing. The aggregate must however be AT LEAST the
# expected state (severity order idle < working < attention < quota).
$script:sev = @{ Idle = 0; Working = 1; Attention = 2; Quota = 3 }
function LastStateSince($sinceLine) {
    $lines = @(Get-Content -LiteralPath $logFile -ErrorAction SilentlyContinue)
    $tail = if ($sinceLine -lt $lines.Count) { $lines[$sinceLine..($lines.Count - 1)] } else { @() }
    $state = "Idle"
    foreach ($l in $tail) {
        if ($l -match "stato -> (Idle|Working|Attention|Quota)") { $state = $Matches[1] }
    }
    # nessuna transizione dopo il mark: vale l'ultimo stato del log
    # (la tray puo' essere gia' in quello stato per una sessione reale)
    if (-not ($tail -join "`n" -match "stato -> ")) {
        for ($i = $lines.Count - 1; $i -ge 0; $i--) {
            if ($lines[$i] -match "stato -> (Idle|Working|Attention|Quota)") { $state = $Matches[1]; break }
        }
    }
    return $state
}
function CheckState($name, $expected, $sinceLine) {
    $last = LastStateSince $sinceLine
    Check $name ($script:sev[$last] -ge $script:sev[$expected]) "ultimo stato: $last (atteso almeno $expected)"
}

Write-Host "== smoke test tray ==" -ForegroundColor Cyan
if (-not (TrayProcess)) { StartTray }

# --- backup dei dati utente
New-Item -ItemType Directory -Path $backupDir | Out-Null
if (Test-Path -LiteralPath $totalsFile) { Copy-Item -LiteralPath $totalsFile -Destination $backupDir }
if (Test-Path -LiteralPath $baseFile) { Copy-Item -LiteralPath $baseFile -Destination $backupDir }
Write-Host "  dati utente salvati in $backupDir"

try {
    # 1-3: protocollo, sessione+costo, transizioni di stato
    $modelRecord = "opencode|smoke-model|smoke-model|1000|100|0|10|5|0.0040"
    $cwd = Join-Path $env:TEMP "smoke-project"
    $mark = LogLineCount
    PostState "working" $cwd "ses_smoke" $modelRecord
    CheckState "stato working registrato" "Working" $mark
    PostState "attention" $cwd "ses_smoke" $modelRecord
    CheckState "stato attention registrato" "Attention" $mark
    PostState "quota" $cwd "ses_smoke" $modelRecord
    CheckState "stato quota registrato" "Quota" $mark

    # 4: home non e' un progetto
    $homeMark = LogLineCount
    PostState "working" $env:USERPROFILE "ses_home"
    Start-Sleep -Milliseconds 300
    $totals = Get-Content -LiteralPath $totalsFile -Raw -ErrorAction SilentlyContinue
    Check "la home non diventa istanza" (-not ($totals -and $totals.ToLower().Contains(("C|" + $env:USERPROFILE.ToLower() + "|"))))

    # 2: sessione e prezzo del modello scritti nei totali
    $totals = Get-Content -LiteralPath $totalsFile -Raw -ErrorAction SilentlyContinue
    Check "sessione registrata per progetto" ($totals -and $totals.Contains("smoke-proj"))
    Check "costo del modello registrato" ($totals -and $totals.Contains("smoke-model") -and $totals.Contains("0.004000"))

    # nessun errore nuovo nel log (osservabilita' della fase 2)
    $errMark = LogLineCount
    PostState "working" $cwd "ses_smoke" $modelRecord
    Check "nessun errore durante l'invio" (-not (LogContains "ERRORE" $errMark))

    # P1: richiesta con Content-Length enorme -> 413, nessuna eccezione
    $bigMark = LogLineCount
    $out = (node (Join-Path $PSScriptRoot "tools\oversized-request.mjs") $Port | Out-String)
    Check "richiesta oversize rifiutata con 413" ($out -match "STATUS: 413") $out.Trim()
    Check "richiesta oversize senza errore nel log" (-not (LogContains "ERRORE" $bigMark))

    # 5: persistenza al riavvio
    StopTray
    StartTray
    $totals = Get-Content -LiteralPath $totalsFile -Raw -ErrorAction SilentlyContinue
    Check "totali sopravvivono al riavvio" ($totals -and $totals.Contains("smoke-model"))
    Check "tray in ascolto dopo il riavvio" (PortListening)
}
finally {
    # ripristino dei dati utente
    StopTray
    if (Test-Path -LiteralPath (Join-Path $backupDir "cost-totals.txt")) {
        Copy-Item -LiteralPath (Join-Path $backupDir "cost-totals.txt") -Destination $totalsFile -Force
    } else { Remove-Item -LiteralPath $totalsFile -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath (Join-Path $backupDir "cost-base.txt")) {
        Copy-Item -LiteralPath (Join-Path $backupDir "cost-base.txt") -Destination $baseFile -Force
    }
    StartTray
    Write-Host "  dati utente ripristinati" -ForegroundColor DarkGray
}

Write-Host ("smoke tray: {0} passati, {1} falliti" -f $script:pass, $script:fail)
if ($script:fail -gt 0) { exit 1 }
