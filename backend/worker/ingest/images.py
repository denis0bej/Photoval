"""Image decoding shared by the API (selfies) and the worker (gallery)."""

import io

import numpy as np
from PIL import Image, ImageOps
from pillow_heif import register_heif_opener

register_heif_opener()
Image.MAX_IMAGE_PIXELS = 80_000_000


def open_image(data: bytes) -> Image.Image:
    """Decode (JPEG/PNG/WebP/HEIC), apply EXIF orientation, return RGB."""
    img = Image.open(io.BytesIO(data))
    img = ImageOps.exif_transpose(img)
    return img.convert("RGB")


def to_bgr(img: Image.Image, max_side: int | None = None) -> np.ndarray:
    if max_side and max(img.size) > max_side:
        img = img.copy()
        img.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    return np.ascontiguousarray(np.asarray(img)[:, :, ::-1])
