"""Render job: select → timeline → compose → upload. Kinds: story | hype | recap | collage."""

import logging
import random
import tempfile
import time
import uuid
from collections import defaultdict
from pathlib import Path

import numpy as np
from sqlalchemy import or_, select

from app import storage
from app.config import get_settings
from app.db import SessionLocal
from app.models import Appearance, Face, Festival, Media, Render, Track
from worker.ingest.images import open_image, to_bgr
from worker.render import compose
from worker.render.collage import make_collage
from worker.render.select import Candidate, mmr_select, select_per_phase
from worker.render.timeline import build_hype, build_story

log = logging.getLogger(__name__)

STORY_WEIGHTS = {"pre": 0.25, "during": 0.55, "post": 0.20}
TARGET_SECONDS = {"story": 50, "recap": 60, "hype": 18, "collage": 0}


def pick_track(tracks: list[Track], target: float, seed: str) -> Track:
    """Random among tracks long enough for this video (the timeline starts a bit into the track and needs
    `target` seconds after that); if none is long enough, the longest one."""
    long_enough = [t for t in tracks if (t.duration or 0) >= target * 1.15 + 4]
    if long_enough:
        return random.Random(seed).choice(sorted(long_enough, key=lambda t: str(t.id)))
    return max(tracks, key=lambda t: t.duration or 0)


MIN_ITEMS = 3


class UserFacingError(Exception):
    pass


def load_candidates(db, r: Render) -> list[Candidate]:
    q = select(Media).where(
        Media.festival_id == r.festival_id, Media.status == "ready", Media.clip_emb.is_not(None)
    )
    mine: set[uuid.UUID] = set()
    if r.member_id is None:  # recap: public only
        q = q.where(Media.is_private.is_(False))
    else:
        mine = set(db.scalars(select(Appearance.media_id).where(Appearance.member_id == r.member_id)))
        q = q.where(
            or_(Media.uploader_id == r.member_id, Media.id.in_(mine)),
            or_(Media.is_private.is_(False), Media.uploader_id == r.member_id),
        )
    media = list(db.scalars(q))
    boxes: dict[uuid.UUID, list] = defaultdict(list)
    if media:
        for mid, bbox in db.execute(
            select(Face.media_id, Face.bbox).where(Face.media_id.in_([m.id for m in media]))
        ):
            boxes[mid].append(bbox)
    return [
        Candidate(
            id=m.id,
            kind=m.kind,
            phase=m.phase or "during",
            taken_at=m.taken_at or m.created_at,
            score=m.score or 0.0,
            emb=np.asarray(m.clip_emb, dtype=np.float32),
            has_me=m.id in mine,
            face_boxes=boxes[m.id],
            key=m.key if m.kind == "photo" else (m.proxy_key or ""),
            best_segment=m.best_segment,
        )
        for m in media
    ]


def _load_assets(items: list[Candidate], tmp: Path) -> tuple[dict, dict]:
    stills, videos = {}, {}
    for c in items:
        if c.kind == "video":
            videos[c.id] = storage.download(c.key, tmp / f"{c.id}.mp4")
        else:
            img = open_image(storage.get_bytes(c.key))
            stills[c.id] = compose.load_still(to_bgr(img, max_side=2700), c.face_boxes)
    return stills, videos


def _progress_writer(render_id: uuid.UUID, lo: float, hi: float):
    last = [0.0]

    def write(p: float) -> None:
        now = time.monotonic()
        if now - last[0] < 1.0 and p < 1.0:
            return
        last[0] = now
        with SessionLocal() as db:
            r = db.get(Render, render_id)
            if r:
                r.progress = round(lo + (hi - lo) * p, 3)
                db.commit()

    return write


def _subtitle(f: Festival) -> str:
    s, e = f.start_at, f.end_at
    return f"{s:%b %d} – {e:%b %d, %Y}" if s.year == e.year else f"{s:%b %d, %Y} – {e:%b %d, %Y}"


def _run(db, r: Render, tmp: Path) -> tuple[str, str]:
    f = db.get(Festival, r.festival_id)
    cands = load_candidates(db, r)
    if len(cands) < MIN_ITEMS:
        raise UserFacingError("Not enough photos yet — upload a few more or use Find me first")
    report = _progress_writer(r.id, 0.0, 0.15)

    if r.kind == "collage":
        photos = [c for c in cands if c.kind == "photo"] or cands
        picks = mmr_select(photos, 9, get_settings().dedupe_threshold, fill=True)
        picks.sort(key=lambda c: c.taken_at)
        images = []
        for c in picks:
            if c.kind == "photo":
                images.append((c, open_image(storage.get_bytes(c.key))))
            else:
                m = db.get(Media, c.id)
                images.append((c, open_image(storage.get_bytes(m.large_key))))
        report(1.0)
        png = make_collage(images, f.name, _subtitle(f))
        key = f"{f.id}/renders/{r.id}.png"
        storage.put_bytes(key, png, "image/png")
        return key, "image/png"

    tracks = list(db.scalars(select(Track).where(Track.festival_id == f.id, Track.status == "ready")))
    if not tracks:
        raise UserFacingError("The organizer hasn't uploaded festival music yet")
    track = pick_track(tracks, TARGET_SECONDS[r.kind], seed=str(r.id))
    dedupe = get_settings().dedupe_threshold

    if r.kind in ("story", "recap"):
        chapters = select_per_phase(cands, 40 if r.kind == "recap" else 30, STORY_WEIGHTS, dedupe)
        title = f.name if r.kind == "recap" else "My " + f.name
        tl = build_story(
            chapters,
            track.beats,
            track.downbeats,
            track.duration,
            title,
            _subtitle(f),
            target=60 if r.kind == "recap" else 50,
            strengths=track.beat_strengths,
        )
        items = [c for p in chapters.values() for c in p]
    else:  # hype: festival phase only (fall back to everything if too few)
        during = [c for c in cands if c.phase == "during"]
        pool = during if len(during) >= 6 else cands
        items = sorted(mmr_select(pool, 36, dedupe), key=lambda c: c.taken_at)
        tl = build_hype(
            items, track.beats, track.downbeats, track.duration, f.name, strengths=track.beat_strengths
        )
    if not tl.segments:
        raise UserFacingError("Couldn't build a video from this track — try another track")

    used = {s.item.id for s in tl.segments if s.item}
    stills, videos = _load_assets([c for c in items if c.id in used], tmp)
    report(1.0)
    track_path = storage.download(track.key, tmp / ("track" + Path(track.key).suffix))
    out = tmp / "out.mp4"
    compose.render(tl, stills, videos, track_path, out, _progress_writer(r.id, 0.15, 0.97))
    key = f"{f.id}/renders/{r.id}.mp4"
    storage.put_path(key, out, "video/mp4")
    return key, "video/mp4"


def render_job(render_id: str) -> None:
    rid = uuid.UUID(render_id)
    with SessionLocal() as db:
        r = db.get(Render, rid)
        if not r or r.status == "done":
            return
        r.status, r.progress, r.error = "running", 0.0, None
        db.commit()
        try:
            with tempfile.TemporaryDirectory(prefix="pv_render_") as td:
                key, _ = _run(db, r, Path(td))
            r = db.get(Render, rid)
            r.output_key, r.status, r.progress = key, "done", 1.0
            db.commit()
            log.info("render %s (%s) done", rid, r.kind)
        except Exception as e:  # noqa: BLE001
            db.rollback()
            r = db.get(Render, rid)
            r.status = "failed"
            r.error = str(e) if isinstance(e, UserFacingError) else "Rendering failed — please try again"
            db.commit()
            log.exception("render %s failed", rid)
