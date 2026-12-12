#!/usr/bin/env bash
# One-command launcher for Photoval on Linux / macOS:
#   ./start.sh              set up what is missing, run infra + API + worker + frontend + HTTPS tunnel
#   ./start.sh --no-tunnel  run locally without starting the Cloudflare HTTPS tunnel
#   ./start.sh --setup-only install dependencies and run DB migrations, then exit
#
# Ctrl+C stops the API, worker, frontend and tunnel (Docker containers stay up).

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND="$ROOT/backend"
FRONTEND="$ROOT/frontend"
RENDERER="$ROOT/renderer"
VENV="$BACKEND/.venv"
BIN="$VENV/bin"

# Ensure ~/.local/bin (where cloudflared may be installed without sudo) is on PATH.
export PATH="$HOME/.local/bin:$PATH"

# Enable HTTPS Cloudflare tunnel by default whenever cloudflared is installed (required for phone camera & PWA).
TUNNEL=auto
SETUP_ONLY=false
for arg in "$@"; do
  case "$arg" in
    --tunnel|-t) TUNNEL=true ;;
    --no-tunnel) TUNNEL=false ;;
    --setup-only|-s) SETUP_ONLY=true ;;
    -h|--help)
      sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $arg (use --tunnel, --no-tunnel, or --setup-only)" >&2
      exit 1
      ;;
  esac
done

if [[ "$TUNNEL" == "auto" ]]; then
  if command -v cloudflared >/dev/null 2>&1; then
    TUNNEL=true
  else
    TUNNEL=false
  fi
fi

MAGENTA='\033[1;35m'
GREEN='\033[1;32m'
CYAN='\033[1;36m'
YELLOW='\033[1;33m'
RED='\033[1;31m'
BOLD='\033[1m'
RESET='\033[0m'

step() { printf "\n${MAGENTA}==> %s${RESET}\n" "$1"; }
die()  { printf "${RED}Error: %s${RESET}\n" "$1" >&2; exit 1; }

NEEDED=(docker python3 node npm ffmpeg)
if $TUNNEL; then NEEDED+=(cloudflared); fi
for tool in "${NEEDED[@]}"; do
  command -v "$tool" >/dev/null 2>&1 || die "'$tool' is not on PATH (see AGENTS.md §11)"
done

if [[ ! -f "$ROOT/.env" ]]; then
  cp "$ROOT/.env.example" "$ROOT/.env"
  echo "Created .env from .env.example"
fi

# Start Docker Desktop automatically if the daemon is not running yet (Linux user service).
step "Infra (Postgres+pgvector, Redis, SeaweedFS, Caddy)"
if ! docker info >/dev/null 2>&1; then
  if command -v systemctl >/dev/null 2>&1 && systemctl --user list-unit-files docker-desktop.service >/dev/null 2>&1; then
    echo "Starting Docker Desktop..."
    systemctl --user start docker-desktop
    for _ in $(seq 1 30); do
      docker info >/dev/null 2>&1 && break
      sleep 2
    done
  fi
fi
docker info >/dev/null 2>&1 || die "Docker daemon is not reachable. Start Docker Desktop or dockerd first."

cd "$ROOT"
# Support both standard `docker compose up -d` and hybrid setups where host Redis/Postgres
# occupy 6379/5432 and photoval-postgres-1 is already mapped to another port (e.g. 5433).
if docker ps -a --format '{{.Names}}' | grep -qx 'photoval-postgres-1' \
   && ! docker ps -a --format '{{.Names}}' | grep -qx 'photoval-redis-1'; then
  docker start photoval-postgres-1 photoval-seaweedfs-1 photoval-caddy-1 >/dev/null
  for _ in $(seq 1 20); do
    docker exec photoval-postgres-1 pg_isready -U photoval >/dev/null 2>&1 && break
    sleep 1
  done
else
  docker compose up -d --wait
fi

step "Backend dependencies"
if [[ ! -x "$BIN/python" ]]; then
  python3 -m venv "$VENV"
fi
STAMP="$VENV/.installed"
HASH="$(sha256sum "$BACKEND/pyproject.toml" | awk '{print $1}')"
if [[ ! -f "$STAMP" ]] || [[ "$(cat "$STAMP")" != "$HASH" ]]; then
  cd "$BACKEND"
  if command -v nvidia-smi >/dev/null 2>&1; then
    # Install CUDA torch BEFORE other deps so torch+CUDA libraries are resolved first.
    "$BIN/pip" install torch torchvision --index-url https://download.pytorch.org/whl/cu126
  else
    "$BIN/pip" install torch torchvision --index-url https://download.pytorch.org/whl/cpu
  fi
  "$BIN/pip" install -e ".[dev]"
  echo "$HASH" > "$STAMP"
fi

step "Frontend dependencies"
if [[ ! -d "$FRONTEND/node_modules" ]]; then
  cd "$FRONTEND"
  npm install
fi

step "Remotion renderer"
if [[ -f "$RENDERER/package.json" ]]; then
  if [[ ! -d "$RENDERER/node_modules" ]]; then
    cd "$RENDERER"
    npm ci
  fi
  if [[ ! -f "$RENDERER/build/index.html" ]]; then
    cd "$RENDERER"
    npm run build
  fi
fi

step "Database migrations"
cd "$BACKEND"
"$BIN/alembic" upgrade head

cd "$ROOT"
if $SETUP_ONLY; then
  printf "\n${GREEN}Setup done.${RESET}\n"
  exit 0
fi

# Verify app ports are free before launching.
port_in_use() {
  if command -v ss >/dev/null 2>&1; then
    ss -tln 2>/dev/null | grep -qE "[:.]${1}[[:space:]]"
  elif command -v lsof >/dev/null 2>&1; then
    lsof -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
  else
    return 1
  fi
}
for port in 8000 5173; do
  if port_in_use "$port"; then
    die "Port $port is already in use. Is Photoval already running in another terminal?"
  fi
done

PIDS=()
TUNNEL_LOG=""

cleanup() {
  trap - INT TERM EXIT
  echo ""
  printf "${YELLOW}Shutting down Photoval apps...${RESET}\n"
  for pid in "${PIDS[@]:-}"; do
    # Kill the whole process group of each child (uvicorn reloader, dramatiq workers, vite).
    kill -- -"$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  [[ -n "$TUNNEL_LOG" && -f "$TUNNEL_LOG" ]] && rm -f "$TUNNEL_LOG"
  [[ -n "${TUNNEL_URL_FILE:-}" && -f "$TUNNEL_URL_FILE" ]] && rm -f "$TUNNEL_URL_FILE"
  echo "Stopped. Docker services are still up (run 'docker compose stop' to stop them)."
}
trap cleanup INT TERM EXIT

start_bg() {
  local name="$1"; shift
  local dir="$1"; shift
  step "Starting $name"
  # setsid gives each app its own process group (PGID == $!) so Ctrl+C kills all sub-processes cleanly.
  (cd "$dir" && exec setsid "$@") &
  PIDS+=($!)
}

export VIRTUAL_ENV="$VENV"
export PATH="$BIN:$PATH"

start_bg "API (FastAPI :8000)" "$BACKEND" "$BIN/uvicorn" app.main:app --reload --host 0.0.0.0 --port 8000
start_bg "Worker (Dramatiq)" "$BACKEND" "$BIN/dramatiq" worker.tasks --processes 1 --threads 2
start_bg "Frontend (Vite :5173)" "$FRONTEND" npm run dev -- --strictPort

TUNNEL_URL=""
TUNNEL_URL_FILE="$ROOT/data/tunnel_url.txt"
rm -f "$TUNNEL_URL_FILE"
if $TUNNEL; then
  step "Starting Cloudflare Tunnel (HTTPS)"
  TUNNEL_LOG="$(mktemp -t photoval-tunnel.XXXXXX.log)"
  (cd "$ROOT" && exec setsid bash -c 'cloudflared tunnel --url http://localhost:8080 2>&1 | tee "$1"' _ "$TUNNEL_LOG") &
  PIDS+=($!)
  # Wait up to 15s for cloudflared to print the assigned trycloudflare.com URL.
  for _ in $(seq 1 30); do
    TUNNEL_URL="$(grep -oE 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" | head -n 1 || true)"
    if [[ -n "$TUNNEL_URL" ]]; then
      mkdir -p "$ROOT/data"
      printf '%s\n' "$TUNNEL_URL" > "$TUNNEL_URL_FILE"
      break
    fi
    sleep 0.5
  done
else
  # Give uvicorn & vite a moment to print startup banners before printing our links summary.
  sleep 2
fi

LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"

print_links() {
  printf "\n${GREEN}============================================================${RESET}\n"
  printf "${GREEN}${BOLD}  Photoval is running!${RESET}  (Press Ctrl+C to stop)\n"
  printf "${GREEN}============================================================${RESET}\n"
  printf "\n${BOLD}Local (this machine):${RESET}\n"
  printf "  App (Gallery / Home) : ${CYAN}http://localhost:8080${RESET}\n"
  printf "  Admin / Organizer    : ${CYAN}http://localhost:8080/admin${RESET}  (organizer login)\n"
  printf "  Find me (Face search): ${CYAN}http://localhost:8080/find${RESET}\n"
  printf "  Upload               : ${CYAN}http://localhost:8080/upload${RESET}\n"
  printf "  My Story / Renders   : ${CYAN}http://localhost:8080/story${RESET}\n"
  printf "  Me (My photos)       : ${CYAN}http://localhost:8080/me${RESET}\n"
  printf "  Join deep link       : ${CYAN}http://localhost:8080/f/<CODE>${RESET}\n"
  printf "  API Docs (Swagger)   : ${CYAN}http://localhost:8080/api/docs${RESET}\n"
  printf "  API Health           : ${CYAN}http://localhost:8080/api/health${RESET}\n"
  printf "  Vite Dev (direct)    : ${CYAN}http://localhost:5173${RESET}\n"

  if [[ -n "$LAN_IP" ]]; then
    printf "\n${BOLD}Phone (same Wi-Fi, HTTP):${RESET}\n"
    printf "  App                  : ${CYAN}http://%s:8080${RESET}\n" "$LAN_IP"
    printf "  Admin                : ${CYAN}http://%s:8080/admin${RESET}\n" "$LAN_IP"
  fi

  if $TUNNEL; then
    printf "\n${BOLD}Phone (Cloudflare Tunnel, HTTPS — camera & PWA work):${RESET}\n"
    if [[ -n "$TUNNEL_URL" ]]; then
      printf "  App                  : ${CYAN}%s${RESET}\n" "$TUNNEL_URL"
      printf "  Admin                : ${CYAN}%s/admin${RESET}\n" "$TUNNEL_URL"
      printf "  API Docs             : ${CYAN}%s/api/docs${RESET}\n" "$TUNNEL_URL"
    else
      printf "  (Tunnel still initializing — look for the trycloudflare.com URL in the logs above)\n"
    fi
  else
    printf "\n${YELLOW}Tip:${RESET} Run ${BOLD}./start.sh --tunnel${RESET} for an HTTPS phone URL (camera + PWA).\n"
  fi
  printf "${GREEN}============================================================${RESET}\n\n"
}

print_links

# Monitor child processes; exit cleanly if any of them crashes.
while true; do
  for pid in "${PIDS[@]}"; do
    if ! kill -0 "$pid" 2>/dev/null; then
      printf "\n${RED}A service exited unexpectedly (PID %s). Shutting down the rest.${RESET}\n" "$pid"
      exit 1
    fi
  done
  sleep 1
done
