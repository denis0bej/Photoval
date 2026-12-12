"""Bulk-import a folder of photos/clips into a festival (demo data).

    python scripts/seed.py --festival DEMO26 --dir ../seed_photos
        [--name "Demo Fest"] [--start 2026-08-06] [--days 4]

Folder layout (subfolders optional):
    seed_photos/pre/*.jpg      → files without EXIF get a synthetic date before the festival
    seed_photos/during/*.jpg   → ... during
    seed_photos/post/*.jpg     → ... after
    seed_photos/<nickname>/... → any other subfolder name = uploader nickname (EXIF decides the phase)
Files with real EXIF dates always keep them.
"""

import argparse
import mimetypes
import random
import re
import sys
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import select  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from app import storage  # noqa: E402
from app.auth import new_token  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.models import Festival, Media, Member  # noqa: E402
from app.queue import enqueue_ingest  # noqa: E402
from app.routers.media import IMAGE_EXT, VIDEO_EXT  # noqa: E402

PHASE_DIRS = {"pre", "during", "post"}


def synthetic_date(phase: str, f: Festival, rng: random.Random) -> str:
    tz = ZoneInfo(f.timezone)
    start, end = f.start_at.astimezone(tz), f.end_at.astimezone(tz)
    if phase == "pre":
        dt = start - timedelta(days=rng.uniform(0.2, 6))
    elif phase == "post":
        dt = end + timedelta(days=rng.uniform(0.2, 5))
    else:
        dt = start + (end - start) * rng.random()
    return dt.strftime("%Y:%m:%d %H:%M:%S")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--festival", required=True, help="festival code (created if missing)")
    ap.add_argument("--dir", required=True, type=Path)
    ap.add_argument("--name", default=None)
    ap.add_argument("--start", default="2026-08-06", help="YYYY-MM-DD (only when creating)")
    ap.add_argument("--days", type=int, default=4)
    ap.add_argument("--timezone", default="Europe/Bucharest")
    args = ap.parse_args()

    storage.ensure_bucket()
    rng = random.Random(42)
    code = args.festival.strip().upper()
    if not re.fullmatch(r"[A-Z0-9]{6}", code):
        raise SystemExit("Festival code must be exactly 6 alphanumeric characters (e.g. DEMO26)")
    with SessionLocal() as db:
        f = db.scalar(select(Festival).where(Festival.code == code))
        if not f:
            tz = ZoneInfo(args.timezone)
            start = datetime.fromisoformat(args.start).replace(hour=14, tzinfo=tz)
            f = Festival(
                name=args.name or code.title(),
                code=code,
                start_at=start,
                end_at=start + timedelta(days=args.days),
                timezone=args.timezone,
            )
            db.add(f)
            db.commit()
            print(f"created festival {f.name} ({f.code})")

        import_folder(db, f, args.dir, rng)


def import_folder(db: Session, f: Festival, folder_path: Path, rng: random.Random) -> None:
    """Upload every photo/clip under `folder_path` into the festival and queue ingest."""
    members: dict[str, Member] = {}

    def member(nick: str) -> Member:
        if nick not in members:
            m = db.scalar(select(Member).where(Member.festival_id == f.id, Member.nickname == nick))
            if not m:
                m = Member(festival_id=f.id, nickname=nick, token_hash=new_token()[1])
                db.add(m)
                db.flush()
            members[nick] = m
        return members[nick]

    files = sorted(p for p in folder_path.rglob("*") if p.suffix.lower() in IMAGE_EXT | VIDEO_EXT)
    created = []
    for p in files:
        rel = p.relative_to(folder_path).parts
        folder = rel[0].lower() if len(rel) > 1 else ""
        phase = folder if folder in PHASE_DIRS else None
        nick = rel[0] if len(rel) > 1 and not phase else "Festival Crew"
        up = member(nick)
        kind = "video" if p.suffix.lower() in VIDEO_EXT else "photo"
        mid = uuid.uuid4()
        key = f"{f.id}/{mid}/original{p.suffix.lower()}"
        ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
        storage.put_path(key, p, ctype)
        m = Media(
            id=mid,
            festival_id=f.id,
            uploader_id=up.id,
            kind=kind,
            key=key,
            content_type=ctype,
            client_taken_at=synthetic_date(phase, f, rng) if phase else None,
            status="pending",
        )
        db.add(m)
        created.append(m)
    db.commit()
    for m in created:
        enqueue_ingest(str(m.id))
    print(f"queued {len(created)} items for {f.name} — watch the worker log")


if __name__ == "__main__":
    main()
