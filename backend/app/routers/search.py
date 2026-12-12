"""Find me. PRIVACY (AGENTS.md §10): the selfie and its embedding live only in this request's memory —
never written to disk, DB or logs."""

import uuid

import numpy as np
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy import select, text, update
from sqlalchemy.orm import Session, selectinload

from app import schemas
from app.access import media_out, visible_media
from app.auth import current_member
from app.config import get_settings
from app.db import get_db
from app.models import Appearance, Face, Media, Member

router = APIRouter(tags=["search"])

MAX_SELFIE_BYTES = 15 * 1024 * 1024


def _selfie_embedding(upload: UploadFile) -> tuple[np.ndarray, int]:
    from worker.ingest.images import open_image, to_bgr
    from worker.vision.faces import get_analyzer

    data = upload.file.read(MAX_SELFIE_BYTES + 1)
    if len(data) > MAX_SELFIE_BYTES:
        raise HTTPException(413, "Selfie too large")
    try:
        img = to_bgr(open_image(data), max_side=1280)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(422, "Could not read that image") from e
    finally:
        del data
    faces = get_analyzer().analyze(img, min_score=0.5)
    del img
    if not faces:
        raise HTTPException(422, "No face found — try again with better light, facing the camera")
    main = max(faces, key=lambda f: f.area)  # the selfie's subject = biggest face
    return main.emb, len(faces)  # type: ignore[return-value]


def _match(db: Session, emb: np.ndarray, member: Member, threshold: float, limit: int = 300):
    db.execute(text("SET LOCAL hnsw.ef_search = 400"))
    dist = Face.emb.cosine_distance(emb.tolist())
    q = (
        select(Face.id, Face.media_id, (1 - dist).label("sim"))
        .join(Media, Media.id == Face.media_id)
        .where(visible_media(member), Media.status == "ready", Face.search_blocked.is_(False))
        .order_by(dist)
        .limit(limit)
    )
    best: dict[uuid.UUID, tuple[uuid.UUID, float]] = {}
    for face_id, media_id, sim in db.execute(q):
        if sim < threshold:
            break
        if media_id not in best:
            best[media_id] = (face_id, float(sim))
    return best


@router.post("/search/face", response_model=schemas.FaceSearchOut)
def face_search(
    selfie: UploadFile = File(...),
    consent: bool = Form(False),
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    if not consent:
        raise HTTPException(400, "Consent is required to scan your face")
    emb, n_faces = _selfie_embedding(selfie)
    best = _match(db, emb, member, get_settings().face_match_threshold)
    del emb
    media = {
        m.id: m
        for m in db.scalars(
            select(Media).options(selectinload(Media.uploader)).where(Media.id.in_(best.keys()))
        )
    }
    matches = [
        schemas.FaceMatch(media=media_out(media[mid], member), similarity=round(sim, 3), face_id=fid)
        for mid, (fid, sim) in sorted(best.items(), key=lambda kv: -kv[1][1])
        if mid in media
    ]
    return schemas.FaceSearchOut(faces_in_selfie=n_faces, matches=matches)


@router.post("/search/face/hide-me", response_model=schemas.HideMeOut)
def hide_me(
    selfie: UploadFile = File(...),
    consent: bool = Form(False),
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    """Opt-out: block every matching face in this festival from face search (stricter threshold)."""
    if not consent:
        raise HTTPException(400, "Consent is required to scan your face")
    emb, _ = _selfie_embedding(selfie)
    db.execute(text("SET LOCAL hnsw.ef_search = 400"))
    dist = Face.emb.cosine_distance(emb.tolist())
    threshold = get_settings().face_match_threshold + 0.05
    ids = [
        fid
        for fid, sim in db.execute(
            select(Face.id, (1 - dist).label("sim"))
            .join(Media, Media.id == Face.media_id)
            .where(Media.festival_id == member.festival_id)
            .order_by(dist)
            .limit(1000)
        )
        if sim >= threshold
    ]
    del emb
    if ids:
        db.execute(update(Face).where(Face.id.in_(ids)).values(search_blocked=True))
    db.commit()
    return schemas.HideMeOut(hidden_faces=len(ids))


# ---- "photos of me" (plain links, not biometrics) ----


@router.post("/appearances", status_code=204)
def add_appearances(
    body: schemas.AppearancesIn, member: Member = Depends(current_member), db: Session = Depends(get_db)
):
    allowed = set(db.scalars(select(Media.id).where(visible_media(member), Media.id.in_(body.media_ids))))
    existing = set(
        db.scalars(
            select(Appearance.media_id).where(
                Appearance.member_id == member.id, Appearance.media_id.in_(allowed)
            )
        )
    )
    for mid in allowed - existing:
        db.add(Appearance(member_id=member.id, media_id=mid, source="search"))
    db.commit()


@router.delete("/appearances/{media_id}", status_code=204)
def remove_appearance(
    media_id: uuid.UUID, member: Member = Depends(current_member), db: Session = Depends(get_db)
):
    a = db.get(Appearance, (member.id, media_id))
    if a:
        db.delete(a)
        db.commit()


@router.get("/me/photos", response_model=list[schemas.MediaOut])
def my_photos(member: Member = Depends(current_member), db: Session = Depends(get_db)):
    rows = db.scalars(
        select(Media)
        .options(selectinload(Media.uploader))
        .join(Appearance, Appearance.media_id == Media.id)
        .where(Appearance.member_id == member.id, visible_media(member), Media.status == "ready")
        .order_by(Media.taken_at.desc().nulls_last())
    )
    return [media_out(m, member) for m in rows]
