# Screenshot dell'area tray/panel per verificare visivamente lo stato dell'icona.
#
#   powershell -ExecutionPolicy Bypass -File tests/tools/screenshot.ps1
#   powershell -ExecutionPolicy Bypass -File tests/tools/screenshot.ps1 -Expect working
#
# Windows: cattura la striscia INFERIORE dello schermo (taskbar).
# Linux:   usarе tests/tools/screenshot.sh (striscia SUPERIORE, pannello GNOME).
#
# -Expect <idle|working|attention|quota>: fallisce se quel colore non compare
# nell'area di notifica (a destra). Senza -Expect è solo un'evidenza visiva.
# -WindowTitle "titolo": cattura quella finestra invece della striscia tray.
param(
    [string] $Out,
    [ValidateSet("", "idle", "working", "attention", "quota")] [string] $Expect = "",
    [int] $Height = 60,
    [string] $WindowTitle = ""
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms, System.Drawing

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

$h = [Math]::Min($Height, $bounds.Height)
$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
if ($WindowTitle) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class TrayWin32 {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
    $handle = [TrayWin32]::FindWindow($null, $WindowTitle)
    if ($handle -eq [IntPtr]::Zero) { Write-Host "finestra non trovata: $WindowTitle" -ForegroundColor Red; exit 1 }
    $rect = New-Object TrayWin32+RECT
    [void][TrayWin32]::GetWindowRect($handle, [ref]$rect)
    $w = $rect.Right - $rect.Left
    $hh = $rect.Bottom - $rect.Top
    $bmp.Dispose()
    $bmp = New-Object System.Drawing.Bitmap($w, $hh)
    $g.Dispose()
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($rect.Left, $rect.Top, 0, 0, $bmp.Size)
} else {
    # Windows: la tray è nella parte inferiore dello schermo
    $g.CopyFromScreen($bounds.X, $bounds.Y + $bounds.Height - $h, 0, 0, $bmp.Size)
}
$g.Dispose()
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)

# conteggio dei pixel vicini ai 4 colori di stato nella parte destra (area notifica)
$tol = 30
$fromX = [int]($bounds.Width * 0.75)
$found = @{}
foreach ($name in $colors.Keys) {
    $c = $colors[$name]
    $hits = 0
    for ($y = 0; $y -lt $bmp.Height; $y++) {
        for ($x = 0; $x -lt $bmp.Width; $x++) {
            if (-not $WindowTitle -and $x -lt $fromX) { continue }
            $p = $bmp.GetPixel($x, $y)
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
