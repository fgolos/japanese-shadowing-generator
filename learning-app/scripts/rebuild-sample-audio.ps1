$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$lessonPath = Join-Path $repoRoot "learning-app/data/lesson.mock.json"
$syncPath = Join-Path $repoRoot "learning-app/data/sync.mock.json"
$txtPath = Join-Path $repoRoot "learning-app/assets/downloads/lesson-script.txt"
$audioPath = Join-Path $repoRoot "learning-app/assets/audio/lesson-sample.mp3"
$buildDir = Join-Path $repoRoot "learning-app/assets/audio/build"

$ffmpegCmd = Get-Command ffmpeg -ErrorAction SilentlyContinue
$ffprobeCmd = Get-Command ffprobe -ErrorAction SilentlyContinue
if (-not $ffmpegCmd -or -not $ffprobeCmd) {
  throw "ffmpeg/ffprobe are required. Ensure FFmpeg is installed and available in PATH."
}
$ffmpeg = $ffmpegCmd.Source
$ffprobe = $ffprobeCmd.Source

if (Test-Path $buildDir) {
  Remove-Item -Recurse -Force $buildDir
}
New-Item -ItemType Directory -Path $buildDir | Out-Null

$lesson = Get-Content $lessonPath -Raw -Encoding UTF8 | ConvertFrom-Json
$sync = Get-Content $syncPath -Raw -Encoding UTF8 | ConvertFrom-Json
$txtLines = Get-Content $txtPath -Encoding UTF8 | Where-Object { $_.Trim().Length -gt 0 }

if ($lesson.segments.Count -ne $txtLines.Count) {
  throw "lesson.mock.json segment count does not match lesson-script.txt line count."
}

for ($i = 0; $i -lt $lesson.segments.Count; $i++) {
  if ($lesson.segments[$i].text -ne $txtLines[$i]) {
    throw "Transcript mismatch at segment index $i between JSON and TXT."
  }
}

Add-Type -AssemblyName System.Speech
$voiceProbe = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice = $voiceProbe.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -eq "ja-JP" } | Select-Object -First 1
if (-not $voice) {
  throw "No ja-JP local voice installed."
}
$voiceProbe.Dispose()

function New-JaSynth {
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $s.SelectVoice($voice.VoiceInfo.Name)
  $s.Rate = 0
  return $s
}

function Get-AudioDurationSec([string]$filePath) {
  $raw = (& $ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 $filePath).Trim()
  [double]$parsed = 0
  if ([double]::TryParse($raw, [ref]$parsed)) {
    return $parsed
  }
  return $null
}

$segmentFiles = @()
$segmentDurationsMs = @()

for ($i = 0; $i -lt $lesson.segments.Count; $i++) {
  $seg = $lesson.segments[$i]
  $wavPath = Join-Path $buildDir (("seg_{0:D2}_{1}.wav" -f ($i + 1), $seg.id))

  $durSec = $null
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    if (Test-Path $wavPath) {
      Remove-Item -Force $wavPath
    }

    $synth = New-JaSynth
    $synth.SetOutputToWaveFile($wavPath)
    $synth.Speak($seg.text)
    $synth.SetOutputToNull()
    $synth.Dispose()

    $durSec = Get-AudioDurationSec -filePath $wavPath
    if ($durSec -and $durSec -gt 0) {
      break
    }
  }

  if (-not $durSec -or $durSec -le 0) {
    throw "Failed to synthesize valid audio for segment $($seg.id): $($seg.text)"
  }

  $durMs = [int][Math]::Round($durSec * 1000)

  $segmentFiles += $wavPath
  $segmentDurationsMs += $durMs
}

$pauseMs = 350
$pauseSec = $pauseMs / 1000.0
$pauseWav = Join-Path $buildDir "pause.wav"
& $ffmpeg -y -f lavfi -i "anullsrc=r=22050:cl=mono" -t $pauseSec $pauseWav | Out-Null

$listPath = Join-Path $buildDir "concat.txt"
$listLines = New-Object System.Collections.Generic.List[string]

for ($i = 0; $i -lt $segmentFiles.Count; $i++) {
  $escapedSegment = $segmentFiles[$i].Replace("'", "''")
  $listLines.Add("file '$escapedSegment'")

  if ($i -lt $segmentFiles.Count - 1) {
    $escapedPause = $pauseWav.Replace("'", "''")
    $listLines.Add("file '$escapedPause'")
  }
}

Set-Content -Path $listPath -Value $listLines -Encoding ASCII

$tmpMp3 = Join-Path $buildDir "lesson-sample.new.mp3"
& $ffmpeg -y -f concat -safe 0 -i $listPath -codec:a libmp3lame -q:a 2 $tmpMp3 | Out-Null
Move-Item -Force $tmpMp3 $audioPath

$finalDurationSec = [double](& $ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 $audioPath)
$finalDurationMs = [int][Math]::Floor($finalDurationSec * 1000)

$newSyncSegments = @()
$currentStartMs = 0
for ($i = 0; $i -lt $lesson.segments.Count; $i++) {
  $seg = $lesson.segments[$i]
  $segDurMs = $segmentDurationsMs[$i]
  $endMs = $currentStartMs + $segDurMs

  $newSyncSegments += [PSCustomObject]@{
    id = $seg.id
    startMs = $currentStartMs
    endMs = $endMs
  }

  if ($i -lt $lesson.segments.Count - 1) {
    $currentStartMs = $endMs + $pauseMs
  } else {
    $currentStartMs = $endMs
  }
}

$sync.lessonId = $lesson.lessonId
$sync.segments = $newSyncSegments

$syncJson = $sync | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText($syncPath, $syncJson, New-Object System.Text.UTF8Encoding($false))

$lesson.audio.declaredDurationSecMetadata = [Math]::Round($finalDurationSec, 3)
$lessonJson = $lesson | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText($lessonPath, $lessonJson, New-Object System.Text.UTF8Encoding($false))

$lastEndMs = $newSyncSegments[-1].endMs
$trailingMs = $finalDurationMs - $lastEndMs

Write-Output "Rebuilt sample audio using voice: $($voice.VoiceInfo.Name)"
Write-Output "Final audio duration (ms): $finalDurationMs"
Write-Output "Final sync end (ms): $lastEndMs"
Write-Output "Trailing silence (ms): $trailingMs"
