# Docker Desktop, Linux containers. Run from PowerShell on the host.
param(
    [ValidateRange(1024, 65535)][int]$Port = 18080,
    [switch]$IntegrationOnly
)
$ErrorActionPreference = 'Stop'
$run = 'mpverify' + [guid]::NewGuid().ToString('N').Substring(0, 10)
$unit = $run + 'unit'
$results = "./e2e/test-results/$run"
$previousPort = $env:MODELPORT_PORT
$previousResults = $env:MODELPORT_RESULTS
$previousMailPort = $env:MODELPORT_MAIL_PORT
$env:MODELPORT_MAIL_PORT = '0'
$env:MODELPORT_PORT = "$Port"
$env:MODELPORT_RESULTS = $results
$overlay = @('-f', 'compose.yaml', '-f', 'ops/test.yaml')
$mailOverlay = @('-f', 'compose.yaml', '-f', 'compose.mailpit.yaml', '-f', 'ops/test.yaml')
$recovery = "$run-recovery"
$observed = [Collections.Generic.List[string]]::new()

function Invoke-DockerCheck {
    docker @args
    if ($LASTEXITCODE -ne 0) { throw "Docker failed ($LASTEXITCODE) for $($args[0]) $($args[1])" }
}
function Invoke-Stack {
    Invoke-DockerCheck compose -p $run -f compose.yaml @args
}
function Invoke-DatabaseQuery([string]$Query) {
    Invoke-Stack exec -T postgres psql -X -v ON_ERROR_STOP=1 -At -U modelport -d modelport -c $Query
}
function Wait-BrowserSignal([string]$Name) {
    for ($i = 0; $i -lt 180; $i++) {
        if (Test-Path "$results/$Name.requested") { return }
        if (($i % 8) -eq 0 -and (Invoke-DockerCheck inspect -f '{{.State.Running}}' $recovery) -ne 'true') {
            throw "Recovery browser stopped before $Name"
        }
        Start-Sleep -Milliseconds 500
    }
    throw "Browser did not request $Name"
}
function Test-Storage {
    # Avoid native wildcard expansion by PowerShell on Linux. SCAN without
    # a pattern enumerates every key, including unexpected namespaces.
    $redis = @(Invoke-Stack exec -T redis redis-cli --raw --scan | Sort-Object -Unique)
    if (-not $redis.Count) { throw 'No guest sessions in Redis' }
    if ($redis.Count -ne [int](Invoke-Stack exec -T redis redis-cli dbsize)) { throw 'Incomplete Redis key inventory' }
    foreach ($key in $redis) {
        if ($key -cnotmatch '^mp:guest:[a-f0-9]{64}$') { throw 'Unexpected Redis key' }
        $value = Invoke-Stack exec -T redis redis-cli --raw get $key
        $ttl = [int](Invoke-Stack exec -T redis redis-cli ttl $key)
        if ($value -notmatch '^[a-f0-9-]{36}$' -or $ttl -le 0 -or $ttl -gt 1800) {
            throw 'Invalid Redis session or expiry'
        }
    }
    Write-Host "Validated $($redis.Count) opaque, expiring Redis session(s)"
    $rows = Invoke-DatabaseQuery 'SELECT row_to_json(r) FROM chat_requests r'
    $logs = Invoke-Stack logs --no-color
    $private = 'MP-HTTP-PROBE|MP-Browser-Pine|MP-Recovery-724|Literal <em>|Prior response|Lorem ipsum|mp-synthetic-|X-ModelPort-Key:|MP_SESSION=|MP_CSRF=|X-CSRF-Token:|__Secure-MP_OIDC=|code_verifier=|client_secret=|id_token='
    if (($rows -match $private) -or ($logs -match $private)) { throw 'Sensitive data in metadata or service logs' }
    Write-Host 'No test prompts, replies or cookies detected in metadata or logs'
}
function Test-Requests([string]$File) {
    $trace = Get-Content -Raw "$results/$File.json" | ConvertFrom-Json
    if (-not $trace.completed.Count) { throw "No completed requests in $File" }
    foreach ($state in 'completed','canceled') {
        foreach ($id in $trace.$state) {
            $key = [guid]::ParseExact($id, 'D')
            $observed.Add($key.ToString())
            $row = Invoke-DatabaseQuery "SELECT state FROM chat_requests WHERE request_id = '$key' AND provider = 'demo' AND finished_at >= started_at AND session_ref IS NOT NULL"
            if ($row -ne $state) { throw "Expected $key $state but found '$row'" }
            Write-Host "$File $key $row"
        }
    }
    if ($File -eq 'recovery') {
        $sessions = foreach ($id in $trace.completed) {
            Invoke-DatabaseQuery "SELECT session_ref FROM chat_requests WHERE request_id = '$id'"
        }
        if ($sessions.Count -ne 3 -or $sessions[0] -eq $sessions[1] -or $sessions[1] -ne $sessions[2]) {
            throw 'Expected a new guest after Redis restart and reuse after API restart'
        }
    }
}

Push-Location $PSScriptRoot
try {
    New-Item -ItemType Directory -Path $results -Force | Out-Null
    Write-Host "Evidence directory $results"
    Invoke-Stack config -q
    Invoke-DockerCheck compose -p $run @overlay config -q
    if (-not $IntegrationOnly) {
        Invoke-DockerCheck build -t modelport-contracts contracts
        Invoke-DockerCheck run --rm --network none --read-only `
            -v "${PSScriptRoot}/deploy/send_code.py:/deploy/send_code.py:ro" `
            -v "${PSScriptRoot}/verification/test_mail_sender.py:/verification/test_mail_sender.py:ro" `
            python:3.12-slim python -IB /verification/test_mail_sender.py
        try {
            Invoke-DockerCheck compose -p $unit -f compose.yaml up -d --wait postgres redis
            foreach ($suite in 'backend-test','frontend-test') {
                Invoke-DockerCheck compose -p $unit @overlay run --rm --build --no-deps $suite
            }
        } finally {
            Invoke-DockerCheck compose -p $unit @overlay down -v --rmi local
        }
    }
    Invoke-Stack up -d --build --wait --wait-timeout 150
    Invoke-Stack ps
    $web = Invoke-Stack ps -q web
    if ((Invoke-Stack port web 8080) -ne "127.0.0.1:$Port") { throw 'Unexpected web binding' }
    foreach ($service in 'api','postgres','redis') {
        if (Invoke-DockerCheck port (Invoke-Stack ps -q $service)) { throw "Published $service port" }
    }
    $page = Invoke-WebRequest -UseBasicParsing -Uri "http://localhost:$Port/"
    if ($page.StatusCode -ne 200 -or $page.Content -notmatch 'mp-shell') { throw 'SPA unavailable on host' }
    $output = (Resolve-Path $results).Path
    Invoke-DockerCheck run --rm --network "container:$web" -v "${PSScriptRoot}/verification:/verification:ro" -v "${PSScriptRoot}/contracts:/contracts:ro" -v "${output}:/results" node:24.19.0-alpine node /verification/http.mjs
    Test-Requests http
    Invoke-DockerCheck compose -p $run @overlay run --rm --build --no-deps browser
    Test-Requests requests
    Test-Storage

    Invoke-DockerCheck compose -p $run @overlay run -d --no-deps --name $recovery -v "${PSScriptRoot}/verification/recovery.mjs:/work/recovery.mjs:ro" browser node recovery.mjs
    try {
        Wait-BrowserSignal redis
        Invoke-Stack restart redis
        Invoke-Stack up -d --wait --no-recreate
        if ((Invoke-Stack exec -T redis redis-cli dbsize) -ne '0') { throw 'Redis retained sessions after restart' }
        New-Item "$results/redis.ready" -ItemType File | Out-Null
        Wait-BrowserSignal api
        Invoke-Stack stop api
        New-Item "$results/api.stopped" -ItemType File | Out-Null
        Wait-BrowserSignal restore
        Invoke-Stack up -d --wait --no-recreate
        New-Item "$results/restore.ready" -ItemType File | Out-Null
        if ((Invoke-DockerCheck wait $recovery) -ne '0') { throw 'Recovery test failed' }
    } finally {
        docker logs $recovery
        docker rm -f $recovery | Out-Null
    }
    Test-Requests recovery
    Test-Storage
    $stored = @(Invoke-DatabaseQuery 'SELECT request_id FROM chat_requests')
    if (Compare-Object $observed $stored) { throw 'Unexpected replay or missing request record' }
    $snapshot = 'SELECT request_id,state FROM chat_requests ORDER BY request_id'
    $before = @(Invoke-DatabaseQuery $snapshot)
    Invoke-Stack down
    Invoke-Stack up -d --wait --wait-timeout 150
    $after = @(Invoke-DatabaseQuery $snapshot)
    if (-not $before.Count -or (Compare-Object $before $after)) { throw 'PostgreSQL metadata changed across restart' }
    Write-Host "Verified $($before.Count) metadata records across down/up."
    if ((Invoke-DatabaseQuery 'SELECT count(*) FROM conversation_turns') -ne '0') {
        throw 'Guest transcript persisted'
    }
    Invoke-DockerCheck compose -p $run @mailOverlay up -d --wait --wait-timeout 150 web
    $web = Invoke-Stack ps -q web
    Invoke-DockerCheck run --rm --network "container:$web" -v "${PSScriptRoot}/verification:/verification:ro" node:24.19.0-alpine node /verification/accounts.mjs
    Invoke-DockerCheck compose -p $run @mailOverlay run --rm --no-deps -e MODELPORT_MAILPIT=http://mailpit:8025 browser npx --no-install playwright test account.spec.mjs
    if ((Invoke-DatabaseQuery 'SELECT count(*) FROM conversation_turns') -ne '2') {
        throw 'Unexpected transcript count after account tests'
    }
    if ((Invoke-Stack logs api web postgres redis --no-color) -match 'mp-synthetic-|X-ModelPort-Key:|example\.test|Cedar journal|Linden journal|MP_ACCOUNT=|X-ModelPort-Account:|__Secure-MP_OIDC=|code_verifier=|client_secret=|id_token=') {
        throw 'Private account data in service logs'
    }
    Write-Host 'Verified account storage and isolated email delivery. All checks passed.'
} finally {
    try {
        Invoke-DockerCheck compose -p $run @mailOverlay down -v --rmi local
    } finally {
        $env:MODELPORT_PORT = $previousPort
        $env:MODELPORT_RESULTS = $previousResults
        $env:MODELPORT_MAIL_PORT = $previousMailPort
        Pop-Location
    }
}
