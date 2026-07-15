# VERSION: clipboard-summary-default-2026-07-14
param(
    [string]$OutputRoot = ".\copilot-review-logs",
    [switch]$SkipTests
)

$ErrorActionPreference = "Continue"
$ProgressPreference = "SilentlyContinue"

$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$runDir = Join-Path $OutputRoot $timestamp
New-Item -ItemType Directory -Path $runDir -Force | Out-Null

$summaryPath = Join-Path $runDir "00-summary.txt"
$commandsPath = Join-Path $runDir "01-command-results.txt"
$repoStatePath = Join-Path $runDir "02-repo-state.txt"
$testsPath = Join-Path $runDir "03-tests.txt"
$diffCheckPath = Join-Path $runDir "04-diff-check.txt"
$diffStatPath = Join-Path $runDir "05-diff-stat.txt"
$nameStatusPath = Join-Path $runDir "06-diff-name-status.txt"
$statusPath = Join-Path $runDir "07-git-status-short.txt"
$diffPath = Join-Path $runDir "08-full-diff.patch"
$trackedFilesPath = Join-Path $runDir "09-changed-files.txt"

$results = New-Object System.Collections.Generic.List[object]

function Write-Section {
    param(
        [string]$Path,
        [string]$Title,
        [string[]]$Lines
    )

    @(
        ("=" * 80)
        $Title
        ("=" * 80)
        $Lines
        ""
    ) | Out-File -FilePath $Path -Encoding utf8 -Append
}

function Invoke-LoggedCommand {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Name,

        [Parameter(Mandatory = $true)]
        [string]$Command,

        [Parameter(Mandatory = $true)]
        [string]$LogPath
    )

    $start = Get-Date
    $output = & powershell.exe -NoLogo -NoProfile -Command $Command 2>&1
    $exitCode = $LASTEXITCODE
    $end = Get-Date

    $lines = @(
        "Command: $Command"
        "Started: $($start.ToString('o'))"
        "Finished: $($end.ToString('o'))"
        "Exit code: $exitCode"
        ""
    ) + ($output | ForEach-Object { $_.ToString() })

    Write-Section -Path $LogPath -Title $Name -Lines $lines

    $results.Add([pscustomobject]@{
        Name = $Name
        Command = $Command
        ExitCode = $exitCode
        Started = $start
        Finished = $end
        DurationSec = [math]::Round(($end - $start).TotalSeconds, 2)
    })

    return [pscustomobject]@{
        ExitCode = $exitCode
        Output = ($output | ForEach-Object { $_.ToString() })
    }
}

function Test-OneDriveEperm {
    param([string[]]$Output)

    $text = $Output -join "`n"
    return (
        $text -match '(?i)\bEPERM\b' -and
        $text -match '(?i)OneDrive'
    )
}

"Copilot review evidence collection" | Out-File $summaryPath -Encoding utf8
"Run directory: $runDir" | Out-File $summaryPath -Encoding utf8 -Append
"Started: $((Get-Date).ToString('o'))" | Out-File $summaryPath -Encoding utf8 -Append
"" | Out-File $summaryPath -Encoding utf8 -Append

# Repository identity and baseline state
Invoke-LoggedCommand -Name "Current directory" -Command "Get-Location" -LogPath $repoStatePath | Out-Null
Invoke-LoggedCommand -Name "Git repository root" -Command "git rev-parse --show-toplevel" -LogPath $repoStatePath | Out-Null
Invoke-LoggedCommand -Name "Current branch" -Command "git branch --show-current" -LogPath $repoStatePath | Out-Null
Invoke-LoggedCommand -Name "HEAD commit" -Command "git rev-parse HEAD" -LogPath $repoStatePath | Out-Null
Invoke-LoggedCommand -Name "Recent commits" -Command "git log -5 --oneline --decorate" -LogPath $repoStatePath | Out-Null
Invoke-LoggedCommand -Name "Git remotes" -Command "git remote -v" -LogPath $repoStatePath | Out-Null
Invoke-LoggedCommand -Name "Node and npm versions" -Command "node --version; npm --version" -LogPath $repoStatePath | Out-Null

if (-not $SkipTests) {
    Invoke-LoggedCommand `
        -Name "npm run check:mojibake" `
        -Command "npm run check:mojibake" `
        -LogPath $testsPath | Out-Null

    Invoke-LoggedCommand `
        -Name "npm test" `
        -Command "npm test" `
        -LogPath $testsPath | Out-Null

    $evalResult = Invoke-LoggedCommand `
        -Name "npm run test:eval - first attempt" `
        -Command "npm run test:eval" `
        -LogPath $testsPath

    if ($evalResult.ExitCode -ne 0 -and (Test-OneDriveEperm -Output $evalResult.Output)) {
        Write-Section `
            -Path $testsPath `
            -Title "test:eval retry decision" `
            -Lines @(
                "A visible OneDrive EPERM failure was detected."
                "Retrying exactly once, as permitted."
            )

        Invoke-LoggedCommand `
            -Name "npm run test:eval - permitted EPERM retry" `
            -Command "npm run test:eval" `
            -LogPath $testsPath | Out-Null
    }
    elseif ($evalResult.ExitCode -ne 0) {
        Write-Section `
            -Path $testsPath `
            -Title "test:eval retry decision" `
            -Lines @(
                "The first test:eval attempt failed."
                "No visible OneDrive EPERM failure was detected."
                "No retry was performed."
            )
    }
    else {
        Write-Section `
            -Path $testsPath `
            -Title "test:eval retry decision" `
            -Lines @(
                "The first test:eval attempt passed."
                "No retry was performed."
            )
    }
}
else {
    Write-Section `
        -Path $testsPath `
        -Title "Tests skipped" `
        -Lines @("The script was run with -SkipTests.")
}

# Final review evidence
Invoke-LoggedCommand -Name "git diff --check" -Command "git diff --check" -LogPath $diffCheckPath | Out-Null
Invoke-LoggedCommand -Name "git diff --stat" -Command "git diff --stat" -LogPath $diffStatPath | Out-Null
Invoke-LoggedCommand -Name "git diff --name-status" -Command "git diff --name-status" -LogPath $nameStatusPath | Out-Null
Invoke-LoggedCommand -Name "git status --short" -Command "git status --short" -LogPath $statusPath | Out-Null
Invoke-LoggedCommand -Name "Changed tracked and untracked files" -Command "git status --short; git ls-files --others --exclude-standard" -LogPath $trackedFilesPath | Out-Null

# Write the full diff directly to avoid PowerShell formatting changes.
& git diff --binary --no-ext-diff | Out-File -FilePath $diffPath -Encoding utf8
$diffExitCode = $LASTEXITCODE
$results.Add([pscustomobject]@{
    Name = "git diff --binary --no-ext-diff"
    Command = "git diff --binary --no-ext-diff"
    ExitCode = $diffExitCode
    Started = $null
    Finished = Get-Date
    DurationSec = $null
})


function Test-LooksLikeCopilotSummary {
    param([string]$Text)

    if ([string]::IsNullOrWhiteSpace($Text)) {
        return $false
    }

    $trimmed = $Text.Trim()

    if ($trimmed.Length -lt 250) {
        return $false
    }

    $signalCount = 0
    $patterns = @(
        '(?im)^#{1,6}\s+',
        '(?i)\bsummary\b',
        '(?i)\bverification\b',
        '(?i)\bchanged files?\b',
        '(?i)\btests?\b',
        '(?i)\bgit diff\b',
        '(?i)\bgit status\b',
        '(?i)\bcommit\b',
        '(?i)\bpush\b',
        '(?i)\bpass(?:ed)?\b',
        '(?i)\bfail(?:ed|ures?)?\b'
    )

    foreach ($pattern in $patterns) {
        if ($trimmed -match $pattern) {
            $signalCount++
        }
    }

    return $signalCount -ge 4
}

$copilotSummaryPath = Join-Path $runDir "10-copilot-summary.txt"

try {
    $clipboardText = Get-Clipboard -Raw

    if (Test-LooksLikeCopilotSummary -Text $clipboardText) {
        $clipboardText.TrimEnd() |
            Out-File -FilePath $copilotSummaryPath -Encoding utf8

        Write-Section `
            -Path $summaryPath `
            -Title "Copilot summary capture" `
            -Lines @(
                "Clipboard content was accepted as Copilot's final summary."
                "Saved as: 10-copilot-summary.txt"
                "Character count: $($clipboardText.Trim().Length)"
            )
    }
    else {
        Write-Section `
            -Path $summaryPath `
            -Title "Copilot summary warning" `
            -Lines @(
                "Clipboard content was rejected because it did not look like a full Copilot implementation summary."
                "No 10-copilot-summary.txt file was created."
                "Copy Copilot's complete final summary and run the script again."
            )
    }
}
catch {
    Write-Section `
        -Path $summaryPath `
        -Title "Copilot summary warning" `
        -Lines @(
            "Automatic clipboard capture failed."
            $_.Exception.Message
            "No 10-copilot-summary.txt file was created."
        )
}

# Machine-readable command result table
$results |
    Select-Object Name, ExitCode, DurationSec, Command |
    Format-Table -AutoSize |
    Out-String -Width 300 |
    Out-File -FilePath $commandsPath -Encoding utf8

$failureCount = @($results | Where-Object { $_.ExitCode -ne 0 }).Count
$successCount = @($results | Where-Object { $_.ExitCode -eq 0 }).Count

@(
    ""
    "Finished: $((Get-Date).ToString('o'))"
    "Successful commands: $successCount"
    "Failed commands: $failureCount"
    ""
    "Files generated:"
    (Get-ChildItem $runDir -File | Sort-Object Name | ForEach-Object {
        "  $($_.Name) ($($_.Length) bytes)"
    })
) | Out-File $summaryPath -Encoding utf8 -Append

$zipPath = "$runDir.zip"
Compress-Archive -Path (Join-Path $runDir "*") -DestinationPath $zipPath -Force

Write-Host ""
Write-Host "Review evidence collected."
Write-Host "Folder: $runDir"
Write-Host "ZIP:    $zipPath"
Write-Host "Failed commands: $failureCount"

if ($failureCount -gt 0) {
    exit 1
}

exit 0
