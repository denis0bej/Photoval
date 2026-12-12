"""Give a festival to an organizer account (e.g. festivals created before accounts, or seeded ones).

    python scripts/assign_organizer.py --email you@example.com --festival DEMO26
    python scripts/assign_organizer.py --email you@example.com --reset-password

The account is created if it doesn't exist. The password is prompted for, or read from the
PHOTOVAL_ORGANIZER_PASSWORD environment variable.
"""

import argparse
import getpass
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import delete, select  # noqa: E402

from app.auth import hash_password  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.models import Festival, Organizer, OrganizerSession  # noqa: E402


def read_password() -> str:
    password = os.environ.get("PHOTOVAL_ORGANIZER_PASSWORD") or getpass.getpass("Password (8+ chars): ")
    if len(password) < 8:
        raise SystemExit("The password needs at least 8 characters")
    return password


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--email", required=True)
    ap.add_argument("--festival", help="festival code to give to this account")
    ap.add_argument("--name", help="name for a new account (default: the part before @)")
    ap.add_argument("--reset-password", action="store_true")
    args = ap.parse_args()
    email = args.email.strip().lower()

    with SessionLocal() as db:
        f = None
        if args.festival:
            f = db.scalar(select(Festival).where(Festival.code == args.festival.strip().upper()))
            if not f:
                raise SystemExit(f"No festival with code {args.festival}")
        o = db.scalar(select(Organizer).where(Organizer.email == email))
        if not o:
            o = Organizer(
                name=args.name or email.split("@")[0],
                email=email,
                password_hash=hash_password(read_password()),
            )
            db.add(o)
            db.flush()
            print(f"created organizer {o.email}")
        elif args.reset_password:
            o.password_hash = hash_password(read_password())
            db.execute(delete(OrganizerSession).where(OrganizerSession.organizer_id == o.id))
            print(f"password reset for {o.email} (logged out everywhere)")
        if f:
            f.organizer_id = o.id
            print(f"{f.name} ({f.code}) now belongs to {o.email}")
        db.commit()


if __name__ == "__main__":
    main()
