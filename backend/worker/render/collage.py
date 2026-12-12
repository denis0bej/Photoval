"""3×3 'best moments' collage, 1080×1920 PNG for Instagram stories."""

import io

from PIL import Image, ImageDraw, ImageOps

from worker.render.compose import ACCENT, H, W, font
from worker.render.select import Candidate

MARGIN, GAP = 40, 14
TILE = (W - 2 * MARGIN - 2 * GAP) // 3


def _face_centered_square(img: Image.Image, boxes: list[list[float]], side: int) -> Image.Image:
    """Square crop centered on the faces (if any), else the image center."""
    w, h = img.size
    s = min(w, h)
    if boxes:
        cx = sum((b[0] + b[2]) / 2 for b in boxes) / len(boxes) * w
        cy = sum((b[1] + b[3]) / 2 for b in boxes) / len(boxes) * h
    else:
        cx, cy = w / 2, h / 2
    x = int(min(max(cx - s / 2, 0), w - s))
    y = int(min(max(cy - s / 2, 0), h - s))
    return img.crop((x, y, x + s, y + s)).resize((side, side), Image.Resampling.LANCZOS)


def _rounded(tile: Image.Image, radius: int = 28) -> tuple[Image.Image, Image.Image]:
    mask = Image.new("L", tile.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, tile.size[0] - 1, tile.size[1] - 1], radius, fill=255)
    return tile, mask


def make_collage(items: list[tuple[Candidate, Image.Image]], title: str, subtitle: str) -> bytes:
    canvas = Image.new("RGB", (W, H), (14, 8, 24))
    d = ImageDraw.Draw(canvas)
    # soft accent glow at the top
    glow = Image.new("RGB", (W, 700), ACCENT)
    gmask = Image.linear_gradient("L").resize((W, 700)).transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    gmask = gmask.point(lambda v: int(v * 0.35))
    canvas.paste(glow, (0, 0), gmask)

    grid_h = 3 * TILE + 2 * GAP
    top = (H - grid_h) // 2 + 60
    f_title = font(96 if len(title) <= 14 else 70)
    tb = d.textbbox((0, 0), title, font=f_title)
    d.text(((W - (tb[2] - tb[0])) / 2 - tb[0], top - 230), title, font=f_title, fill=(255, 255, 255))
    f_sub = font(44)
    sb = d.textbbox((0, 0), subtitle, font=f_sub)
    d.text(((W - (sb[2] - sb[0])) / 2 - sb[0], top - 100), subtitle, font=f_sub, fill=(235, 220, 240))

    for i, (cand, img) in enumerate(items[:9]):
        r, c = divmod(i, 3)
        tile = _face_centered_square(ImageOps.exif_transpose(img).convert("RGB"), cand.face_boxes, TILE)
        tile, mask = _rounded(tile)
        canvas.paste(tile, (MARGIN + c * (TILE + GAP), top + r * (TILE + GAP)), mask)

    f_foot = font(36)
    foot = "made with Photoval"
    fb = d.textbbox((0, 0), foot, font=f_foot)
    d.text(((W - (fb[2] - fb[0])) / 2 - fb[0], top + grid_h + 70), foot, font=f_foot, fill=(200, 180, 210))
    buf = io.BytesIO()
    canvas.save(buf, "PNG", optimize=True)
    return buf.getvalue()
