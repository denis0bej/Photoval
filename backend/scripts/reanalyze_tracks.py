"""Re-run beat analysis for tracks uploaded before a beats.py change (e.g. beat strengths, issue #21).

    python scripts/reanalyze_tracks.py          # only tracks missing beat_strengths
    python scripts/reanalyze_tracks.py --all    # every ready track

Jobs go to the worker queue, so the worker must be running.
"""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import select  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.models import Track  # noqa: E402
from app.queue import enqueue_track  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--all", action="store_true")
    args = ap.parse_args()
    with SessionLocal() as db:
        q = select(Track).where(Track.status == "ready")
        if not args.all:
            q = q.where(Track.beat_strengths.is_(None))
        tracks = list(db.scalars(q))
    for t in tracks:
        enqueue_track(str(t.id))
        print("queued", t.title)
    print(f"{len(tracks)} track(s) queued")


if __name__ == "__main__":
    main()
