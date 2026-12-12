import uuid

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import exists, select
from sqlalchemy.orm import Session, selectinload

from app import schemas
from app.access import (
    face_out,
    favorited_ids,
    get_visible_media,
    like_counts,
    media_out,
    member_out,
    visible_media,
)
from app.auth import current_member
from app.db import get_db
from app.models import Appearance, Face, Media, Member

router = APIRouter(tags=["tags"])


@router.get("/members", response_model=list[schemas.MemberOut])
def search_members(q: str = "", member: Member = Depends(current_member), db: Session = Depends(get_db)):
    """Prefix autocomplete for tagging: never dumps all festival members when q is empty."""
    term = q.strip()
    if not term:
        return []
    escaped = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    stmt = (
        select(Member)
        .where(
            Member.festival_id == member.festival_id,
            Member.nickname.ilike(f"{escaped}%", escape="\\"),
        )
        .order_by(Member.nickname)
        .limit(15)
    )
    return [member_out(m) for m in db.scalars(stmt)]


def _visible_face(db: Session, face_id: uuid.UUID, member: Member) -> Face:
    f = db.get(Face, face_id)
    if not f:
        raise HTTPException(404, "Face not found")
    get_visible_media(db, f.media_id, member)  # 404s if the media isn't visible to me
    return f


@router.post("/faces/{face_id}/tag", response_model=schemas.FaceOut)
def tag_face(
    face_id: uuid.UUID,
    body: schemas.TagIn,
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    f = _visible_face(db, face_id, member)
    tagged = db.get(Member, body.member_id)
    if not tagged or tagged.festival_id != member.festival_id:
        raise HTTPException(404, "Member not found")
    previous = f.tagged_member_id
    f.tagged_member_id = tagged.id
    if previous and previous != tagged.id:
        _drop_tag_appearance(db, previous, f.media_id)
    if not db.get(Appearance, (tagged.id, f.media_id)):
        db.add(Appearance(member_id=tagged.id, media_id=f.media_id, source="tag"))
    db.commit()
    db.refresh(f)
    return face_out(f)


@router.delete("/faces/{face_id}/tag", response_model=schemas.FaceOut)
def untag_face(face_id: uuid.UUID, member: Member = Depends(current_member), db: Session = Depends(get_db)):
    f = _visible_face(db, face_id, member)
    if f.tagged_member_id:
        _drop_tag_appearance(db, f.tagged_member_id, f.media_id)
        f.tagged_member_id = None
        db.commit()
        db.refresh(f)
    return face_out(f)


@router.get("/me/tagged", response_model=list[schemas.MediaOut])
def my_tagged_photos(member: Member = Depends(current_member), db: Session = Depends(get_db)):
    """All visible ready media where someone explicitly tagged the current member on a face."""
    has_my_tag = exists(
        select(Face.id).where(Face.media_id == Media.id, Face.tagged_member_id == member.id)
    )
    rows = list(
        db.scalars(
            select(Media)
            .options(selectinload(Media.uploader))
            .where(visible_media(member), Media.status == "ready", has_my_tag)
            .order_by(Media.taken_at.desc().nulls_last(), Media.created_at.desc())
        )
    )
    favs = favorited_ids(db, member, [m.id for m in rows])
    counts = like_counts(db, [m.id for m in rows])
    return [media_out(m, member, is_favorited=m.id in favs, like_count=counts.get(m.id, 0)) for m in rows]


def _drop_tag_appearance(db: Session, member_id: uuid.UUID, media_id: uuid.UUID) -> None:
    a = db.get(Appearance, (member_id, media_id))
    if a and a.source == "tag":
        db.delete(a)
