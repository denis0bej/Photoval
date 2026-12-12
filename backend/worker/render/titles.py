"""Animated title cards. Each chapter has its own style; cards cover only part of the screen and sit on a
freeze-frame of the chapter's first photo (dimmed while the card is on). When the card leaves, the photo is
released, and its first frame equals the next segment's first frame, so the card hands over without a cut.

Styles (all beat-aware: `beats` are the beat times inside the card, relative to its start):
- slab      intro: two angled colour slabs slam in from opposite sides with the festival name + dates
- ticket    "Before": a festival ticket drops in tilted, wiggles on the beats, flies off
- neon      "The Festival": neon letters typed on the beat, flicker, downbeat punch, glitch exit
- polaroid  "After": a polaroid of the chapter's first photo drops in, handwritten label, zooms away
- burst     outro: Photoval logo pops in over rotating rays and falling confetti
To add a style: write `_style(card, t)` returning the overlay-composited frame, register it in STYLES.
"""

import math
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from worker.render import fx

W, H = 1080, 1920
PINK = (255, 64, 160)  # RGB
VIOLET = (124, 58, 237)
CREAM = (255, 244, 224)
INK = (20, 12, 30)

FONTS = {
    "black": ["C:/Windows/Fonts/seguibl.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"],
    "bold": ["C:/Windows/Fonts/segoeuib.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"],
    "impact": ["C:/Windows/Fonts/impact.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"],
    "hand": [
        "C:/Windows/Fonts/segoeprb.ttf",
        "C:/Windows/Fonts/segoepr.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf",
    ],
}


@lru_cache(maxsize=64)
def font(size: int, family: str = "black") -> ImageFont.FreeTypeFont:
    for path in FONTS[family]:
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default(size=size)


# ---------- easing ----------


def _clamp(x: float) -> float:
    return min(1.0, max(0.0, x))


def ease_out_back(p: float, k: float = 1.7) -> float:
    p = _clamp(p) - 1
    return 1 + (k + 1) * p**3 + k * p**2


def ease_in_back(p: float, k: float = 1.7) -> float:
    p = _clamp(p)
    return (k + 1) * p**3 - k * p**2


def ease_out(p: float) -> float:
    return 1 - (1 - _clamp(p)) ** 3


def ease_in(p: float) -> float:
    return _clamp(p) ** 3


# ---------- sprites (RGBA numpy, BGR order + alpha) ----------


def _pil_to_sprite(img: Image.Image) -> np.ndarray:
    a = np.asarray(img.convert("RGBA"))
    return np.ascontiguousarray(a[:, :, [2, 1, 0, 3]])


def text_sprite(
    text: str,
    size: int,
    family: str = "black",
    fill=(255, 255, 255),
    stroke: int = 0,
    stroke_fill=INK,
    glow: tuple | None = None,
    glow_radius: int = 0,
    pad: int = 30,
) -> np.ndarray:
    f = font(size, family)
    box = ImageDraw.Draw(Image.new("L", (1, 1))).textbbox((0, 0), text, font=f, stroke_width=stroke)
    w, h = box[2] - box[0] + 2 * pad, box[3] - box[1] + 2 * pad
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pos = (pad - box[0], pad - box[1])
    if glow:
        g = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        ImageDraw.Draw(g).text(
            pos, text, font=f, fill=glow + (255,), stroke_width=stroke + 6, stroke_fill=glow + (255,)
        )
        g = g.filter(ImageFilter.GaussianBlur(glow_radius))
        img = Image.alpha_composite(img, g)
        img = Image.alpha_composite(img, g)  # twice = stronger halo
        d = ImageDraw.Draw(img)
    d.text(pos, text, font=f, fill=fill + (255,), stroke_width=stroke, stroke_fill=stroke_fill + (255,))
    return _pil_to_sprite(img)


def overlay(
    dst: np.ndarray,
    sprite: np.ndarray,
    cx: float,
    cy: float,
    scale: float = 1.0,
    angle: float = 0.0,
    alpha: float = 1.0,
) -> np.ndarray:
    """Alpha-composite `sprite` (BGRA) onto `dst` (BGR) at (cx, cy), scaled and rotated (degrees)."""
    if alpha <= 0.01 or scale <= 0.01:
        return dst
    sh, sw = sprite.shape[:2]
    m = cv2.getRotationMatrix2D((sw / 2, sh / 2), angle, scale)
    m[0, 2] += cx - sw / 2
    m[1, 2] += cy - sh / 2
    # only warp into the sprite's bounding box (cheap even for big frames)
    corners = np.array([[0, 0, 1], [sw, 0, 1], [0, sh, 1], [sw, sh, 1]], np.float32) @ m.T
    x0, y0 = np.floor(corners.min(0)).astype(int)
    x1, y1 = np.ceil(corners.max(0)).astype(int)
    x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, dst.shape[1]), min(y1, dst.shape[0])
    if x1 <= x0 or y1 <= y0:
        return dst
    m[0, 2] -= x0
    m[1, 2] -= y0
    warped = cv2.warpAffine(sprite, m, (x1 - x0, y1 - y0), flags=cv2.INTER_LINEAR, borderValue=(0, 0, 0, 0))
    a = warped[:, :, 3:4].astype(np.float32) / 255.0 * alpha
    roi = dst[y0:y1, x0:x1].astype(np.float32)
    dst = dst.copy()
    dst[y0:y1, x0:x1] = (roi * (1 - a) + warped[:, :, :3].astype(np.float32) * a).astype(np.uint8)
    return dst


def _blurred(frame: np.ndarray, blur: float) -> np.ndarray:
    small = cv2.resize(frame, (W // 4, H // 4), interpolation=cv2.INTER_AREA)
    small = cv2.GaussianBlur(small, (0, 0), max(0.5, blur / 4))
    return cv2.resize(small, (W, H), interpolation=cv2.INTER_LINEAR)


def backdrop(card: "Card", amount: float, blur: float = 0.0, blur_mix: float = 1.0) -> np.ndarray:
    """The card's freeze-frame, darkened by `amount` (0..1) and blurred: the blurred copy is computed once per
    card and cross-faded with the sharp one by `blur_mix`, so releasing the photo is cheap per frame."""
    out = card.bg
    if blur >= 1 and blur_mix > 0.01:
        soft = card.sprite(f"blur:{blur}", lambda: _blurred(card.bg, blur))
        out = soft if blur_mix >= 0.99 else cv2.addWeighted(card.bg, 1 - blur_mix, soft, blur_mix, 0)
    if amount > 0.01:
        out = cv2.convertScaleAbs(out, alpha=1 - amount)
    return out


# ---------- the card ----------


@dataclass
class Card:
    style: str
    text: str
    sub: str
    duration: float
    beats: list[float]  # beat times inside the card (relative), first one is 0
    bg: np.ndarray  # BGR freeze-frame (canvas size)
    seed: int = 0
    cache: dict = field(default_factory=dict)

    @property
    def beat(self) -> float:
        return self.beats[1] - self.beats[0] if len(self.beats) > 1 else self.duration / 4

    def since_beat(self, t: float) -> float:
        past = [b for b in self.beats if b <= t + 1e-6]
        return t - past[-1] if past else 99.0

    def beat_index(self, t: float) -> int:
        return max(0, sum(1 for b in self.beats if b <= t + 1e-6) - 1)

    def sprite(self, key: str, make):
        if key not in self.cache:
            self.cache[key] = make()
        return self.cache[key]

    def phases(self, t: float) -> tuple[float, float]:
        """(entry progress 0..1 over the first ~0.8 beat, exit progress 0..1 over the last ~0.75 beat)."""
        b = self.beat
        exit_end = (
            self.duration - 1.5 / 30
        )  # done one frame early: the last rendered frame is the clean photo
        exit_start = exit_end - 0.75 * b
        return _clamp(t / (0.8 * b)), _clamp((t - exit_start) / (exit_end - exit_start))


def _pulse(card: Card, t: float, amount: float = 0.04) -> float:
    """Scale bump on every beat."""
    return 1 + amount * math.exp(-card.since_beat(t) / 0.1)


# ---------- styles ----------


def _slab(card: Card, t: float) -> np.ndarray:
    pin, pout = card.phases(t)
    bg = backdrop(card, 0.45 * (1 - ease_in(pout)))

    def band(text, size, color, width, height, family, txt_color):
        def make():
            img = Image.new("RGBA", (width, height), color + (235,))
            g = Image.linear_gradient("L").rotate(90).resize((width, height))
            tint = Image.new("RGBA", (width, height), VIOLET + (235,))
            img = Image.composite(tint, img, g)
            d = ImageDraw.Draw(img)
            f = font(size, family)
            bx = d.textbbox((0, 0), text, font=f)
            d.text(
                ((width - (bx[2] - bx[0])) / 2 - bx[0], (height - (bx[3] - bx[1])) / 2 - bx[1]),
                text,
                font=f,
                fill=txt_color + (255,),
            )
            return _pil_to_sprite(img)

        return card.sprite(f"band:{text}", make)

    title = band(
        card.text.upper(), 120 if len(card.text) <= 12 else 84, PINK, 1500, 230, "black", (255, 255, 255)
    )
    sub = (
        band(card.sub.upper() or "PHOTOVAL", 46, (25, 18, 40), 1300, 110, "bold", (255, 230, 245))
        if card.sub
        else None
    )
    frame = bg
    s = _pulse(card, t, 0.025)
    # title slab: from the left; date slab: from the right, a beat-fraction later. Exit: keep going, fast.
    x_in = -900 + (W / 2 + 900) * ease_out_back(pin)
    x = x_in + (W + 900) * ease_in_back(pout, 1.2)
    frame = overlay(frame, title, x, H * 0.44, s, 8)
    if sub is not None:
        pin2 = _clamp((t - 0.12) / (0.8 * card.beat))
        x2 = W + 800 - (W / 2 + 800) * ease_out_back(pin2) - (W + 800) * ease_in_back(pout, 1.2)
        frame = overlay(frame, sub, x2, H * 0.44 + 190, s, 8)
    return frame


def _ticket_sprite(card: Card) -> np.ndarray:
    tw, th = 860, 440
    img = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, tw - 1, th - 1], 36, fill=CREAM + (255,))
    stub = tw - 200
    for y in range(24, th - 10, 34):  # perforation
        d.ellipse([stub - 6, y, stub + 6, y + 12], fill=(0, 0, 0, 0))
    for cx in (stub,):  # notches top and bottom
        d.ellipse([cx - 28, -28, cx + 28, 28], fill=(0, 0, 0, 0))
        d.ellipse([cx - 28, th - 28, cx + 28, th + 28], fill=(0, 0, 0, 0))
    d.rectangle([0, 0, tw, 70], fill=PINK + (255,))
    d.rounded_rectangle([0, 0, tw - 1, 90], 36, fill=None)
    f_small, f_big, f_stub = font(34, "bold"), font(150, "impact"), font(40, "impact")
    d.text(
        (40, 16), "ADMIT ONE  •  " + (card.sub or "PHOTOVAL").upper(), font=f_small, fill=(255, 255, 255, 255)
    )
    bx = d.textbbox((0, 0), card.text.upper(), font=f_big)
    d.text(
        ((stub - (bx[2] - bx[0])) / 2 - bx[0], 120 - bx[1] + (th - 120 - (bx[3] - bx[1])) / 2 - 20),
        card.text.upper(),
        font=f_big,
        fill=INK + (255,),
    )
    stub_img = Image.new("RGBA", (th, 200), (0, 0, 0, 0))
    ImageDraw.Draw(stub_img).text(
        (60, 60), "No. 0" + str(1000 + card.seed % 9000), font=f_stub, fill=PINK + (255,)
    )
    img.alpha_composite(stub_img.rotate(90, expand=True), (stub + 20, 0))
    # clip the notches out of the header band too
    mask = Image.new("L", (tw, th), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([0, 0, tw - 1, th - 1], 36, fill=255)
    for y in range(24, th - 10, 34):
        md.ellipse([stub - 6, y, stub + 6, y + 12], fill=0)
    md.ellipse([stub - 28, -28, stub + 28, 28], fill=0)
    md.ellipse([stub - 28, th - 28, stub + 28, th + 28], fill=0)
    img.putalpha(Image.fromarray(np.minimum(np.asarray(img.getchannel("A")), np.asarray(mask))))
    shadow = Image.new("RGBA", (tw + 80, th + 80), (0, 0, 0, 0))
    shadow.paste((0, 0, 0, 140), (40, 52), mask)
    shadow = shadow.filter(ImageFilter.GaussianBlur(16))
    shadow.alpha_composite(img, (40, 40))
    return _pil_to_sprite(shadow)


def _ticket(card: Card, t: float) -> np.ndarray:
    pin, pout = card.phases(t)
    bg = backdrop(card, 0.35 * (1 - ease_in(pout)), 6, 1 - ease_in(pout))
    spr = card.sprite("ticket", lambda: _ticket_sprite(card))
    y = -400 + (H * 0.42 + 400) * ease_out_back(pin, 1.4)
    angle = -20 + 14 * ease_out(pin)  # lands at -6°
    angle += (
        2.5 * math.sin(card.beat_index(t) * math.pi) * math.exp(-card.since_beat(t) / 0.15)
    )  # beat wiggle
    x = W / 2 + 1400 * ease_in_back(pout, 1.3)
    y -= 900 * ease_in_back(pout, 1.3)
    angle += 30 * ease_in(pout)
    return overlay(bg, spr, x, y, _pulse(card, t, 0.03), angle)


def _fit_size(text: str, family: str, max_w: float, start: int, stroke: int = 0) -> int:
    """Largest font size <= start whose rendered text is at most max_w px wide."""
    probe = ImageDraw.Draw(Image.new("L", (1, 1)))
    size = start
    while size > 40:
        bx = probe.textbbox((0, 0), text, font=font(size, family), stroke_width=stroke)
        if bx[2] - bx[0] <= max_w:
            break
        size -= 6
    return size


def _neon(card: Card, t: float) -> np.ndarray:
    pin, pout = card.phases(t)
    bg = backdrop(card, 0.62 * (1 - ease_in(pout)), 10, 1 - ease_in(pout))
    words = card.text.upper().split()
    small, big = (" ".join(words[:-1]), words[-1]) if len(words) > 1 else ("", words[0])
    # typewriter on the 8th notes, sped up if needed so the word is complete by beat 3 and can punch/hold
    step = min(card.beat / 2, 2 * card.beat / max(1, len(big)))
    n_big = min(len(big), int(t / step) + 1)
    frame = bg
    rng = np.random.default_rng(card.seed * 31 + int(t * 30))
    flicker = 1.0 if card.since_beat(t) > 0.08 or rng.random() > 0.5 else 0.35
    if small:
        spr_s = card.sprite(
            f"neon_s:{small}",
            lambda: text_sprite(small, 80, "bold", (255, 230, 245), glow=PINK, glow_radius=14),
        )
        frame = overlay(frame, spr_s, W / 2, H * 0.40, 1.0, 0, flicker * ease_out(pin * 2))
    size = card.sprite(f"neon_size:{big}", lambda: _fit_size(big, "black", 0.86 * W, 220, stroke=3))
    spr_b = card.sprite(
        f"neon_b:{big[:n_big]}",
        lambda: text_sprite(
            big[:n_big], size, "black", (255, 255, 255), stroke=3, stroke_fill=PINK, glow=PINK, glow_radius=26
        ),
    )
    is_down = card.beat_index(t) % 4 == 0
    punch = 1 + (0.10 if is_down else 0.03) * math.exp(-card.since_beat(t) / 0.1)
    # keep the typed text left-aligned to where the full word will sit
    full_w = card.sprite(
        f"neon_w:{big}", lambda: text_sprite(big, size, "black", stroke=3, glow=PINK, glow_radius=26).shape[1]
    )
    cx = W / 2 - (full_w - spr_b.shape[1]) / 2 * punch
    frame = overlay(frame, spr_b, cx, H * 0.48, punch, 0, flicker)
    if card.since_beat(t) < 0.1 and is_down:
        frame = fx._white(frame, 0.25 * (1 - card.since_beat(t) / 0.1))
    if pout > 0:  # glitch out
        frame = fx.glitch(frame, card.bg, 0.5 * pout + 0.25, 1.0, card.seed)
        if pout > 0.85:
            frame = card.bg
    return frame


def _polaroid_sprite(card: Card) -> np.ndarray:
    pw, ph, inset = 700, 830, 40
    photo_side = pw - 2 * inset
    # the chapter's first photo, center-cropped square from the freeze-frame
    y0 = (H - W) // 2
    sq = cv2.resize(card.bg[y0 : y0 + W], (photo_side, photo_side), interpolation=cv2.INTER_AREA)
    img = Image.new("RGBA", (pw, ph), (252, 250, 246, 255))
    img.paste(Image.fromarray(sq[:, :, ::-1]), (inset, inset))
    d = ImageDraw.Draw(img)
    f = font(92, "hand")
    bx = d.textbbox((0, 0), card.text, font=f)
    d.text(
        ((pw - (bx[2] - bx[0])) / 2 - bx[0], photo_side + inset + 20 - bx[1]),
        card.text,
        font=f,
        fill=INK + (255,),
    )
    out = Image.new("RGBA", (pw + 120, ph + 120), (0, 0, 0, 0))
    sh = Image.new("RGBA", (pw, ph), (0, 0, 0, 120))
    out.alpha_composite(sh, (70, 76))
    out = out.filter(ImageFilter.GaussianBlur(14))
    out.alpha_composite(img, (60, 60))
    tape = Image.new("RGBA", (220, 64), (255, 214, 230, 190)).rotate(-8, expand=True)
    out.alpha_composite(tape, ((pw + 120 - tape.width) // 2, 28))
    return _pil_to_sprite(out)


def _polaroid(card: Card, t: float) -> np.ndarray:
    pin, pout = card.phases(t)
    release = ease_in(pout)
    bg = backdrop(card, 0.4 * (1 - release), 18, 1 - release)
    spr = card.sprite("polaroid", lambda: _polaroid_sprite(card))
    y = H + 600 - (H / 2 + 600 + 40) * ease_out_back(pin, 1.2)
    angle = 18 - 14 * ease_out(pin)  # lands at 4°
    angle += 1.5 * math.sin(card.beat_index(t) * 2.1) * math.exp(-card.since_beat(t) / 0.15)
    scale = _pulse(card, t, 0.025) * (1 + 1.6 * release)
    return overlay(bg, spr, W / 2, y + 40 * release, scale, angle * (1 - release), 1 - release)


def _burst(card: Card, t: float) -> np.ndarray:
    pin, _ = card.phases(t)
    fade = min(0.5, 0.3 * card.duration)  # short cards (hype outro = 2 beats) need a shorter fade
    end_fade = _clamp((t - (card.duration - fade)) / fade)
    frame = backdrop(card, 0.55 + 0.45 * end_fade, 8)

    def rays():
        size = 2400
        img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        c = size / 2
        for i in range(24):
            a0, a1 = math.radians(i * 15), math.radians(i * 15 + 7.5)
            col = (PINK if i % 2 else VIOLET) + (70,)
            d.polygon(
                [
                    (c, c),
                    (c + c * math.cos(a0), c + c * math.sin(a0)),
                    (c + c * math.cos(a1), c + c * math.sin(a1)),
                ],
                fill=col,
            )
        return _pil_to_sprite(img)

    frame = overlay(
        frame, card.sprite("rays", rays), W / 2, H * 0.46, 1.0 * ease_out(pin), t * 25, 1 - end_fade
    )
    logo = card.sprite(
        "logo", lambda: text_sprite("Photoval", 190, "black", (255, 255, 255), glow=PINK, glow_radius=22)
    )
    frame = overlay(
        frame, logo, W / 2, H * 0.44, ease_out_back(pin, 2.2) * _pulse(card, t, 0.05), 0, 1 - end_fade
    )
    if card.sub:
        sub = card.sprite("burst_sub", lambda: text_sprite(card.sub, 54, "bold", (255, 230, 245)))
        frame = overlay(
            frame, sub, W / 2, H * 0.44 + 170, ease_out(_clamp((t - 0.15) / 0.4)), 0, 1 - end_fade
        )
    # confetti
    rng = np.random.default_rng(card.seed)
    n = 140
    x0, y0 = rng.uniform(0, W, n), rng.uniform(-H * 0.6, 0, n)
    vy, vx, spin = rng.uniform(500, 1100, n), rng.uniform(-120, 120, n), rng.uniform(-8, 8, n)
    cols = [(160, 64, 255), (237, 58, 124), (60, 220, 255), (255, 255, 255), (80, 255, 170)]
    out = frame.copy()
    for i in range(n):
        x, y = x0[i] + vx[i] * t, y0[i] + vy[i] * t
        if not (-20 < y < H + 20):
            continue
        a = spin[i] * t
        w, h = 14, 26 * abs(math.cos(a * 1.7)) + 4
        box = cv2.boxPoints(((float(x), float(y)), (w, h), math.degrees(a)))
        cv2.fillConvexPoly(out, box.astype(np.int32), cols[i % len(cols)], lineType=cv2.LINE_AA)
    return out if end_fade <= 0 else cv2.addWeighted(out, 1 - end_fade, np.zeros_like(out), end_fade, 0)


STYLES = {"slab": _slab, "ticket": _ticket, "neon": _neon, "polaroid": _polaroid, "burst": _burst}
CHAPTER_STYLES = {"pre": "ticket", "during": "neon", "post": "polaroid"}
# transition from the previous segment *into* each card style (fx.TRANSITIONS key or None)
STYLE_TRANSITION_IN = {
    "slab": None,
    "ticket": "whip",
    "neon": "glitch",
    "polaroid": "zoom_through",
    "burst": "flash",
}


def render(card: Card, t: float) -> np.ndarray:
    return STYLES.get(card.style, _slab)(card, t)
