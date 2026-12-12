import re
import secrets
import uuid
from datetime import datetime, timedelta
from pathlib import PurePath

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import schemas, storage
from app.access import member_out, render_out
from app.auth import current_organizer, owned_festival
from app.db import get_db
from app.models import Face, Festival, FestivalAsset, FestivalEvent, Media, Member, Organizer, Render, Track
from app.queue import enqueue_render, enqueue_track
from app.routers.festivals import festival_out
from app.streaming import stream_object

router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(current_organizer)])

CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O/1/I
CODE_RE = re.compile(r"^[A-Z0-9]{6}$")
AUDIO_EXT = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"}
LOGO_EXT = {".jpg", ".jpeg", ".png", ".webp", ".svg", ".gif", ".heic", ".heif"}


def track_out(t: Track) -> schemas.TrackOut:
    preview = None
    if t.beats and t.duration:
        from worker.render.timeline import pick_audio_start

        preview = round(pick_audio_start(t.beats, t.downbeats or [], t.duration, target=10, at=0.30), 2)
    return schemas.TrackOut(
        id=t.id, title=t.title, status=t.status, bpm=t.bpm, duration=t.duration, preview_start=preview
    )


def _store_logo(festival_id: uuid.UUID, logo: UploadFile) -> str:
    ext = PurePath(logo.filename or "").suffix.lower()
    ctype = (logo.content_type or "").lower()
    if ext not in LOGO_EXT and not ctype.startswith("image/"):
        raise HTTPException(422, f"Unsupported logo image type {ext or ctype!r}")
    if not ext:
        ext = ".png" if "png" in ctype else ".webp" if "webp" in ctype else ".jpg"
    key = f"{festival_id}/cover{ext}"
    storage.put_file(key, logo.file, logo.content_type or "image/png")
    return key


@router.post("/festivals", response_model=schemas.FestivalOut)
def create_festival(
    name: str = Form(..., min_length=1, max_length=120),
    start_at: datetime = Form(...),
    end_at: datetime = Form(...),
    timezone: str = Form("Europe/Bucharest"),
    code: str | None = Form(None, max_length=16),
    logo: UploadFile = File(...),
    organizer: Organizer = Depends(current_organizer),
    db: Session = Depends(get_db),
):
    if end_at <= start_at:
        raise HTTPException(422, "end_at must be after start_at")
    raw_code = (code or "").strip().upper()
    if raw_code:
        if not CODE_RE.fullmatch(raw_code):
            raise HTTPException(422, "Festival code must be exactly 6 alphanumeric characters")
        norm_code = raw_code
    else:
        norm_code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(6))
    if db.scalar(select(Festival.id).where(Festival.code == norm_code)):
        raise HTTPException(409, "Code already taken")
    fid = uuid.uuid4()
    cover_key = _store_logo(fid, logo)
    f = Festival(
        id=fid,
        name=name.strip(),
        code=norm_code,
        start_at=start_at,
        end_at=end_at,
        timezone=timezone,
        cover_key=cover_key,
        organizer_id=organizer.id,
    )
    db.add(f)
    db.commit()
    return festival_out(f)


@router.post("/festivals/{festival_id}/logo", response_model=schemas.FestivalOut)
def upload_festival_logo(
    logo: UploadFile = File(...),
    f: Festival = Depends(owned_festival),
    db: Session = Depends(get_db),
):
    f.cover_key = _store_logo(f.id, logo)
    db.commit()
    return festival_out(f)


def asset_out(a: FestivalAsset, code: str) -> schemas.FestivalAssetOut:
    return schemas.FestivalAssetOut(id=a.id, kind=a.kind, url=f"/api/festivals/{code}/assets/{a.id}")


def _normalize_asset(data: bytes, kind: str) -> bytes:
    """Stickers: RGBA PNG, longest side <= 600 px. Frames: RGBA PNG at 1080x1920 with a transparent centre."""
    import io

    from PIL import Image, UnidentifiedImageError

    try:
        img = Image.open(io.BytesIO(data)).convert("RGBA")
    except (UnidentifiedImageError, OSError) as e:
        raise HTTPException(422, "Upload a PNG or WebP image") from e
    if kind == "frame":
        img = img.resize((1080, 1920), Image.Resampling.LANCZOS)
        if img.getpixel((540, 960))[3] > 32:
            raise HTTPException(422, "A frame needs a transparent centre (it's drawn over the photos)")
    else:
        img.thumbnail((600, 600), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    img.save(out, "PNG", optimize=True)
    return out.getvalue()


@router.get("/festivals/{festival_id}/assets", response_model=list[schemas.FestivalAssetOut])
def list_assets(f: Festival = Depends(owned_festival), db: Session = Depends(get_db)):
    rows = db.scalars(
        select(FestivalAsset).where(FestivalAsset.festival_id == f.id).order_by(FestivalAsset.created_at)
    )
    return [asset_out(a, f.code) for a in rows]


@router.post("/festivals/{festival_id}/assets", response_model=schemas.FestivalAssetOut)
def upload_asset(
    file: UploadFile = File(...),
    kind: str = Form("sticker"),
    f: Festival = Depends(owned_festival),
    db: Session = Depends(get_db),
):
    """Organizer sticker (transparent PNG) or full-frame border (transparent centre) for the videos.
    Only one frame per festival: a new one replaces the old."""
    if kind not in ("sticker", "frame"):
        raise HTTPException(422, "kind must be 'sticker' or 'frame'")
    png = _normalize_asset(file.file.read(20 * 1024 * 1024), kind)
    if kind == "frame":
        for old in db.scalars(
            select(FestivalAsset).where(FestivalAsset.festival_id == f.id, FestivalAsset.kind == "frame")
        ):
            db.delete(old)
    a = FestivalAsset(festival_id=f.id, kind=kind, key=f"{f.id}/assets/{uuid.uuid4()}.png")
    storage.put_bytes(a.key, png, "image/png")
    db.add(a)
    db.commit()
    return asset_out(a, f.code)


@router.delete("/festivals/{festival_id}/assets/{asset_id}", status_code=204)
def delete_asset(asset_id: uuid.UUID, f: Festival = Depends(owned_festival), db: Session = Depends(get_db)):
    a = db.get(FestivalAsset, asset_id)
    if a and a.festival_id == f.id:
        db.delete(a)
        db.commit()


def event_out(ev: FestivalEvent) -> schemas.FestivalEventOut:
    return schemas.FestivalEventOut(
        id=ev.id, title=ev.title, stage=ev.stage, start_at=ev.start_at, end_at=ev.end_at
    )


@router.get("/festivals/{festival_id}/events", response_model=list[schemas.FestivalEventOut])
def list_events(f: Festival = Depends(owned_festival), db: Session = Depends(get_db)):
    rows = db.scalars(
        select(FestivalEvent)
        .where(FestivalEvent.festival_id == f.id)
        .order_by(FestivalEvent.start_at, FestivalEvent.created_at)
    )
    return [event_out(ev) for ev in rows]


@router.post("/festivals/{festival_id}/events", response_model=schemas.FestivalEventOut)
def create_event(
    body: schemas.FestivalEventIn,
    f: Festival = Depends(owned_festival),
    db: Session = Depends(get_db),
):
    if body.end_at <= body.start_at:
        raise HTTPException(422, "end_at must be after start_at")
    ev = FestivalEvent(
        festival_id=f.id,
        title=body.title.strip(),
        stage=(body.stage or "").strip() or None,
        start_at=body.start_at,
        end_at=body.end_at,
    )
    db.add(ev)
    db.commit()
    return event_out(ev)


@router.post("/festivals/{festival_id}/events/sample", response_model=list[schemas.FestivalEventOut])
def seed_sample_events(f: Festival = Depends(owned_festival), db: Session = Depends(get_db)):
    """Populate 4 starter schedule events evenly spanning the festival dates for quick testing/demo."""
    total = (f.end_at - f.start_at).total_seconds()
    step = timedelta(seconds=max(total / 4, 3600))
    templates = [
        ("Gates Open & Warm-Up", "Main Entrance"),
        ("Sunset Groove Set", "Sunset Deck"),
        ("Mainstage Headliner", "Mainstage"),
        ("After-Hours Rave", "Forest Stage"),
    ]
    created: list[FestivalEvent] = []
    for idx, (title, stage) in enumerate(templates):
        s = f.start_at + step * idx
        e = f.end_at if idx == len(templates) - 1 else f.start_at + step * (idx + 1)
        ev = FestivalEvent(festival_id=f.id, title=title, stage=stage, start_at=s, end_at=e)
        db.add(ev)
        created.append(ev)
    db.commit()
    return [event_out(ev) for ev in created]


@router.delete("/festivals/{festival_id}/events/{event_id}", status_code=204)
def delete_event(event_id: uuid.UUID, f: Festival = Depends(owned_festival), db: Session = Depends(get_db)):
    ev = db.get(FestivalEvent, event_id)
    if ev and ev.festival_id == f.id:
        db.delete(ev)
        db.commit()


@router.get("/festivals", response_model=list[schemas.FestivalOut])
def list_festivals(organizer: Organizer = Depends(current_organizer), db: Session = Depends(get_db)):
    mine = select(Festival).where(Festival.organizer_id == organizer.id).order_by(Festival.created_at.desc())
    return [festival_out(f) for f in db.scalars(mine)]


@router.post("/festivals/{festival_id}/tracks", response_model=schemas.TrackOut)
def upload_track(
    file: UploadFile = File(...),
    title: str = Form(""),
    f: Festival = Depends(owned_festival),
    db: Session = Depends(get_db),
):
    ext = PurePath(file.filename or "").suffix.lower()
    if ext not in AUDIO_EXT:
        raise HTTPException(422, f"Unsupported audio type {ext!r}")
    track_id = uuid.uuid4()
    key = f"{f.id}/tracks/{track_id}{ext}"
    storage.put_file(key, file.file, file.content_type or "audio/mpeg")
    t = Track(id=track_id, festival_id=f.id, title=title or PurePath(file.filename or "track").stem, key=key)
    db.add(t)
    db.commit()
    enqueue_track(str(t.id))
    return track_out(t)


@router.delete("/festivals/{festival_id}/tracks/{track_id}", status_code=204)
def delete_track(track_id: uuid.UUID, f: Festival = Depends(owned_festival), db: Session = Depends(get_db)):
    t = db.get(Track, track_id)
    if t and t.festival_id == f.id:
        db.delete(t)
        db.commit()


@router.post("/festivals/{festival_id}/recap", response_model=schemas.RenderOut)
def trigger_recap(f: Festival = Depends(owned_festival), db: Session = Depends(get_db)):
    if not db.scalar(select(Track.id).where(Track.festival_id == f.id, Track.status == "ready").limit(1)):
        raise HTTPException(409, "Upload a music track first")
    r = Render(festival_id=f.id, member_id=None, kind="recap")
    db.add(r)
    db.commit()
    enqueue_render(str(r.id))
    return render_out(r)


@router.get("/renders/{render_id}/file")
def recap_file(
    render_id: uuid.UUID,
    request: Request,
    organizer: Organizer = Depends(current_organizer),
    db: Session = Depends(get_db),
):
    r = db.get(Render, render_id)
    f = r and db.get(Festival, r.festival_id)
    if not f or f.organizer_id != organizer.id or not r.output_key:
        raise HTTPException(404, "Not ready")
    return stream_object(request, r.output_key)


@router.get("/festivals/{festival_id}/stats", response_model=schemas.StatsOut)
def stats(f: Festival = Depends(owned_festival), db: Session = Depends(get_db)):

    def count(stmt) -> int:
        return db.scalar(stmt) or 0

    by_phase = dict(
        db.execute(
            select(Media.phase, func.count(Media.id))
            .where(Media.festival_id == f.id, Media.status == "ready")
            .group_by(Media.phase)
        ).all()
    )
    return schemas.StatsOut(
        members=count(select(func.count(Member.id)).where(Member.festival_id == f.id)),
        media=count(select(func.count(Media.id)).where(Media.festival_id == f.id)),
        media_ready=count(
            select(func.count(Media.id)).where(Media.festival_id == f.id, Media.status == "ready")
        ),
        faces=count(select(func.count(Face.id)).join(Media).where(Media.festival_id == f.id)),
        by_phase={str(k): v for k, v in by_phase.items() if k},
        tracks=[track_out(t) for t in db.scalars(select(Track).where(Track.festival_id == f.id))],
        recaps=[
            render_out(r)
            for r in db.scalars(
                select(Render)
                .where(Render.festival_id == f.id, Render.kind == "recap")
                .order_by(Render.created_at.desc())
                .limit(5)
            )
        ],
    )


@router.get("/festivals/{festival_id}/members", response_model=list[schemas.MemberOut])
def list_festival_members(f: Festival = Depends(owned_festival), db: Session = Depends(get_db)):
    rows = db.scalars(
        select(Member)
        .where(Member.festival_id == f.id)
        .order_by(Member.is_official.desc(), Member.nickname.asc())
    )
    return [member_out(m) for m in rows]


@router.patch("/festivals/{festival_id}/members/{member_id}", response_model=schemas.MemberOut)
def set_member_official(
    member_id: uuid.UUID,
    body: schemas.MemberOfficialIn,
    f: Festival = Depends(owned_festival),
    db: Session = Depends(get_db),
):
    m = db.scalar(select(Member).where(Member.id == member_id, Member.festival_id == f.id))
    if not m:
        raise HTTPException(404, "Member not found")
    m.is_official = body.is_official
    db.commit()
    return member_out(m)
