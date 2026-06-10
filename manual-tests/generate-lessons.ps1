$ErrorActionPreference = "Stop"

$apiUrl = "http://localhost:3000/api/generate-lesson"
$topicsFile = Join-Path $PSScriptRoot "topics.json"
$outputDir = Join-Path $PSScriptRoot "results"

New-Item -ItemType Directory -Force -Path $outputDir | Out-Null

$topics = Get-Content $topicsFile -Raw -Encoding UTF8 | ConvertFrom-Json
$summary = @()

foreach ($item in $topics) {
    Write-Host ""
    Write-Host "Generating: $($item.topic)" -ForegroundColor Cyan

    $body = @{
        topic = $item.topic
    } | ConvertTo-Json -Compress

    $started = Get-Date

    try {
        $response = Invoke-RestMethod `
            -Uri $apiUrl `
            -Method Post `
            -ContentType "application/json; charset=utf-8" `
            -Body ([System.Text.Encoding]::UTF8.GetBytes($body))

        $elapsed = [math]::Round(((Get-Date) - $started).TotalSeconds, 1)

        $outputPath = Join-Path $outputDir "$($item.id).json"

        $response |
            ConvertTo-Json -Depth 30 |
            Set-Content -Path $outputPath -Encoding UTF8

        $summary += [PSCustomObject]@{
            Id = $item.id
            Topic = $item.topic
            Status = $response.status
            Title = $response.lesson.title
            EstimatedDurationSec = $response.validationMeta.calculatedEstimatedDurationSec
            RepairApplied = $response.validationMeta.repairApplied
            WarningCodes = ($response.validationMeta.warningCodes -join ", ")
            ElapsedSec = $elapsed
            File = "$($item.id).json"
        }

        Write-Host "Saved: $outputPath" -ForegroundColor Green
    }
    catch {
        $elapsed = [math]::Round(((Get-Date) - $started).TotalSeconds, 1)
        $errorBody = $null

        try {
            $reader = New-Object System.IO.StreamReader(
                $_.Exception.Response.GetResponseStream()
            )
            $errorBody = $reader.ReadToEnd()
        }
        catch {
            $errorBody = $_.Exception.Message
        }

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

        Write-Host "Failed: $errorPath" -ForegroundColor Red
    }
}

$summaryPath = Join-Path $outputDir "summary.csv"
$summary | Export-Csv -Path $summaryPath -NoTypeInformation -Encoding UTF8

Write-Host ""
Write-Host "Completed." -ForegroundColor Green
Write-Host "Summary: $summaryPath"