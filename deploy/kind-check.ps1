#requires -Version 7.2
# Requires Docker, kind, kubectl and Helm on PATH or in .local/k8s.
# Build modelport-test-{api,web}:ci locally using backend/ and frontend/ first.
$ErrorActionPreference = 'Stop'
$cluster = 'mp-check-' + [Guid]::NewGuid().ToString('N').Substring(0, 10)
$forward = $null
$created = $false
$verifiedCluster = $false
$scratch = @()
$previousConfig = $env:KUBECONFIG
$previousPath = $env:PATH
$previousProvider = $env:KIND_EXPERIMENTAL_PROVIDER

function Invoke-LocalCheck {
    param([string]$Tool)
    & $Tool @args
    if ($LASTEXITCODE -ne 0) { throw "$Tool $($args[0]) failed ($LASTEXITCODE)" }
}

function Test-DemoStream([string]$Origin) {
    $handler = [System.Net.Http.HttpClientHandler]::new()
    $handler.UseProxy = $false
    $handler.AllowAutoRedirect = $false
    $http = [System.Net.Http.HttpClient]::new($handler)
    $http.Timeout = [TimeSpan]::FromSeconds(20)
    try {
        $html = $http.GetStringAsync("$Origin/").GetAwaiter().GetResult()
        if ($html -notmatch '<mp-shell') { throw 'Angular shell not found' }
        $bootstrap = $http.GetStringAsync("$Origin/api/bootstrap").GetAwaiter().GetResult() | ConvertFrom-Json
        if ($bootstrap.model -ne 'demo' -or !$bootstrap.available) { throw 'Demo provider unavailable' }
        $http.DefaultRequestHeaders.Add('Origin', $Origin)
        $http.DefaultRequestHeaders.Add('X-CSRF-Token', [string]$bootstrap.csrfToken)
        $guest = $http.PostAsync("$Origin/api/sessions/guest", $null).GetAwaiter().GetResult()
        $null = $guest.EnsureSuccessStatusCode()

        $id = [Guid]::NewGuid().ToString()
        $request = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Post, "$Origin/api/chat/stream")
        $request.Headers.Add('Idempotency-Key', $id)
        $body = '{"model":"demo","messages":[{"role":"user","content":"Kind smoke test"}]}'
        $request.Content = [System.Net.Http.StringContent]::new($body, [Text.Encoding]::UTF8, 'application/json')
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $response = $http.SendAsync($request, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
        $null = $response.EnsureSuccessStatusCode()
        if ($response.Content.Headers.ContentType.MediaType -ne 'text/event-stream') { throw 'Expected SSE' }
        $reader = [IO.StreamReader]::new($response.Content.ReadAsStreamAsync().GetAwaiter().GetResult())
        $frames = @()
        while ($null -ne ($line = $reader.ReadLineAsync().WaitAsync([TimeSpan]::FromSeconds(15)).GetAwaiter().GetResult())) {
            if ($line -match '^event:\s*(.+)$') { $eventName = $Matches[1] }
            if ($line -match '^data:\s*(.+)$') {
                $frames += @{ event = $eventName; data = ($Matches[1] | ConvertFrom-Json); ms = $clock.ElapsedMilliseconds }
            }
        }
        if (($frames.event -join ',') -cnotmatch '^start,(delta,){6,}done$' -or
            $frames[0].data.requestId -ne $id -or $frames[0].data.model -ne 'demo' -or
            ($frames[1..($frames.Count - 2)].data.text -join '') -cnotmatch '^Lorem ipsum\b[\s\S]+\.$' -or
            $frames[-1].data.reason -ne 'stop' -or ($frames[-2].ms - $frames[1].ms) -lt 400) {
            throw 'Unexpected or buffered demo stream'
        }
        $query = "SELECT state FROM chat_requests WHERE request_id = '$id' AND provider = 'demo'"
        $state = Invoke-LocalCheck kubectl -n modelport exec deployment/api -c postgres '--' psql -U modelport -Atc $query
        if ($state -ne 'completed') { throw 'Missing completed request metadata' }
        $size = Invoke-LocalCheck kubectl -n modelport exec deployment/api -c redis '--' redis-cli dbsize
        if ($size -ne '1') { throw 'Expected one guest in isolated Redis' }
        Write-Host "Verified $id through $Origin, SSE times in ms $($frames.ms -join ', '), PostgreSQL $state, Redis guests $size"
    } finally {
        $http.Dispose()
    }
}

Push-Location (Join-Path $PSScriptRoot '..')
try {
    $tools = (New-Item -Force -ItemType Directory -Path .local/k8s).FullName
    $env:PATH = $tools + [IO.Path]::PathSeparator + $previousPath
    $env:KUBECONFIG = Join-Path $tools "$cluster.config"
    $env:KIND_EXPERIMENTAL_PROVIDER = 'docker'
    $images = @('modelport-test-web:ci', 'modelport-test-api:ci', 'postgres:17.9-alpine', 'redis:8.6.2-alpine')
    foreach ($image in $images) { Invoke-LocalCheck docker image inspect --format '{{.Id}}' $image }
    $chart = @('deploy/chart', '--set-file', 'nginxConfig=ops/nginx.conf')
    Invoke-LocalCheck helm lint @chart
    if ((Invoke-LocalCheck kind get clusters) -contains $cluster) { throw 'Cluster name already in use' }
    # Older Docker Desktop installations still use cgroup v1. Keep the
    # compatibility setting scoped to this one disposable kubelet.
    $node = @{ role = 'control-plane' }
    if ((Invoke-LocalCheck docker info --format '{{.CgroupVersion}}') -eq '1') {
        $node.kubeadmConfigPatches = @("kind: KubeletConfiguration`nfailCgroupV1: false")
    }
    $config = Join-Path $tools "$cluster.json"
    if ((Test-Path -LiteralPath $config) -or (Test-Path -LiteralPath $env:KUBECONFIG)) {
        throw 'Refusing to overwrite an existing kind configuration'
    }
    $scratch = @($config, $env:KUBECONFIG)
    @{
        kind = 'Cluster'
        apiVersion = 'kind.x-k8s.io/v1alpha4'
        networking = @{ apiServerAddress = '127.0.0.1' }
        nodes = @($node)
    } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $config
    Invoke-LocalCheck kind create cluster --name $cluster --config $config --kubeconfig $env:KUBECONFIG --wait 120s --image 'kindest/node:v1.37.0@sha256:a1ed56cfb0e7b93589bdf97c8cd566405a265939e3620fc4f5de89adff580ae5'
    $created = $true
    $server = Invoke-LocalCheck kubectl config view --minify -o 'jsonpath={.clusters[0].cluster.server}'
    $context = Invoke-LocalCheck kubectl config current-context
    if ($server -notmatch '^https://127\.0\.0\.1:[0-9]+$' -or $context -cne "kind-$cluster") {
        throw 'Expected the disposable cluster on a loopback Kubernetes API'
    }
    $verifiedCluster = $true
    # A multi-platform index may name platform blobs absent from Docker's
    # local cache. Send only the platform the node will actually run.
    $archive = Join-Path $tools "$cluster.tar"
    try {
        Invoke-LocalCheck docker image save --platform linux/amd64 -o $archive @images
        Invoke-LocalCheck kind load image-archive --name $cluster $archive
    } finally {
        if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive }
    }
    Invoke-LocalCheck kubectl create namespace modelport
    Invoke-LocalCheck kubectl label namespace modelport pod-security.kubernetes.io/enforce=restricted
    Invoke-LocalCheck helm install modelport @chart --namespace modelport --wait --timeout 3m
    Invoke-LocalCheck kubectl -n modelport get 'pods,services,networkpolicies'
    $log = Join-Path $tools "$cluster.log"
    $options = @{
        FilePath = (Get-Command kubectl -CommandType Application | Select-Object -First 1).Source
        ArgumentList = @('-n','modelport','port-forward','--address','127.0.0.1','service/web',':8080')
        PassThru = $true
        RedirectStandardOutput = $log
        RedirectStandardError = "$log.err"
    }
    if ($IsWindows) { $options.WindowStyle = 'Hidden' }
    $forward = Start-Process @options
    for ($i=0; $i -lt 100; $i++) {
        if ($forward.HasExited) { throw "Port-forward exited. See $log.err" }
        if ((Get-Content -Raw -LiteralPath $log) -match 'Forwarding from (127\.0\.0\.1:[0-9]+) -> 8080') {
            Test-DemoStream "http://$($Matches[1])"
            return
        }
        Start-Sleep -Milliseconds 100
    }
    throw 'Port-forward timed out'
} catch {
    if ($verifiedCluster) {
        kubectl -n modelport get pods
        kubectl -n modelport get events --field-selector type=Warning
    }
    throw
} finally {
    try {
        if ($forward -and !$forward.HasExited) { Stop-Process -InputObject $forward }
        if ($created) { Invoke-LocalCheck kind delete cluster --name $cluster --kubeconfig $env:KUBECONFIG }
    } finally {
        $env:KUBECONFIG = $previousConfig
        $env:KIND_EXPERIMENTAL_PROVIDER = $previousProvider
        $env:PATH = $previousPath
        Pop-Location
        foreach ($file in $scratch) {
            if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
        }
    }
}
