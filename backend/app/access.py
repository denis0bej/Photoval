"""Visibility rules + ORM → schema conversion. Privacy rule (AGENTS.md §10): private media is only
ever visible to its uploader."""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, and_, func, or_, select
from sqlalchemy.orm import Session

from app import schemas
from app.models import Appearance, Face, Favorite, Media, Member, Render


def visible_media(member: Member) -> ColumnElement[bool]:
    return and_(
        Media.festival_id == member.festival_id,
        or_(Media.is_private.is_(False), Media.uploader_id == member.id),
    )


def personal_media(member_id: uuid.UUID, with_me: bool = False, by_me: bool = False) -> ColumnElement[bool]:
    """Media a personal video may use. Shared by the API (counts) and the worker (selection).
    no filter = my uploads + Photos of me · with_me = Photos of me · by_me = my uploads · both = intersection.
    Privacy: someone else's private media is never included."""
    in_me = Media.id.in_(select(Appearance.media_id).where(Appearance.member_id == member_id))
    uploaded = Media.uploader_id == member_id
    if with_me and by_me:
        cond = and_(in_me, uploaded)
    elif with_me:
        cond = in_me
    elif by_me:
        cond = uploaded
    else:
        cond = or_(uploaded, in_me)
    return and_(cond, or_(Media.is_private.is_(False), uploaded))


def get_visible_media(db: Session, media_id: uuid.UUID, member: Member) -> Media:
    m = db.get(Media, media_id)
    if not m or m.festival_id != member.festival_id or (m.is_private and m.uploader_id != member.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return m


def get_own_media(db: Session, media_id: uuid.UUID, member: Member) -> Media:
    m = get_visible_media(db, media_id, member)
    if m.uploader_id != member.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the uploader can do that")
    return m


def member_out(m: Member) -> schemas.MemberOut:
    return schemas.MemberOut(
        id=m.id,
        nickname=m.nickname,
        discoverable=bool(getattr(m, "discoverable", True)),
        is_official=bool(getattr(m, "is_official", False)),
        user_id=getattr(m, "user_id", None),
    )


def favorited_ids(db: Session, member: Member, media_ids: list[uuid.UUID]) -> set[uuid.UUID]:
    if not media_ids:
        return set()
    return set(
        db.scalars(
            select(Favorite.media_id).where(Favorite.member_id == member.id, Favorite.media_id.in_(media_ids))
        )
    )


def like_counts(db: Session, media_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    if not media_ids:
        return {}
    rows = db.execute(
        select(Favorite.media_id, func.count())
        .where(Favorite.media_id.in_(media_ids))
        .group_by(Favorite.media_id)
    )
    return {mid: int(cnt) for mid, cnt in rows}


def media_out(
    m: Media, me: Member, *, is_favorited: bool = False, like_count: int = 0
) -> schemas.MediaOut:
    base = f"/api/media/{m.id}"
    ready = m.status == "ready"
    return schemas.MediaOut(
        id=m.id,
        kind=m.kind,  # type: ignore[arg-type]
        status=m.status,
        phase=m.phase,  # type: ignore[arg-type]
        is_private=m.is_private,
        is_mine=m.uploader_id == me.id,
        is_favorited=is_favorited,
        like_count=like_count,
        uploader=member_out(m.uploader),
        taken_at=m.taken_at,
        w=m.w,
        h=m.h,
        duration=m.duration,
        score=m.score,
        thumb_url=f"{base}/thumb" if ready and m.thumb_key else None,
        large_url=f"{base}/large" if ready and m.large_key else None,
        video_url=f"{base}/video" if ready and m.kind == "video" and m.proxy_key else None,
    )


def face_out(f: Face) -> schemas.FaceOut:
    return schemas.FaceOut(
        id=f.id,
        bbox=f.bbox,
        frame_ts=f.frame_ts,
        tagged_member=member_out(f.tagged_member) if f.tagged_member else None,
    )


def media_detail(
    m: Media, me: Member, *, is_favorited: bool = False, like_count: int = 0
) -> schemas.MediaDetail:
    return schemas.MediaDetail(
        **media_out(m, me, is_favorited=is_favorited, like_count=like_count).model_dump(),
        faces=[face_out(f) for f in sorted(m.faces, key=lambda f: f.bbox[0])],
    )


def render_out(r: Render) -> schemas.RenderOut:
    params = r.params or {}
    return schemas.RenderOut(
        id=r.id,
        kind=r.kind,  # type: ignore[arg-type]
        template=params.get("template"),
        status=r.status,
        progress=r.progress,
        url=f"/api/renders/{r.id}/file" if r.status == "done" and r.output_key else None,
        error=r.error,
        created_at=r.created_at,
        track_title=params.get("track_title"),
        with_me=bool(params.get("with_me")),
        by_me=bool(params.get("by_me")),
    )
