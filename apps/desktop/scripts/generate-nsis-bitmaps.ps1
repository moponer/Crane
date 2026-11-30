#requires -Version 5.1
<#
.SYNOPSIS
  Regenerates the NSIS wizard bitmaps from the Crane app icon.

.DESCRIPTION
  electron-builder hands these files to makensis as MUI_WELCOMEFINISHPAGE_BITMAP
  (the 164x314 sidebar on the welcome/finish pages) and MUI_HEADERIMAGE_BITMAP
  (the 150x57 strip on the inner pages). MUI requires plain 24-bit BMPs of exactly
  those sizes, so they cannot be committed as PNG and scaled at build time.

  The art is derived from src/images/icon.png: the ink bird is cropped to its
  bounding box and laid out on white with the Crane wordmark. Keeping the icon as
  the single source of truth stops the installer art from drifting from the app
  icon (the previous bitmaps were leftover goose documentation artwork).

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/generate-nsis-bitmaps.ps1
#>
param(
  [string]$SourceIcon = (Join-Path $PSScriptRoot '..\src\images\icon.png'),
  [string]$SidebarPath = (Join-Path $PSScriptRoot '..\electron-builder.nsis.sidebar.bmp'),
  [string]$HeaderPath = (Join-Path $PSScriptRoot '..\electron-builder.nsis.header.bmp')
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$ink = [System.Drawing.Color]::FromArgb(255, 0x2b, 0x31, 0x38)
$paper = [System.Drawing.Color]::White

# Crop the app icon down to the bird: the PNG carries a white rounded card on a
# transparent canvas, and the installer pages are already white.
function Get-InkBounds([System.Drawing.Bitmap]$Bitmap) {
  $minX = $Bitmap.Width; $minY = $Bitmap.Height; $maxX = -1; $maxY = -1
  for ($y = 0; $y -lt $Bitmap.Height; $y += 2) {
    for ($x = 0; $x -lt $Bitmap.Width; $x += 2) {
      $c = $Bitmap.GetPixel($x, $y)
      if ($c.A -gt 40 -and ($c.R -lt 200 -or $c.G -lt 200 -or $c.B -lt 200)) {
        if ($x -lt $minX) { $minX = $x }
        if ($x -gt $maxX) { $maxX = $x }
        if ($y -lt $minY) { $minY = $y }
        if ($y -gt $maxY) { $maxY = $y }
      }
    }
  }
  if ($maxX -lt 0) { throw "No ink found in '$SourceIcon'." }
  return [System.Drawing.Rectangle]::FromLTRB($minX, $minY, $maxX + 1, $maxY + 1)
}

function New-WhiteBitmap([int]$Width, [int]$Height) {
  $bitmap = New-Object System.Drawing.Bitmap $Width, $Height, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.Clear($paper)
  return @{ Bitmap = $bitmap; Graphics = $graphics }
}

function Set-HighQuality([System.Drawing.Graphics]$Graphics) {
  $Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $Graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $Graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $Graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias
}

$source = [System.Drawing.Bitmap]::FromFile((Resolve-Path $SourceIcon))
try {
  $bounds = Get-InkBounds $source
  $bird = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $birdGraphics = [System.Drawing.Graphics]::FromImage($bird)
  $birdGraphics.DrawImage(
    $source,
    (New-Object System.Drawing.Rectangle 0, 0, $bounds.Width, $bounds.Height),
    $bounds,
    [System.Drawing.GraphicsUnit]::Pixel
  )
  $birdGraphics.Dispose()

  # Sidebar: 164x314. Bird above the wordmark, both optically centred.
  $sidebar = New-WhiteBitmap 164 314
  Set-HighQuality $sidebar.Graphics
  $birdWidth = 104
  $birdHeight = [int][math]::Round($bird.Height * ($birdWidth / $bird.Width))
  $sidebar.Graphics.DrawImage($bird, (New-Object System.Drawing.Rectangle 30, 62, $birdWidth, $birdHeight))

  $wordmark = New-Object System.Drawing.Font 'Segoe UI Semibold', 20, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
  $wordBrush = New-Object System.Drawing.SolidBrush $ink
  $wordFormat = New-Object System.Drawing.StringFormat
  $wordFormat.Alignment = [System.Drawing.StringAlignment]::Center
  $sidebar.Graphics.DrawString('Crane', $wordmark, $wordBrush, (New-Object System.Drawing.RectangleF 0, 196, 164, 32), $wordFormat)
  $sidebar.Graphics.Dispose()
  $sidebar.Bitmap.Save($SidebarPath, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $sidebar.Bitmap.Dispose()

  # Header: 150x57. Bird and wordmark sit side by side, left aligned.
  $header = New-WhiteBitmap 150 57
  Set-HighQuality $header.Graphics
  $headerBirdHeight = 34
  $headerBirdWidth = [int][math]::Round($bird.Width * ($headerBirdHeight / $bird.Height))
  $header.Graphics.DrawImage($bird, (New-Object System.Drawing.Rectangle 10, 11, $headerBirdWidth, $headerBirdHeight))

  $headerFont = New-Object System.Drawing.Font 'Segoe UI Semibold', 15, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
  $headerTextFormat = New-Object System.Drawing.StringFormat
  $headerTextFormat.LineAlignment = [System.Drawing.StringAlignment]::Center
  $header.Graphics.DrawString('Crane', $headerFont, $wordBrush, (New-Object System.Drawing.RectangleF ($10 + $headerBirdWidth + 10), 0, 90, 57), $headerTextFormat)
  $header.Graphics.Dispose()
  $header.Bitmap.Save($HeaderPath, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $header.Bitmap.Dispose()

  $wordBrush.Dispose(); $wordFormat.Dispose(); $wordmark.Dispose(); $headerFont.Dispose()
  $bird.Dispose()
}
finally {
  $source.Dispose()
}

foreach ($path in @($SidebarPath, $HeaderPath)) {
  $check = [System.Drawing.Image]::FromFile((Resolve-Path $path))
  Write-Host ("{0}: {1}x{2}" -f (Split-Path $path -Leaf), $check.Width, $check.Height)
  $check.Dispose()
}
