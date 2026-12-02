param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$')]
    [string]$AllowedEmail,
    [ValidateRange(1024, 65535)]
    [int]$Port = 3000
)

$ErrorActionPreference = 'Stop'
$previewRoot = Split-Path $PSScriptRoot -Parent
$previewDirectory = Join-Path $previewRoot '.local'
$tunnelExecutable = Join-Path $previewDirectory 'tools/cloudflared.exe'
if (-not (Test-Path -LiteralPath $tunnelExecutable)) {
    throw 'Install the official portable cloudflared client at .local/tools/cloudflared.exe first.'
}

$portOccupied = $false
$portCheck = [System.Net.Sockets.TcpClient]::new()
try { $portCheck.Connect('127.0.0.1', $Port); $portOccupied = $true } catch {} finally { $portCheck.Dispose() }
if ($portOccupied) { throw "Port $Port is already in use. Stop the existing app before starting this preview." }

$runName = 'phone-preview-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff')
$runDirectory = Join-Path $previewDirectory $runName
New-Item -ItemType Directory -Path $runDirectory -Force | Out-Null
$tunnelOut = Join-Path $runDirectory 'tunnel.stdout.log'
$tunnelErr = Join-Path $runDirectory 'tunnel.stderr.log'
$serverOut = Join-Path $runDirectory 'server.stdout.log'
$serverErr = Join-Path $runDirectory 'server.stderr.log'
$previousPort = $env:PORT
$previousOrigin = $env:FLYTASTIC_PUBLIC_ORIGIN
$tunnelProcess = $null
$serverProcess = $null

try {
    $tunnelProcess = Start-Process -FilePath $tunnelExecutable -ArgumentList @(
        '--no-autoupdate', 'tunnel', '--protocol', 'http2', '--url', "http://127.0.0.1:$Port",
        '--allowed-mail', $AllowedEmail
    ) -WorkingDirectory $previewRoot -WindowStyle Hidden -RedirectStandardOutput $tunnelOut -RedirectStandardError $tunnelErr -PassThru

    $publicOrigin = $null
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    while ([DateTime]::UtcNow -lt $deadline) {
        if ($tunnelProcess.HasExited) { throw "Tunnel exited: $(Get-Content -LiteralPath $tunnelErr -Raw)" }
        $tunnelLog = (Get-Content -LiteralPath $tunnelOut -Raw -ErrorAction SilentlyContinue) + (Get-Content -LiteralPath $tunnelErr -Raw -ErrorAction SilentlyContinue)
        if ($tunnelLog -match 'https://[a-z0-9-]+\.trycloudflare\.com') { $publicOrigin = $Matches[0]; break }
        Start-Sleep -Milliseconds 250
    }
    if (-not $publicOrigin) { throw "No public tunnel URL was received. Check $tunnelErr" }

    $env:PORT = [string]$Port
    $env:FLYTASTIC_PUBLIC_ORIGIN = $publicOrigin
    $serverProcess = Start-Process -FilePath (Get-Command node).Source -ArgumentList 'server.mjs' -WorkingDirectory $previewRoot -WindowStyle Hidden -RedirectStandardOutput $serverOut -RedirectStandardError $serverErr -PassThru

    $serverReady = $false
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    while ([DateTime]::UtcNow -lt $deadline) {
        if ($serverProcess.HasExited) { throw "Server exited: $(Get-Content -LiteralPath $serverErr -Raw)" }
        try {
            $response = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/models" -TimeoutSec 2 -UseBasicParsing
            if ($response.StatusCode -eq 200) { $serverReady = $true; break }
        } catch {}
        Start-Sleep -Milliseconds 250
    }
    if (-not $serverReady) { throw "The local server did not start. Check $serverErr" }
    if ($tunnelProcess.HasExited) { throw "Tunnel exited. Check $tunnelErr" }

    $preview = [ordered]@{
        url = "$publicOrigin/?model=swisstopo&detail=1"
        origin = $publicOrigin
        allowedEmail = $AllowedEmail
        port = $Port
        serverPid = $serverProcess.Id
        serverStarted = $serverProcess.StartTime.ToUniversalTime().ToString('o')
        tunnelPid = $tunnelProcess.Id
        tunnelStarted = $tunnelProcess.StartTime.ToUniversalTime().ToString('o')
        logs = $runDirectory
    }
    $preview | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $previewDirectory 'phone-preview.json') -Encoding utf8
    $preview | ConvertTo-Json
} catch {
    if ($serverProcess -and -not $serverProcess.HasExited) { Stop-Process -Id $serverProcess.Id -ErrorAction SilentlyContinue }
    if ($tunnelProcess -and -not $tunnelProcess.HasExited) { Stop-Process -Id $tunnelProcess.Id -ErrorAction SilentlyContinue }
    throw
} finally {
    $env:PORT = $previousPort
    $env:FLYTASTIC_PUBLIC_ORIGIN = $previousOrigin
}
