"""Render job: select → timeline → compose → upload. Kinds: story | hype | recap | collage."""

import logging
import random
import tempfile
import time
import uuid
import zlib
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from sqlalchemy import select

from app import storage
from app.access import personal_media
from app.config import get_settings
from app.db import SessionLocal
from app.models import Appearance, Face, Festival, FestivalAsset, Media, Render, Track
from worker.ingest.images import open_image, to_bgr
from worker.render import compose, decor
from worker.render.collage import make_collage
from worker.render.select import Candidate, mmr_select, select_per_phase
from worker.render.timeline import Timeline, build_hype, build_story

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


MIN_ITEMS = 1  # filters can narrow things down a lot; the collage grid and timelines adapt to few items


class UserFacingError(Exception):
    pass


def load_candidates(
    db, festival_id: uuid.UUID, member_id: uuid.UUID | None, with_me: bool = False, by_me: bool = False
) -> list[Candidate]:
    """Media a video may use. Personal: app.access.personal_media (filters + privacy). Recap: public only."""
    q = select(Media).where(
        Media.festival_id == festival_id, Media.status == "ready", Media.clip_emb.is_not(None)
    )
    mine: set[uuid.UUID] = set()
    if member_id is None:  # recap: public only
        q = q.where(Media.is_private.is_(False))
    else:
        mine = set(db.scalars(select(Appearance.media_id).where(Appearance.member_id == member_id)))
        q = q.where(personal_media(member_id, with_me, by_me))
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


def _load_assets(
    items: list[Candidate], tmp: Path, theme: "decor.Theme | None" = None, seed: str = ""
) -> tuple[dict, dict]:
    """Stills (with one festival sticker baked into each photo, and a lower third on every 3rd) and clips."""
    stills, videos = {}, {}
    deck = decor.sticker_deck(theme, seed) if theme else []
    n_photo = 0
    for c in items:
        if c.kind == "video":
            videos[c.id] = storage.download(c.key, tmp / f"{c.id}.mp4")
            continue
        bgr = to_bgr(open_image(storage.get_bytes(c.key)), max_side=2700)
        still, focus = compose.load_still(bgr, c.face_boxes)
        if theme is not None and deck:
            photo, faces = compose.still_geometry(bgr, c.face_boxes)
            still = decor.decorate_still(
                still,
                photo,
                faces,
                theme,
                deck[n_photo % len(deck)],  # a different sticker on each photo
                c.taken_at,
                seed=zlib.crc32(f"{seed}:{c.id}".encode()),
                with_lower_third=n_photo % 3 == 1,
            )
        n_photo += 1
        stills[c.id] = (still, focus)
    return stills, videos


def load_festival_theme(db, f: Festival) -> "decor.Theme":
    """The festival's look: palette from its logo + the organizer's uploaded stickers/frame."""
    logo = None
    if f.cover_key:
        try:
            logo = storage.get_bytes(f.cover_key)
        except Exception:  # noqa: BLE001 - a missing logo must not break the video
            log.warning("festival logo %s missing", f.cover_key)
    assets = []
    for a in db.scalars(select(FestivalAsset).where(FestivalAsset.festival_id == f.id)):
        try:
            assets.append((a.kind, storage.get_bytes(a.key)))
        except Exception:  # noqa: BLE001
            log.warning("festival asset %s missing", a.key)
    return decor.load_theme(f, assets, logo)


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


PHASES = ("pre", "during", "post")


@dataclass
class Plan:
    """What a video will contain, in order. The preview endpoint and the render both use make_plan(), so the
    preview is exactly what gets rendered."""

    kind: str
    items: list[Candidate]  # in playback order (only the ones that fit the track)
    track: Track | None = None
    timeline: Timeline | None = None
    available: int = 0  # candidates matching the filters


def choose_track(db, festival_id: uuid.UUID, kind: str, track_id: str | None, seed: str) -> Track:
    tracks = list(db.scalars(select(Track).where(Track.festival_id == festival_id, Track.status == "ready")))
    if not tracks:
        raise UserFacingError("The organizer hasn't uploaded festival music yet")
    chosen = next((t for t in tracks if track_id and str(t.id) == str(track_id)), None)
    return chosen or pick_track(tracks, TARGET_SECONDS[kind], seed=seed)


def make_plan(db, f: Festival, kind: str, member_id: uuid.UUID | None, params: dict, seed: str) -> Plan:
    """Pick the media (AI selection, or the user's own ordered list `media_ids`), choose the track and fit the
    beat timeline. Explicit ids are re-filtered through load_candidates, so privacy rules always apply."""
    dedupe = get_settings().dedupe_threshold
    cands = load_candidates(db, f.id, member_id, bool(params.get("with_me")), bool(params.get("by_me")))
    by_id = {str(c.id): c for c in cands}
    explicit = [by_id[i] for i in params.get("media_ids") or [] if i in by_id]
    if params.get("media_ids") and not explicit:
        raise UserFacingError("None of the chosen photos are available any more")
    if not explicit and len(cands) < MIN_ITEMS:
        raise UserFacingError("Not enough photos yet — upload a few more or use Find me first")

    if kind == "collage":
        if explicit:
            return Plan(kind, explicit[:9], available=len(cands))
        photos = [c for c in cands if c.kind == "photo"] or cands
        picks = mmr_select(photos, 9, dedupe, fill=True)
        picks.sort(key=lambda c: c.taken_at)
        return Plan(kind, picks, available=len(cands))

    track = choose_track(db, f.id, kind, params.get("track_id"), seed)
    if kind in ("story", "recap"):
        if explicit:  # keep the user's order inside each chapter
            chapters = {p: [c for c in explicit if c.phase == p] for p in PHASES}
        else:
            chapters = select_per_phase(cands, 40 if kind == "recap" else 30, STORY_WEIGHTS, dedupe)
        tl = build_story(
            chapters,
            track.beats,
            track.downbeats,
            track.duration,
            f.name if kind == "recap" else "My " + f.name,
            _subtitle(f),
            target=60 if kind == "recap" else 50,
            strengths=track.beat_strengths,
        )
    else:  # hype: festival phase only (fall back to everything if too few)
        if explicit:
            items = explicit
        else:
            during = [c for c in cands if c.phase == "during"]
            pool = during if len(during) >= 6 else cands
            items = sorted(mmr_select(pool, 36, dedupe), key=lambda c: c.taken_at)
        tl = build_hype(
            items, track.beats, track.downbeats, track.duration, f.name, strengths=track.beat_strengths
        )
    if not tl.segments:
        raise UserFacingError("Couldn't build a video from this track — try another track")
    used = [s.item for s in tl.segments if s.item]
    return Plan(kind, used, track, tl, available=len(cands))


def _run(db, r: Render, tmp: Path) -> tuple[str, str]:
    f = db.get(Festival, r.festival_id)
    params = dict(r.params or {})
    report = _progress_writer(r.id, 0.0, 0.15)
    plan = make_plan(db, f, r.kind, r.member_id, params, seed=str(r.id))

    if r.kind == "collage":
        images = []
        for c in plan.items:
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

    if params.get("track_title") != plan.track.title:  # Auto: remember which track was picked
        params["track_title"] = plan.track.title
        r.params = params
        db.commit()
    theme = load_festival_theme(db, f)
    stills, videos = _load_assets(plan.items, tmp, theme, seed=str(r.id))
    report(1.0)
    track_path = storage.download(plan.track.key, tmp / ("track" + Path(plan.track.key).suffix))
    out = tmp / "out.mp4"
    compose.render(
        plan.timeline,
        stills,
        videos,
        track_path,
        out,
        _progress_writer(r.id, 0.15, 0.97),
        finish=decor.Decor(theme, plan.timeline.sweeps).finish,  # festival border + light sweeps
    )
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
