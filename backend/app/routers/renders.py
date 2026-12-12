import uuid

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from app import schemas
from app.access import media_out, personal_media, render_out
from app.auth import current_member
from app.db import get_db
from app.models import Festival, Media, Member, Render, Track
from app.queue import enqueue_render
from app.routers.admin import track_out
from app.streaming import stream_object

router = APIRouter(tags=["renders"])

ACTIVE = ("pending", "running")


@router.post("/renders", response_model=schemas.RenderOut)
def create_render(
    body: schemas.RenderIn, member: Member = Depends(current_member), db: Session = Depends(get_db)
):
    params: dict = {"with_me": body.with_me, "by_me": body.by_me}
    if body.template:
        params["template"] = body.template
    if body.media_ids:
        params["media_ids"] = [str(i) for i in body.media_ids]
    if body.kind != "collage":
        if body.track_id:
            t = db.get(Track, body.track_id)
            if not t or t.festival_id != member.festival_id or t.status != "ready":
                raise HTTPException(404, "That track isn't available")
            params["track_id"], params["track_title"] = str(t.id), t.title
        elif not db.scalar(
            select(Track.id).where(Track.festival_id == member.festival_id, Track.status == "ready").limit(1)
        ):
            raise HTTPException(409, "The organizer hasn't uploaded festival music yet")
    if not body.media_ids and not _count(db, member, body.with_me, body.by_me):
        raise HTTPException(409, _empty_message(body.with_me, body.by_me))
    active = db.scalar(
        select(Render).where(
            Render.member_id == member.id, Render.kind == body.kind, Render.status.in_(ACTIVE)
        )
    )
    if active:
        return render_out(active)
    r = Render(festival_id=member.festival_id, member_id=member.id, kind=body.kind, params=params)
    db.add(r)
    db.commit()
    enqueue_render(str(r.id))
    return render_out(r)


def _count(db: Session, member: Member, with_me: bool, by_me: bool) -> int:
    return (
        db.scalar(
            select(func.count(Media.id)).where(
                Media.festival_id == member.festival_id,
                Media.status == "ready",
                personal_media(member.id, with_me, by_me),
            )
        )
        or 0
    )


def _empty_message(with_me: bool, by_me: bool) -> str:
    if with_me and by_me:
        return "None of your uploads are in your Photos of me yet — use Find me or tag yourself"
    if with_me:
        return "No Photos of me yet — use Find me or get tagged first"
    if by_me:
        return "You haven't uploaded any photos yet"
    return "No photos yet — upload some or use Find me"


@router.get("/renders/candidates", response_model=schemas.RenderCandidatesOut)
def render_candidates(
    with_me: bool = False,
    by_me: bool = False,
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    return schemas.RenderCandidatesOut(
        count=_count(db, member, with_me, by_me),
        photos_of_me=_count(db, member, True, False),
        my_uploads=_count(db, member, False, True),
    )


@router.post("/renders/plan", response_model=schemas.PlanOut)
def plan_render(
    body: schemas.RenderIn, member: Member = Depends(current_member), db: Session = Depends(get_db)
):
    """Preview: run the same selection + beat fitting the render will use and return the media in order.
    Send it again with `media_ids` after the user removes/reorders photos to get the new fit and length."""
    from worker.render.job import UserFacingError, make_plan

    params: dict = {"with_me": body.with_me, "by_me": body.by_me}
    if body.template:
        params["template"] = body.template
    if body.track_id:
        params["track_id"] = str(body.track_id)
    if body.media_ids:
        params["media_ids"] = [str(i) for i in body.media_ids]
    if not body.media_ids and not _count(db, member, body.with_me, body.by_me):
        raise HTTPException(409, _empty_message(body.with_me, body.by_me))
    f = db.get(Festival, member.festival_id)
    try:
        plan = make_plan(db, f, body.kind, member.id, params, seed=str(uuid.uuid4()))
    except UserFacingError as e:
        raise HTTPException(409, str(e)) from e
    media = {
        m.id: m
        for m in db.scalars(
            select(Media)
            .options(selectinload(Media.uploader))
            .where(Media.id.in_([c.id for c in plan.items]))
        )
    }
    chapters = {s.item.id: s.item.phase for s in (plan.timeline.segments if plan.timeline else []) if s.item}
    return schemas.PlanOut(
        kind=body.kind,
        items=[
            schemas.PlanItem(
                media=media_out(media[c.id], member),
                chapter=chapters.get(c.id) if body.kind == "story" else None,
            )
            for c in plan.items
            if c.id in media
        ],
        track=track_out(plan.track) if plan.track else None,
        seconds=round(plan.timeline.duration, 1) if plan.timeline else None,
        available=plan.available,
    )


@router.get("/tracks", response_model=list[schemas.TrackOut])
def festival_tracks(member: Member = Depends(current_member), db: Session = Depends(get_db)):
    """The festival's music, for the track picker."""
    rows = db.scalars(
        select(Track)
        .where(Track.festival_id == member.festival_id, Track.status == "ready")
        .order_by(Track.created_at)
    )
    return [track_out(t) for t in rows]


@router.get("/tracks/{track_id}/audio")
def track_audio(
    track_id: uuid.UUID,
    request: Request,
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    t = db.get(Track, track_id)
    if not t or t.festival_id != member.festival_id:
        raise HTTPException(404, "Not found")
    return stream_object(request, t.key)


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
