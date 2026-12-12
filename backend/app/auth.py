"""Two kinds of auth.

Attendees: username + password accounts (`users`) with multi-device bearer tokens
(`device_sessions`), sent as `Authorization: Bearer` by fetch() calls and mirrored in an httpOnly
cookie so <img>/<video> requests are authenticated too.

Organizers: email + password accounts with a server-side session in an httpOnly cookie. Only the
account that owns a festival can change it.
"""

import base64
import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import Depends, HTTPException, Request, Response, status
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import DeviceSession, Festival, Member, Organizer, OrganizerSession

SESSION_LIFETIME = timedelta(days=30)


def new_token() -> tuple[str, str]:
    token = secrets.token_urlsafe(32)
    return token, hash_token(token)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt${base64.b64encode(salt).decode()}${base64.b64encode(dk).decode()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, salt_enc, dk_enc = stored.split("$", 2)
        if scheme != "scrypt":
            return False
        if len(salt_enc) == 32 and len(dk_enc) == 128:
            # Legacy hex-encoded format (16-byte salt, 64-byte digest)
            salt = bytes.fromhex(salt_enc)
            expected = bytes.fromhex(dk_enc)
        else:
            salt = base64.b64decode(salt_enc)
            expected = base64.b64decode(dk_enc)
        actual = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=len(expected))
        return secrets.compare_digest(actual, expected)
    except Exception:  # noqa: BLE001
        return False


def _extract_token(request: Request) -> str | None:
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return request.cookies.get(get_settings().token_cookie)


def current_member(request: Request, db: Session = Depends(get_db)) -> Member:
    token = _extract_token(request)
    if not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Join a festival first")
    th = hash_token(token)
    sess = db.scalar(select(DeviceSession).where(DeviceSession.token_hash == th))
    if sess:
        member = db.get(Member, sess.member_id)
        if member:
            return member
    member = db.scalar(select(Member).where(Member.token_hash == th))
    if not member:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Unknown token — join again")
    return member


def start_organizer_session(db: Session, organizer: Organizer, request: Request, response: Response) -> None:
    """Adds the session to `db` (the caller commits) and sets the cookie."""
    token, token_hash = new_token()
    now = datetime.now(UTC)
    db.execute(delete(OrganizerSession).where(OrganizerSession.expires_at < now))
    db.add(
        OrganizerSession(token_hash=token_hash, organizer_id=organizer.id, expires_at=now + SESSION_LIFETIME)
    )
    response.set_cookie(
        get_settings().organizer_cookie,
        token,
        httponly=True,
        samesite="strict",
        secure=request.headers.get("x-forwarded-proto", request.url.scheme) == "https",
        max_age=int(SESSION_LIFETIME.total_seconds()),
    )


def end_organizer_session(db: Session, request: Request, response: Response) -> None:
    token = request.cookies.get(get_settings().organizer_cookie)
    if token:
        db.execute(delete(OrganizerSession).where(OrganizerSession.token_hash == hash_token(token)))
    response.delete_cookie(get_settings().organizer_cookie)


def current_organizer(request: Request, db: Session = Depends(get_db)) -> Organizer:
    token = request.cookies.get(get_settings().organizer_cookie)
    organizer = token and db.scalar(
        select(Organizer)
        .join(OrganizerSession, OrganizerSession.organizer_id == Organizer.id)
        .where(
            OrganizerSession.token_hash == hash_token(token),
            OrganizerSession.expires_at > datetime.now(UTC),
        )
    )
    if not organizer:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Log in to your organizer account")
    return organizer


def owned_festival(
    festival_id: uuid.UUID,
    organizer: Organizer = Depends(current_organizer),
    db: Session = Depends(get_db),
) -> Festival:
    """The festival in the path, if it belongs to the logged-in organizer. Someone else's looks
    exactly like a missing one."""
    f = db.get(Festival, festival_id)
    if not f or f.organizer_id != organizer.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Festival not found")
    return f
