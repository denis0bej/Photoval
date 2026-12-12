import uuid

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app import schemas
from app.access import render_out
from app.auth import current_member
from app.db import get_db
from app.models import Member, Render, Track
from app.queue import enqueue_render
from app.streaming import stream_object

router = APIRouter(tags=["renders"])

ACTIVE = ("pending", "running")


@router.post("/renders", response_model=schemas.RenderOut)
def create_render(
    body: schemas.RenderIn, member: Member = Depends(current_member), db: Session = Depends(get_db)
):
    if body.kind != "collage":
        has_track = db.scalar(
            select(Track.id).where(Track.festival_id == member.festival_id, Track.status == "ready").limit(1)
        )
        if not has_track:
            raise HTTPException(409, "The organizer hasn't uploaded festival music yet")
    active = db.scalar(
        select(Render).where(
            Render.member_id == member.id, Render.kind == body.kind, Render.status.in_(ACTIVE)
        )
    )
    if active:
        return render_out(active)
    r = Render(festival_id=member.festival_id, member_id=member.id, kind=body.kind)
    db.add(r)
    db.commit()
    enqueue_render(str(r.id))
    return render_out(r)


def _visible_render(db: Session, render_id: uuid.UUID, member: Member) -> Render:
    r = db.get(Render, render_id)
    if (
        not r
        or r.festival_id != member.festival_id
        or (r.member_id is not None and r.member_id != member.id)  # recaps (member_id NULL) are festival-wide
    ):
        raise HTTPException(404, "Not found")
    return r


@router.get("/renders/{render_id}", response_model=schemas.RenderOut)
def get_render(render_id: uuid.UUID, member: Member = Depends(current_member), db: Session = Depends(get_db)):
    return render_out(_visible_render(db, render_id, member))


@router.get("/renders/{render_id}/file")
def render_file(
    render_id: uuid.UUID,
    request: Request,
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    r = _visible_render(db, render_id, member)
    if not r.output_key:
        raise HTTPException(404, "Not ready")
    return stream_object(request, r.output_key)


@router.get("/me/renders", response_model=list[schemas.RenderOut])
def my_renders(member: Member = Depends(current_member), db: Session = Depends(get_db)):
    """My renders + the festival recaps."""
    rows = db.scalars(
        select(Render)
        .where(
            Render.festival_id == member.festival_id,
            or_(Render.member_id == member.id, (Render.member_id.is_(None)) & (Render.status == "done")),
        )
        .order_by(Render.created_at.desc())
        .limit(50)
    )
    return [render_out(r) for r in rows]
