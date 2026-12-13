# Photoval zero-input full-stack launcher with Cloudflare Quick Tunnel.
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\launch_photoval.ps1
#   .\launch-photoval.bat
#   .\launch-photoval.bat -NoBrowser
#   .\launch-photoval.bat -NoTunnel

param(
    [switch]$NoBrowser,
    [switch]$NoTunnel
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $root "backend"
$frontend = Join-Path $root "frontend"
$renderer = Join-Path $root "renderer"
$venv = Join-Path $backend ".venv"
$scriptsDir = Join-Path $venv "Scripts"
$pythonVenv = Join-Path $scriptsDir "python.exe"
$logsDir = Join-Path $root "data\logs"
$tunnelUrlFile = Join-Path $root "data\tunnel_url.txt"

function Step($text) {
    Write-Host "`n==> $text" -ForegroundColor Magenta
}

function Assert-Ok($what) {
    if ($LASTEXITCODE -ne 0) {
        throw "$what failed (exit code $LASTEXITCODE)"
    }
}

function Add-PathIfValid($dir) {
    if ($dir -and (Test-Path $dir)) {
        $parts = $env:PATH -split ";"
        if ($parts -notcontains $dir) {
            $env:PATH = "$dir;$env:PATH"
        }
    }
}

function Resolve-ToolDirs {
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA "Programs\DockerDesktop\resources\bin"),
        "C:\Program Files\Docker\Docker\resources\bin",
        (Join-Path $env:LOCALAPPDATA "Programs\cloudflared"),
        "C:\Program Files (x86)\cloudflared",
        "C:\Program Files\cloudflared",
        (Join-Path $env:LOCALAPPDATA "Programs\Python\Launcher"),
        (Join-Path $env:LOCALAPPDATA "Programs\Python\Python312"),
        "C:\Program Files\nodejs"
    )

    # Portable node & ffmpeg subfolders under %LOCALAPPDATA%\Programs
    $nodePortable = Join-Path $env:LOCALAPPDATA "Programs\nodejs-portable"
    if (Test-Path $nodePortable) {
        Get-ChildItem $nodePortable -Directory -ErrorAction SilentlyContinue | ForEach-Object {
            $candidates += $_.FullName
        }
    }

    $ffmpegBase = Join-Path $env:LOCALAPPDATA "Programs\ffmpeg"
    if (Test-Path $ffmpegBase) {
        $candidates += (Join-Path $ffmpegBase "bin")
        Get-ChildItem $ffmpegBase -Directory -ErrorAction SilentlyContinue | ForEach-Object {
            $candidates += (Join-Path $_.FullName "bin")
        }
    }

    foreach ($dir in $candidates) {
        Add-PathIfValid $dir
    }
}

function Ensure-DockerRunning {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    & docker info *> $null
    $ok = ($LASTEXITCODE -eq 0)
    $ErrorActionPreference = $prev
    if ($ok) { return }

    $dockerExe = @(
        (Join-Path $env:LOCALAPPDATA "Programs\DockerDesktop\Docker Desktop.exe"),
        "C:\Program Files\Docker\Docker\Docker Desktop.exe"
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1

    if (-not $dockerExe) {
        throw "Docker is not running and Docker Desktop.exe was not found."
    }

    Step "Starting Docker Desktop"
    Start-Process -FilePath $dockerExe | Out-Null

    $deadline = (Get-Date).AddSeconds(90)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 2
        $ErrorActionPreference = "Continue"
        & docker info *> $null
        $ready = ($LASTEXITCODE -eq 0)
        $ErrorActionPreference = $prev
        if ($ready) {
            Write-Host "Docker Desktop is ready." -ForegroundColor Green
            return
        }
    }
    throw "Docker Desktop did not become ready within 90 seconds."
}

function Stop-StalePhotoval {
    # Stop anything listening on Photoval API (8000) or Vite frontend (5173)
    foreach ($port in 8000, 5173) {
        $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
        if ($conns) {
            $pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
            foreach ($procId in $pids) {
                if ($procId -and $procId -ne $PID) {
                    Write-Host "Stopping existing process on port $port (PID $procId)..." -ForegroundColor Yellow
                    & taskkill /PID $procId /T /F *> $null
                }
            }
        }
    }

    # Stop stray dramatiq worker or cloudflared tunnel for localhost:8080
    $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        ($_.ProcessId -ne $PID) -and (
            ($_.CommandLine -and $_.CommandLine -match "worker\.tasks") -or
            ($_.CommandLine -and $_.CommandLine -match "cloudflared.*localhost:8080")
        )
    }
    foreach ($p in $procs) {
        Write-Host "Stopping stale background process (PID $($p.ProcessId))..." -ForegroundColor Yellow
        & taskkill /PID $p.ProcessId /T /F *> $null
    }
}

Step "Checking tools & environment"
Resolve-ToolDirs

$needed = @("docker", "node", "npm.cmd", "ffmpeg")
if (-not $NoTunnel) { $needed += "cloudflared" }
foreach ($tool in $needed) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "'$tool' was not found on PATH or standard install folders."
    }
}

if (-not (Test-Path "$root\.env")) {
    Copy-Item "$root\.env.example" "$root\.env"
    Write-Host "Created .env from .env.example"
}

Step "Infra (Postgres, Redis, SeaweedFS, Caddy)"
Ensure-DockerRunning
Set-Location $root
& docker compose up -d --wait
Assert-Ok "docker compose up"

Step "Backend dependencies"
if (-not (Test-Path $pythonVenv)) {
    if (Get-Command py -ErrorAction SilentlyContinue) {
        & py -3.12 -m venv $venv
    } elseif (Get-Command python -ErrorAction SilentlyContinue) {
        & python -m venv $venv
    } else {
        throw "Python 3.12 was not found."
    }
    Assert-Ok "Creating backend venv"
}

$stamp = Join-Path $venv ".installed"
$hash = (Get-FileHash "$backend\pyproject.toml").Hash
if (-not (Test-Path $stamp) -or (Get-Content $stamp) -ne $hash) {
    Set-Location $backend
    if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
        & $pythonVenv -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cu126
        Assert-Ok "Installing CUDA torch"
    }
    & $pythonVenv -m pip install -e ".[dev]"
    Assert-Ok "Installing backend package"
    Set-Content $stamp $hash
}

Step "Frontend dependencies"
if (-not (Test-Path "$frontend\node_modules")) {
    Set-Location $frontend
    & npm.cmd install
    Assert-Ok "Frontend npm install"
}

Step "Remotion renderer"
if (Test-Path "$renderer\package.json") {
    if (-not (Test-Path "$renderer\node_modules")) {
        Set-Location $renderer
        & npm.cmd ci
        Assert-Ok "Renderer npm ci"
    }
    if (-not (Test-Path "$renderer\build\index.html")) {
        Set-Location $renderer
        & npm.cmd run build
        Assert-Ok "Renderer build"
    }
}

Step "Database migrations"
Set-Location $backend
& "$scriptsDir\alembic.exe" upgrade head
Assert-Ok "alembic upgrade head"

Set-Location $root
New-Item -ItemType Directory -Force -Path $logsDir | Out-Null
Remove-Item $tunnelUrlFile -ErrorAction SilentlyContinue

Step "Clearing stale local processes"
Stop-StalePhotoval

$env:VIRTUAL_ENV = $venv
$env:PATH = "$scriptsDir;$env:PATH"

$apps = @()
function Start-App($name, $exe, $arguments, $dir, $outLog, $errLog) {
    Step "Starting $name"
    Remove-Item $outLog, $errLog -ErrorAction SilentlyContinue
    $p = Start-Process `
        -FilePath $exe `
        -ArgumentList $arguments `
        -WorkingDirectory $dir `
        -NoNewWindow `
        -PassThru `
        -RedirectStandardOutput $outLog `
        -RedirectStandardError $errLog
    $null = $p.Handle
    $script:apps += [pscustomobject]@{ Name = $name; Process = $p; OutLog = $outLog; ErrLog = $errLog }
}

try {
    Start-App "API" "$scriptsDir\uvicorn.exe" "app.main:app --reload --host 0.0.0.0 --port 8000" $backend (Join-Path $logsDir "api.out.log") (Join-Path $logsDir "api.err.log")
    Start-App "Worker" "$scriptsDir\dramatiq.exe" "worker.tasks --processes 1 --threads 2" $backend (Join-Path $logsDir "worker.out.log") (Join-Path $logsDir "worker.err.log")
    Start-App "Frontend" "npm.cmd" "run dev -- --strictPort" $frontend (Join-Path $logsDir "frontend.out.log") (Join-Path $logsDir "frontend.err.log")

    $tunnelLog = Join-Path $logsDir "tunnel.err.log"
    if (-not $NoTunnel) {
        Start-App "Cloudflare Tunnel" "cloudflared" "tunnel --url http://localhost:8080" $root (Join-Path $logsDir "tunnel.out.log") $tunnelLog
    }

    Step "Waiting for health check & Cloudflare URL"
    $apiReady = $false
    for ($i = 0; $i -lt 45; $i++) {
        try {
            $resp = Invoke-WebRequest -Uri "http://localhost:8080/api/health" -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
            if ($resp.StatusCode -eq 200) {
                $apiReady = $true
                break
            }
        } catch {
            Start-Sleep -Milliseconds 700
        }
    }

    $tunnelUrl = ""
    if (-not $NoTunnel) {
        for ($i = 0; $i -lt 40; $i++) {
            if (Test-Path $tunnelLog) {
                $m = Select-String -Path $tunnelLog -Pattern "https://[a-zA-Z0-9-]+\.trycloudflare\.com" -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($m) {
                    $tunnelUrl = $m.Matches[0].Value
                    [System.IO.File]::WriteAllText($tunnelUrlFile, "$tunnelUrl`n")
                    break
                }
            }
            Start-Sleep -Milliseconds 500
        }
    }

    if ($tunnelUrl) {
        try { Set-Clipboard -Value $tunnelUrl } catch { }
    }

    Write-Host "`n============================================================" -ForegroundColor Green
    Write-Host "  Photoval is LIVE!" -ForegroundColor Green
    Write-Host "  Type 'stop' and press Enter (or press Ctrl+C) to stop all components." -ForegroundColor Green
    Write-Host "============================================================" -ForegroundColor Green
    Write-Host ("  API Health : " + $(if ($apiReady) { "OK (http://localhost:8080/api/health)" } else { "Initializing (check data\logs\api.err.log)" })) -ForegroundColor Cyan
    Write-Host "  Local App  : http://localhost:8080" -ForegroundColor Cyan
    Write-Host "  Admin      : http://localhost:8080/admin" -ForegroundColor Cyan
    if (-not $NoTunnel) {
        if ($tunnelUrl) {
            Write-Host "`n  Cloudflare HTTPS (copied to clipboard, QR codes active):" -ForegroundColor Green
            Write-Host "  Public App : $tunnelUrl" -ForegroundColor Yellow
            Write-Host "  Public Adm : $tunnelUrl/admin" -ForegroundColor Yellow
        } else {
            Write-Host "`n  Cloudflare Tunnel is still initializing (check data\logs\tunnel.err.log)." -ForegroundColor Yellow
        }
    }
    Write-Host "  Logs       : $logsDir" -ForegroundColor DarkGray
    Write-Host "============================================================`n" -ForegroundColor Green

    if (-not $NoBrowser) {
        Start-Process "http://localhost:8080" | Out-Null
    }

    $cmdBuf = ""
    $interactive = $false
    try {
        $null = [Console]::KeyAvailable
        $interactive = $true
        Write-Host -NoNewline "photoval> " -ForegroundColor Magenta
    } catch {
        $interactive = $false
    }

    $stopRequested = $false
    while (-not $stopRequested) {
        $dead = $apps | Where-Object { $_.Process.HasExited }
        if ($dead) {
            Write-Host "`n$($dead[0].Name) stopped (exit code $($dead[0].Process.ExitCode)). Check $($dead[0].ErrLog). Shutting down the rest." -ForegroundColor Red
            break
        }

        if ($interactive) {
            try {
                while ([Console]::KeyAvailable) {
                    $key = [Console]::ReadKey($true)
                    if ($key.Key -eq [ConsoleKey]::Enter) {
                        Write-Host ""
                        $entered = $cmdBuf.Trim().ToLowerInvariant()
                        $cmdBuf = ""
                        if ($entered -eq "stop" -or $entered -eq "exit" -or $entered -eq "quit") {
                            $stopRequested = $true
                            break
                        } elseif ($entered -ne "") {
                            Write-Host "Unknown command '$entered'. Type 'stop' to shut down Photoval." -ForegroundColor DarkGray
                        }
                        Write-Host -NoNewline "photoval> " -ForegroundColor Magenta
                    } elseif ($key.Key -eq [ConsoleKey]::Backspace) {
                        if ($cmdBuf.Length -gt 0) {
                            $cmdBuf = $cmdBuf.Substring(0, $cmdBuf.Length - 1)
                            Write-Host -NoNewline "`b `b"
                        }
                    } elseif ($key.KeyChar -ne [char]0 -and -not [char]::IsControl($key.KeyChar)) {
                        $cmdBuf += $key.KeyChar
                        Write-Host -NoNewline $key.KeyChar
                    }
                }
            } catch {
                $interactive = $false
            }
        }
        Start-Sleep -Milliseconds 150
    }
}
finally {
    Write-Host "`nStopping all Photoval components..." -ForegroundColor Yellow
    foreach ($app in $apps) {
        if (-not $app.Process.HasExited) {
            & taskkill /PID $app.Process.Id /T /F *> $null
        }
    }
    Stop-StalePhotoval
    Remove-Item $tunnelUrlFile -ErrorAction SilentlyContinue
    Set-Location $root
    $prevErr = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    & docker compose down
    $ErrorActionPreference = $prevErr
    Write-Host "All Photoval components stopped (API, Worker, Frontend, Tunnel, Docker). Data volumes preserved." -ForegroundColor Green
}
