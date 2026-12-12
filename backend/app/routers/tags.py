import uuid

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import schemas
from app.access import face_out, get_visible_media, member_out
from app.auth import current_member
from app.db import get_db
from app.models import Appearance, Face, Member

router = APIRouter(tags=["tags"])


@router.get("/members", response_model=list[schemas.MemberOut])
def search_members(q: str = "", member: Member = Depends(current_member), db: Session = Depends(get_db)):
    stmt = select(Member).where(Member.festival_id == member.festival_id)
    if q.strip():
        stmt = stmt.where(Member.nickname.ilike(f"%{q.strip()}%"))
    return [member_out(m) for m in db.scalars(stmt.order_by(Member.nickname).limit(20))]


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


def _drop_tag_appearance(db: Session, member_id: uuid.UUID, media_id: uuid.UUID) -> None:
    a = db.get(Appearance, (member_id, media_id))
    if a and a.source == "tag":
        db.delete(a)
