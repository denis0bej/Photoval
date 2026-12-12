import uuid
from datetime import datetime

import numpy as np
import pytest

from worker.render import fx
from worker.render.compose import FPS, STILL_SCALE, H, W, frames, ken_burns, load_still
from worker.render.select import Candidate
from worker.render.timeline import Segment, Timeline, build_story

RNG = np.random.default_rng(1)
A = RNG.integers(0, 255, (H, W, 3), dtype=np.uint8)
B = RNG.integers(0, 255, (H, W, 3), dtype=np.uint8)


def diff(x, y):
    return float(np.abs(x.astype(int) - y.astype(int)).mean())


@pytest.mark.parametrize("name", list(fx.TRANSITIONS))
def test_transitions_start_on_a_and_end_on_b(name):
    t = fx.TRANSITIONS[name]
    assert t(A, B, 0.0, 1.0, 0).shape == (H, W, 3)
    assert diff(t(A, B, 0.0, 1.0, 0), A) < diff(t(A, B, 0.0, 1.0, 0), B)
    assert diff(t(A, B, 1.0, 1.0, 0), B) < diff(t(A, B, 1.0, 1.0, 0), A)


@pytest.mark.parametrize("name", list(fx.EFFECTS))
def test_effects_keep_shape_and_do_nothing_at_zero(name):
    out = fx.EFFECTS[name](A, 0.0, 3)
    assert out.shape == A.shape and diff(out, A) < 1.0
    assert diff(fx.EFFECTS[name](A, 1.0, 3), A) > 1.0


def test_envelope_starts_on_the_beat_and_decays():
    assert fx.envelope(-0.01, 1) == 0
    assert fx.envelope(0, 1) == 1
    assert fx.envelope(0.1, 1) > fx.envelope(0.2, 1) > 0
    assert fx.envelope(fx.EFFECT_LEN_S + 0.01, 1) == 0


def _still_cand():
    return Candidate(uuid.uuid4(), "photo", "during", datetime(2026, 8, 7), 0.5, np.ones(4, np.float32))


def test_frame_count_unchanged_and_transition_peaks_on_the_cut():
    c1, c2 = _still_cand(), _still_cand()
    black = np.zeros((int(H * STILL_SCALE), int(W * STILL_SCALE), 3), np.uint8)
    white = np.full_like(black, 255)
    segs = [
        Segment("photo", 0.0, 0.5, item=c1),
        Segment("photo", 0.5, 1.0, item=c2, transition_in="crossfade"),
    ]
    out = list(frames(Timeline(0.0, segs), {c1.id: (black, None), c2.id: (white, None)}, {}))
    assert len(out) == round(1.0 * FPS)
    means = [f.mean() for f in out]
    cut = round(0.5 * FPS)
    assert means[0] < 1 and means[-1] > 254  # pure A at the start, pure B at the end
    assert 60 < means[cut - 1] < 200 and 60 < means[cut] < 200  # mid-blend straddles the cut frame


def test_story_transitions_only_on_strong_beats_and_drop_gets_zoom_through():
    beat = 60 / 128
    beats = [round(i * beat, 4) for i in range(400)]
    down = beats[::4]
    strengths = [0.3] * 120 + [1.0] * 280  # energy jumps at beat 120 = the drop
    chapters = {"during": [_still_cand() for _ in range(30)]}
    tl = build_story(chapters, beats, down, 400 * beat, "X", strengths=strengths, target=80)
    downset = {round(d, 3) for d in down}
    photos = [s for s in tl.segments if s.kind == "photo"]
    for s in photos:
        if s.transition_in in ("whip", "zoom_through"):
            assert round(s.t0 + tl.audio_start, 3) in downset
        for t, kind, strength in s.effects:
            assert kind in fx.EFFECTS and 0 < t < s.duration and strength > 0
    assert any(s.transition_in == "zoom_through" and s.transition_strength == 1.0 for s in photos)


def test_ken_burns_pushes_in_towards_the_faces():
    still = np.zeros((int(H * STILL_SCALE), int(W * STILL_SCALE), 3), np.uint8)
    fy, fx_ = 0.3, 0.7
    y, x = int(fy * still.shape[0]), int(fx_ * still.shape[1])
    still[y - 20 : y + 20, x - 20 : x + 20] = 255

    def spot_center(f):
        ys, xs = np.nonzero(f[:, :, 0] > 128)
        return xs.mean() / W, ys.mean() / H

    start = spot_center(ken_burns(still, 0.0, seed=0, focus=(fx_, fy)))
    end = spot_center(ken_burns(still, 1.0, seed=0, focus=(fx_, fy)))
    assert abs(end[0] - 0.5) + abs(end[1] - 0.5) < abs(start[0] - 0.5) + abs(start[1] - 0.5)


def test_load_still_focus_points_at_the_face():
    img = np.zeros((1000, 1600, 3), np.uint8)
    img[300:400, 1100:1200] = 255  # the "face"
    still, focus = load_still(img, [[1100 / 1600, 0.3, 1200 / 1600, 0.4]])
    ys, xs = np.nonzero(still[:, :, 0] > 200)
    assert abs(xs.mean() / still.shape[1] - focus[0]) < 0.03
    assert abs(ys.mean() / still.shape[0] - focus[1]) < 0.03


def test_pick_track_prefers_tracks_long_enough():
    from types import SimpleNamespace

    from worker.render.job import pick_track

    short, long1, long2 = (SimpleNamespace(id=uuid.uuid4(), duration=d) for d in (35, 117, 100))
    for seed in "abcdef":
        assert pick_track([short, long1, long2], 50, seed) in (long1, long2)
    assert pick_track([short], 50, "x") is short  # nothing fits: longest available
    assert pick_track([short, long1], 18, "y") in (short, long1)  # hype fits both


def test_whip_shows_b_sliding_in_not_a_mirror():
    black = np.zeros((H, W, 3), np.uint8)
    white = np.full((H, W, 3), 255, np.uint8)
    mid = fx.whip(
        black, white, 0.5, 0.0, seed=0
    )  # half way: left half black, right half white (blurred edge)
    assert mid[:, : W // 4].mean() < 30 and mid[:, -W // 4 :].mean() > 225


def test_story_hits_target_length_with_hero_shots_holding_longer():
    beat = 60 / 123
    beats = [round(i * beat, 4) for i in range(240)]
    items = [_still_cand() for _ in range(30)]
    for i, c in enumerate(items):
        c.score = i / 30  # last ones are the best
    tl = build_story({"during": items}, beats, beats[::4], 240 * beat, "X", target=50)
    assert 45 <= tl.duration <= 55
    segs = {s.item.id: s for s in tl.segments if s.item}
    long = [c for c in items if abs(segs[c.id].duration - 4 * beat) < 1e-3]
    assert long and min(c.score for c in long) > max(c.score for c in items if c not in long) - 1e-9


def test_shake_oscillates_while_it_decays():
    """Offsets change sign across consecutive frames (it used to move one way and fade: a single jolt)."""
    dot = np.zeros((H, W, 3), np.uint8)
    dot[H // 2 - 4 : H // 2 + 4, W // 2 - 4 : W // 2 + 4] = 255

    def centre(f):
        ys, xs = np.nonzero(f[:, :, 0] > 128)
        return xs.mean() - W / 2, ys.mean() - H / 2

    xs = []
    for k in range(10):
        dt = k / 30
        xs.append(centre(fx.shake(dot, fx.envelope(dt, 1.0), 3, dt))[0])
    signs = {np.sign(round(x, 1)) for x in xs if abs(x) > 0.3}
    assert signs == {-1.0, 1.0}
    assert np.array_equal(fx.shake(dot, 0.0, 3, 0.2), fx._shift(fx._scale(dot, 1.0), 0.0, 0.0))
