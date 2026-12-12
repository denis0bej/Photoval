"""Organizer accounts: sign up, log in, log out."""

import time

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import schemas
from app.auth import (
    current_organizer,
    end_organizer_session,
    hash_password,
    start_organizer_session,
    verify_password,
)
from app.db import get_db
from app.models import Organizer

router = APIRouter(prefix="/organizers", tags=["organizers"])

MAX_FAILURES = 5
FAILURE_WINDOW = 300.0  # seconds
# Per-process and in memory: enough to slow password guessing on a single API instance.
_failures: dict[str, list[float]] = {}
# Checked when the email is unknown, so both failures take about as long.
_DUMMY_HASH = hash_password("not-a-real-password")


def organizer_out(o: Organizer) -> schemas.OrganizerOut:
    return schemas.OrganizerOut(id=o.id, name=o.name, email=o.email)


@router.post("/signup", response_model=schemas.OrganizerOut)
def signup(
    body: schemas.OrganizerSignupIn, request: Request, response: Response, db: Session = Depends(get_db)
):
    name = body.name.strip()
    if not name:
        raise HTTPException(422, "Enter your name or your organization's")
    o = Organizer(name=name, email=body.email.strip().lower(), password_hash=hash_password(body.password))
    db.add(o)
    try:
        db.flush()
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(409, "An account with this email already exists") from e
    start_organizer_session(db, o, request, response)
    db.commit()
    return organizer_out(o)


@router.post("/login", response_model=schemas.OrganizerOut)
def login(
    body: schemas.OrganizerLoginIn, request: Request, response: Response, db: Session = Depends(get_db)
):
    email = body.email.strip().lower()
    now = time.monotonic()
    recent = [t for t in _failures.get(email, []) if now - t < FAILURE_WINDOW]
    if len(recent) >= MAX_FAILURES:
        raise HTTPException(429, "Too many attempts. Try again in a few minutes.")
    o = db.scalar(select(Organizer).where(Organizer.email == email))
    if not verify_password(body.password, o.password_hash if o else _DUMMY_HASH) or not o:
        _failures[email] = [*recent, now]
        raise HTTPException(401, "Wrong email or password")
    _failures.pop(email, None)
    start_organizer_session(db, o, request, response)
    db.commit()
    return organizer_out(o)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    end_organizer_session(db, request, response)
    db.commit()


@router.get("/me", response_model=schemas.OrganizerOut)
def me(organizer: Organizer = Depends(current_organizer)):
    return organizer_out(organizer)
