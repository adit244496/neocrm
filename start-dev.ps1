<#
.SYNOPSIS
    Starts the NEO Sales MIS app for local development and waits until it is
    actually serving before telling you it's ready.

.DESCRIPTION
    Brings up the Flask backend and the Vite frontend, in that order, and
    health-checks each one. Safe to run repeatedly: anything already running
    and healthy is reused rather than started twice. Nothing is ever killed.

    The frontend calls the relative path /api, which Vite proxies to the
    backend (see frontend/vite.config.js), so the two only need to agree on
    -BackendPort here -- there is no API URL to keep in sync anywhere else.

.PARAMETER BackendPort
    Port for the Flask API. Default 8000.

.PARAMETER FrontendPort
    Port for the Vite dev server. Default 5173.

.EXAMPLE
    .\start-dev.ps1

.EXAMPLE
    .\start-dev.ps1 -BackendPort 8010
#>
param(
    [int]$BackendPort = 8000,
    [int]$FrontendPort = 5173
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$backendDir = Join-Path $root 'backend'
$frontendDir = Join-Path $root 'frontend'

# Probe both loopback spellings. On a dual-stack Windows box these are not
# interchangeable: the Flask dev server binds 127.0.0.1 while Vite binds
# [::1], so a check hard-coded to either one reports a healthy server as down.
$loopbacks = @('127.0.0.1', '[::1]')

function Test-Health {
    param([int]$Port)
    foreach ($host_ in $loopbacks) {
        try {
            $r = Invoke-RestMethod -Uri "http://${host_}:$Port/api/health" -TimeoutSec 2
            if ($r.ok) { return $true }
        } catch {
            # try the next address family
        }
    }
    return $false
}

function Test-Http {
    param([int]$Port)
    foreach ($host_ in $loopbacks) {
        try {
            $null = Invoke-WebRequest -Uri "http://${host_}:$Port/" -TimeoutSec 2 -UseBasicParsing
            return $true
        } catch {
            # try the next address family
        }
    }
    return $false
}

function Wait-For {
    param([scriptblock]$Check, [int]$TimeoutSeconds = 60, [string]$What = 'service')
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if (& $Check) { return $true }
        Start-Sleep -Milliseconds 500
    }
    Write-Host "  timed out after ${TimeoutSeconds}s waiting for $What" -ForegroundColor Red
    return $false
}

# ---------------------------------------------------------------- backend ---
Write-Host ''
Write-Host '== Backend (Flask API) ==' -ForegroundColor Cyan

if (Test-Health -Port $BackendPort) {
    Write-Host "  already running and healthy on :$BackendPort - reusing it" -ForegroundColor Green
} else {
    $venvPython = Join-Path $backendDir '.venv\Scripts\python.exe'
    if (-not (Test-Path $venvPython)) {
        Write-Host '  no virtualenv found at backend\.venv' -ForegroundColor Red
        Write-Host '  create it first:' -ForegroundColor Yellow
        Write-Host '    cd backend; python -m venv .venv; .venv\Scripts\python.exe -m pip install -r requirements.txt'
        exit 1
    }
    if (-not (Test-Path (Join-Path $backendDir '.env'))) {
        Write-Host '  backend\.env is missing - copy backend\.env.example to backend\.env first' -ForegroundColor Red
        exit 1
    }

    # Is something else sitting on the port (not answering our health check)?
    $occupied = netstat -ano | Select-String ":$BackendPort\s+.*LISTENING"
    if ($occupied) {
        Write-Host "  port $BackendPort is in use by something that isn't answering /api/health:" -ForegroundColor Red
        $occupied | ForEach-Object { Write-Host "    $_" }
        Write-Host "  stop it, or pick another port:  .\start-dev.ps1 -BackendPort 8010" -ForegroundColor Yellow
        exit 1
    }

    Write-Host "  starting on :$BackendPort ..."
    Write-Host '  (the first start also creates the database and ingests the data folder)' -ForegroundColor DarkGray
    Start-Process -FilePath $venvPython `
        -ArgumentList '-m', 'flask', '--app', 'app.main', 'run', '--port', "$BackendPort" `
        -WorkingDirectory $backendDir `
        -RedirectStandardOutput (Join-Path $backendDir 'dev-backend.out.log') `
        -RedirectStandardError (Join-Path $backendDir 'dev-backend.err.log') `
        -WindowStyle Hidden | Out-Null

    # Longer than the reference app's 40s: the first start reads every CSV in
    # the data folder before it begins serving.
    if (-not (Wait-For -Check { Test-Health -Port $BackendPort } -TimeoutSeconds 90 -What "the API on :$BackendPort")) {
        Write-Host '  last lines of backend\dev-backend.err.log:' -ForegroundColor Yellow
        Get-Content (Join-Path $backendDir 'dev-backend.err.log') -Tail 20 -ErrorAction SilentlyContinue
        exit 1
    }
    Write-Host "  healthy on :$BackendPort" -ForegroundColor Green
}

# --------------------------------------------------------------- frontend ---
Write-Host ''
Write-Host '== Frontend (Vite dev server) ==' -ForegroundColor Cyan

if (Test-Http -Port $FrontendPort) {
    Write-Host "  already serving on :$FrontendPort - reusing it" -ForegroundColor Green
} else {
    if (-not (Test-Path (Join-Path $frontendDir 'node_modules'))) {
        Write-Host '  node_modules missing - run `npm install` in frontend\ first' -ForegroundColor Red
        exit 1
    }

    Write-Host "  starting on :$FrontendPort ..."
    # API_PROXY_TARGET tells vite.config.js where to forward /api, so a
    # non-default -BackendPort needs no edits anywhere.
    $env:API_PROXY_TARGET = "http://127.0.0.1:$BackendPort"
    Start-Process -FilePath 'cmd.exe' `
        -ArgumentList '/c', "npm run dev > dev-frontend.out.log 2> dev-frontend.err.log" `
        -WorkingDirectory $frontendDir `
        -WindowStyle Hidden | Out-Null

    if (-not (Wait-For -Check { Test-Http -Port $FrontendPort } -What "the dev server on :$FrontendPort")) {
        Write-Host '  last lines of frontend\dev-frontend.out.log:' -ForegroundColor Yellow
        Get-Content (Join-Path $frontendDir 'dev-frontend.out.log') -Tail 20 -ErrorAction SilentlyContinue
        exit 1
    }
    Write-Host "  serving on :$FrontendPort" -ForegroundColor Green
}

# ----------------------------------------------------------------- summary ---
Write-Host ''
Write-Host '== Ready ==' -ForegroundColor Cyan
Write-Host "  App:     http://localhost:$FrontendPort"
Write-Host "  API:     http://localhost:$BackendPort/api  (the app reaches it via /api, proxied)"
Write-Host '  Sign in: the admin account seeded from backend\.env (ADMIN_USERNAME / ADMIN_PASSWORD)'
Write-Host ''
Write-Host '  Logs:    backend\dev-backend.*.log, frontend\dev-frontend.*.log'
Write-Host '  Stop:    .\stop-dev.ps1'
Write-Host ''
