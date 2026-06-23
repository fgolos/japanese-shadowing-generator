$ErrorActionPreference = "Stop"

$apiUrl = "http://localhost:3000/api/generate-episode"
$streamApiUrl = "$apiUrl?streamProgress=1"
$topicsFile = Join-Path $PSScriptRoot "topics.json"
$outputDir = Join-Path $PSScriptRoot "results"

New-Item -ItemType Directory -Force -Path $outputDir | Out-Null

$topics = Get-Content $topicsFile -Raw -Encoding UTF8 | ConvertFrom-Json
$summary = @()

# Friendly labels for every milestone the universal endpoint can emit. The six
# orchestration stages are emitted by the planned-episode orchestrator; the
# generation stages are emitted by the finalized generation service during the
# execution stage.
$stageLabelMap = @{
    # Orchestration stages
    input_validation         = "Input validated"
    planning                 = "Planning episode"
    plan_validation          = "Plan validated"
    adaptation               = "Adapting plan"
    planned_input_validation = "Planned input validated"
    execution                = "Executing generation"
    # Generation stages
    validate_input           = "Input validated"
    generating_script        = "Generating script"
    script_generated         = "Script generated"
    composing_episode        = "Composing episode"
    episode_composed         = "Episode composed"
    generating_audio         = "Generating audio"
    audio_generated          = "Audio generated"
    saving_artifacts         = "Saving artifacts"
}

# Read the first non-empty value from a list of candidate sources. Used to pull
# planning metadata safely from orchestrationMeta and/or validationMeta without
# assuming either object (or any field) is present.
function Get-FirstNonEmpty {
    param([object[]]$Values)
    foreach ($value in $Values) {
        if ($null -ne $value -and "$value".Trim().Length -gt 0) {
            return $value
        }
    }
    return ""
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

        $errorCodes = if ($streamError) { "STREAM_ERROR" } else { "NO_RESULT" }

        $summary += [PSCustomObject]@{
            Id = $item.id
            RequestedText = $item.topic
            Status = "error"
            SelectedPracticeFormat = ""
            CanonicalEpisodeType = ""
            GroundingMode = ""
            PlannerConfidence = ""
            Title = ""
            ElapsedSec = $elapsed
            ErrorCodes = $errorCodes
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
            RequestedText = $item.topic
            Status = "error"
            SelectedPracticeFormat = ""
            CanonicalEpisodeType = ""
            GroundingMode = ""
            PlannerConfidence = ""
            Title = ""
            ElapsedSec = $elapsed
            ErrorCodes = ($response.errorCodes -join ", ")
            File = "$($item.id)-error.txt"
        }

        Write-Host "  Failed: $errorPath" -ForegroundColor Red
    }
    else {
        $outputPath = Join-Path $outputDir "$($item.id).json"
        $response |
            ConvertTo-Json -Depth 30 |
            Set-Content -Path $outputPath -Encoding UTF8

        $orchestrationMeta = $response.orchestrationMeta
        $validationMeta = $response.validationMeta

        $lessonTitle = if ($null -ne $response.generationResult -and $null -ne $response.generationResult.episode) {
            $response.generationResult.episode.title
        } else {
            ""
        }

        $summary += [PSCustomObject]@{
            Id = $item.id
            RequestedText = $item.topic
            Status = $response.status
            SelectedPracticeFormat = Get-FirstNonEmpty @($orchestrationMeta.selectedPracticeFormat, $validationMeta.selectedPracticeFormat)
            CanonicalEpisodeType = Get-FirstNonEmpty @($orchestrationMeta.canonicalEpisodeType, $validationMeta.canonicalEpisodeType)
            GroundingMode = Get-FirstNonEmpty @($orchestrationMeta.groundingMode, $validationMeta.groundingMode)
            PlannerConfidence = Get-FirstNonEmpty @($orchestrationMeta.plannerConfidence, $validationMeta.plannerConfidence)
            Title = $lessonTitle
            ElapsedSec = $elapsed
            ErrorCodes = ""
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