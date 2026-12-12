"""Beat-driven visual effects (issue #21). Pure functions on BGR uint8 frames of the canvas size.

- Transitions blend the outgoing frame `a` into the incoming frame `b`; `p` runs 0→1 across a short window
  *centered on the cut*, so the visual hit (p = 0.5) lands exactly on the beat.
- Beat effects modify a single frame; `e` is the already-enveloped intensity (0..1) at this frame.
To add one: write the function, register it in TRANSITIONS / EFFECTS, and let timeline.py pick it.
"""

import math
from functools import lru_cache

import cv2
import numpy as np

# ---------- helpers ----------


def _ease(p: float) -> float:
    return 0.5 - 0.5 * math.cos(math.pi * min(1.0, max(0.0, p)))


def _scale(frame: np.ndarray, z: float, cx: float = 0.5, cy: float = 0.5) -> np.ndarray:
    """Zoom by z around (cx, cy) in normalized coords, keeping the canvas size."""
    h, w = frame.shape[:2]
    px, py = cx * w, cy * h
    m = np.array([[z, 0, px - z * px], [0, z, py - z * py]], dtype=np.float32)
    return cv2.warpAffine(frame, m, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)


def _shift(frame: np.ndarray, dx: float, dy: float = 0.0) -> np.ndarray:
    h, w = frame.shape[:2]
    m = np.array([[1, 0, dx], [0, 1, dy]], dtype=np.float32)
    return cv2.warpAffine(frame, m, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)


def _hblur(frame: np.ndarray, k: int) -> np.ndarray:
    return cv2.blur(frame, (k, 1)) if k > 1 else frame


def _white(frame: np.ndarray, a: float) -> np.ndarray:
    if a <= 0:
        return frame
    return cv2.addWeighted(frame, 1 - a, np.full_like(frame, 255), a, 0)


def _rgb_split(frame: np.ndarray, px: int) -> np.ndarray:
    if px <= 0:
        return frame
    out = frame.copy()
    out[:, px:, 2] = frame[:, :-px, 2]  # red → right
    out[:, :-px, 0] = frame[:, px:, 0]  # blue → left
    return out


@lru_cache(maxsize=4)
def _vignette_mask(h: int, w: int) -> np.ndarray:
    y, x = np.ogrid[:h, :w]
    d = np.sqrt(((x - w / 2) / (w / 2)) ** 2 + ((y - h / 2) / (h / 2)) ** 2) / math.sqrt(2)
    return np.clip(1 - d**2, 0, 1).astype(np.float32)[..., None]


# ---------- transitions: (a, b, p, strength, seed) -> frame ----------


def crossfade(a, b, p, s, seed):
    return cv2.addWeighted(a, 1 - _ease(p), b, _ease(p), 0)


def flash(a, b, p, s, seed):
    """Hard cut on the beat, hidden under a white flash that peaks at the cut."""
    base = a if p < 0.5 else b
    return _white(base, (1 - abs(2 * p - 1)) ** 1.5 * (0.55 + 0.4 * s))


def whip(a, b, p, s, seed):
    """Whip-pan: a and b sit side by side and the camera slides from a to b; motion blur peaks at the cut."""
    w = a.shape[1]
    strip = np.concatenate([a, b] if seed % 2 == 0 else [b, a], axis=1)  # alternate direction
    off = int(round(_ease(p) * w))
    x = off if seed % 2 == 0 else w - off
    out = np.ascontiguousarray(strip[:, x : x + w])
    k = int(1 + (40 + 80 * s) * math.sin(math.pi * p))
    return _hblur(out, k)


def zoom_through(a, b, p, s, seed):
    """Punch into a, then pull out of b: the 'drop' transition."""
    zmax = 1.0 + 0.5 + 0.4 * s
    if p < 0.5:
        q = _ease(p * 2)
        out = _scale(a, 1 + (zmax - 1) * q)
    else:
        q = _ease((p - 0.5) * 2)
        out = _scale(b, zmax - (zmax - 1) * q)
    k = int(1 + 25 * math.sin(math.pi * p))
    out = cv2.blur(out, (k, k)) if k > 1 else out
    return _white(out, 0.35 * (1 - abs(2 * p - 1)) ** 3)


def glitch(a, b, p, s, seed):
    """RGB split + horizontal slice jitter around the cut."""
    base = a if p < 0.5 else b
    e = 1 - abs(2 * p - 1)
    out = _rgb_split(base, int((8 + 22 * s) * e))
    rng = np.random.default_rng(seed * 1000 + int(p * 100))
    h, w = out.shape[:2]
    for _ in range(int(3 + 6 * e)):
        y0 = int(rng.integers(0, h - 40))
        hh = int(rng.integers(10, 80))
        dx = int(rng.integers(-60, 60) * e)
        out[y0 : y0 + hh] = np.roll(out[y0 : y0 + hh], dx, axis=1)
    return out


TRANSITIONS = {
    "crossfade": crossfade,
    "flash": flash,
    "whip": whip,
    "zoom_through": zoom_through,
    "glitch": glitch,
}
# window length in frames (centered on the cut)
TRANSITION_FRAMES = {"crossfade": 10, "flash": 6, "whip": 8, "zoom_through": 12, "glitch": 6}


# ---------- beat effects: (frame, e, seed, dt) -> frame; dt = seconds since the beat ----------


def zoom_pulse(f, e, seed, dt=0.0):
    return _scale(f, 1 + 0.07 * e)


def exposure_pulse(f, e, seed, dt=0.0):
    return cv2.convertScaleAbs(f, alpha=1 + 0.35 * e, beta=18 * e)


def shake(f, e, seed, dt=0.0):
    """Camera shake that oscillates while it decays (e carries the exp decay); dt = time since the beat.
    Two different frequencies on x and y so it doesn't move in a straight line."""
    dx = 16 * e * math.sin(45 * dt)
    dy = 16 * e * math.cos(38 * dt)
    return _shift(_scale(f, 1 + 0.03 * e), dx, dy)  # tiny zoom hides the moved edge


def rgb_split(f, e, seed, dt=0.0):
    return _rgb_split(f, int(14 * e))


def vignette_pulse(f, e, seed, dt=0.0):
    mask = _vignette_mask(*f.shape[:2])
    return (f.astype(np.float32) * (1 - 0.6 * e + 0.6 * e * mask)).astype(np.uint8)


EFFECTS = {
    "zoom_pulse": zoom_pulse,
    "exposure": exposure_pulse,
    "shake": shake,
    "rgb_split": rgb_split,
    "vignette": vignette_pulse,
}

EFFECT_DECAY_S = 0.13  # intensity falls to 1/e after this long
EFFECT_LEN_S = 0.40


def envelope(dt: float, strength: float) -> float:
    """Intensity of a beat effect dt seconds after its beat (0 before the beat and after EFFECT_LEN_S)."""
    if dt < 0 or dt > EFFECT_LEN_S:
        return 0.0
    return strength * math.exp(-dt / EFFECT_DECAY_S)
