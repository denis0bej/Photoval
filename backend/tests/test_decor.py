from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import numpy as np
from PIL import Image

from worker.render import decor
from worker.render.decor import BUILTIN, Decor, Theme, decorate_still, palette_from_logo

TZ = "Europe/Bucharest"
START = datetime(2026, 8, 6, 14, 0, tzinfo=ZoneInfo(TZ))
END = datetime(2026, 8, 10, 14, 0, tzinfo=ZoneInfo(TZ))


def theme(**kw):
    return Theme("Demo Fest", 2026, START, END, TZ, palette_from_logo(None), **kw)


def test_palette_from_logo_is_muted_and_falls_back_for_grey_logos():
    grey = Image.new("RGBA", (64, 64), (120, 120, 120, 255))
    assert palette_from_logo(grey) == palette_from_logo(None)
    red = Image.new("RGBA", (64, 64), (230, 20, 20, 255))
    b, g, r = palette_from_logo(red)[0]
    assert r > g + 60 and r > b + 60  # still clearly red...
    assert r < 230  # ...but softened towards grey ("not too vibrant")


def test_day_labels():
    th = theme()
    at = lambda *a: datetime(*a, tzinfo=ZoneInfo(TZ))  # noqa: E731
    assert th.day_label(at(2026, 8, 5, 18, 0))[0] == "PRE-PARTY"
    assert th.day_label(at(2026, 8, 6, 22, 15)) == ("DAY 1", "22:15")
    assert (
        th.day_label(at(2026, 8, 8, 2, 30))[0] == "DAY 2"
    )  # after midnight still counts as the night before
    assert th.day_label(at(2026, 8, 11, 12, 0))[0] == "THE DAY AFTER"
    assert th.hashtag == "#DemoFest2026"


def test_every_builtin_sticker_renders():
    th = theme(logo=Image.new("RGBA", (200, 120), (255, 64, 160, 255)))
    for fn in BUILTIN:
        img = fn(th, {"taken_at": START, "seed": 1})
        assert img is not None and img.mode == "RGBA" and img.width > 20


def test_stickers_never_cover_a_face_and_change_between_photos():
    th = theme()
    still = np.full((2400, 1350, 3), 90, np.uint8)
    face = (500, 700, 850, 1100)  # a face in the middle of the photo
    deck = decor.sticker_deck(th, "render-1")
    outs = []
    for k in range(4):
        out = decorate_still(
            still, (0, 0, 1350, 2400), [face], th, deck[k], START, seed=k, with_lower_third=k == 1
        )
        x1, y1, x2, y2 = face
        assert np.array_equal(out[y1:y2, x1:x2], still[y1:y2, x1:x2])  # the face is untouched
        assert np.abs(out.astype(int) - still).sum() > 0  # but a sticker is there
        outs.append(out)
    assert len({o.tobytes() for o in outs}) == 4  # a different sticker on each photo


def test_border_only_touches_the_bands_and_sweeps_add_light():
    th = theme()
    d = Decor(th, sweeps=[1.0])
    frame = np.full((decor.H, decor.W, 3), 60, np.uint8)
    out = d.finish(frame.copy(), fi=0)  # no sweep at t=0
    assert out.shape == frame.shape
    assert not np.array_equal(out[: decor.BAND], frame[: decor.BAND])  # top band drawn
    assert not np.array_equal(out[-decor.BAND :], frame[-decor.BAND :])  # bottom band drawn
    centre = (slice(decor.H // 3, 2 * decor.H // 3), slice(decor.W // 4, 3 * decor.W // 4))
    assert np.array_equal(out[centre], frame[centre])  # the photo itself is untouched
    mid_sweep = d.finish(frame.copy(), fi=int((1.0 + decor.SWEEP_S / 2) * 30))
    assert mid_sweep[centre].astype(int).sum() > out[centre].astype(int).sum()  # light added


def test_organizer_frame_replaces_the_builtin_border_and_only_blends_edges():
    frame_png = np.zeros((decor.H, decor.W, 4), np.uint8)
    frame_png[:100, :, :] = (0, 0, 255, 255)  # opaque red top strip, transparent elsewhere
    th = theme(frame=frame_png)
    d = Decor(th, sweeps=[])
    out = d.finish(np.full((decor.H, decor.W, 3), 60, np.uint8), fi=0)
    assert (out[:100, :, 2] == 255).all() and (out[200:, :, :] == 60).all()


def test_load_theme_uses_organizer_assets():
    import io

    buf = io.BytesIO()
    Image.new("RGBA", (120, 80), (0, 200, 120, 255)).save(buf, "PNG")
    fest = SimpleNamespace(name="Demo Fest", start_at=START, end_at=END, timezone=TZ)
    th = decor.load_theme(fest, [("sticker", buf.getvalue())], None)
    assert len(th.stickers) == 1
    assert decor.sticker_organizer in decor.sticker_deck(th, "x")
