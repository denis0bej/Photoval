"""Frame-accurate video composer. Frames are generated in Python (subpixel warpAffine Ken Burns,
punch-zoom, flashes, fades) and piped into a single ffmpeg (NVENC) process with the music.
Output: 1080×1920 @ 30fps H.264 + AAC."""

import logging
import math
import subprocess
import tempfile
from collections.abc import Callable, Iterator
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from worker import ffmpeg_tools as ff
from worker.render import fx, titles
from worker.render.timeline import Segment, Timeline

log = logging.getLogger(__name__)

W, H, FPS = 1080, 1920, 30
STILL_SCALE = 1.25  # stills are composed larger than the canvas so zooming stays sharp
ACCENT = (255, 64, 160)  # RGB, festival pink

FONT_CANDIDATES = [
    "C:/Windows/Fonts/seguibl.ttf",  # Segoe UI Black
    "C:/Windows/Fonts/segoeuib.ttf",
    "C:/Windows/Fonts/arialbd.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
]


@lru_cache(maxsize=16)
def font(size: int) -> ImageFont.FreeTypeFont:
    for path in FONT_CANDIDATES:
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default(size=size)


# ---------- composition ----------


# Wide photos are trimmed towards 9:16 before going on the blurred background (decision: "blur, but crop a
# bit"): photos with faces to 0.7 (every face is always kept), scenery/stage shots more gently to 0.85.
FACE_CROP_ASPECT = 0.7
NO_FACE_CROP_ASPECT = 0.85


def smart_crop_box(
    iw: int, ih: int, face_boxes: list[list[float]] | None, target: float
) -> tuple[int, int, int, int]:
    """Crop window (x, y, w, h) that makes a landscape photo use more of a 9:16 frame.
    Keeps every detected face (+10% margin), centered on the faces; never narrower than `target`."""
    aspect = iw / ih
    want = FACE_CROP_ASPECT if face_boxes else NO_FACE_CROP_ASPECT
    want = max(want, target)
    if aspect <= want:  # already narrow enough: nothing to trim
        return 0, 0, iw, ih
    cw = ih * want
    cx = iw / 2
    if face_boxes:
        fx1 = min(b[0] for b in face_boxes) * iw
        fx2 = max(b[2] for b in face_boxes) * iw
        cw = max(cw, (fx2 - fx1) * 1.1)  # widen until all faces fit
        cx = (fx1 + fx2) / 2
    cw = min(iw, cw)
    x = int(round(min(max(cx - cw / 2, 0), iw - cw)))
    return x, 0, int(round(cw)), ih


def _layout(
    iw: int, ih: int, out_w: int, out_h: int, face_boxes: list[list[float]] | None, smart: bool
) -> tuple[tuple[int, int, int, int], bool, float, int, int]:
    """How an image maps onto the canvas: (crop box, cover?, scale, x offset, y offset).
    Cover = near-9:16 images fill the canvas; otherwise contain on a blurred copy."""
    crop = smart_crop_box(iw, ih, face_boxes, out_w / out_h) if smart else (0, 0, iw, ih)
    _, _, cw, ch = crop
    target, aspect = out_w / out_h, cw / ch
    cover = abs(aspect - target) / target < 0.18
    if cover and smart and face_boxes:
        offsets = _face_cover_offsets(iw, ih, out_w, out_h, crop, face_boxes)
        if offsets is not None:
            s, ox, oy = offsets
            return crop, True, s, ox, oy
        cover = False  # the faces can't all fit a 9:16 window: show the whole photo on the blurred background
    s = max(out_w / cw, out_h / ch) if cover else min(out_w / cw, out_h / ch)
    fw, fh = (math.ceil(cw * s), math.ceil(ch * s)) if cover else (int(cw * s), int(ch * s))
    return crop, cover, s, (out_w - fw) // 2, (out_h - fh) // 2


def _face_cover_offsets(
    iw: int, ih: int, out_w: int, out_h: int, crop: tuple[int, int, int, int], face_boxes: list[list[float]]
) -> tuple[float, int, int] | None:
    """Cover crop centred on the size-weighted face centre (clamped to the image) instead of the image centre.
    None if the faces (with a small margin) don't all fit inside the 9:16 window."""
    x, y, cw, ch = crop
    s = max(out_w / cw, out_h / ch)
    fw, fh = math.ceil(cw * s), math.ceil(ch * s)

    def px(v: float, size: int, off: int) -> float:  # normalized image coord -> scaled crop pixels
        return (v * size - off) * s

    wts = [max(1e-6, (b[2] - b[0]) * (b[3] - b[1])) for b in face_boxes]
    cx = sum(px((b[0] + b[2]) / 2, iw, x) * w for b, w in zip(face_boxes, wts, strict=True)) / sum(wts)
    cy = sum(px((b[1] + b[3]) / 2, ih, y) * w for b, w in zip(face_boxes, wts, strict=True)) / sum(wts)
    ox = int(round(min(0, max(out_w - fw, out_w / 2 - cx))))
    oy = int(round(min(0, max(out_h - fh, out_h / 2 - cy))))
    margin = 0.03 * out_w
    for b in face_boxes:
        if px(b[0], iw, x) + ox < -margin or px(b[2], iw, x) + ox > out_w + margin:
            return None
        if px(b[1], ih, y) + oy < -margin or px(b[3], ih, y) + oy > out_h + margin:
            return None
    return s, ox, oy


def compose(
    img_bgr: np.ndarray,
    out_w: int,
    out_h: int,
    face_boxes: list[list[float]] | None = None,
    smart: bool = False,
) -> np.ndarray:
    """Fill a 9:16 frame: near-9:16 images are cover-cropped, others sit on a blurred, darkened copy.
    smart=True (photos) first trims wide photos around their faces so they fill more of the frame."""
    ih, iw = img_bgr.shape[:2]
    (x, y, cw, ch), cover, s, ox, oy = _layout(iw, ih, out_w, out_h, face_boxes, smart)
    fg_src = img_bgr[y : y + ch, x : x + cw]
    if cover:
        r = cv2.resize(fg_src, (math.ceil(cw * s), math.ceil(ch * s)), interpolation=cv2.INTER_AREA)
        return np.ascontiguousarray(r[-oy : -oy + out_h, -ox : -ox + out_w])
    return _on_blurred(fg_src, img_bgr, out_w, out_h)


def _on_blurred(fg_src: np.ndarray, bg_src: np.ndarray, out_w: int, out_h: int) -> np.ndarray:
    """fg_src contained (fit) over a blurred, darkened, cover-scaled copy of bg_src."""
    ih, iw = bg_src.shape[:2]
    # background: cover, tiny, blurred, darkened (cheap enough for video frames)
    sb = max(out_w / iw, out_h / ih) / 8
    small = cv2.resize(bg_src, (max(1, int(iw * sb)), max(1, int(ih * sb))), interpolation=cv2.INTER_AREA)
    small = cv2.GaussianBlur(small, (0, 0), 6)
    bg = cv2.resize(small, (math.ceil(iw * sb * 8), math.ceil(ih * sb * 8)), interpolation=cv2.INTER_LINEAR)
    y, x = (bg.shape[0] - out_h) // 2, (bg.shape[1] - out_w) // 2
    canvas = (bg[y : y + out_h, x : x + out_w].astype(np.float32) * 0.45).astype(np.uint8)
    # foreground: contain
    fh0, fw0 = fg_src.shape[:2]
    s = min(out_w / fw0, out_h / fh0)
    fw, fh = int(fw0 * s), int(fh0 * s)
    fg = cv2.resize(fg_src, (fw, fh), interpolation=cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC)
    oy, ox = (out_h - fh) // 2, (out_w - fw) // 2
    canvas[oy : oy + fh, ox : ox + fw] = fg
    return np.ascontiguousarray(canvas)


def title_card(text: str, sub: str = "") -> np.ndarray:
    """Dark gradient card with big centered text (BGR, canvas size)."""
    y = np.linspace(0, 1, H, dtype=np.float32)[:, None]
    top, bottom = np.array([40, 10, 30], np.float32), np.array([10, 8, 22], np.float32)  # RGB
    grad = (top * (1 - y) + bottom * y)[:, None, :].repeat(W, axis=1).reshape(H, W, 3)
    img = Image.fromarray(grad.astype(np.uint8))
    d = ImageDraw.Draw(img)
    size = 150 if len(text) <= 10 else 110 if len(text) <= 16 else 80
    f = font(size)
    box = d.textbbox((0, 0), text, font=f)
    tw, th = box[2] - box[0], box[3] - box[1]
    cy = H // 2 - (40 if sub else 0)
    d.text(((W - tw) / 2 - box[0], cy - th / 2 - box[1]), text, font=f, fill=(255, 255, 255))
    d.rounded_rectangle([(W - 160) / 2, cy + th / 2 + 40, (W + 160) / 2, cy + th / 2 + 52], 6, fill=ACCENT)
    if sub:
        fs = font(52)
        b2 = d.textbbox((0, 0), sub, font=fs)
        d.text(((W - (b2[2] - b2[0])) / 2 - b2[0], cy + th / 2 + 90), sub, font=fs, fill=(230, 220, 235))
    return np.ascontiguousarray(np.asarray(img)[:, :, ::-1])


# ---------- motion ----------


def photo_motion() -> float:
    """Ken Burns strength for photos (PHOTO_MOTION; 0 = photos hold still, 0.10 = the old slow slide).
    Photo segments and title-card freeze frames must use the same value so card hand-overs stay seamless."""
    from app.config import get_settings

    return get_settings().photo_motion


def _ease(p: float) -> float:
    return 0.5 - 0.5 * math.cos(math.pi * min(1.0, max(0.0, p)))


def ken_burns(
    still: np.ndarray,
    p: float,
    seed: int,
    extra_zoom: float = 1.0,
    strength: float = 0.10,
    focus: tuple[float, float] | None = None,
) -> np.ndarray:
    """Subpixel zoom/pan over a still that is STILL_SCALE× the canvas (or 1× for title cards).
    With a focus point (the faces) the camera moves intentionally: even segments push in towards the faces,
    odd ones pull back from them. Without faces it alternates push-in / pan right / pull-back / pan left."""
    hs, ws = still.shape[:2]
    e = _ease(p)
    if focus:
        zin = seed % 2 == 0
        z0, z1 = (1.0, 1.0 + strength * 1.3) if zin else (1.0 + strength * 1.3, 1.0)
        c0, c1 = ((0.5, 0.5), focus) if zin else (focus, (0.5, 0.5))
    else:
        mode = seed % 4
        z0, z1 = [
            (1.0, 1 + strength),
            (1 + strength * 0.6,) * 2,
            (1 + strength, 1.0),
            (1 + strength * 0.6,) * 2,
        ][mode]
        c0, c1 = [((0.5, 0.5),) * 2, ((0.3, 0.5), (0.7, 0.5)), ((0.5, 0.5),) * 2, ((0.7, 0.5), (0.3, 0.5))][
            mode
        ]
    zoom = (z0 + (z1 - z0) * e) * extra_zoom
    a = (ws / W) / zoom  # source pixels per output pixel
    half_w, half_h = W * a / 2, H * a / 2
    cx = min(max((c0[0] + (c1[0] - c0[0]) * e) * ws, half_w), ws - half_w)  # keep the view inside the still
    cy = min(max((c0[1] + (c1[1] - c0[1]) * e) * hs, half_h), hs - half_h)
    m = np.array([[1 / a, 0, W / 2 - cx / a], [0, 1 / a, H / 2 - cy / a]], dtype=np.float32)
    return cv2.warpAffine(still, m, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)


def _punch(t: float) -> float:
    return 1.0 + 0.09 * max(0.0, 1 - t / 0.18) ** 2


def _segment_fx(frame: np.ndarray, seg: Segment, t: float, seed: int) -> np.ndarray:
    """Per-segment look at local time t: punch-zoom, beat effects, flash, fades."""
    if seg.punch and t < 0.18:
        frame = fx._scale(frame, _punch(t))
    for bt, kind, strength in seg.effects:
        e = fx.envelope(t - bt, strength)
        if e > 0.01:
            frame = fx.EFFECTS[kind](frame, e, seed + int(bt * 100), t - bt)
    alpha_black = 0.0
    if seg.fade_in and t < 0.35:
        alpha_black = 1 - t / 0.35
    if seg.fade_out and seg.duration - t < 0.35:
        alpha_black = max(alpha_black, 1 - (seg.duration - t) / 0.35)
    if alpha_black > 0:
        frame = cv2.convertScaleAbs(frame, alpha=1 - alpha_black)
    if seg.flash and t < 0.12:
        frame = fx._white(frame, 0.75 * (1 - t / 0.12))
    return frame


# ---------- frame sources (raw frames per segment, any local time incl. slightly outside it) ----------


class _StillSource:
    def __init__(self, seg: Segment, still: np.ndarray, focus, strength: float):
        self.seg, self.still, self.focus, self.strength = seg, still, focus, strength

    def frame(self, t: float) -> np.ndarray:
        p = t / max(self.seg.duration, 1e-3)
        return ken_burns(self.still, min(1.0, max(0.0, p)), self.seg.kb_seed, 1.0, self.strength, self.focus)


class _VideoSource:
    """Reads forward only (the render loop asks for increasing times); holds edge frames outside the clip."""

    def __init__(self, seg: Segment, path: Path):
        self.cap = cv2.VideoCapture(str(path))
        start = (seg.item.best_segment or {}).get("start", 0.0) if seg.item else 0.0
        self.cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
        self.n_read, self.last = 0, None

    def frame(self, t: float) -> np.ndarray:
        want = max(0, int(t * FPS)) + 1
        while self.n_read < want or self.last is None:
            ok, fr = self.cap.read()
            if not ok:
                break
            self.last = compose(fr, W, H)
            self.n_read += 1
        return self.last if self.last is not None else np.zeros((H, W, 3), np.uint8)

    def close(self) -> None:
        self.cap.release()


class _TitleSource:
    """Animated title card (titles.py) over a freeze-frame of the neighbouring photo."""

    def __init__(self, seg: Segment, stills: dict, index: int):
        bg = None
        if seg.bg_item is not None and seg.bg_item.id in stills:
            still, focus = stills[seg.bg_item.id]
            # exactly the frame the photo's own segment starts (or ends) with -> seamless hand-over
            bg = ken_burns(still, seg.bg_p, seg.bg_seed, 1.0, photo_motion(), focus)
        if bg is None:
            bg = title_card("", "")  # no photo available: the dark gradient
        beats = seg.beat_times or [i * seg.duration / 4 for i in range(4)]
        self.seg = seg
        self.card = titles.Card(seg.style or "slab", seg.text, seg.sub, seg.duration, beats, bg, seed=index)

    def frame(self, t: float) -> np.ndarray:
        return titles.render(self.card, min(max(t, 0.0), self.seg.duration))


class _BlackSource:
    def frame(self, t: float) -> np.ndarray:
        return np.zeros((H, W, 3), np.uint8)


def _source(seg: Segment, stills: dict, videos: dict, index: int = 0):
    if seg.kind == "title":
        return _TitleSource(seg, stills, index)
    if seg.kind == "video" and seg.item and seg.item.id in videos:
        return _VideoSource(seg, videos[seg.item.id])
    if seg.item and seg.item.id in stills:
        still, focus = stills[seg.item.id]
        return _StillSource(seg, still, focus, photo_motion())
    return _BlackSource()  # missing asset: keep timing (audio sync)


def frames(tl: Timeline, stills: dict, videos: dict, finish=None) -> Iterator[np.ndarray]:
    """Every output frame in order. Transitions blend the neighbouring segments in a window centered on the
    cut frame, so the total frame count (and audio sync) is exactly round(duration * FPS)."""
    segs = tl.segments
    f0 = [round(s.t0 * FPS) for s in segs]
    f1 = [round(s.t1 * FPS) for s in segs]
    half = [0] * len(segs)  # transition half-window (frames) around each segment's start
    for j in range(1, len(segs)):
        kind = segs[j].transition_in
        if kind in fx.TRANSITIONS:
            n = min(
                fx.TRANSITION_FRAMES[kind],
                int(0.4 * (f1[j - 1] - f0[j - 1])) * 2,
                int(0.4 * (f1[j] - f0[j])) * 2,
            )
            half[j] = max(0, n // 2)
    sources: dict[int, object] = {}

    def src(i: int):
        if i not in sources:
            sources[i] = _source(segs[i], stills, videos, i)
        return sources[i]

    def look(i: int, fi: int) -> np.ndarray:
        t = fi / FPS - segs[i].t0
        return _segment_fx(src(i).frame(t), segs[i], t, seed=i * 7919)

    try:
        i = 0
        for fi in range(f1[-1] if segs else 0):
            while fi >= f1[i]:
                i += 1
                old = sources.pop(i - 2, None)  # two segments back can't be needed any more
                if isinstance(old, _VideoSource):
                    old.close()
            frame = look(i, fi)
            j = (
                i
                if fi - f0[i] < half[i]
                else i + 1
                if i + 1 < len(segs) and f0[i + 1] - fi <= half[i + 1]
                else None
            )
            if j is not None and j > 0 and half[j]:
                h = half[j]
                p = (fi - (f0[j] - h) + 0.5) / (2 * h)
                a, b = (look(j - 1, fi), frame) if j == i else (frame, look(j, fi))
                frame = fx.TRANSITIONS[segs[j].transition_in](a, b, p, segs[j].transition_strength, j)
            yield finish(frame, fi) if finish else frame
    finally:
        for s in sources.values():
            if isinstance(s, _VideoSource):
                s.close()


def render(
    tl: Timeline,
    stills: dict,  # media_id -> (BGR still at STILL_SCALE, focus point or None)
    videos: dict,  # media_id -> local proxy Path
    track: Path,
    out: Path,
    on_progress: Callable[[float], None] = lambda p: None,
    finish=None,  # per-frame (frame, index) -> frame, e.g. decor.Decor.finish (border + light sweeps)
) -> None:
    total = round(tl.duration * FPS)
    if total <= 0:
        raise ValueError("Empty timeline")
    duration = total / FPS
    cmd = [
        ff.binary("ffmpeg"),
        "-y",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "-s",
        f"{W}x{H}",
        "-r",
        str(FPS),
        "-i",
        "-",
        "-ss",
        f"{tl.audio_start:.3f}",
        "-t",
        f"{duration:.3f}",
        "-i",
        str(track),
        "-map",
        "0:v",
        "-map",
        "1:a",
        "-af",
        f"afade=t=in:d=0.25,afade=t=out:st={max(0, duration - 1.5):.3f}:d=1.5",
        *ff.h264_args(21),
        "-r",
        str(FPS),
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-shortest",
        "-movflags",
        "+faststart",
        str(out),
    ]
    with tempfile.TemporaryFile() as err:
        proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=err)
        written = 0
        try:
            for frame in frames(tl, stills, videos, finish):
                proc.stdin.write(frame.tobytes())
                written += 1
                if written % 30 == 0:
                    on_progress(written / total)
            proc.stdin.close()
            rc = proc.wait(timeout=300)
        except BaseException:
            proc.kill()
            raise
        if rc != 0:
            err.seek(0)
            raise RuntimeError(f"ffmpeg encode failed: {err.read().decode(errors='replace')[-800:]}")
    on_progress(1.0)


def still_geometry(
    data_bgr: np.ndarray, face_boxes: list[list[float]] | None
) -> tuple[tuple[int, int, int, int], list[tuple[float, float, float, float]]]:
    """Where the visible photo sits inside its still (x, y, w, h) and the face rects in still pixels, so
    stickers can be placed on the photo and away from faces (decor.py)."""
    out_w, out_h = int(W * STILL_SCALE), int(H * STILL_SCALE)
    ih, iw = data_bgr.shape[:2]
    (x, y, cw, ch), cover, s, ox, oy = _layout(iw, ih, out_w, out_h, face_boxes, True)
    if cover:
        photo = (0, 0, out_w, out_h)
    else:
        photo = (ox, oy, int(cw * s), int(ch * s))
    faces = [
        (
            (b[0] * iw - x) * s + ox,
            (b[1] * ih - y) * s + oy,
            (b[2] * iw - x) * s + ox,
            (b[3] * ih - y) * s + oy,
        )
        for b in face_boxes or []
    ]
    return photo, faces


def load_still(
    data_bgr: np.ndarray, face_boxes: list[list[float]] | None = None
) -> tuple[np.ndarray, tuple[float, float] | None]:
    """(still at STILL_SCALE, focus) — focus = the faces' center in normalized still coords, for Ken Burns."""
    out_w, out_h = int(W * STILL_SCALE), int(H * STILL_SCALE)
    still = compose(data_bgr, out_w, out_h, face_boxes, smart=True)
    if not face_boxes:
        return still, None
    ih, iw = data_bgr.shape[:2]
    (x, y, _, _), _, s, ox, oy = _layout(iw, ih, out_w, out_h, face_boxes, True)
    # weight faces by size: the main subjects pull the camera, tiny background faces don't
    wts = [(b[2] - b[0]) * (b[3] - b[1]) for b in face_boxes]
    cx = sum((b[0] + b[2]) / 2 * w for b, w in zip(face_boxes, wts, strict=True)) / sum(wts) * iw
    cy = sum((b[1] + b[3]) / 2 * w for b, w in zip(face_boxes, wts, strict=True)) / sum(wts) * ih
    return still, (
        min(1.0, max(0.0, ((cx - x) * s + ox) / out_w)),
        min(1.0, max(0.0, ((cy - y) * s + oy) / out_h)),
    )


def pil_to_bgr(img: Image.Image) -> np.ndarray:
    return np.ascontiguousarray(np.asarray(img.convert("RGB"))[:, :, ::-1])
