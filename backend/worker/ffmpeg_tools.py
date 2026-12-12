"""Thin wrappers around ffmpeg/ffprobe (must be on PATH, or installed via winget)."""

import json
import logging
import os
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path

log = logging.getLogger(__name__)


@lru_cache
def binary(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    # winget installs add a shim dir that already-running shells may not have on PATH yet
    winget = Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "WinGet"
    links = winget / "Links" / f"{name}.exe"
    if links.exists():
        return str(links)
    # Gyan.FFmpeg is a portable zip: Packages/Gyan.FFmpeg_*/ffmpeg-*/bin/ffmpeg.exe
    for exe in sorted(winget.glob(f"Packages/Gyan.FFmpeg*/*/bin/{name}.exe"), reverse=True):
        return str(exe)
    raise RuntimeError(f"{name} not found on PATH — install FFmpeg (winget install Gyan.FFmpeg)")


def run(args: list[str], timeout: float = 900) -> subprocess.CompletedProcess:
    cmd = [binary(args[0]), *args[1:]]
    proc = subprocess.run(
        cmd, capture_output=True, text=True, timeout=timeout, encoding="utf-8", errors="replace"
    )
    if proc.returncode != 0:
        log.error("ffmpeg failed: %s\n%s", " ".join(cmd[:12]), proc.stderr[-3000:])
        raise RuntimeError(
            f"{args[0]} failed: {proc.stderr.strip().splitlines()[-1] if proc.stderr else '?'}"
        )
    return proc


def probe(path: Path) -> dict:
    out = run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)])
    data = json.loads(out.stdout)
    video = next((s for s in data.get("streams", []) if s.get("codec_type") == "video"), {})
    audio = next((s for s in data.get("streams", []) if s.get("codec_type") == "audio"), None)
    tags = {**data.get("format", {}).get("tags", {}), **video.get("tags", {})}
    w, h = int(video.get("width", 0)), int(video.get("height", 0))
    rotation = 0
    for sd in video.get("side_data_list", []) or []:
        if "rotation" in sd:
            rotation = int(sd["rotation"])
    if "rotate" in tags:
        rotation = int(tags["rotate"])
    if abs(rotation) % 180 == 90:
        w, h = h, w
    return {
        "duration": float(data.get("format", {}).get("duration") or video.get("duration") or 0),
        "w": w,
        "h": h,
        "has_audio": audio is not None,
        "creation_time": tags.get("creation_time") or tags.get("com.apple.quicktime.creationdate"),
    }


@lru_cache
def has_nvenc() -> bool:
    try:
        run(
            [
                "ffmpeg",
                "-hide_banner",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=256x256:d=0.1",
                "-c:v",
                "h264_nvenc",
                "-f",
                "null",
                "-",
            ],
            timeout=30,
        )
        return True
    except Exception:  # noqa: BLE001
        log.warning("h264_nvenc unavailable, falling back to libx264")
        return False


def h264_args(quality: int = 23) -> list[str]:
    if has_nvenc():
        return [
            "-c:v",
            "h264_nvenc",
            "-preset",
            "p5",
            "-cq",
            str(quality),
            "-b:v",
            "0",
            "-pix_fmt",
            "yuv420p",
        ]
    return ["-c:v", "libx264", "-preset", "veryfast", "-crf", str(quality), "-pix_fmt", "yuv420p"]
