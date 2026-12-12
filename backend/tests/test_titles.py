import uuid
from datetime import datetime

import numpy as np
import pytest

from worker.render import titles
from worker.render.compose import FPS, STILL_SCALE, H, W, frames, ken_burns, photo_motion
from worker.render.select import Candidate
from worker.render.timeline import build_hype, build_story

BEAT = 60 / 123
BG = (np.random.default_rng(3).random((H, W, 3)) * 255).astype(np.uint8)


def card(style, text="The Festival"):
    return titles.Card(style, text, "Demo Fest", 4 * BEAT, [i * BEAT for i in range(4)], BG, seed=1)


@pytest.mark.parametrize("style", list(titles.STYLES))
def test_every_style_renders_full_frames_and_animates(style):
    c = card(style)
    a, b = titles.render(c, 0.3), titles.render(c, 2 * BEAT)
    assert a.shape == b.shape == (H, W, 3)
    assert np.abs(a.astype(int) - b.astype(int)).mean() > 0.5  # something moves


@pytest.mark.parametrize("style", ["slab", "ticket", "neon", "polaroid"])
def test_card_hands_over_to_its_photo_without_a_cut(style):
    """At the card's end the overlay is gone and the backdrop is released: the frame equals the photo."""
    end = titles.render(card(style), 4 * BEAT - 1e-3)
    assert np.abs(end.astype(int) - BG.astype(int)).mean() < 3


def test_neon_word_is_complete_before_the_exit_and_fits_the_screen():
    c = card("neon")
    exit_start = c.duration - 1.5 / 30 - 0.75 * c.beat
    titles.render(c, exit_start - 0.01)
    full = [k for k in c.cache if k.startswith("neon_b:")]
    assert "neon_b:FESTIVAL" in full
    assert c.cache["neon_w:FESTIVAL"] <= W * 0.86 + 2 * 30 + 60  # word width (+ sprite padding/glow)


def _cand():
    return Candidate(uuid.uuid4(), "photo", "during", datetime(2026, 8, 7), 0.5, np.ones(4, np.float32))


def test_story_cards_get_styles_backgrounds_and_seamless_handover():
    beats = [round(i * BEAT, 4) for i in range(300)]
    chapters = {p: [_cand() for _ in range(5)] for p in ("pre", "during", "post")}
    tl = build_story(chapters, beats, beats[::4], 300 * BEAT, "My Fest", target=50)
    cards = [s for s in tl.segments if s.kind == "title"]
    assert [c.style for c in cards] == ["slab", "ticket", "neon", "polaroid", "burst"]
    for i, s in enumerate(tl.segments):
        if s.kind != "title":
            continue
        assert s.bg_item is not None and len(s.beat_times) == 4
        nxt = tl.segments[i + 1] if i + 1 < len(tl.segments) else None
        if nxt is not None and nxt.kind == "photo":
            assert s.bg_item is nxt.item and s.bg_seed == nxt.kb_seed and s.bg_p == 0.0
            assert nxt.transition_in is None  # the photo *is* the card's background coming alive
    by_style = {c.style: c for c in cards}
    assert by_style["neon"].transition_in == "glitch" and by_style["polaroid"].transition_in == "zoom_through"
    assert by_style["burst"].bg_p == 1.0 and by_style["burst"].transition_in is None  # takes over last photo


def test_hype_outro_is_a_burst_over_the_last_photo():
    beats = [round(i * BEAT, 4) for i in range(200)]
    tl = build_hype([_cand() for _ in range(30)], beats, beats[::4], 200 * BEAT, "X")
    outro = tl.segments[-1]
    assert outro.style == "burst" and outro.bg_item is tl.segments[-2].item and outro.bg_p == 1.0


def test_rendered_handover_frame_matches_the_photo_segment():
    """End-to-end through compose.frames(): last card frame ≈ first frame of the photo after it."""
    c1 = _cand()
    still = (np.random.default_rng(5).random((int(H * STILL_SCALE), int(W * STILL_SCALE), 3)) * 255).astype(
        np.uint8
    )
    beats = [round(i * BEAT, 4) for i in range(40)]
    tl = build_story({"pre": [c1]}, beats, beats[::4], 40 * BEAT, "X", target=8)
    out = list(frames(tl, {c1.id: (still, None)}, {}))
    i = next(k for k, s in enumerate(tl.segments) if s.item is c1)
    cut = round(tl.segments[i].t0 * FPS)
    expected = ken_burns(still, 0.0, tl.segments[i].kb_seed, 1.0, photo_motion(), None)
    assert np.abs(out[cut - 1].astype(int) - expected.astype(int)).mean() < 4
    assert np.abs(out[cut].astype(int) - expected.astype(int)).mean() < 4
