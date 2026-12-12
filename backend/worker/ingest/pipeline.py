"""Ingest one uploaded item: thumbnails, capture date → phase, faces, CLIP, quality score.
Idempotent: re-running replaces previous results (AGENTS.md §10)."""

import io
import logging
import tempfile
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps
from sqlalchemy import delete, select

from app import storage
from app.config import get_settings
from app.db import SessionLocal
from app.models import Face, Festival, Media
from worker import ffmpeg_tools as ff
from worker.ingest.images import to_bgr
from worker.ingest.phase import classify_phase, parse_exif_datetime
from worker.vision import quality
from worker.vision.clip import get_clip
from worker.vision.faces import DetectedFace, get_analyzer
from worker.vision.scoring import combine

log = logging.getLogger(__name__)

THUMB, LARGE = 400, 1080
EXIF_IFD, DATETIME_ORIGINAL, OFFSET_TIME_ORIGINAL, DATETIME = 0x8769, 36867, 36881, 306


@dataclass
class FrameResult:
    scores: dict
    score: float
    emb: np.ndarray
    faces: list[DetectedFace]
    face_boxes: list[list[float]]
    frame_ts: float | None = None
    image: Image.Image | None = field(default=None, repr=False)


def analyze_image(img: Image.Image, frame_ts: float | None = None) -> FrameResult:
    s = get_settings()
    bgr = to_bgr(img, max_side=2048)
    h, w = bgr.shape[:2]
    faces = get_analyzer().analyze(bgr, min_score=s.face_min_det_score)
    boxes = [f.norm_bbox(w, h) for f in faces]
    c = get_clip().analyze([img])[0]
    scores = {
        "aesthetic": round(c["aesthetic"], 4),
        "aesthetic_raw": round(c["aesthetic_raw"], 3),
        "sharpness": round(quality.sharpness(bgr), 4),
        "exposure": round(quality.exposure(bgr), 4),
        "people": round(quality.people_score(boxes), 4),
        "vibe": round(c["vibe"], 4),
        "faces": len(faces),
    }
    return FrameResult(scores, combine(scores), c["emb"], faces, boxes, frame_ts, img)


def _webp(img: Image.Image, side: int, q: int) -> bytes:
    im = img.copy()
    im.thumbnail((side, side), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=q, method=4)
    return buf.getvalue()


def _store_previews(m: Media, img: Image.Image) -> None:
    base = f"{m.festival_id}/{m.id}"
    m.thumb_key, m.large_key = f"{base}/thumb.webp", f"{base}/large.webp"
    storage.put_bytes(m.thumb_key, _webp(img, THUMB, 78), "image/webp")
    storage.put_bytes(m.large_key, _webp(img, LARGE, 82), "image/webp")


def _set_phase(m: Media, f: Festival, taken_at: datetime | None) -> None:
    if taken_at:
        m.taken_at, m.taken_at_source = taken_at, "exif"
    else:
        m.taken_at, m.taken_at_source = m.created_at, "upload"
    m.phase = classify_phase(m.taken_at, f.start_at, f.end_at)


def _faces_rows(m: Media, results: list[FrameResult]) -> list[Face]:
    rows = []
    for r in results:
        for face, box in zip(r.faces, r.face_boxes, strict=True):
            rows.append(
                Face(
                    id=uuid.uuid4(),
                    media_id=m.id,
                    frame_ts=r.frame_ts,
                    bbox=box,
                    det_score=face.score,
                    emb=face.emb.tolist(),
                )
            )
    return rows


def _ingest_photo(m: Media, f: Festival, data: bytes) -> list[Face]:
    raw = Image.open(io.BytesIO(data))
    exif = raw.getexif()
    sub = exif.get_ifd(EXIF_IFD) if exif else {}
    exif_dt = sub.get(DATETIME_ORIGINAL) or exif.get(DATETIME) if exif else None
    taken = parse_exif_datetime(exif_dt, f.timezone, sub.get(OFFSET_TIME_ORIGINAL)) if exif_dt else None
    if not taken and m.client_taken_at:  # client read EXIF before resizing/stripping
        taken = parse_exif_datetime(m.client_taken_at, f.timezone)
    img = ImageOps.exif_transpose(raw).convert("RGB")
    m.w, m.h = img.size
    _set_phase(m, f, taken)
    _store_previews(m, img)
    r = analyze_image(img)
    m.scores, m.score, m.clip_emb = r.scores, r.score, r.emb.tolist()
    return _faces_rows(m, [r])


def _dedupe_video_faces(results: list[FrameResult]) -> None:
    """The same person appears in many frames — keep one (the most confident) face per identity."""
    kept: list[tuple[DetectedFace, FrameResult]] = []
    for r in results:
        for face in r.faces:
            match = next((i for i, (k, _) in enumerate(kept) if float(k.emb @ face.emb) > 0.5), None)
            if match is None:
                kept.append((face, r))
            elif face.score > kept[match][0].score:
                kept[match] = (face, r)
    keep_ids = {id(face) for face, _ in kept}
    for r in results:
        pairs = [(fc, b) for fc, b in zip(r.faces, r.face_boxes, strict=True) if id(fc) in keep_ids]
        r.faces, r.face_boxes = [p[0] for p in pairs], [p[1] for p in pairs]


def _ingest_video(m: Media, f: Festival, src: Path, tmp: Path) -> list[Face]:
    s = get_settings()
    info = ff.probe(src)
    if info["duration"] > s.max_video_seconds + 0.5:
        raise ValueError(f"Video is {info['duration']:.0f}s — max {s.max_video_seconds:.0f}s")
    m.duration, m.w, m.h = round(info["duration"], 2), info["w"], info["h"]

    proxy = tmp / "proxy.mp4"
    ff.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(src),
            "-vf",
            "scale=w='if(lt(iw,ih),720,-2)':h='if(lt(iw,ih),-2,720)',fps=30",
            *ff.h264_args(24),
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            str(proxy),
        ]
    )
    m.proxy_key = f"{m.festival_id}/{m.id}/proxy.mp4"
    storage.put_path(m.proxy_key, proxy, "video/mp4")

    frames_dir = tmp / "frames"
    frames_dir.mkdir()
    ff.run(["ffmpeg", "-y", "-i", str(proxy), "-vf", "fps=1", "-q:v", "3", str(frames_dir / "f_%03d.jpg")])
    frames = sorted(frames_dir.glob("f_*.jpg"))
    if not frames:
        raise ValueError("Could not read video frames")
    results = [analyze_image(Image.open(p).convert("RGB"), frame_ts=float(i)) for i, p in enumerate(frames)]

    # best 2–4s window by mean frame score
    win = max(1, min(3, len(results)))
    means = [np.mean([r.score for r in results[i : i + win]]) for i in range(len(results) - win + 1)]
    start = int(np.argmax(means))
    window = results[start : start + win]
    m.best_segment = {"start": float(start), "end": float(min(info["duration"], start + max(win, 2)))}
    best = max(window, key=lambda r: r.score)

    _store_previews(m, best.image)
    keys = [k for k in best.scores if k != "faces"]
    m.scores = {k: round(float(np.mean([r.scores[k] for r in window])), 4) for k in keys}
    m.scores["faces"] = max(r.scores["faces"] for r in results)
    m.score = combine(m.scores)
    m.clip_emb = best.emb.tolist()

    taken = parse_exif_datetime(info["creation_time"], f.timezone) if info["creation_time"] else None
    if not taken and m.client_taken_at:
        taken = parse_exif_datetime(m.client_taken_at, f.timezone)
    _set_phase(m, f, taken)

    _dedupe_video_faces(results)
    return _faces_rows(m, results)


def _apply_blocked_faces(db, festival_id: uuid.UUID, faces: list[Face]) -> None:
    """Propagate face-search opt-out to newly uploaded media without storing any selfie on the server:
    if a newly detected gallery face closely matches an already search_blocked gallery face
    in the same festival, mark it search_blocked=True as well."""
    if not faces:
        return
    has_blocked = db.scalar(
        select(Face.id)
        .join(Media, Media.id == Face.media_id)
        .where(Media.festival_id == festival_id, Face.search_blocked.is_(True))
        .limit(1)
    )
    if not has_blocked:
        return
    threshold = get_settings().face_match_threshold + 0.05
    for face in faces:
        dist = Face.emb.cosine_distance(face.emb)
        best_sim = db.scalar(
            select((1 - dist).label("sim"))
            .join(Media, Media.id == Face.media_id)
            .where(Media.festival_id == festival_id, Face.search_blocked.is_(True))
            .order_by(dist)
            .limit(1)
        )
        if best_sim is not None and float(best_sim) >= threshold:
            face.search_blocked = True


def ingest(media_id: str) -> None:
    with SessionLocal() as db:
        m = db.get(Media, uuid.UUID(media_id))
        if not m:
            log.warning("media %s vanished", media_id)
            return
        f = db.get(Festival, m.festival_id)
        m.status, m.error = "processing", None
        db.commit()
        try:
            with tempfile.TemporaryDirectory(prefix="pv_") as td:
                tmp = Path(td)
                if m.kind == "photo":
                    faces = _ingest_photo(m, f, storage.get_bytes(m.key))
                else:
                    src = storage.download(m.key, tmp / ("src" + Path(m.key).suffix))
                    faces = _ingest_video(m, f, src, tmp)
            db.execute(delete(Face).where(Face.media_id == m.id))
            _apply_blocked_faces(db, m.festival_id, faces)
            db.add_all(faces)
            m.status = "ready"
            db.commit()
            log.info(
                "ingested %s %s: phase=%s score=%.3f faces=%d",
                m.kind,
                m.id,
                m.phase,
                m.score or 0,
                len(faces),
            )
        except Exception as e:  # noqa: BLE001
            db.rollback()
            prefix = f"{f.id}/{media_id}/"
            m = db.get(Media, uuid.UUID(media_id))
            if not m:  # the uploader deleted it while we were processing: not an error
                storage.delete_prefix(prefix)  # drop previews we may have written after their delete
                log.info("media %s was deleted during processing; cleaned up", media_id)
                return
            m.status, m.error = "failed", str(e)[:500]
            db.commit()
            log.exception("ingest failed for %s", media_id)
