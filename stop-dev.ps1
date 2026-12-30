<#
.SYNOPSIS
    Stops the local development servers started by start-dev.ps1.

.DESCRIPTION
    Only stops processes whose command line clearly belongs to this project
    (this repo's Flask app, and the Vite dev server running from this repo's
    frontend folder), so it will not take down an unrelated Python or Node
    process that happens to be running on this machine -- including the
    asset-management-it servers, which look very similar.

.EXAMPLE
    .\stop-dev.ps1
#>

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$backendDir = (Join-Path $root 'backend')
$frontendDir = (Join-Path $root 'frontend')

function Stop-Matching {
    param([string]$Label, [scriptblock]$Match)

    # Never match this script's own shell.
    $me = $PID
    $targets = Get-CimInstance Win32_Process |
        Where-Object { $_.ProcessId -ne $me -and $_.CommandLine -and (& $Match $_) }

    if (-not $targets) {
        Write-Host "  $Label - nothing running" -ForegroundColor DarkGray
        return
    }
    foreach ($t in $targets) {
        try {
            Stop-Process -Id $t.ProcessId -Force -ErrorAction Stop
            Write-Host "  $Label - stopped pid $($t.ProcessId)" -ForegroundColor Green
        } catch {
            Write-Host "  $Label - could not stop pid $($t.ProcessId): $($_.Exception.Message)" -ForegroundColor Yellow
        }
    }
}

Write-Host ''
Write-Host '== Stopping dev servers ==' -ForegroundColor Cyan

# This repo's Flask backend: python from this repo's venv, or `flask --app app.main`
Stop-Matching -Label 'backend ' -Match {
    param($p)
    ($p.CommandLine -like "*$backendDir*" -and $p.CommandLine -like '*flask*') -or
    ($p.CommandLine -like "*$backendDir*" -and $p.CommandLine -like '*app.main*')
}

# This repo's Vite dev server
Stop-Matching -Label 'frontend' -Match {
    param($p)
    $p.Name -eq 'node.exe' -and $p.CommandLine -like "*$frontendDir*" -and $p.CommandLine -like '*vite*'
}

Write-Host ''
Write-Host 'Note: a backend you started yourself another way (for example' -ForegroundColor DarkGray
Write-Host '`python app/main.py` from your editor) will not match these patterns' -ForegroundColor DarkGray
Write-Host 'and is left alone on purpose.' -ForegroundColor DarkGray
Write-Host ''
