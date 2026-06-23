$ErrorActionPreference = "Stop"

$apiUrl = "http://localhost:3000/api/generate-episode"
$streamApiUrl = "$apiUrl?streamProgress=1"
$topicsFile = Join-Path $PSScriptRoot "topics.json"
$outputDir = Join-Path $PSScriptRoot "results"

New-Item -ItemType Directory -Force -Path $outputDir | Out-Null

$topics = Get-Content $topicsFile -Raw -Encoding UTF8 | ConvertFrom-Json
$summary = @()

$stageLabelMap = @{
    input_validation         = "Input validated"
    planning                 = "Planning episode"
    plan_validation          = "Plan validated"
    adaptation               = "Adapting plan"
    planned_input_validation = "Planned input validated"
    execution                = "Executing generation"
}

$httpClient = [System.Net.Http.HttpClient]::new()

foreach ($item in $topics) {
    Write-Host ""
    Write-Host "Generating: $($item.topic)" -ForegroundColor Cyan

    $body = @{
        input = @{
            text   = $item.topic
            images = @()
        }
        practiceFormat   = "auto"
        targetDurationSec = 300
    } | ConvertTo-Json -Compress -Depth 5

    $started = Get-Date
    $lastActiveStageLine = ""

    $response = $null
    $streamError = $null

    try {
        $request = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Post, $streamApiUrl)
        $request.Content = [System.Net.Http.StringContent]::new($body, [System.Text.Encoding]::UTF8, "application/json")

        $httpResponse = $httpClient.SendAsync(
            $request,
            [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead
        ).GetAwaiter().GetResult()

        $stream = $httpResponse.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
        $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)

        while (($line = $reader.ReadLine()) -ne $null) {
            if ([string]::IsNullOrWhiteSpace($line)) {
                continue
            }

            $event = $line | ConvertFrom-Json
            if ($event.type -eq "milestone") {
                $ts = "{0:mm\:ss\.f}" -f [TimeSpan]::FromMilliseconds($event.elapsedMs)
                $label = if ($stageLabelMap.ContainsKey($event.stage)) { $stageLabelMap[$event.stage] } else { $event.stage }
                $activeStageLine = "  Active: $label"
                $pad = [Math]::Max(0, $lastActiveStageLine.Length - $activeStageLine.Length)
                Write-Host -NoNewline "`r$activeStageLine$(' ' * $pad)"
                $lastActiveStageLine = $activeStageLine
                Write-Host ""
                Write-Host "  [+$ts] $label" -ForegroundColor DarkCyan
                continue
            }

            if ($event.type -eq "result") {
                $response = $event.payload
            }
        }

        $reader.Dispose()
        $stream.Dispose()
        $httpResponse.Dispose()
        $request.Dispose()
    }
    catch {
        $streamError = $_.Exception.Message
    }

    if ($lastActiveStageLine.Length -gt 0) {
        $clearPad = ' ' * $lastActiveStageLine.Length
        Write-Host -NoNewline "`r$clearPad`r"
    }

    $elapsed = [math]::Round(((Get-Date) - $started).TotalSeconds, 1)

    if ($streamError -or -not $response) {
        $errorBody = if ($streamError) { $streamError } else { "No result received from streamed request." }

        $errorPath = Join-Path $outputDir "$($item.id)-error.txt"
        $errorBody | Set-Content -Path $errorPath -Encoding UTF8

        $summary += [PSCustomObject]@{
            Id = $item.id
            Topic = $item.topic
            Status = "error"
            Title = ""
            EstimatedDurationSec = ""
            RepairApplied = ""
            WarningCodes = ""
            ElapsedSec = $elapsed
            File = "$($item.id)-error.txt"
        }

        Write-Host "  Failed: $errorPath" -ForegroundColor Red
    }
    elseif ($response.status -eq "error") {
        $errorBody = $response | ConvertTo-Json -Depth 30

        $errorPath = Join-Path $outputDir "$($item.id)-error.txt"
        $errorBody | Set-Content -Path $errorPath -Encoding UTF8

        $summary += [PSCustomObject]@{
            Id = $item.id
            Topic = $item.topic
            Status = "error"
            Title = ""
            EstimatedDurationSec = ""
            RepairApplied = ""
            WarningCodes = ""
            ElapsedSec = $elapsed
            File = "$($item.id)-error.txt"
        }

        Write-Host "  Failed: $errorPath" -ForegroundColor Red
    }
    else {
        $outputPath = Join-Path $outputDir "$($item.id).json"
        $response |
            ConvertTo-Json -Depth 30 |
            Set-Content -Path $outputPath -Encoding UTF8

        $lessonTitle = if ($null -ne $response.generationResult -and $null -ne $response.generationResult.episode) {
            $response.generationResult.episode.title
        } else {
            $response.lesson.title
        }

        $summary += [PSCustomObject]@{
            Id = $item.id
            Topic = $item.topic
            Status = $response.status
            Title = $lessonTitle
            EstimatedDurationSec = $response.validationMeta.calculatedEstimatedDurationSec
            RepairApplied = $response.validationMeta.repairApplied
            WarningCodes = ($response.validationMeta.warningCodes -join ", ")
            ElapsedSec = $elapsed
            File = "$($item.id).json"
        }

        Write-Host "  Saved: $outputPath" -ForegroundColor Green
    }
}

$httpClient.Dispose()

$summaryPath = Join-Path $outputDir "summary.csv"
$summary | Export-Csv -Path $summaryPath -NoTypeInformation -Encoding UTF8

Write-Host ""
Write-Host "Completed." -ForegroundColor Green
Write-Host "Summary: $summaryPath"