"""Anonymous device tokens. The token is sent as `Authorization: Bearer` by fetch() calls and
mirrored in an httpOnly cookie so <img>/<video> requests are authenticated too."""

import hashlib
import secrets

from fastapi import Depends, Header, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import Member


def new_token() -> tuple[str, str]:
    token = secrets.token_urlsafe(32)
    return token, hash_token(token)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _extract_token(request: Request) -> str | None:
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return request.cookies.get(get_settings().token_cookie)


def current_member(request: Request, db: Session = Depends(get_db)) -> Member:
    token = _extract_token(request)
    if not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Join a festival first")
    member = db.scalar(select(Member).where(Member.token_hash == hash_token(token)))
    if not member:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Unknown token — join again")
    return member


def require_admin(x_admin_key: str = Header(default="")) -> None:
    if not secrets.compare_digest(x_admin_key, get_settings().admin_key):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Bad admin key")
