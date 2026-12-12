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


FACE_CROP_ASPECT = 4 / 5  # landscape photos with faces are trimmed to this (but always keep every face)
NO_FACE_CROP_ASPECT = 1.0  # gentler for scenery / stage shots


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


def compose(
    img_bgr: np.ndarray,
    out_w: int,
    out_h: int,
    face_boxes: list[list[float]] | None = None,
    smart: bool = False,
) -> np.ndarray:
    """Fill a 9:16 frame: near-9:16 images are cover-cropped, others sit on a blurred, darkened copy.
    smart=True (photos) first trims wide photos around their faces so they fill more of the frame."""
    if smart:
        x, y, w, h = smart_crop_box(img_bgr.shape[1], img_bgr.shape[0], face_boxes, out_w / out_h)
        if (w, h) != (img_bgr.shape[1], img_bgr.shape[0]):
            bg_src = img_bgr
            img_bgr = img_bgr[y : y + h, x : x + w]
            return _on_blurred(img_bgr, bg_src, out_w, out_h)
    ih, iw = img_bgr.shape[:2]
    target = out_w / out_h
    aspect = iw / ih
    if abs(aspect - target) / target < 0.18:
        s = max(out_w / iw, out_h / ih)
        r = cv2.resize(img_bgr, (math.ceil(iw * s), math.ceil(ih * s)), interpolation=cv2.INTER_AREA)
        y, x = (r.shape[0] - out_h) // 2, (r.shape[1] - out_w) // 2
        return np.ascontiguousarray(r[y : y + out_h, x : x + out_w])
    return _on_blurred(img_bgr, img_bgr, out_w, out_h)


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


def _ease(p: float) -> float:
    return 0.5 - 0.5 * math.cos(math.pi * min(1.0, max(0.0, p)))


def ken_burns(
    still: np.ndarray, p: float, seed: int, extra_zoom: float = 1.0, strength: float = 0.10
) -> np.ndarray:
    """Subpixel zoom/pan over a still that is STILL_SCALE× the canvas (or 1× for title cards)."""
    hs, ws = still.shape[:2]
    rng = np.random.default_rng(seed)
    zoom_in = seed % 2 == 0
    e = _ease(p)
    zoom = (1.0 + strength * (e if zoom_in else 1 - e)) * extra_zoom
    a = (ws / W) / zoom  # source pixels per output pixel
    max_px, max_py = max(0.0, ws / 2 - W * a / 2), max(0.0, hs / 2 - H * a / 2)
    dx0, dy0, dx1, dy1 = rng.uniform(-1, 1, 4)
    cx = ws / 2 + max_px * 0.8 * (dx0 + (dx1 - dx0) * e)
    cy = hs / 2 + max_py * 0.8 * (dy0 + (dy1 - dy0) * e)
    m = np.array([[1 / a, 0, W / 2 - cx / a], [0, 1 / a, H / 2 - cy / a]], dtype=np.float32)
    return cv2.warpAffine(still, m, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)


def _punch(t: float) -> float:
    return 1.0 + 0.09 * max(0.0, 1 - t / 0.18) ** 2


def _effects(frame: np.ndarray, seg: Segment, t: float) -> np.ndarray:
    alpha_black = 0.0
    if seg.fade_in and t < 0.35:
        alpha_black = 1 - t / 0.35
    if seg.fade_out and seg.duration - t < 0.35:
        alpha_black = max(alpha_black, 1 - (seg.duration - t) / 0.35)
    if alpha_black > 0:
        frame = cv2.convertScaleAbs(frame, alpha=1 - alpha_black)
    if seg.flash and t < 0.12:
        a = 0.75 * (1 - t / 0.12)
        frame = cv2.addWeighted(frame, 1 - a, np.full_like(frame, 255), a, 0)
    return frame


# ---------- segment frame generators ----------


def _still_frames(seg: Segment, still: np.ndarray, n: int, strength: float) -> Iterator[np.ndarray]:
    for i in range(n):
        t = i / FPS
        z = _punch(t) if seg.punch else 1.0
        yield _effects(ken_burns(still, t / max(seg.duration, 1e-3), seg.kb_seed, z, strength), seg, t)


def _video_frames(seg: Segment, path: Path, n: int) -> Iterator[np.ndarray]:
    cap = cv2.VideoCapture(str(path))
    start = (seg.item.best_segment or {}).get("start", 0.0) if seg.item else 0.0
    cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
    last = None
    try:
        for i in range(n):
            ok, fr = cap.read()
            if ok:
                last = compose(fr, W, H)
            if last is None:
                last = np.zeros((H, W, 3), np.uint8)
            t = i / FPS
            frame = last
            if seg.punch:
                frame = ken_burns(last, 0, 0, _punch(t), strength=0)
            yield _effects(frame, seg, t)
    finally:
        cap.release()


def render(
    tl: Timeline,
    stills: dict,  # media_id -> BGR still at STILL_SCALE
    videos: dict,  # media_id -> local proxy Path
    track: Path,
    out: Path,
    on_progress: Callable[[float], None] = lambda p: None,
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
            for seg in tl.segments:
                n = round(seg.t1 * FPS) - round(seg.t0 * FPS)
                if seg.kind == "title":
                    gen = _still_frames(seg, title_card(seg.text, seg.sub), n, strength=0.04)
                elif seg.kind == "video" and seg.item and seg.item.id in videos:
                    gen = _video_frames(seg, videos[seg.item.id], n)
                elif seg.item and seg.item.id in stills:
                    gen = _still_frames(seg, stills[seg.item.id], n, strength=0.10)
                else:  # missing asset: keep timing (audio sync) with black frames
                    gen = (np.zeros((H, W, 3), np.uint8) for _ in range(n))
                for frame in gen:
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


def load_still(data_bgr: np.ndarray, face_boxes: list[list[float]] | None = None) -> np.ndarray:
    return compose(data_bgr, int(W * STILL_SCALE), int(H * STILL_SCALE), face_boxes, smart=True)


def pil_to_bgr(img: Image.Image) -> np.ndarray:
    return np.ascontiguousarray(np.asarray(img.convert("RGB"))[:, :, ::-1])
