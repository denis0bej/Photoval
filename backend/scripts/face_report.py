"""Face recognition report for a festival: who matches whom, and whether FACE_MATCH_THRESHOLD sits in the gap.

    python scripts/face_report.py --festival DEMO26 [--people 5] [--out ../data/face_report]

Prints, per distinct person (largest faces first): matches above the threshold and the best non-match,
plus a histogram of every face's best cross-photo similarity. Writes identities.jpg (query face →
its matches) so a human can eyeball false positives. Run it after adding photos, before changing
the threshold.
"""

import argparse
import io
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import select  # noqa: E402

from app import storage  # noqa: E402
from app.config import get_settings  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.models import Face, Festival, Media  # noqa: E402
from worker.render.compose import font  # noqa: E402

TILE = 150


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--festival", required=True)
    ap.add_argument("--people", type=int, default=5)
    ap.add_argument("--out", type=Path, default=Path(__file__).resolve().parents[2] / "data" / "face_report")
    args = ap.parse_args()
    thr = get_settings().face_match_threshold
    args.out.mkdir(parents=True, exist_ok=True)

    db = SessionLocal()
    fest = db.scalar(select(Festival).where(Festival.code == args.festival.upper()))
    if not fest:
        raise SystemExit("unknown festival")
    faces = [
        fc
        for fc in db.scalars(select(Face).join(Media).where(Media.festival_id == fest.id))
        if fc.frame_ts is None
    ]
    if len(faces) < 2:
        raise SystemExit("not enough faces yet")
    media = {m.id: m for m in db.scalars(select(Media).where(Media.festival_id == fest.id))}
    emb = np.array([fc.emb for fc in faces], dtype=np.float32)
    area = np.array([(b[2] - b[0]) * (b[3] - b[1]) for b in (fc.bbox for fc in faces)])
    same_photo = np.array([[a.media_id == b.media_id for b in faces] for a in faces])
    cache: dict = {}

    def crop(fc: Face) -> Image.Image:
        if fc.media_id not in cache:
            cache[fc.media_id] = Image.open(
                io.BytesIO(storage.get_bytes(media[fc.media_id].large_key))
            ).convert("RGB")
        im = cache[fc.media_id]
        w, h = im.size
        x1, y1, x2, y2 = fc.bbox
        s = max((x2 - x1) * w, (y2 - y1) * h) * 1.5
        cx, cy = (x1 + x2) / 2 * w, (y1 + y2) / 2 * h
        return im.crop((int(cx - s / 2), int(cy - s / 2), int(cx + s / 2), int(cy + s / 2))).resize(
            (TILE, TILE)
        )

    print(f"{len(faces)} faces in {len({fc.media_id for fc in faces})} photos, threshold {thr:.2f}")
    picked: list[int] = []
    for i in np.argsort(-area):  # biggest faces = clearest; skip people already picked
        if all(emb[i] @ emb[j] < thr for j in picked):
            picked.append(int(i))
        if len(picked) == args.people:
            break
    rows = []
    f20 = font(20)
    for n, q in enumerate(picked, 1):
        s = emb @ emb[q]
        s[same_photo[q]] = -1
        order = np.argsort(-s)
        hits = [j for j in order if s[j] >= thr]
        non = [j for j in order if s[j] < thr]
        best_non = f"{s[non[0]]:.2f}" if non else "-"
        top = [round(float(s[j]), 2) for j in hits[:6]]
        print(f"person {n}: {len(hits)} matches (top {top}), best non-match {best_non}")
        row = [crop(faces[q])]
        for j in hits[:7]:
            t = crop(faces[j])
            ImageDraw.Draw(t).text((5, TILE - 26), f"{s[j]:.2f}", font=f20, fill=(255, 255, 0))
            row.append(t)
        rows.append(row)
    sheet = Image.new("RGB", ((TILE + 8) * 8, (TILE + 8) * len(rows)), (20, 10, 30))
    for y, row in enumerate(rows):
        for x, t in enumerate(row):
            sheet.paste(t, (x * (TILE + 8) + (0 if x == 0 else 8), y * (TILE + 8)))
    sheet.save(args.out / "identities.jpg", quality=88)

    best = np.where(same_photo, -1, emb @ emb.T).max(axis=1)
    hist = {f"{lo:.1f}": int(((best >= lo) & (best < lo + 0.1)).sum()) for lo in np.arange(0, 1.0, 0.1)}
    print("best cross-photo similarity per face (bucket start: count):", hist)
    print("look for a valley around the threshold; wrote", args.out / "identities.jpg")


if __name__ == "__main__":
    main()
