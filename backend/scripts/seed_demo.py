"""Create the demo organizer account and its seed festivals. Safe to run again.

    python scripts/seed_demo.py

- Account: SEED_ORGANIZER_EMAIL / SEED_ORGANIZER_PASSWORD from .env. With no password set, one is
  generated and appended to .env.
- DEMO26 gets the photos in ../seed_photos and the tracks in ../seed_music, if those folders exist.
- Existing festivals keep their content; ownerless ones are given to the account.

Keep the worker running to process the photos and analyse the music.
"""

import io
import random
import secrets
import sys
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from PIL import Image, ImageDraw  # noqa: E402
from seed import import_folder  # noqa: E402
from sqlalchemy import select  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from app import storage  # noqa: E402
from app.auth import hash_password  # noqa: E402
from app.config import REPO_ROOT, get_settings  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.models import Festival, Media, Organizer, Track  # noqa: E402
from app.queue import enqueue_track  # noqa: E402
from app.routers.admin import AUDIO_EXT  # noqa: E402

TIMEZONE = "Europe/Bucharest"
PHOTOS_DIR = REPO_ROOT / "seed_photos"
MUSIC_DIR = REPO_ROOT / "seed_music"
# code, name, first day, days, logo colour
FESTIVALS = [
    ("DEMO26", "Demo Fest", "2026-08-06", 4, "#8a2be2"),
    ("NEON26", "Neon Nights", "2027-06-18", 3, "#e0338a"),
    ("SUNSET", "Sunset Sessions", "2026-07-10", 2, "#ffa500"),
]


def seed_password() -> str:
    password = get_settings().seed_organizer_password
    if password:
        return password
    password = secrets.token_urlsafe(12)
    env = REPO_ROOT / ".env"
    with env.open("a", encoding="utf-8") as fh:
        fh.write(f"\nSEED_ORGANIZER_PASSWORD={password}\n")
    print(f"generated a password for the demo organizer and saved it in {env}")
    return password


def seed_organizer(db: Session) -> Organizer:
    email = get_settings().seed_organizer_email.strip().lower()
    o = db.scalar(select(Organizer).where(Organizer.email == email))
    if not o:
        password = seed_password()
        if len(password) < 8:
            raise SystemExit("SEED_ORGANIZER_PASSWORD needs at least 8 characters")
        o = Organizer(name="Demo Organizer", email=email, password_hash=hash_password(password))
        db.add(o)
        db.commit()
        print(f"created organizer {email}")
    return o


def logo_png(colour: str) -> bytes:
    """A simple ring logo; the video theme takes its colours from it."""
    img = Image.new("RGB", (512, 512), "#141417")
    draw = ImageDraw.Draw(img)
    draw.ellipse((80, 80, 432, 432), outline=colour, width=64)
    draw.ellipse((216, 216, 296, 296), fill="#ffffff")
    out = io.BytesIO()
    img.save(out, "PNG")
    return out.getvalue()


def seed_festival(
    db: Session, owner: Organizer, code: str, name: str, first_day: str, days: int, colour: str
) -> Festival:
    f = db.scalar(select(Festival).where(Festival.code == code))
    if not f:
        start = datetime.fromisoformat(first_day).replace(hour=14, tzinfo=ZoneInfo(TIMEZONE))
        fid = uuid.uuid4()
        cover_key = f"{fid}/cover.png"
        storage.put_bytes(cover_key, logo_png(colour), "image/png")
        f = Festival(
            id=fid,
            name=name,
            code=code,
            start_at=start,
            end_at=start + timedelta(days=days),
            timezone=TIMEZONE,
            cover_key=cover_key,
            organizer_id=owner.id,
        )
        db.add(f)
        print(f"created festival {name} ({code})")
    elif f.organizer_id is None:
        f.organizer_id = owner.id
        print(f"{code} had no owner, now belongs to {owner.email}")
    elif f.organizer_id != owner.id:
        print(f"{code} belongs to another organizer, leaving it alone")
    db.commit()
    return f


def seed_content(db: Session, f: Festival) -> None:
    """Demo photos and music, only into a festival that has none yet."""
    if PHOTOS_DIR.is_dir() and not db.scalar(select(Media.id).where(Media.festival_id == f.id).limit(1)):
        import_folder(db, f, PHOTOS_DIR, random.Random(42))
    if MUSIC_DIR.is_dir() and not db.scalar(select(Track.id).where(Track.festival_id == f.id).limit(1)):
        for path in sorted(p for p in MUSIC_DIR.iterdir() if p.suffix.lower() in AUDIO_EXT):
            track_id = uuid.uuid4()
            key = f"{f.id}/tracks/{track_id}{path.suffix.lower()}"
            storage.put_path(key, path, "audio/mpeg")
            db.add(Track(id=track_id, festival_id=f.id, title=path.stem, key=key))
            db.commit()
            enqueue_track(str(track_id))
            print(f"added track {path.stem}")


def main() -> None:
    storage.ensure_bucket()
    with SessionLocal() as db:
        owner = seed_organizer(db)
        for spec in FESTIVALS:
            f = seed_festival(db, owner, *spec)
            if f.code == "DEMO26" and f.organizer_id == owner.id:
                seed_content(db, f)
        print(f"done. Log in at /organizer/login as {owner.email}")


if __name__ == "__main__":
    main()
