# Starts all of Photoval: infra (Docker), API, GPU worker and frontend. Ctrl+C stops the three apps.
#   .\start.ps1              set up what is missing, then run
#   .\start.ps1 -Tunnel      also open a Cloudflare tunnel (HTTPS URL for phones)
#   .\start.ps1 -SetupOnly   install and migrate, do not run
param([switch]$Tunnel, [switch]$SetupOnly)

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$backend = Join-Path $root "backend"
$frontend = Join-Path $root "frontend"
$venv = Join-Path $backend ".venv"
$scripts = Join-Path $venv "Scripts"
$python = Join-Path $scripts "python.exe"

function Step($text) { Write-Host "`n==> $text" -ForegroundColor Magenta }
function Assert-Ok($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed (exit code $LASTEXITCODE)" } }

$needed = @("docker", "py", "npm", "ffmpeg")
if ($Tunnel) { $needed += "cloudflared" }
foreach ($tool in $needed) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "'$tool' is not on PATH (see AGENTS.md section 11)" }
}

if (-not (Test-Path "$root\.env")) {
    Copy-Item "$root\.env.example" "$root\.env"
    Write-Host "Created .env from .env.example"
}

Step "Infra (Postgres, Redis, SeaweedFS, Caddy)"
Set-Location $root
docker compose up -d --wait
Assert-Ok "docker compose (is Docker Desktop running?)"

Step "Backend dependencies"
if (-not (Test-Path $python)) {
    py -3.12 -m venv $venv
    Assert-Ok "Creating the venv"
}
# Reinstall only on the first run or when pyproject.toml changes.
$stamp = Join-Path $venv ".installed"
$hash = (Get-FileHash "$backend\pyproject.toml").Hash
if (-not (Test-Path $stamp) -or (Get-Content $stamp) -ne $hash) {
    Set-Location $backend
    if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
        # CUDA torch has to go in before everything else
        & $python -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cu126
        Assert-Ok "Installing torch"
    }
    & $python -m pip install -e ".[dev]"
    Assert-Ok "Installing the backend"
    Set-Content $stamp $hash
}

Step "Frontend dependencies"
if (-not (Test-Path "$frontend\node_modules")) {
    Set-Location $frontend
    npm install
    Assert-Ok "npm install"
}

Step "Database migrations"
Set-Location $backend
& "$scripts\alembic.exe" upgrade head
Assert-Ok "alembic upgrade"

Set-Location $root
if ($SetupOnly) { Write-Host "`nSetup done."; return }

foreach ($port in 8000, 5173) {
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
        throw "Port $port is already in use. Is Photoval already running in another terminal?"
    }
}

$env:VIRTUAL_ENV = $venv
$env:PATH = "$scripts;$env:PATH"
$apps = @()
function Start-App($name, $exe, $arguments, $dir) {
    Step "Starting $name"
    $p = Start-Process $exe -ArgumentList $arguments -WorkingDirectory $dir -NoNewWindow -PassThru
    $null = $p.Handle  # keeps ExitCode readable in Windows PowerShell
    $script:apps += [pscustomobject]@{ Name = $name; Process = $p }
}

try {
    Start-App "API" "$scripts\uvicorn.exe" "app.main:app --reload --host 0.0.0.0 --port 8000" $backend
    Start-App "worker" "$scripts\dramatiq.exe" "worker.tasks --processes 1 --threads 2" $backend
    Start-App "frontend" "npm.cmd" "run dev -- --strictPort" $frontend
    if ($Tunnel) { Start-App "tunnel" "cloudflared" "tunnel --url http://localhost:8080" $root }

    Write-Host "`nPhotoval: http://localhost:8080  (organizer: /admin). Ctrl+C to stop." -ForegroundColor Green
    if ($Tunnel) { Write-Host "Phone URL: look for the trycloudflare.com link in the output." -ForegroundColor Green }

    while (-not ($dead = $apps | Where-Object { $_.Process.HasExited })) { Start-Sleep -Seconds 1 }
    Write-Host "`n$($dead[0].Name) stopped (exit code $($dead[0].Process.ExitCode)). Shutting down the rest." -ForegroundColor Red
}
finally {
    # /T also kills children (uvicorn reloader, dramatiq workers, node)
    foreach ($app in $apps) {
        if (-not $app.Process.HasExited) { taskkill /PID $app.Process.Id /T /F | Out-Null }
    }
    Write-Host "Stopped. Docker services are still up (docker compose stop to stop them)."
}
