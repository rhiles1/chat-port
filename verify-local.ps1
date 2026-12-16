# Run after importing Gemma. Only the read-only model volume is shared.
param([ValidateRange(1024,65535)][int]$Port = 18082)
$ErrorActionPreference = 'Stop'
$project = 'mpgemma' + [guid]::NewGuid().ToString('N').Substring(0,10)
$browser = "$project-browser"
$oldResults = $env:MODELPORT_RESULTS
$oldPort = $env:MODELPORT_PORT
$env:MODELPORT_RESULTS = "./e2e/test-results/$project"
$env:MODELPORT_PORT = "$Port"

function Invoke-LocalCheckStack {
    docker compose -p $project -f compose.yaml -f ops/local.yaml -f verification/cache.yaml -f ops/test.yaml --profile local @args
    if ($LASTEXITCODE) { throw "Compose check failed for $($args[0])" }
}
function Wait-LocalCheckSignal([string]$Action) {
    for ($i = 0; $i -lt 540; $i++) {
        if (Test-Path "$env:MODELPORT_RESULTS/$Action.requested") { return }
        if (($i % 4) -eq 0 -and (docker inspect -f '{{.State.Running}}' $browser) -ne 'true') {
            throw "Browser stopped before $Action"
        }
        Start-Sleep -Seconds 1
    }
    throw "Timed out before $Action"
}
function Get-GemmaRecords {
    Invoke-LocalCheckStack exec -T postgres psql -U modelport -XAt -v ON_ERROR_STOP=1 -c "SELECT request_id,state FROM chat_requests WHERE provider='gemma3:12b' AND finished_at >= started_at ORDER BY started_at"
}
Push-Location $PSScriptRoot
try {
    Write-Host "Evidence directory $env:MODELPORT_RESULTS"
    New-Item -ItemType Directory $env:MODELPORT_RESULTS | Out-Null
    Invoke-LocalCheckStack config -q
    Invoke-LocalCheckStack up -d --build --wait --wait-timeout 180 web
    Invoke-LocalCheckStack ps
    $ready = Invoke-RestMethod "http://localhost:$Port/api/bootstrap"
    if ($ready.model -ne 'gemma3:12b' -or -not $ready.available -or $ready.limits.contextTokens -ne 8192) {
        throw 'Gemma is not ready'
    }
    $runtime = Invoke-LocalCheckStack ps -q ollama
    if (docker port $runtime) { throw 'Unexpected public model port' }
    if ((docker inspect -f '{{.HostConfig.LogConfig.Type}}' $runtime) -ne 'none') {
        throw 'Ollama request logging should be disabled'
    }
    Invoke-LocalCheckStack run --no-deps --build -d --name $browser browser node gemma.mjs --outage
    try {
        Wait-LocalCheckSignal stop
        Invoke-LocalCheckStack exec -T ollama ollama ps
        Invoke-LocalCheckStack stop ollama
        New-Item -ItemType File "$env:MODELPORT_RESULTS/stop.ready" | Out-Null
        Wait-LocalCheckSignal start
        Invoke-LocalCheckStack up -d --wait --no-recreate ollama
        New-Item -ItemType File "$env:MODELPORT_RESULTS/start.ready" | Out-Null
        $deadline = (Get-Date).AddSeconds(180)
        while ((docker inspect -f '{{.State.Running}}' $browser) -eq 'true') {
            if ((Get-Date) -gt $deadline) { throw 'Recovery check timed out' }
            Start-Sleep -Seconds 1
        }
        if ((docker inspect -f '{{.State.ExitCode}}' $browser) -ne '0') { throw 'Gemma browser check failed' }
    } finally {
        docker logs $browser
        docker rm -f $browser | Out-Null
    }
    $trace = Get-Content "$env:MODELPORT_RESULTS/gemma.json" -Raw | ConvertFrom-Json
    $expected = @($trace | ForEach-Object { "$($_.id)|$($_.state)" })
    $rows = @(Get-GemmaRecords)
    if ($rows.Count -ne 5 -or (Compare-Object $expected $rows)) { throw 'Unexpected Gemma metadata' }
    $logs = Invoke-LocalCheckStack logs --no-color api web postgres redis
    if ($logs -match 'Juniper-482|capital of Japan|project codename|growing herbs|MP_SESSION=|MP_CSRF=') {
        throw 'Test data found in server logs'
    }
    Invoke-LocalCheckStack down
    Invoke-LocalCheckStack up -d --wait --wait-timeout 180 web
    if ((Compare-Object $rows @(Get-GemmaRecords)) -or -not (Invoke-RestMethod "http://localhost:$Port/api/bootstrap").available) {
        throw 'Restart did not preserve model readiness and metadata'
    }
    Write-Host 'Gemma streaming, context, stop, outage, recovery and restart passed.'
} finally {
    try { Invoke-LocalCheckStack down -v --rmi local }
    finally {
        $env:MODELPORT_RESULTS = $oldResults
        $env:MODELPORT_PORT = $oldPort
        Pop-Location
    }
}
