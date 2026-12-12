import uuid
from datetime import datetime

import numpy as np

from worker.render.compose import FPS
from worker.render.select import Candidate
from worker.render.timeline import build_hype, build_story

BPM = 128
BEAT = 60 / BPM
BEATS = [round(0.2 + i * BEAT, 4) for i in range(int(180 / BEAT))]  # 3-minute track
DOWN = BEATS[::4]


def items(n, phase="during"):
    return [
        Candidate(uuid.uuid4(), "photo", phase, datetime(2026, 8, 7), 0.5, np.ones(4, np.float32) / 2)
        for _ in range(n)
    ]


def _assert_on_grid(tl):
    rel = {round(b - tl.audio_start, 3) for b in BEATS}
    for s in tl.segments:
        assert round(s.t0, 3) in rel and round(s.t1, 3) in rel
        assert s.t1 > s.t0
    for a, b in zip(tl.segments, tl.segments[1:], strict=False):
        assert abs(a.t1 - b.t0) < 1e-6  # contiguous, no gaps


def test_story_cuts_on_beats_and_hits_target_length():
    tl = build_story(
        {"pre": items(5, "pre"), "during": items(15), "post": items(4, "post")}, BEATS, DOWN, 180, "UNTOLD"
    )
    _assert_on_grid(tl)
    assert 35 <= tl.duration <= 62
    assert tl.segments[0].kind == "title" and tl.segments[-1].kind == "title"
    assert sum(1 for s in tl.segments if s.kind == "title") == 5  # intro + 3 chapters + outro


def test_story_skips_empty_chapters():
    tl = build_story({"pre": [], "during": items(10), "post": []}, BEATS, DOWN, 180, "X")
    assert [s.text for s in tl.segments if s.kind == "title"] == ["X", "The Festival", "Photoval"]


def test_hype_cuts_on_strong_beats_effects_on_weak_beats():
    tl = build_hype(items(40), BEATS, DOWN, 180, "X")
    _assert_on_grid(tl)
    photo_segs = [s for s in tl.segments if s.kind == "photo"]
    assert all(abs(s.duration - 2 * BEAT) < 1e-3 for s in photo_segs)  # a cut every 2 beats (beat 1 and 3)
    # downbeat cuts get a transition, beat-3 cuts a hard cut + punch
    assert any(s.transition_in for s in photo_segs[1:]) and any(s.punch for s in photo_segs[1:])
    assert all(len(s.effects) == 1 and abs(s.effects[0][0] - BEAT) < 1e-3 for s in photo_segs)  # weak beat
    assert tl.duration <= 18.5


def test_frame_counts_sum_exactly():
    tl = build_hype(items(30), BEATS, DOWN, 180, "X")
    n = sum(round(s.t1 * FPS) - round(s.t0 * FPS) for s in tl.segments)
    assert n == round(tl.duration * FPS)
