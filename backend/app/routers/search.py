"""Find me. PRIVACY (AGENTS.md §10): selfie images and selfie embeddings are never stored on the
server (no DB, no disk, no logs). When `return_profile=true`, the computed vectors are returned to
the caller so the user's phone can store them locally in localStorage for one-tap refreshes."""

import logging
import shutil
import tempfile
import uuid
import zipfile
from pathlib import PurePath

import numpy as np
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy import select, text, update
from sqlalchemy.orm import Session, selectinload

from app import schemas, storage
from app.access import favorited_ids, like_counts, media_out, visible_media
from app.auth import current_member
from app.config import get_settings
from app.db import get_db
from app.models import FACE_DIM, Appearance, Face, Festival, Media, Member

log = logging.getLogger(__name__)

router = APIRouter(tags=["search"])

MAX_SELFIE_BYTES = 15 * 1024 * 1024
MAX_SELFIE_FRAMES = 5
MAX_PROBE_BYTES = 5 * 1024 * 1024

# Head-turn yaw thresholds (nose offset projected onto the eye axis, roll-invariant).
YAW_CENTER_MAX = 0.18
YAW_TURN_MIN = 0.20


def _evaluate_pose(
    bbox: list[float], kps: np.ndarray, target: schemas.ProbeTarget
) -> tuple[bool, str, str, float, str]:
    """Check face size, centering, and roll-invariant head yaw from SCRFD 5-point landmarks.
    Returns (ok, status, message, yaw, side)."""
    x1, y1, x2, y2 = bbox
    fw, fh = x2 - x1, y2 - y1
    cx, cy = (x1 + x2) / 2.0, (y1 + y2) / 2.0

    # Project nose offset onto the unit vector between the two eyes so tilted phones still read accurate yaw.
    e1 = np.asarray(kps[0], dtype=np.float32)
    e2 = np.asarray(kps[1], dtype=np.float32)
    nose = np.asarray(kps[2], dtype=np.float32)
    eye_vec = e2 - e1
    eye_dist = max(float(np.linalg.norm(eye_vec)), 1e-3)
    eye_axis = eye_vec / eye_dist
    eye_mid = (e1 + e2) / 2.0
    yaw = float(np.dot(nose - eye_mid, eye_axis)) / eye_dist
    side = "pos" if yaw >= 0 else "neg"

    if max(fw, fh) < 0.14:
        return False, "too_far", "Move closer to the camera", yaw, side
    if cx < 0.15 or cx > 0.85 or cy < 0.12 or cy > 0.88:
        return False, "off_center", "Center your face inside the oval", yaw, side

    if target == "center":
        if abs(yaw) <= YAW_CENTER_MAX:
            return True, "captured", "Straight angle captured!", yaw, side
        return False, "adjust", "Look straight at the camera", yaw, side

    if target == "side_any":
        if abs(yaw) >= YAW_TURN_MIN:
            return True, "captured", "Side angle captured!", yaw, side
        return False, "adjust", "Slowly turn your head to the left", yaw, side

    if target == "side_pos":
        if yaw >= YAW_TURN_MIN:
            return True, "captured", "Other side captured!", yaw, side
        return False, "adjust", "Now slowly turn to the other side", yaw, side

    # side_neg
    if yaw <= -YAW_TURN_MIN:
        return True, "captured", "Other side captured!", yaw, side
    return False, "adjust", "Now slowly turn to the other side", yaw, side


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


def _normalize_vectors(raw_vectors: list[list[float]]) -> list[np.ndarray]:
    """Validate and L2-normalize client-supplied on-device face vectors (in memory only)."""
    embs: list[np.ndarray] = []
    for vec in raw_vectors:
        if len(vec) != FACE_DIM:
            raise HTTPException(422, f"Each face vector must have {FACE_DIM} values")
        arr = np.asarray(vec, dtype=np.float32)
        if not np.all(np.isfinite(arr)):
            raise HTTPException(422, "Invalid face vector values")
        norm = float(np.linalg.norm(arr))
        if norm < 1e-6:
            raise HTTPException(422, "Empty face vector")
        embs.append(arr / norm)
    return embs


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


def _match_many(db: Session, embs: list[np.ndarray], member: Member, threshold: float):
    """Match across 1..N pose vectors and keep the highest similarity per media item."""
    best: dict[uuid.UUID, tuple[uuid.UUID, float]] = {}
    for emb in embs:
        for media_id, (face_id, sim) in _match(db, emb, member, threshold).items():
            if media_id not in best or sim > best[media_id][1]:
                best[media_id] = (face_id, sim)
    return best


def _build_matches(db: Session, best: dict[uuid.UUID, tuple[uuid.UUID, float]], member: Member):
    if not best:
        return []
    media = {
        m.id: m
        for m in db.scalars(
            select(Media).options(selectinload(Media.uploader)).where(Media.id.in_(best.keys()))
        )
    }
    return [
        schemas.FaceMatch(media=media_out(media[mid], member), similarity=round(sim, 3), face_id=fid)
        for mid, (fid, sim) in sorted(best.items(), key=lambda kv: -kv[1][1])
        if mid in media
    ]


@router.post("/search/face", response_model=schemas.FaceSearchOut)
def face_search(
    selfie: UploadFile | None = File(None),
    selfies: list[UploadFile] = File(default=[]),
    consent: bool = Form(False),
    return_profile: bool = Form(False),
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    if not consent:
        raise HTTPException(400, "Consent is required to scan your face")
    uploads = ([selfie] if selfie is not None else []) + list(selfies)
    if not uploads:
        raise HTTPException(422, "At least one selfie image is required")
    if len(uploads) > MAX_SELFIE_FRAMES:
        raise HTTPException(422, f"At most {MAX_SELFIE_FRAMES} selfie frames allowed")

    embs: list[np.ndarray] = []
    max_faces = 0
    last_err: HTTPException | None = None
    for up in uploads:
        try:
            emb, n_faces = _selfie_embedding(up)
            embs.append(emb)
            max_faces = max(max_faces, n_faces)
        except HTTPException as e:
            # In a multi-angle scan, tolerate a single missed turn angle if other frames detected a face.
            if e.status_code == 413:
                raise
            last_err = e
    if not embs:
        raise last_err or HTTPException(422, "No face found — try again with better light, facing the camera")

    best = _match_many(db, embs, member, get_settings().face_match_threshold)
    profile = [[round(float(x), 5) for x in emb] for emb in embs] if return_profile else None
    del embs
    matches = _build_matches(db, best, member)
    return schemas.FaceSearchOut(faces_in_selfie=max_faces, matches=matches, face_vectors=profile)


@router.post("/search/face/probe", response_model=schemas.FaceProbeOut)
def face_probe(
    frame: UploadFile = File(...),
    target: schemas.ProbeTarget = Form("center"),
    consent: bool = Form(False),
    member: Member = Depends(current_member),
):
    """Live Revolut-style face-scan probe: runs fast SCRFD landmark detection (~30ms) to verify
    face framing and real head-turn yaw; only runs ArcFace when the target pose is actually hit.
    Frames and vectors live strictly in memory — never written to DB, disk, or logs."""
    _ = member
    if not consent:
        raise HTTPException(400, "Consent is required to scan your face")

    from worker.ingest.images import open_image, to_bgr
    from worker.vision.faces import get_analyzer

    data = frame.file.read(MAX_PROBE_BYTES + 1)
    if len(data) > MAX_PROBE_BYTES:
        raise HTTPException(413, "Frame too large")
    try:
        img = to_bgr(open_image(data), max_side=640)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(422, "Could not read frame") from e
    finally:
        del data

    h, w = img.shape[:2]
    analyzer = get_analyzer()
    faces = analyzer.detect(img, min_score=0.5)
    if not faces:
        del img
        return schemas.FaceProbeOut(
            ok=False, status="no_face", message="Position your face inside the oval"
        )

    main = max(faces, key=lambda f: f.area)
    ok, status, message, yaw, side = _evaluate_pose(main.norm_bbox(w, h), main.kps, target)
    vector: list[float] | None = None
    if ok:
        analyzer.embed(img, [main])
        if main.emb is not None:
            vector = [round(float(x), 5) for x in main.emb]
    del img, main
    return schemas.FaceProbeOut(
        ok=ok,
        status=status,  # type: ignore[arg-type]
        message=message,
        yaw=round(yaw, 3),
        side=side,  # type: ignore[arg-type]
        vector=vector,
    )


@router.post("/search/face/vectors", response_model=schemas.FaceSearchOut)
def face_search_vectors(
    body: schemas.FaceVectorSearchIn,
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    """Refresh matches using face vectors stored strictly on the user's device (never persisted here)."""
    if not body.consent:
        raise HTTPException(400, "Consent is required to scan your face")
    embs = _normalize_vectors(body.vectors)
    best = _match_many(db, embs, member, get_settings().face_match_threshold)
    n = len(embs)
    del embs
    matches = _build_matches(db, best, member)
    return schemas.FaceSearchOut(faces_in_selfie=n, matches=matches)


def _matching_face_ids(
    db: Session,
    embs: list[np.ndarray],
    festival_id: uuid.UUID,
    threshold: float,
) -> set[uuid.UUID]:
    """Find all Face IDs in a festival (including already-blocked ones) matching any embedding."""
    if not embs:
        return set()
    db.execute(text("SET LOCAL hnsw.ef_search = 400"))
    matched: set[uuid.UUID] = set()
    for emb in embs:
        dist = Face.emb.cosine_distance(emb.tolist())
        rows = db.execute(
            select(Face.id, (1 - dist).label("sim"))
            .join(Media, Media.id == Face.media_id)
            .where(Media.festival_id == festival_id)
            .order_by(dist)
            .limit(1000)
        )
        for fid, sim in rows:
            if sim >= threshold:
                matched.add(fid)
    return matched


@router.post("/search/face/discoverable", response_model=schemas.FaceDiscoverableOut)
def set_face_discoverable(
    body: schemas.FaceDiscoverableIn,
    member: Member = Depends(current_member),
    db: Session = Depends(get_db),
):
    """Toggle whether the member's face can be found via face search in this festival.
    When vectors are sent from the user's phone (or a live probe), matching gallery faces are
    immediately marked search_blocked = (not discoverable) and the vectors are discarded."""
    member.discoverable = body.discoverable
    threshold = get_settings().face_match_threshold + 0.05

    face_ids: set[uuid.UUID] = set(
        db.scalars(
            select(Face.id)
            .join(Media, Media.id == Face.media_id)
            .where(Media.festival_id == member.festival_id, Face.tagged_member_id == member.id)
        )
    )
    if body.vectors:
        if not body.consent:
            raise HTTPException(400, "Consent is required to match your face")
        embs = _normalize_vectors(body.vectors)
        try:
            face_ids |= _matching_face_ids(db, embs, member.festival_id, threshold)
        finally:
            del embs

    blocked = not body.discoverable
    if face_ids:
        db.execute(update(Face).where(Face.id.in_(face_ids)).values(search_blocked=blocked))
    db.commit()
    return schemas.FaceDiscoverableOut(discoverable=member.discoverable, updated_faces=len(face_ids))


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
    threshold = get_settings().face_match_threshold + 0.05
    try:
        ids = _matching_face_ids(db, [emb], member.festival_id, threshold)
    finally:
        del emb
    member.discoverable = False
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
    rows = list(
        db.scalars(
            select(Media)
            .options(selectinload(Media.uploader))
            .join(Appearance, Appearance.media_id == Media.id)
            .where(Appearance.member_id == member.id, visible_media(member), Media.status == "ready")
            .order_by(Media.taken_at.desc().nulls_last())
        )
    )
    favs = favorited_ids(db, member, [m.id for m in rows])
    counts = like_counts(db, [m.id for m in rows])
    return [media_out(m, member, is_favorited=m.id in favs, like_count=counts.get(m.id, 0)) for m in rows]


def _archive_name(idx: int, m: Media) -> str:
    dt = m.taken_at or m.created_at
    ts = dt.strftime("%Y-%m-%d_%H-%M-%S") if dt else "photo"
    ext = PurePath(m.key).suffix.lower() or (".mp4" if m.kind == "video" else ".jpg")
    return f"{idx:03d}_{ts}{ext}"


@router.get("/me/photos/download")
def download_my_photos(member: Member = Depends(current_member), db: Session = Depends(get_db)):
    """Stream a ZIP archive of every visible original in the member's 'Photos of me'."""
    rows = list(
        db.scalars(
            select(Media)
            .join(Appearance, Appearance.media_id == Media.id)
            .where(Appearance.member_id == member.id, visible_media(member), Media.status == "ready")
            .order_by(Media.taken_at.desc().nulls_last(), Media.created_at.desc())
        )
    )
    if not rows:
        raise HTTPException(404, "No photos of you to download")

    festival = db.get(Festival, member.festival_id)
    code = (festival.code.lower() if festival else "festival").strip()
    zip_name = f"photoval-{code}-photos-of-me.zip"

    tmp = tempfile.SpooledTemporaryFile(max_size=16 * 1024 * 1024)
    added = 0
    try:
        with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_STORED) as zf:
            for idx, m in enumerate(rows, start=1):
                try:
                    obj = storage.get_stream(m.key)
                    body = obj["Body"]
                    try:
                        with zf.open(_archive_name(idx, m), "w") as dst:
                            shutil.copyfileobj(body, dst, length=256 * 1024)
                        added += 1
                    finally:
                        body.close()
                except Exception:  # noqa: BLE001
                    log.warning("skipping missing media object %s in zip download", m.key)
    except Exception:
        tmp.close()
        raise

    if added == 0:
        tmp.close()
        raise HTTPException(404, "No downloadable files found")

    tmp.seek(0, 2)
    size = tmp.tell()
    tmp.seek(0)

    def stream():
        try:
            while chunk := tmp.read(256 * 1024):
                yield chunk
        finally:
            tmp.close()

    return StreamingResponse(
        stream(),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{zip_name}"',
            "Content-Length": str(size),
        },
    )
