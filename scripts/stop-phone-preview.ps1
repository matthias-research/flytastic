$ErrorActionPreference = 'Stop'
$previewRoot = Split-Path $PSScriptRoot -Parent
$statePath = Join-Path $previewRoot '.local/phone-preview.json'
if (-not (Test-Path -LiteralPath $statePath)) { Write-Output 'No phone preview is recorded.'; exit 0 }
$preview = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
foreach ($kind in @('tunnel', 'server')) {
    $processId = $preview."${kind}Pid"
    $expectedStart = [DateTimeOffset]$preview."${kind}Started"
    $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
    if (-not $process) { continue }
    if ($process.StartTime.ToUniversalTime().Ticks -ne $expectedStart.UtcDateTime.Ticks) {
        throw "Process $processId has been reused; it was not stopped."
    }
    Stop-Process -Id $processId
}
Remove-Item -LiteralPath $statePath
Write-Output 'Phone preview stopped.'
