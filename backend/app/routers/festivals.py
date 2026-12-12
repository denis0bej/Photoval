import io
import uuid

import qrcode
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import schemas
from app.access import member_out
from app.auth import current_member, new_token
from app.config import get_settings
from app.db import get_db
from app.models import Festival, Member
from app.streaming import stream_object

router = APIRouter(tags=["festivals"])


def festival_out(f: Festival) -> schemas.FestivalOut:
    return schemas.FestivalOut(
        id=f.id,
        name=f.name,
        code=f.code,
        start_at=f.start_at,
        end_at=f.end_at,
        timezone=f.timezone,
        logo_url=f"/api/festivals/{f.code}/logo" if f.cover_key else None,
    )


def set_token_cookie(response: Response, request: Request, token: str) -> None:
    response.set_cookie(
        get_settings().token_cookie,
        token,
        httponly=True,
        samesite="lax",
        secure=request.headers.get("x-forwarded-proto", request.url.scheme) == "https",
        max_age=60 * 60 * 24 * 365,
    )


def get_festival_by_code(db: Session, code: str) -> Festival:
    f = db.scalar(select(Festival).where(Festival.code == code.upper().strip()))
    if not f:
        raise HTTPException(404, "No festival with that code")
    return f


@router.get("/festivals/{code}", response_model=schemas.FestivalOut)
def get_festival(code: str, db: Session = Depends(get_db)):
    return festival_out(get_festival_by_code(db, code))


@router.post("/festivals/{code}/join", response_model=schemas.JoinOut)
def join(
    code: str, body: schemas.JoinIn, response: Response, request: Request, db: Session = Depends(get_db)
):
    f = get_festival_by_code(db, code)
    token, token_hash = new_token()
    m = Member(festival_id=f.id, nickname=body.nickname.strip(), token_hash=token_hash)
    db.add(m)
    db.commit()
    set_token_cookie(response, request, token)
    return schemas.JoinOut(token=token, member=member_out(m), festival=festival_out(f))


@router.get("/me", response_model=schemas.JoinOut)
def me(
    request: Request,
    response: Response,
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    """Validates the stored token and re-syncs the cookie (e.g. after switching festivals)."""
    f = db.get(Festival, member.festival_id)
    auth = request.headers.get("authorization", "")
    token = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
    if token:
        set_token_cookie(response, request, token)
    return schemas.JoinOut(token=token, member=member_out(member), festival=festival_out(f))


@router.get("/festivals/{code}/assets/{asset_id}")
def festival_asset(code: str, asset_id: uuid.UUID, request: Request, db: Session = Depends(get_db)):
    """Organizer stickers/frames are festival branding (public, like the logo)."""
    from app.models import FestivalAsset

    f = get_festival_by_code(db, code)
    a = db.get(FestivalAsset, asset_id)
    if not a or a.festival_id != f.id:
        raise HTTPException(404, "Not found")
    return stream_object(request, a.key, cache="public, max-age=86400")


@router.get("/festivals/{code}/logo")
def festival_logo(code: str, request: Request, db: Session = Depends(get_db)):
    f = get_festival_by_code(db, code)
    if not f.cover_key:
        raise HTTPException(404, "Festival has no logo")
    return stream_object(request, f.cover_key)


@router.get("/festivals/{code}/qr.png")
def join_qr(code: str, request: Request, db: Session = Depends(get_db)):
    f = get_festival_by_code(db, code)
    host = request.headers.get("x-forwarded-host") or request.headers.get("host", "localhost:8080")
    scheme = request.headers.get("x-forwarded-proto", request.url.scheme)
    img = qrcode.make(f"{scheme}://{host}/f/{f.code}", box_size=12, border=2)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return Response(buf.getvalue(), media_type="image/png")
