"""'Best moments' collage (3×3, or a smaller full grid for few photos), 1080×1920 PNG for stories."""

import io

from PIL import Image, ImageDraw, ImageOps

from worker.render.compose import ACCENT, H, W, font
from worker.render.select import Candidate

MARGIN, GAP = 40, 14


def grid_for(n: int) -> tuple[int, int]:
    """(cols, rows) of a grid with no empty slots: 9→3×3, 6-8→3×2, 4-5→2×2, 2-3→2×1/3×1, 1→1×1."""
    if n >= 9:
        return 3, 3
    if n >= 6:
        return 3, 2
    if n >= 4:
        return 2, 2
    return max(1, n), 1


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

    cols, rows = grid_for(len(items))
    items = items[: cols * rows]
    tile_side = (W - 2 * MARGIN - (cols - 1) * GAP) // cols
    grid_h = rows * tile_side + (rows - 1) * GAP
    top = (H - grid_h) // 2 + 60
    f_title = font(96 if len(title) <= 14 else 70)
    tb = d.textbbox((0, 0), title, font=f_title)
    d.text(((W - (tb[2] - tb[0])) / 2 - tb[0], top - 230), title, font=f_title, fill=(255, 255, 255))
    f_sub = font(44)
    sb = d.textbbox((0, 0), subtitle, font=f_sub)
    d.text(((W - (sb[2] - sb[0])) / 2 - sb[0], top - 100), subtitle, font=f_sub, fill=(235, 220, 240))

    for i, (cand, img) in enumerate(items):
        r, c = divmod(i, cols)
        tile = _face_centered_square(ImageOps.exif_transpose(img).convert("RGB"), cand.face_boxes, tile_side)
        tile, mask = _rounded(tile)
        canvas.paste(tile, (MARGIN + c * (tile_side + GAP), top + r * (tile_side + GAP)), mask)

    f_foot = font(36)
    foot = "made with Photoval"
    fb = d.textbbox((0, 0), foot, font=f_foot)
    d.text(((W - (fb[2] - fb[0])) / 2 - fb[0], top + grid_h + 70), foot, font=f_foot, fill=(200, 180, 210))
    buf = io.BytesIO()
    canvas.save(buf, "PNG", optimize=True)
    return buf.getvalue()
