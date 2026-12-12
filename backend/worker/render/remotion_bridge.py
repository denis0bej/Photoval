"""Bridge between the Python AI worker and the Remotion Node.js renderer."""

from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

import cv2
from PIL import Image

from app import storage
from app.config import REPO_ROOT, get_settings
from worker.ingest.images import open_image
from worker.render import decor
from worker.render.edit_config import MediaAssetMeta, MotionConfig, TemplateName, build_edit_config

log = logging.getLogger(__name__)


def _release_torch_vram() -> None:
    """Free cached PyTorch allocations so Chromium ANGLE + NVENC have headroom."""
    torch = sys.modules.get("torch")
    if torch is not None and torch.cuda.is_available():
        torch.cuda.empty_cache()


def _find_node() -> str:
    node_bin = shutil.which("node")
    if node_bin:
        return node_bin
    portable_root = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "nodejs-portable"
    if portable_root.is_dir():
        for exe in sorted(portable_root.glob("node-*/node.exe"), reverse=True):
            return str(exe)
    raise RuntimeError("'node' executable not found on PATH")


def _video_size(path: Path) -> tuple[int, int]:
    cap = cv2.VideoCapture(str(path))
    try:
        w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) or 720
        h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) or 1280
        return w, h
    finally:
        cap.release()


def prepare_assets(
    plan,
    theme: decor.Theme,
    tmp: Path,
) -> tuple[dict, str, str | None, Path]:
    """Download & normalize media, logo, and audio into `tmp/assets/` for Remotion."""
    assets_dir = tmp / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    media_meta: dict = {}

    for c in plan.items:
        if c.id in media_meta:
            continue
        if c.kind == "video":
            fname = f"{c.id}.mp4"
            p = storage.download(c.key, assets_dir / fname)
            w, h = _video_size(p)
            media_meta[c.id] = MediaAssetMeta(
                file=fname,
                width=w,
                height=h,
                face_boxes=c.face_boxes or [],
                taken_at=c.taken_at,
                best_segment=c.best_segment,
            )
            continue

        img = open_image(storage.get_bytes(c.key)).convert("RGB")
        if max(img.size) > 2160:
            img.thumbnail((2160, 2160), Image.Resampling.LANCZOS)
        fname = f"{c.id}.jpg"
        img.save(assets_dir / fname, format="JPEG", quality=92, optimize=True)
        w, h = img.size
        media_meta[c.id] = MediaAssetMeta(
            file=fname,
            width=w,
            height=h,
            face_boxes=c.face_boxes or [],
            taken_at=c.taken_at,
        )

    logo_file: str | None = None
    if theme.logo is not None:
        logo_file = "logo.png"
        theme.logo.save(assets_dir / logo_file, format="PNG")

    track_suffix = Path(plan.track.key).suffix or ".mp3"
    audio_file = f"track{track_suffix}"
    storage.download(plan.track.key, assets_dir / audio_file)

    return media_meta, audio_file, logo_file, assets_dir


def run_remotion_cli(
    config_path: Path,
    assets_dir: Path,
    out_path: Path,
    on_progress: Callable[[float], None] = lambda p: None,
    concurrency: int | None = None,
    timeout_seconds: int | None = None,
) -> None:
    """Execute `node renderer/render.mjs` and stream progress updates."""
    settings = get_settings()
    node_bin = _find_node()
    script = REPO_ROOT / "renderer" / "render.mjs"
    if not script.exists():
        raise RuntimeError(f"Remotion entrypoint missing: {script}")

    conc = concurrency if concurrency is not None else settings.remotion_concurrency
    timeout = timeout_seconds if timeout_seconds is not None else settings.remotion_timeout_seconds

    _release_torch_vram()

    env = os.environ.copy()
    node_dir = str(Path(node_bin).parent)
    if node_dir not in env.get("PATH", ""):
        env["PATH"] = f"{node_dir}{os.pathsep}{env.get('PATH', '')}"

    cmd = [
        node_bin,
        str(script),
        "--config",
        str(config_path),
        "--assets-dir",
        str(assets_dir),
        "--out",
        str(out_path),
        "--concurrency",
        str(conc),
    ]
    log.info("Starting Remotion render: %s", " ".join(cmd))
    proc = subprocess.Popen(
        cmd,
        cwd=str(REPO_ROOT / "renderer"),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    try:
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            line = raw_line.strip()
            if not line:
                continue
            try:
                evt = json.loads(line)
                if evt.get("type") == "progress":
                    on_progress(float(evt.get("progress", 0.0)))
            except json.JSONDecodeError:
                log.debug("remotion stdout: %s", line)
        rc = proc.wait(timeout=timeout)
    except BaseException:
        proc.kill()
        raise

    if rc != 0:
        err_tail = (proc.stderr.read() if proc.stderr else "")[-1200:]
        raise RuntimeError(f"Remotion render failed (exit {rc}): {err_tail}")
    on_progress(1.0)


def render(
    plan,
    theme: decor.Theme,
    subtitle: str,
    seed: str,
    tmp: Path,
    out: Path,
    template: TemplateName = "cinema_recap",
    creator: str = "",
    on_prep_done: Callable[[], None] = lambda: None,
    on_progress: Callable[[float], None] = lambda p: None,
) -> None:
    """Prepare assets, emit `edit_config.json`, and invoke Remotion."""
    media_meta, audio_file, logo_file, assets_dir = prepare_assets(plan, theme, tmp)
    cfg = build_edit_config(
        tl=plan.timeline,
        theme=theme,
        media_meta=media_meta,
        audio_file=audio_file,
        seed=seed,
        kind=plan.kind,
        subtitle=subtitle,
        bpm=plan.track.bpm or 120.0,
        beats=plan.track.beats,
        beat_strengths=plan.track.beat_strengths,
        logo_file=logo_file,
        template=template,
        creator=creator,
        force_cover=template in ("cinema_recap", "kinetic_hype"),
    )
    if template == "cinema_recap":
        for i, seg in enumerate(cfg.segments):
            seg.motion = MotionConfig(kind="push_in" if i % 2 == 0 else "pull_out", amount=0.04)
    elif template == "kinetic_hype" and not cfg.lyricCues and cfg.segments:
        accents = {0: theme.name.upper(), 3: "LIVE", 6: "ALL NIGHT", 8: "HYPE"}
        for i, seg in enumerate(cfg.segments):
            if i in accents:
                seg.kineticWord = accents[i]
                seg.stutterPulse = i in (3, 8)
    config_path = tmp / "edit_config.json"
    config_path.write_text(cfg.model_dump_json(indent=2), encoding="utf-8")
    on_prep_done()
    run_remotion_cli(config_path, assets_dir, out, on_progress=on_progress)
