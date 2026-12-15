# Compila ed esegue i test di caratterizzazione della tray C# (Fase 3).
#   powershell -ExecutionPolicy Bypass -File tests/csharp/run-tests.ps1
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path -LiteralPath $csc)) {
    $csc = Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe"
}
if (-not (Test-Path -LiteralPath $csc)) { throw "csc.exe non trovato (.NET Framework 4.x mancante)." }

$outDir = Join-Path $PSScriptRoot "bin"
if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }
$exe = Join-Path $outDir "OpencodeTray.Tests.exe"

& $csc /nologo /target:exe /codepage:65001 /main:OpencodeTray.Tests.Program /out:"$exe" `
    /reference:System.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll `
    (Join-Path $Root "src\OpencodeTray.cs") `
    (Join-Path $Root "src\AssemblyInfo.cs") `
    (Join-Path $PSScriptRoot "UnitTests.cs")
if ($LASTEXITCODE -ne 0) { throw "compilazione dei test fallita" }

& $exe
exit $LASTEXITCODE
