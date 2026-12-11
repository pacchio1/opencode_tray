# Screenshot dell'area tray/panel per verificare visivamente lo stato dell'icona.
#
#   powershell -ExecutionPolicy Bypass -File tests/tools/screenshot.ps1
#   powershell -ExecutionPolicy Bypass -File tests/tools/screenshot.ps1 -Expect working
#   powershell -ExecutionPolicy Bypass -File tests/tools/screenshot.ps1 -WindowTitle "titolo"
#
# Windows: cattura la striscia INFERIORE dello schermo (taskbar).
# Linux:   usa tests/tools/screenshot.sh (striscia SUPERIORE, pannello GNOME).
#
# -Expect <idle|working|attention|quota>: fallisce se quel colore non compare
# nell'area di notifica (a destra). Senza -Expect è solo un'evidenza visiva.
# -WindowTitle "titolo": cattura quella finestra invece della striscia tray.
#
# NB: niente Add-Type / compilazione in memoria (gli antivirus la segnalano).
param(
    [string] $Out,
    [ValidateSet("", "idle", "working", "attention", "quota")] [string] $Expect = "",
    [int] $Height = 60,
    [string] $WindowTitle = ""
)
$ErrorActionPreference = "Stop"
# niente Add-Type (gli antivirus lo segnalano): caricamento assembly via .NET
foreach ($asm in @("System.Windows.Forms", "System.Drawing")) {
    [void][System.Reflection.Assembly]::LoadWithPartialName($asm)
}

$colors = @{
    idle      = @(0x15, 0x18, 0x1C)
    working   = @(0x22, 0xC5, 0x5E)
    attention = @(0xFF, 0xC1, 0x07)
    quota     = @(0xEF, 0x44, 0x44)
}

$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
if (-not $Out) {
    $dir = Join-Path $PSScriptRoot "..\artifacts"
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
    $Out = Join-Path $dir ("screen-{0:yyyyMMdd-HHmmss}.png" -f (Get-Date))
}

if ($WindowTitle) {
    # rettangolo della finestra senza P/Invoke: UI Automation (assembly gestita)
    foreach ($asm in @("UIAutomationClient", "UIAutomationTypes")) {
        [void][System.Reflection.Assembly]::LoadWithPartialName($asm)
    }
    $proc = Get-Process | Where-Object { $_.MainWindowTitle -eq $WindowTitle } | Select-Object -First 1
    if (-not $proc) { Write-Host "finestra non trovata: $WindowTitle" -ForegroundColor Red; exit 1 }
    $el = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
    $r = $el.Current.BoundingRectangle
    $x = [int]$r.X; $y = [int]$r.Y; $w = [int]$r.Width; $h = [int]$r.Height
} else {
    $x = $bounds.X; $y = $bounds.Y + $bounds.Height - [Math]::Min($Height, $bounds.Height)
    $w = $bounds.Width; $h = [Math]::Min($Height, $bounds.Height)
}

$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($x, $y, 0, 0, $bmp.Size)
$g.Dispose()
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)

# conteggio dei pixel vicini ai 4 colori di stato nella parte destra (area notifica)
$tol = 30
$fromX = [int]($w * 0.75)
$found = @{}
foreach ($name in $colors.Keys) {
    $c = $colors[$name]
    $hits = 0
    for ($py = 0; $py -lt $bmp.Height; $py++) {
        for ($px = 0; $px -lt $bmp.Width; $px++) {
            if (-not $WindowTitle -and $px -lt $fromX) { continue }
            $p = $bmp.GetPixel($px, $py)
            if ([Math]::Abs($p.R - $c[0]) -le $tol -and [Math]::Abs($p.G - $c[1]) -le $tol -and [Math]::Abs($p.B - $c[2]) -le $tol) { $hits++ }
        }
    }
    $found[$name] = $hits
}
$bmp.Dispose()

Write-Host "screenshot: $Out"
foreach ($name in @("idle", "working", "attention", "quota")) {
    Write-Host ("  {0,-10} pixel nell'area notifica: {1}" -f $name, $found[$name])
}
if ($Expect) {
    if ($found[$Expect] -gt 0) {
        Write-Host "OK: colore '$Expect' presente" -ForegroundColor Green
    } else {
        Write-Host "FAIL: colore '$Expect' non trovato (icona nascosta nell'overflow?)" -ForegroundColor Red
        exit 1
    }
}
