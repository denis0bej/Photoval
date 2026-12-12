from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(REPO_ROOT / ".env", ".env"), extra="ignore")

    database_url: str = "postgresql+psycopg://photoval:photoval@localhost:5432/photoval"
    redis_url: str = "redis://localhost:6379/0"

    s3_endpoint: str = "http://localhost:8333"
    s3_access_key: str = "photoval"
    s3_secret_key: str = "photoval-secret"
    s3_bucket: str = "photoval"

    device: str = "cuda"  # cuda | cpu — torch (CLIP)
    # onnxruntime (face models). cpu by default: onnxruntime-gpu 1.32 needs CUDA 13 DLLs while torch
    # ships CUDA 12; faces on CPU take ~50-100 ms/photo, plenty for the demo.
    onnx_device: str = "cpu"  # cuda | cpu
    models_dir: Path = REPO_ROOT / "models"

    # tunables (AGENTS.md §6)
    face_match_threshold: float = 0.40
    face_min_det_score: float = 0.6
    dedupe_threshold: float = 0.92
    max_video_seconds: float = 15.0
    max_upload_mb: int = 120
    # Ken Burns pan/zoom on photos in videos (0 = photos hold still; 0.10 = the old slow slide)
    photo_motion: float = 0.0
    remotion_concurrency: int = 3
    remotion_timeout_seconds: int = 300

    # cookie that mirrors the bearer token so <img>/<video> requests are authenticated
    token_cookie: str = "pv_token"
    # organizer account session (httpOnly)
    organizer_cookie: str = "pv_org"

    # account that owns the demo festivals (scripts/seed_demo.py)
    seed_organizer_email: str = "demo@photoval.local"
    seed_organizer_password: str = ""  # empty = the script generates one and saves it to .env

    # Public base URL encoded into join QR codes (e.g. https://xxxx.trycloudflare.com).
    # Empty = read live URL from `data/tunnel_url.txt` (written by start.ps1 -Tunnel / start.sh --tunnel),
    # falling back to the incoming request's Host / X-Forwarded-Host header.
    public_url: str = ""
    public_url_file: Path = REPO_ROOT / "data" / "tunnel_url.txt"


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    if not s.models_dir.is_absolute():
        s.models_dir = (REPO_ROOT / "backend" / s.models_dir).resolve()
    s.models_dir.mkdir(parents=True, exist_ok=True)
    return s
