import io
import uuid

import qrcode
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import schemas
from app.access import member_out
from app.auth import current_member, hash_password, new_token, verify_password
from app.config import get_settings
from app.db import get_db
from app.models import DeviceSession, Festival, Member, User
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


def _issue_session(db: Session, member: Member, response: Response, request: Request) -> str:
    token, token_hash = new_token()
    db.add(DeviceSession(member_id=member.id, token_hash=token_hash))
    set_token_cookie(response, request, token)
    return token


@router.post("/festivals/{code}/join", response_model=schemas.JoinOut)
def join(
    code: str, body: schemas.JoinIn, response: Response, request: Request, db: Session = Depends(get_db)
):
    f = get_festival_by_code(db, code)
    username = body.nickname.strip()
    if not username:
        raise HTTPException(422, "Username is required")
    uname_lower = username.lower()
    existing_user = db.scalar(select(User).where(User.username_lower == uname_lower))

    if body.mode == "signup":
        if existing_user:
            raise HTTPException(409, "Username already taken — pick another or sign in")
        user = User(
            username=username,
            username_lower=uname_lower,
            password_hash=hash_password(body.password),
        )
        db.add(user)
        db.flush()
        _, fallback_hash = new_token()
        m = Member(festival_id=f.id, user_id=user.id, nickname=user.username, token_hash=fallback_hash)
        db.add(m)
        db.flush()
    else:
        if not existing_user or not verify_password(body.password, existing_user.password_hash):
            raise HTTPException(401, "Wrong username or password")
        user = existing_user
        m = db.scalar(select(Member).where(Member.user_id == user.id, Member.festival_id == f.id))
        if not m:
            _, fallback_hash = new_token()
            m = Member(festival_id=f.id, user_id=user.id, nickname=user.username, token_hash=fallback_hash)
            db.add(m)
            db.flush()

    token = _issue_session(db, m, response, request)
    db.commit()
    return schemas.JoinOut(
        token=token,
        member=member_out(m),
        festival=festival_out(f),
        face_vault=user.face_vault,
    )


@router.post("/auth/login", response_model=schemas.JoinOut)
def login(body: schemas.LoginIn, response: Response, request: Request, db: Session = Depends(get_db)):
    """Sign in on another device with username + password and resume right where you left off."""
    uname_lower = body.username.strip().lower()
    user = db.scalar(select(User).where(User.username_lower == uname_lower))
    if not user or not verify_password(body.password, user.password_hash):
        raise HTTPException(401, "Wrong username or password")
    m = db.scalar(select(Member).where(Member.user_id == user.id).order_by(Member.created_at.desc()).limit(1))
    if not m:
        raise HTTPException(404, "No festivals joined yet — enter a festival code first")
    f = db.get(Festival, m.festival_id)
    assert f is not None
    token = _issue_session(db, m, response, request)
    db.commit()
    return schemas.JoinOut(
        token=token,
        member=member_out(m),
        festival=festival_out(f),
        face_vault=user.face_vault,
    )


@router.get("/me", response_model=schemas.JoinOut)
def me(
    request: Request,
    response: Response,
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    """Validates the stored token and re-syncs the cookie (e.g. after switching festivals)."""
    f = db.get(Festival, member.festival_id)
    assert f is not None
    auth = request.headers.get("authorization", "")
    token = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
    if token:
        set_token_cookie(response, request, token)
    user = db.get(User, member.user_id) if member.user_id else None
    return schemas.JoinOut(
        token=token,
        member=member_out(member),
        festival=festival_out(f),
        face_vault=user.face_vault if user else None,
    )


@router.put("/me/face-vault", status_code=204)
def update_face_vault(
    body: schemas.FaceVaultIn,
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    """Store or wipe the user's client-side AES-GCM encrypted face signature backup.
    The server only ever sees opaque ciphertext and cannot decrypt or search it."""
    if not member.user_id:
        return
    user = db.get(User, member.user_id)
    if user:
        user.face_vault = body.face_vault
        db.commit()


@router.get("/me/festivals", response_model=list[schemas.MyFestivalOut])
def my_festivals(member: Member = Depends(current_member), db: Session = Depends(get_db)):
    """List all festivals this user belongs to so they can switch without logging out."""
    if member.user_id:
        rows = db.execute(
            select(Member, Festival)
            .join(Festival, Festival.id == Member.festival_id)
            .where(Member.user_id == member.user_id)
            .order_by(Member.created_at.desc())
        ).all()
    else:
        f = db.get(Festival, member.festival_id)
        rows = [(member, f)] if f else []
    return [
        schemas.MyFestivalOut(
            festival=festival_out(f),
            member_id=m.id,
            is_current=m.festival_id == member.festival_id,
            joined_at=m.created_at,
        )
        for m, f in rows
    ]


@router.post("/me/festivals/switch", response_model=schemas.JoinOut)
def switch_festival(
    body: schemas.SwitchFestivalIn,
    response: Response,
    request: Request,
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    """Switch active festival (or join a new one by code) while staying signed into the same account."""
    if not body.festival_id and not (body.code and body.code.strip()):
        raise HTTPException(422, "Provide festival_id or code")
    f = (
        db.get(Festival, body.festival_id)
        if body.festival_id
        else get_festival_by_code(db, body.code or "")
    )
    if not f:
        raise HTTPException(404, "Festival not found")

    if f.id == member.festival_id:
        target = member
    elif member.user_id:
        target = db.scalar(select(Member).where(Member.user_id == member.user_id, Member.festival_id == f.id))
        if not target:
            _, fallback_hash = new_token()
            target = Member(
                festival_id=f.id,
                user_id=member.user_id,
                nickname=member.nickname,
                token_hash=fallback_hash,
                discoverable=member.discoverable,
            )
            db.add(target)
            db.flush()
    else:
        # Legacy account without user_id: allow joining the new festival with same nickname
        _, fallback_hash = new_token()
        target = Member(
            festival_id=f.id,
            nickname=member.nickname,
            token_hash=fallback_hash,
            discoverable=member.discoverable,
        )
        db.add(target)
        db.flush()

    token = _issue_session(db, target, response, request)
    db.commit()
    user = db.get(User, target.user_id) if target.user_id else None
    return schemas.JoinOut(
        token=token,
        member=member_out(target),
        festival=festival_out(f),
        face_vault=user.face_vault if user else None,
    )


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


def resolve_public_url(request: Request) -> tuple[str, bool]:
    """Public base URL for join links & QR codes.

    Priority:
      1. Explicit `PUBLIC_URL` env var (custom domain or manual tunnel).
      2. Runtime file `data/tunnel_url.txt` written live by `start.ps1 -Tunnel` / `start.sh --tunnel`.
      3. Incoming request's forwarded/host headers.
    """
    s = get_settings()
    configured = s.public_url.strip().rstrip("/")
    if configured.startswith(("http://", "https://")):
        return configured, True

    try:
        if s.public_url_file.is_file():
            raw = s.public_url_file.read_text(encoding="utf-8").strip().splitlines()
            if raw:
                candidate = raw[0].strip().rstrip("/")
                if candidate.startswith(("http://", "https://")):
                    return candidate, True
    except OSError:
        pass

    raw_host = request.headers.get("x-forwarded-host") or request.headers.get("host") or "localhost:8080"
    host = raw_host.strip()
    scheme = (request.headers.get("x-forwarded-proto") or request.url.scheme or "http").strip()
    is_public = host.endswith(".trycloudflare.com") or (
        scheme == "https" and not host.startswith(("localhost", "127.0.0.1"))
    )
    return f"{scheme}://{host}", is_public


@router.get("/public-url", response_model=schemas.PublicUrlOut)
def public_url(request: Request):
    url, is_tunnel = resolve_public_url(request)
    return schemas.PublicUrlOut(url=url, is_tunnel=is_tunnel)


@router.get("/festivals/{code}/qr.png")
def join_qr(code: str, request: Request, db: Session = Depends(get_db)):
    f = get_festival_by_code(db, code)
    base, _ = resolve_public_url(request)
    img = qrcode.make(f"{base}/f/{f.code}", box_size=12, border=2)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return Response(buf.getvalue(), media_type="image/png", headers={"Cache-Control": "no-store"})
