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


# ---- energy-driven pacing (video review item 01) ----


def _energy(n, quiet_until, loud=0.9, quiet=0.15, drop_spike=None):
    """Strengths: quiet first, then loud (the jump is the drop)."""
    s = [quiet if i < quiet_until else loud for i in range(n)]
    for i in range(0, n, 4):  # keep a little beat-to-beat texture
        s[i] = min(1.0, s[i] + 0.05)
    return s


def test_hype_holds_quiet_bars_longer_and_cuts_every_beat_after_the_drop():
    n = len(BEATS)
    strengths = _energy(n, quiet_until=0)  # placeholder, replaced below once we know the window start
    tl0 = build_hype(items(40), BEATS, DOWN, 180, "X")
    start = round(tl0.audio_start / BEAT)  # beat index where the hype window begins
    strengths = [0.15] * (start + 16) + [0.9] * (n - start - 16)  # 4 quiet bars, then the drop
    tl = build_hype(items(40), BEATS, DOWN, 180, "X", strengths=strengths)
    _assert_on_grid(tl)
    photos = [s for s in tl.segments if s.kind == "photo"]
    beats = [round(s.duration / BEAT) for s in photos]
    drop_t = 16 * BEAT
    before = [b for s, b in zip(photos, beats, strict=True) if s.t1 <= drop_t + 1e-3]
    after = [
        b for s, b in zip(photos, beats, strict=True) if drop_t - 1e-3 <= s.t0 < drop_t + 8 * BEAT - 1e-3
    ]
    assert before and all(b == 4 for b in before)  # quiet bars: whole-bar holds
    assert after and all(b == 1 for b in after)  # 2 bars after the drop: a cut on every beat
    assert any(s.is_drop and s.transition_in == "zoom_through" for s in photos)
    n_frames = sum(round(s.t1 * 30) - round(s.t0 * 30) for s in tl.segments)
    assert n_frames == round(tl.duration * 30)


def test_hype_flat_energy_keeps_the_two_beat_pace():
    tl = build_hype(items(40), BEATS, DOWN, 180, "X")  # no strengths (old tracks): flat bars
    assert all(abs(s.duration - 2 * BEAT) < 1e-3 for s in tl.segments if s.kind == "photo")


def test_hype_accents_only_on_the_loudest_beats():
    rng = np.random.default_rng(4)
    strengths = list(np.round(rng.uniform(0.2, 0.8, len(BEATS)), 3))
    tl = build_hype(items(40), BEATS, DOWN, 180, "X", strengths=strengths)
    start = round(tl.audio_start / BEAT)
    window = strengths[start : start + round(tl.duration / BEAT) + 8]
    top = float(np.quantile(window, 0.9))
    for s in tl.segments:
        if s.transition_in in ("flash", "glitch"):
            assert strengths[start + round(s.t0 / BEAT)] >= top - 1e-9
        for t, kind, _ in s.effects:
            if kind == "rgb_split":
                assert strengths[start + round((s.t0 + t) / BEAT)] >= top - 1e-9


def test_story_holds_only_in_quieter_bars_and_go_to_better_photos():
    n = 400
    beats = [round(i * BEAT, 4) for i in range(n)]
    # alternating loud / quiet bars
    strengths = [0.9 if (i // 4) % 2 == 0 else 0.2 for i in range(n)]
    its = items(30)
    for i, c in enumerate(its):
        c.score = i / 30
    tl = build_story({"during": its}, beats, beats[::4], n * BEAT, "X", target=50, strengths=strengths)
    _assert_grid_story = {round(b - tl.audio_start, 3) for b in beats}
    for s in tl.segments:
        assert round(s.t0, 3) in _assert_grid_story
    start = round(tl.audio_start / BEAT)
    holds = [s for s in tl.segments if s.kind == "photo" and abs(s.duration - 4 * BEAT) < 1e-3]
    assert holds
    for s in holds:
        i = start + round(s.t0 / BEAT)
        assert np.mean(strengths[i : i + 4]) <= np.median(
            [np.mean(strengths[j : j + 4]) for j in range(start, start + 100, 2)]
        )
    held = {s.item.id for s in holds}
    held_scores = [c.score for c in its if c.id in held]
    other_scores = [c.score for c in its if c.id not in held]
    assert np.mean(held_scores) > np.mean(other_scores)


def test_story_drop_on_a_title_card_moves_to_the_next_cut():
    from worker.render.timeline import _Grid

    n = 300
    beats = [round(i * BEAT, 4) for i in range(n)]
    ch = {p: items(6) for p in ("pre", "during", "post")}
    for p, lst in ch.items():
        for c in lst:
            c.phase = p
    probe = build_story(ch, beats, beats[::4], n * BEAT, "X", target=50)
    card = next(s for s in probe.segments if s.style == "neon")
    start = round(probe.audio_start / BEAT)
    jump = start + round(card.t0 / BEAT) + 1  # energy jump *inside* "The Festival" card
    strengths = [0.2] * jump + [1.0] * (n - jump)
    tl = build_story(ch, beats, beats[::4], n * BEAT, "X", target=50, strengths=strengths)
    g = _Grid(beats, tl.audio_start, beats[::4], strengths)
    drop = g.drop_index(min(len(g.t) - 1, int(50 / g.beat_len)))
    assert drop is not None
    hit = next(s for s in tl.segments if s.t0 - 1e-3 <= g.t[drop] < s.t1)
    assert hit.kind == "title"  # the drop really lands on the card...
    zt = [s for s in tl.segments if s.is_drop and s.transition_in]
    assert (
        len(zt) == 1 and zt[0].kind != "title" and zt[0].t0 >= g.t[drop] - 1e-3
    )  # ...and moves to the next cut
