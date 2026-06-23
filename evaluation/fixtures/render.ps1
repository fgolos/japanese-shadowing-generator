# Provenance / reproducibility helper for the synthetic image fixtures.
#
# This script is NOT a runtime dependency of the evaluation harness or the
# production application. It exists only so a maintainer can regenerate the
# committed PNG renderings from the editable SVG sources on a Windows machine
# that has .NET (System.Drawing / GDI+) and a Japanese font installed.
#
# The committed PNG files under evaluation/fixtures/images/ are the canonical
# input consumed by the evaluation corpus. They have all text baked into pixels
# and therefore require no font at evaluation time.
#
# Usage (Windows PowerShell):
#   powershell -ExecutionPolicy Bypass -File evaluation/fixtures/render.ps1

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Drawing

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$sourceDir = Join-Path $here "source"
$imageDir = Join-Path $here "images"

if (-not (Test-Path $imageDir)) {
    New-Item -ItemType Directory -Path $imageDir | Out-Null
}

# Pick the first installed Japanese-capable font from the SVG fallback list.
$installed = New-Object System.Drawing.Text.InstalledFontCollection
$installedNames = $installed.Families | ForEach-Object { $_.Name }
$preferred = @("Noto Sans JP", "Yu Gothic", "Meiryo", "MS Gothic")
$fontName = $null
foreach ($name in $preferred) {
    if ($installedNames -contains $name) { $fontName = $name; break }
}
if ($null -eq $fontName) {
    throw "No Japanese-capable font found. Install one of: $($preferred -join ', ')"
}
Write-Host "Rendering with font: $fontName"

function Get-Attr([string]$attrs, [string]$name) {
    $m = [regex]::Match($attrs, "$name\s*=\s*""([^""]*)""")
    if ($m.Success) { return $m.Groups[1].Value }
    return $null
}

function Convert-HexColor([string]$hex) {
    if ([string]::IsNullOrWhiteSpace($hex)) { return [System.Drawing.Color]::FromArgb(28, 28, 28) }
    $hex = $hex.TrimStart('#')
    $r = [Convert]::ToInt32($hex.Substring(0, 2), 16)
    $g = [Convert]::ToInt32($hex.Substring(2, 2), 16)
    $b = [Convert]::ToInt32($hex.Substring(4, 2), 16)
    return [System.Drawing.Color]::FromArgb($r, $g, $b)
}

$svgFiles = Get-ChildItem -Path $sourceDir -Filter "*.svg"
foreach ($svg in $svgFiles) {
    # Read as UTF-8 so Japanese text is decoded correctly under PS 5.1.
    $content = [System.IO.File]::ReadAllText($svg.FullName, [System.Text.Encoding]::UTF8)

    $width = 1200
    $height = 1600
    $sizeMatch = [regex]::Match($content, "width=""(\d+)""\s+height=""(\d+)""")
    if ($sizeMatch.Success) {
        $width = [int]$sizeMatch.Groups[1].Value
        $height = [int]$sizeMatch.Groups[2].Value
    }

    $bitmap = New-Object System.Drawing.Bitmap($width, $height)
    $bitmap.SetResolution(96, 96)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
    $graphics.Clear([System.Drawing.Color]::White)

    # Draw <rect> fills (backgrounds, dividers).
    foreach ($rectMatch in [regex]::Matches($content, "<rect\b([^>]*)/?>")) {
        $attrs = $rectMatch.Groups[1].Value
        $rx = Get-Attr $attrs "x"; $ry = Get-Attr $attrs "y"
        $rw = Get-Attr $attrs "width"; $rh = Get-Attr $attrs "height"
        $rfill = Get-Attr $attrs "fill"
        if ($null -eq $rx -or $null -eq $rw) { continue }
        if ($rfill -eq "#ffffff") { continue }  # already cleared to white
        $brush = New-Object System.Drawing.SolidBrush(Convert-HexColor $rfill)
        $graphics.FillRectangle($brush, [float]$rx, [float]$ry, [float]$rw, [float]$rh)
        $brush.Dispose()
    }

    # Draw <text> elements. SVG y is the text baseline.
    foreach ($textMatch in [regex]::Matches($content, "<text\b([^>]*)>([\s\S]*?)</text>")) {
        $attrs = $textMatch.Groups[1].Value
        $text = $textMatch.Groups[2].Value
        $text = $text -replace "&amp;", "&" -replace "&lt;", "<" -replace "&gt;", ">"

        $x = [float](Get-Attr $attrs "x")
        $y = [float](Get-Attr $attrs "y")
        $fontSize = [float](Get-Attr $attrs "font-size")
        if ($fontSize -le 0) { $fontSize = 40 }
        $weight = Get-Attr $attrs "font-weight"
        $style = [System.Drawing.FontStyle]::Regular
        if ($weight -eq "bold") { $style = [System.Drawing.FontStyle]::Bold }
        $fill = Get-Attr $attrs "fill"

        $font = New-Object System.Drawing.Font($fontName, $fontSize, $style, [System.Drawing.GraphicsUnit]::Pixel)
        $family = $font.FontFamily
        # Convert baseline Y to top Y for DrawString (which draws from the top).
        $ascent = $family.GetCellAscent($style)
        $emHeight = $family.GetEmHeight($style)
        $ascentPixels = $fontSize * $ascent / $emHeight
        $topY = $y - $ascentPixels

        $brush = New-Object System.Drawing.SolidBrush(Convert-HexColor $fill)
        $format = New-Object System.Drawing.StringFormat
        $format.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap
        $graphics.DrawString($text, $font, $brush, [float]$x, [float]$topY, $format)
        $brush.Dispose()
        $font.Dispose()
    }

    $outPath = Join-Path $imageDir ($svg.BaseName + ".png")
    $bitmap.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose()
    $bitmap.Dispose()
    Write-Host "Rendered $($svg.Name) -> $([System.IO.Path]::GetFileName($outPath)) (${width}x${height})"
}

Write-Host "Done."
