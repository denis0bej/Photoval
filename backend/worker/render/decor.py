"""Festival look for the videos: a theme from the festival's logo, stickers baked into the photos, an
always-on border and soft coloured light sweeps.

- Stickers are part of the photo: drawn onto each photo's still once (`decorate_still`), so they move with
  the photo (punch-zoom, shake, transitions) and change from photo to photo. They never cover a face.
- The border is on every frame (`Decor.finish`): built-in wristband bands or the organizer's frame.
- Light sweeps are muted diagonal bands of the theme's accent colour drifting across every few bars.
Organizer stickers/frames come from `festival_assets` (uploaded in /admin), mixed into the built-in set.
"""

import io
import math
import random
from dataclasses import dataclass, field
from datetime import datetime
from zoneinfo import ZoneInfo

import cv2
import numpy as np
from PIL import Image, ImageDraw

from worker.render.titles import font

W, H = 1080, 1920
DEFAULT_PALETTE = [(160, 64, 255), (237, 58, 124), (60, 190, 255)]  # BGR: pink, violet, warm orange
BAND = 58  # border band height (px, canvas)
SWEEP_S = 1.6  # light sweep duration


# ---------- theme ----------


def _soften(bgr: np.ndarray, amount: float = 0.25) -> tuple[int, int, int]:
    """Pull a colour towards mid-grey so it's 'coloured, not too vibrant'."""
    c = bgr.astype(np.float32) * (1 - amount) + 128 * amount
    return tuple(int(v) for v in np.clip(c, 0, 255))


def palette_from_logo(rgba: Image.Image | None) -> list[tuple[int, int, int]]:
    """3 BGR theme colours: the most saturated dominant colours of the logo (k-means), softened."""
    if rgba is None:
        return [_soften(np.array(c)) for c in DEFAULT_PALETTE]
    small = rgba.convert("RGBA").resize((96, 96))
    px = np.asarray(small).reshape(-1, 4)
    px = px[px[:, 3] > 200][:, :3][:, ::-1].astype(np.float32)  # opaque pixels, BGR
    if len(px) < 30:
        return [_soften(np.array(c)) for c in DEFAULT_PALETTE]
    hsv = cv2.cvtColor(px.reshape(-1, 1, 3).astype(np.uint8), cv2.COLOR_BGR2HSV).reshape(-1, 3)
    colourful = px[(hsv[:, 1] > 60) & (hsv[:, 2] > 50)]
    if len(colourful) < 30:  # grey/black/white logo: keep the Photoval palette
        return [_soften(np.array(c)) for c in DEFAULT_PALETTE]
    k = min(4, len(colourful) // 10)
    _, labels, centers = cv2.kmeans(
        colourful,
        k,
        None,
        (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 20, 1.0),
        3,
        cv2.KMEANS_PP_CENTERS,
    )
    counts = np.bincount(labels.ravel(), minlength=k)
    order = np.argsort(-counts)
    cols = [_soften(centers[i]) for i in order]
    while len(cols) < 3:
        cols.append(_soften(np.array(DEFAULT_PALETTE[len(cols)])))
    return cols[:3]


@dataclass
class Theme:
    name: str
    year: int
    start: datetime
    end: datetime
    tz: str
    palette: list[tuple[int, int, int]]  # BGR: primary, secondary, accent
    logo: Image.Image | None = None  # RGBA
    stickers: list[Image.Image] = field(default_factory=list)  # organizer RGBA stickers
    frame: np.ndarray | None = None  # organizer BGRA border, canvas size

    @property
    def hashtag(self) -> str:
        return (
            "#"
            + "".join(w[:1].upper() + w[1:] for w in self.name.split())
            + ("" if str(self.year) in self.name else str(self.year))
        )

    def rgb(self, i: int) -> tuple[int, int, int]:
        b, g, r = self.palette[i % len(self.palette)]
        return (r, g, b)

    def day_label(self, taken_at: datetime | None) -> tuple[str, str]:
        """('DAY 2', '23:40') during the festival; ('PRE-PARTY', ...) before; ('THE DAY AFTER', ...) after."""
        if taken_at is None:
            return ("FESTIVAL", "")
        tz = ZoneInfo(self.tz)
        local, start, end = taken_at.astimezone(tz), self.start.astimezone(tz), self.end.astimezone(tz)
        clock = local.strftime("%H:%M")
        if local < start:
            days = (start.date() - local.date()).days
            return ("PRE-PARTY" if days <= 1 else f"{days} DAYS TO GO", clock)
        if local > end:
            return ("THE DAY AFTER" if (local.date() - end.date()).days <= 1 else "AFTERGLOW", clock)
        # festival nights run past midnight: before 6 am still counts as the previous day
        day = (local.date() - start.date()).days + (
            0 if local.hour >= 6 or local.date() == start.date() else -1
        )
        return (f"DAY {max(1, day + 1)}", clock)


def load_theme(festival, assets: list[tuple[str, bytes]], logo_bytes: bytes | None) -> Theme:
    logo = None
    if logo_bytes:
        try:
            logo = Image.open(io.BytesIO(logo_bytes)).convert("RGBA")
        except Exception:  # noqa: BLE001 - a broken logo must not break the video
            logo = None
    theme = Theme(
        festival.name,
        festival.start_at.year,
        festival.start_at,
        festival.end_at,
        festival.timezone,
        palette_from_logo(logo),
        logo,
    )
    for kind, data in assets:
        try:
            img = Image.open(io.BytesIO(data)).convert("RGBA")
        except Exception:  # noqa: BLE001
            continue
        if kind == "frame":
            theme.frame = np.ascontiguousarray(np.asarray(img.resize((W, H)))[:, :, [2, 1, 0, 3]])
        else:
            theme.stickers.append(img)
    return theme


# ---------- stickers (RGBA PIL images, before the die-cut edge) ----------


def _die_cut(img: Image.Image, edge: int = 9) -> Image.Image:
    """White sticker edge + soft shadow around any RGBA shape."""
    pad = edge * 3
    size = (img.width + 2 * pad, img.height + 2 * pad)
    alpha = np.zeros((size[1], size[0]), np.uint8)
    alpha[pad : pad + img.height, pad : pad + img.width] = np.asarray(img.getchannel("A"))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (edge * 2 + 1, edge * 2 + 1))
    outline = cv2.dilate(alpha, kernel)  # (OpenCV: ~50x faster than PIL's MaxFilter)
    shadow = cv2.GaussianBlur(outline, (0, 0), edge / 2)
    out = Image.new("RGBA", size, (0, 0, 0, 0))
    out.paste(
        (0, 0, 0, 110), (4, 8), Image.fromarray((shadow.astype(np.uint16) * 110 // 255).astype(np.uint8))
    )
    out.paste((255, 255, 255, 255), (0, 0), Image.fromarray(outline))
    out.alpha_composite(img, (pad, pad))
    return out


def _text_w(d: ImageDraw.ImageDraw, text: str, f) -> int:
    b = d.textbbox((0, 0), text, font=f)
    return b[2] - b[0]


def sticker_logo(theme: Theme, ctx: dict) -> Image.Image | None:
    if theme.logo is None:
        return None
    logo = theme.logo.copy()
    logo.thumbnail((300, 300), Image.Resampling.LANCZOS)
    return logo


def sticker_hashtag(theme: Theme, ctx: dict) -> Image.Image:
    f = font(54, "black")
    d = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    w = _text_w(d, theme.hashtag, f) + 60
    img = Image.new("RGBA", (w, 100), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, w - 1, 99], 26, fill=theme.rgb(0) + (255,))
    d.text((30, 16), theme.hashtag, font=f, fill=(255, 255, 255, 255))
    return img


def sticker_day_stamp(theme: Theme, ctx: dict) -> Image.Image:
    """Rubber-stamp circle: 'DAY 2' + the time the photo was taken."""
    label, clock = theme.day_label(ctx.get("taken_at"))
    size = 260
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    ink = theme.rgb(1) + (235,)
    d.ellipse([6, 6, size - 6, size - 6], outline=ink, width=10)
    d.ellipse([26, 26, size - 26, size - 26], outline=ink, width=4)
    fl = font(58 if len(label) <= 6 else 34, "impact")
    d.text(((size - _text_w(d, label, fl)) / 2, size / 2 - 52), label, font=fl, fill=ink)
    fs = font(30, "bold")
    sub = (clock + " · " if clock else "") + theme.name.upper()[:14]
    d.text(((size - _text_w(d, sub, fs)) / 2, size / 2 + 22), sub, font=fs, fill=ink)
    return img


def sticker_ticket(theme: Theme, ctx: dict) -> Image.Image:
    w, h = 340, 150
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, w - 1, h - 1], 18, fill=(255, 244, 224, 255))
    d.rectangle([0, 0, w, 36], fill=theme.rgb(0) + (255,))
    for y in range(44, h - 8, 16):
        d.ellipse([w - 78, y, w - 70, y + 8], fill=(0, 0, 0, 0))
    d.text((16, 4), "ADMIT ONE", font=font(26, "bold"), fill=(255, 255, 255, 255))
    name = theme.name.upper()
    d.text((16, 56), name[:12], font=font(44 if len(name) <= 9 else 32, "impact"), fill=(20, 12, 30, 255))
    d.text((w - 62, 58), str(theme.year)[-2:], font=font(44, "impact"), fill=theme.rgb(1) + (255,))
    return img


def sticker_wristband(theme: Theme, ctx: dict) -> Image.Image:
    w, h = 520, 84
    img = Image.new("RGBA", (w, h), theme.rgb(0) + (255,))
    d = ImageDraw.Draw(img)
    for x in range(0, w, 14):  # woven fabric stripes
        d.line([x, 0, x, h], fill=theme.rgb(1) + (70,), width=3)
    d.rectangle([0, 0, w, 8], fill=theme.rgb(2) + (255,))
    d.rectangle([0, h - 8, w, h], fill=theme.rgb(2) + (255,))
    text = f"{theme.name.upper()} {theme.year} • "
    f = font(34, "black")
    x = 10
    while x < w:
        d.text((x, 20), text, font=f, fill=(255, 255, 255, 235))
        x += _text_w(d, text, f) + 8
    d.rectangle([w - 46, 18, w - 18, h - 18], fill=(210, 210, 215, 255))  # the plastic clip
    return img


def sticker_sparkles(theme: Theme, ctx: dict) -> Image.Image:
    size = 230
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    rng = random.Random(ctx.get("seed", 0))
    for cx, cy, r, col in [
        (115, 115, 95, (255, 255, 255)),
        (40, 50, 34, theme.rgb(2)),
        (185, 185, 40, theme.rgb(0)),
    ]:
        r = r * rng.uniform(0.85, 1.1)
        pts = []
        for k in range(8):
            ang = k * math.pi / 4
            rad = r if k % 2 == 0 else r * 0.28
            pts.append((cx + rad * math.cos(ang), cy + rad * math.sin(ang)))
        d.polygon(pts, fill=col + (255,))
    return img


def sticker_organizer(theme: Theme, ctx: dict) -> Image.Image | None:
    if not theme.stickers:
        return None
    img = theme.stickers[ctx.get("seed", 0) % len(theme.stickers)].copy()
    img.thumbnail((320, 320), Image.Resampling.LANCZOS)
    return img


BUILTIN = [
    sticker_hashtag,
    sticker_day_stamp,
    sticker_logo,
    sticker_ticket,
    sticker_wristband,
    sticker_sparkles,
]


def sticker_deck(theme: Theme, seed: str) -> list:
    """The order stickers are handed out in: shuffled per video, organizer stickers mixed in (more often)."""
    deck = [s for s in BUILTIN if s is not sticker_logo or theme.logo is not None]
    if theme.stickers:
        deck += [sticker_organizer] * min(4, 2 * len(theme.stickers))
    random.Random(seed).shuffle(deck)
    return deck


def lower_third(theme: Theme, taken_at: datetime | None) -> Image.Image:
    label, clock = theme.day_label(taken_at)
    text = " · ".join(x for x in (theme.name.upper(), label, clock) if x)
    f = font(36, "bold")
    d = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    w = _text_w(d, text, f) + 70
    img = Image.new("RGBA", (w, 70), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, w - 1, 69], 18, fill=(12, 8, 20, 170))
    d.rectangle([14, 16, 20, 54], fill=theme.rgb(0) + (255,))
    d.text((38, 13), text, font=f, fill=(255, 255, 255, 245))
    return img


# ---------- placing stickers on a still ----------


def _paste(still: np.ndarray, img: Image.Image, x: int, y: int) -> None:
    """Alpha-composite RGBA `img` onto BGR `still` in place, top-left at (x, y), clipped."""
    arr = np.asarray(img)
    h, w = arr.shape[:2]
    x0, y0, x1, y1 = max(x, 0), max(y, 0), min(x + w, still.shape[1]), min(y + h, still.shape[0])
    if x1 <= x0 or y1 <= y0:
        return
    part = arr[y0 - y : y1 - y, x0 - x : x1 - x]
    a = part[:, :, 3:4].astype(np.float32) / 255.0
    roi = still[y0:y1, x0:x1].astype(np.float32)
    still[y0:y1, x0:x1] = (roi * (1 - a) + part[:, :, 2::-1].astype(np.float32) * a).astype(np.uint8)


def _overlap(a: tuple, b: tuple) -> float:
    x0, y0 = max(a[0], b[0]), max(a[1], b[1])
    x1, y1 = min(a[2], b[2]), min(a[3], b[3])
    return max(0.0, x1 - x0) * max(0.0, y1 - y0)


def place(
    size: tuple[int, int], photo: tuple, faces: list[tuple], rng: random.Random, avoid: list[tuple] = ()
):
    """Top-left (x, y) for a sticker of `size` inside the photo rect, avoiding faces (and `avoid` rects).
    Picks among the spots with the least face overlap (ideally none), with a little randomness."""
    sw, sh = size
    px, py, pw, ph = photo
    inset = 0.04 * min(pw, ph)
    spots = []
    for fx in (0.0, 0.5, 1.0):
        for fy in (0.0, 0.35, 0.7, 1.0):
            x = px + inset + (pw - sw - 2 * inset) * fx
            y = py + inset + (ph - sh - 2 * inset) * fy
            rect = (x, y, x + sw, y + sh)
            grown = [
                (
                    f[0] - 0.1 * (f[2] - f[0]),
                    f[1] - 0.1 * (f[3] - f[1]),
                    f[2] + 0.1 * (f[2] - f[0]),
                    f[3] + 0.1 * (f[3] - f[1]),
                )
                for f in faces
            ]
            cost = sum(_overlap(rect, g) for g in grown) + 0.5 * sum(_overlap(rect, a) for a in avoid)
            spots.append((cost, rng.random(), int(x), int(y)))
    spots.sort()
    best = [s for s in spots if s[0] <= spots[0][0] + 1e-6]
    _, _, x, y = rng.choice(best)
    return x, y


def decorate_still(
    still: np.ndarray,
    photo: tuple,
    faces: list[tuple],
    theme: Theme,
    sticker_fn,
    taken_at: datetime | None,
    seed: int,
    with_lower_third: bool,
) -> np.ndarray:
    """Bake one sticker (and maybe a lower third) into a photo's still. `photo` = (x, y, w, h) of the visible
    photo inside the still; `faces` = face rects (x1, y1, x2, y2) in still pixels."""
    out = still.copy()
    rng = random.Random(seed)
    scale = still.shape[1] / W  # stills are STILL_SCALE x the canvas
    used: list[tuple] = []
    if with_lower_third:
        lt = lower_third(theme, taken_at)
        lt = lt.resize((int(lt.width * scale), int(lt.height * scale)), Image.Resampling.LANCZOS)
        px, py, pw, ph = photo
        x = int(px + 0.05 * pw)
        y = int(py + ph - lt.height - 0.05 * ph)
        rect = (x, y, x + lt.width, y + lt.height)
        if any(_overlap(rect, f) for f in faces):  # a face at the bottom: put it at the top instead
            y = int(py + 0.05 * ph)
            rect = (x, y, x + lt.width, y + lt.height)
        if not any(_overlap(rect, f) for f in faces):
            _paste(out, lt, x, y)
            used.append(rect)
    img = sticker_fn(theme, {"taken_at": taken_at, "seed": seed})
    if img is None:
        return out
    img = img.rotate(rng.uniform(-12, 12), expand=True, resample=Image.Resampling.BICUBIC)
    img = _die_cut(img)
    target_w = min(photo[2] * rng.uniform(0.26, 0.34), img.width * scale)  # never upscale small stickers
    k = target_w / img.width
    img = img.resize((max(1, int(img.width * k)), max(1, int(img.height * k))), Image.Resampling.LANCZOS)
    x, y = place((img.width, img.height), photo, faces, rng, used)
    _paste(out, img, x, y)
    return out


# ---------- border + light sweeps (every frame) ----------


def _premult(bgra: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(colour * alpha, 1 - alpha) as uint8 3-channel arrays, for fast cv2 blends."""
    a = bgra[:, :, 3:4].astype(np.float32) / 255.0
    fg = (bgra[:, :, :3].astype(np.float32) * a).astype(np.uint8)
    inv = np.repeat(((1 - a) * 255).astype(np.uint8), 3, axis=2)
    return fg, inv


def _blend(frame: np.ndarray, region: tuple, fg: np.ndarray, inv: np.ndarray) -> None:
    y0, y1, x0, x1 = region
    roi = frame[y0:y1, x0:x1]
    frame[y0:y1, x0:x1] = cv2.add(cv2.multiply(roi, inv, scale=1 / 255), fg)


def builtin_border(theme: Theme) -> np.ndarray:
    """BGRA canvas-size border: woven wristband bands top/bottom with the festival name, thin side rails."""
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    grad = np.linspace(0, 1, W)[:, None]
    c0, c1 = np.array(theme.rgb(0), np.float32), np.array(theme.rgb(1), np.float32)
    row = (c0 * (1 - grad) + c1 * grad).astype(np.uint8)  # W x 3
    band = Image.fromarray(np.repeat(row[None], BAND, axis=0), "RGB").convert("RGBA")
    bd = ImageDraw.Draw(band)
    for x in range(0, W, 12):
        bd.line([x, 0, x, BAND], fill=(255, 255, 255, 22), width=2)
    bd.rectangle([0, 0, W, 4], fill=theme.rgb(2) + (255,))
    bd.rectangle([0, BAND - 4, W, BAND], fill=theme.rgb(2) + (255,))
    f = font(28, "black")
    text = f"{theme.name.upper()} {theme.year}  •  {theme.hashtag.upper()}  •  "
    x = 18
    while x < W:
        bd.text((x, 12), text, font=f, fill=(255, 255, 255, 220))
        x += _text_w(bd, text, f)
    band.putalpha(225)
    img.alpha_composite(band, (0, 0))
    img.alpha_composite(band.transpose(Image.Transpose.ROTATE_180), (0, H - BAND))
    side = theme.rgb(0) + (170,)
    d.rectangle([0, BAND, 5, H - BAND], fill=side)
    d.rectangle([W - 6, BAND, W, H - BAND], fill=side)
    return np.ascontiguousarray(np.asarray(img)[:, :, [2, 1, 0, 3]])


def _border_regions(bgra: np.ndarray) -> list[tuple[int, int, int, int]]:
    """Edge strips that contain all non-transparent border pixels (the transparent middle is skipped)."""
    a = bgra[:, :, 3] > 0
    if not a.any():
        return []
    mid_rows = [r for r in range(H // 4, 3 * H // 4) if not a[r, W // 4 : 3 * W // 4].any()]
    mid_cols = [c for c in range(W // 4, 3 * W // 4) if not a[H // 4 : 3 * H // 4, c].any()]
    if not mid_rows or not mid_cols:
        return [(0, H, 0, W)]
    # transparent window: grow from the centre while rows/cols in the middle stay empty
    top = H // 2
    while top > 0 and not a[top - 1, W // 4 : 3 * W // 4].any():
        top -= 1
    bottom = H // 2
    while bottom < H and not a[bottom, W // 4 : 3 * W // 4].any():
        bottom += 1
    left = W // 2
    while left > 0 and not a[top:bottom, left - 1].any():
        left -= 1
    right = W // 2
    while right < W and not a[top:bottom, right].any():
        right += 1
    regions = [(0, top, 0, W), (bottom, H, 0, W), (top, bottom, 0, left), (top, bottom, right, W)]
    return [r for r in regions if r[1] > r[0] and r[3] > r[2]]


def sweep_strip(theme: Theme, strength: float = 0.17) -> np.ndarray:
    """Soft diagonal light band (additive), 3*W wide, in the muted accent colour; slid across per frame."""
    width = 3 * W
    x = np.arange(width, dtype=np.float32)[None, :]
    y = np.arange(H, dtype=np.float32)[:, None]
    centre = 1.5 * W + (y - H / 2) * math.tan(math.radians(22))
    prof = np.exp(-(((x - centre) / 150.0) ** 2))  # gaussian band, ~300 px wide
    col = np.array(theme.palette[2], np.float32) * 0.6 + 255 * 0.4
    return np.clip(prof[:, :, None] * col[None, None, :] * strength, 0, 255).astype(np.uint8)


@dataclass
class Decor:
    """Per-frame finish: light sweeps under the border, border on top. Built once per render."""

    theme: Theme
    sweeps: list[float]  # sweep start times (s)
    fps: int = 30
    _border: tuple | None = None
    _regions: list = field(default_factory=list)
    _strip: np.ndarray | None = None

    def __post_init__(self):
        bgra = self.theme.frame if self.theme.frame is not None else builtin_border(self.theme)
        self._regions = _border_regions(bgra)
        self._border = [
            (r, *_premult(np.ascontiguousarray(bgra[r[0] : r[1], r[2] : r[3]]))) for r in self._regions
        ]
        self._strip = sweep_strip(self.theme)

    def finish(self, frame: np.ndarray, fi: int) -> np.ndarray:
        t = fi / self.fps
        for s in self.sweeps:
            if s <= t < s + SWEEP_S:
                p = (t - s) / SWEEP_S
                eased = 0.5 - 0.5 * math.cos(math.pi * p)
                x0 = int(2 * W * (1 - eased))  # band travels left -> right
                fade = math.sin(math.pi * p)  # in and out softly
                band = self._strip[:, x0 : x0 + W]
                frame = cv2.addWeighted(frame, 1.0, band, fade, 0)  # one fused, saturating op
                break
        if not frame.flags.c_contiguous:
            frame = np.ascontiguousarray(frame)
        for region, fg, inv in self._border:
            _blend(frame, region, fg, inv)
        return frame
