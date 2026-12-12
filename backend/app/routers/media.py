import json
import uuid
from pathlib import PurePath
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from app import schemas, storage
from app.access import (
    favorited_ids,
    get_own_media,
    get_visible_media,
    like_counts,
    media_detail,
    media_out,
    visible_media,
)
from app.auth import current_member
from app.config import get_settings
from app.db import get_db
from app.models import Favorite, Media, Member
from app.queue import enqueue_ingest
from app.streaming import stream_object

router = APIRouter(tags=["media"])

IMAGE_EXT = {".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp"}
VIDEO_EXT = {".mp4", ".mov", ".webm", ".m4v"}
PAGE_SIZE = 40


def _kind(upload: UploadFile) -> tuple[str, str] | None:
    """Returns (kind, ext) or None if unsupported. HEIC often arrives with an empty content type."""
    ext = PurePath(upload.filename or "").suffix.lower()
    ctype = (upload.content_type or "").lower()
    if ctype.startswith("image/") or ext in IMAGE_EXT:
        return "photo", ext if ext in IMAGE_EXT else ".jpg"
    if ctype.startswith("video/") or ext in VIDEO_EXT:
        return "video", ext if ext in VIDEO_EXT else ".mp4"
    return None


@router.post("/media", response_model=schemas.UploadOut)
def upload(
    files: list[UploadFile] = File(...),
    is_private: bool = Form(False),
    taken_at: str = Form("[]", description="JSON array aligned with files: EXIF DateTimeOriginal or null"),
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    try:
        client_dates = json.loads(taken_at) or []
    except json.JSONDecodeError:
        client_dates = []
    max_bytes = get_settings().max_upload_mb * 1024 * 1024

    created: list[Media] = []
    rejected: list[str] = []
    for i, up in enumerate(files):
        kind = _kind(up)
        size = up.size or 0
        if not kind or size > max_bytes:
            rejected.append(up.filename or f"file {i + 1}")
            continue
        media_id = uuid.uuid4()
        key = f"{member.festival_id}/{media_id}/original{kind[1]}"
        storage.put_file(key, up.file, up.content_type or "application/octet-stream")
        client_date = client_dates[i] if i < len(client_dates) else None
        m = Media(
            id=media_id,
            festival_id=member.festival_id,
            uploader_id=member.id,
            kind=kind[0],
            key=key,
            content_type=up.content_type or "application/octet-stream",
            is_private=is_private,
            client_taken_at=str(client_date)[:32] if client_date else None,
            status="pending",
        )
        m.uploader = member
        db.add(m)
        created.append(m)
    db.commit()
    for m in created:
        enqueue_ingest(str(m.id))
    return schemas.UploadOut(items=[media_out(m, member) for m in created], rejected=rejected)


@router.get("/media", response_model=schemas.MediaPage)
def list_media(
    phase: schemas.Phase | None = None,
    mine: bool = False,
    cursor: str | None = Query(None, description="opaque offset"),
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    offset = int(cursor) if cursor and cursor.isdigit() else 0
    likes_sq = (
        select(Favorite.media_id, func.count().label("like_count"))
        .group_by(Favorite.media_id)
        .subquery()
    )
    like_col = func.coalesce(likes_sq.c.like_count, 0)
    q = (
        select(Media, like_col)
        .outerjoin(likes_sq, likes_sq.c.media_id == Media.id)
        .options(selectinload(Media.uploader))
        .where(visible_media(member))
        # others' items show once processed; my own items show while processing too
        .where(or_(Media.status == "ready", (Media.uploader_id == member.id) & (Media.status != "failed")))
    )
    if phase:
        q = q.where(Media.phase == phase)
    if mine:
        q = q.where(Media.uploader_id == member.id)
    q = (
        q.order_by(like_col.desc(), func.coalesce(Media.taken_at, Media.created_at).desc(), Media.id)
        .offset(offset)
        .limit(PAGE_SIZE + 1)
    )
    rows = list(db.execute(q).all())
    next_cursor = str(offset + PAGE_SIZE) if len(rows) > PAGE_SIZE else None
    page_rows = rows[:PAGE_SIZE]
    favs = favorited_ids(db, member, [m.id for m, _ in page_rows])
    return schemas.MediaPage(
        items=[
            media_out(m, member, is_favorited=m.id in favs, like_count=int(cnt))
            for m, cnt in page_rows
        ],
        next_cursor=next_cursor,
    )


@router.get("/media/{media_id}", response_model=schemas.MediaDetail)
def get_media(media_id: uuid.UUID, member: Member = Depends(current_member), db: Session = Depends(get_db)):
    m = get_visible_media(db, media_id, member)
    db.refresh(m, ["faces"])
    for f in m.faces:
        _ = f.tagged_member
    fav = db.get(Favorite, (member.id, m.id)) is not None
    cnt = int(db.scalar(select(func.count()).select_from(Favorite).where(Favorite.media_id == m.id)) or 0)
    return media_detail(m, member, is_favorited=fav, like_count=cnt)


@router.post("/media/{media_id}/favorite", status_code=204)
def favorite_media(
    media_id: uuid.UUID, member: Member = Depends(current_member), db: Session = Depends(get_db)
):
    m = get_visible_media(db, media_id, member)
    if not db.get(Favorite, (member.id, m.id)):
        db.add(Favorite(member_id=member.id, media_id=m.id))
        db.commit()


@router.delete("/media/{media_id}/favorite", status_code=204)
def unfavorite_media(
    media_id: uuid.UUID, member: Member = Depends(current_member), db: Session = Depends(get_db)
):
    fav = db.get(Favorite, (member.id, media_id))
    if fav:
        db.delete(fav)
        db.commit()


@router.get("/me/favorites", response_model=list[schemas.MediaOut])
def my_favorites(member: Member = Depends(current_member), db: Session = Depends(get_db)):
    rows = list(
        db.scalars(
            select(Media)
            .options(selectinload(Media.uploader))
            .join(Favorite, Favorite.media_id == Media.id)
            .where(Favorite.member_id == member.id, visible_media(member), Media.status == "ready")
            .order_by(Favorite.created_at.desc())
        )
    )
    counts = like_counts(db, [m.id for m in rows])
    return [media_out(m, member, is_favorited=True, like_count=counts.get(m.id, 0)) for m in rows]


@router.patch("/media/{media_id}", response_model=schemas.MediaOut)
def patch_media(
    media_id: uuid.UUID,
    body: schemas.MediaPatch,
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    m = get_own_media(db, media_id, member)
    m.is_private = body.is_private
    db.commit()
    fav = db.get(Favorite, (member.id, m.id)) is not None
    cnt = int(db.scalar(select(func.count()).select_from(Favorite).where(Favorite.media_id == m.id)) or 0)
    return media_out(m, member, is_favorited=fav, like_count=cnt)


@router.delete("/media/{media_id}", status_code=204)
def delete_media(
    media_id: uuid.UUID, member: Member = Depends(current_member), db: Session = Depends(get_db)
):
    m = get_own_media(db, media_id, member)
    prefix = f"{m.festival_id}/{m.id}/"
    db.delete(m)
    db.commit()
    storage.delete_prefix(prefix)


@router.get("/media/{media_id}/{variant}")
def media_file(
    media_id: uuid.UUID,
    variant: Literal["thumb", "large", "video", "original"],
    request: Request,
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    m = get_visible_media(db, media_id, member)
    key = {"thumb": m.thumb_key, "large": m.large_key, "video": m.proxy_key, "original": m.key}[variant]
    if not key:
        raise HTTPException(404, "Not processed yet")
    return stream_object(request, key)
