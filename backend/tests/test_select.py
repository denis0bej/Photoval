import uuid
from datetime import datetime, timedelta

import numpy as np

from worker.render.select import Candidate, allocate, mmr_select, select_per_phase

T0 = datetime(2026, 8, 7, 20, 0)


def _unit(v):
    v = np.asarray(v, dtype=np.float32)
    return v / np.linalg.norm(v)


def cand(score, emb, phase="during", minutes=0, has_me=False):
    return Candidate(uuid.uuid4(), "photo", phase, T0 + timedelta(minutes=minutes), score, _unit(emb), has_me)


def test_near_duplicates_are_dropped():
    a = cand(0.9, [1, 0, 0])
    a_dup = cand(0.85, [1, 0.01, 0])
    b = cand(0.5, [0, 1, 0])
    picked = mmr_select([a, a_dup, b], 3, dedupe=0.92)
    assert a in picked and b in picked and a_dup not in picked


def test_member_bonus_changes_order():
    plain = cand(0.60, [1, 0, 0])
    me = cand(0.50, [0, 1, 0], has_me=True)
    assert mmr_select([plain, me], 1)[0] is me


def test_allocate_respects_availability_and_redistributes():
    alloc = allocate(10, {"pre": 1, "during": 20, "post": 2}, {"pre": 0.25, "during": 0.55, "post": 0.2})
    assert alloc == {"pre": 1, "during": 7, "post": 2}
    assert (
        sum(allocate(100, {"pre": 3, "during": 4, "post": 5}, {"pre": 1, "during": 1, "post": 1}).values())
        == 12
    )


def test_select_per_phase_is_chronological():
    rng = np.random.default_rng(0)
    cands = [
        cand(float(rng.random()), rng.normal(size=8), "during", minutes=int(rng.integers(0, 500)))
        for _ in range(30)
    ]
    out = select_per_phase(cands, 10, {"pre": 0.25, "during": 0.55, "post": 0.2})
    times = [c.taken_at for c in out["during"]]
    assert len(times) == 10 and times == sorted(times)


def test_fill_tops_up_after_dedupe():
    burst = [cand(0.9 - i * 0.01, [1, 0.001 * i, 0]) for i in range(6)]  # six near-identical shots
    assert len(mmr_select(burst, 4)) == 1
    filled = mmr_select(burst, 4, fill=True)
    assert len(filled) == 4 and len({c.id for c in filled}) == 4


def test_collage_grid_never_has_empty_slots():
    from worker.render.collage import grid_for

    for n in range(1, 20):
        cols, rows = grid_for(n)
        assert cols * rows <= max(n, 1) and cols * rows >= min(n, 9) * 0.66
