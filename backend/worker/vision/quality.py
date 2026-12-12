"""Cheap technical-quality signals (OpenCV). All return 0..1."""

import math

import cv2
import numpy as np


def _gray(img_bgr: np.ndarray, side: int = 512) -> np.ndarray:
    h, w = img_bgr.shape[:2]
    s = side / max(h, w)
    small = cv2.resize(img_bgr, (max(1, int(w * s)), max(1, int(h * s)))) if s < 1 else img_bgr
    return cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)


def sharpness(img_bgr: np.ndarray) -> float:
    """Laplacian variance on a 512px version, log-normalized: var≈10 → 0, var≈1000 → 1."""
    var = cv2.Laplacian(_gray(img_bgr), cv2.CV_64F).var()
    return float(np.clip((math.log10(var + 1e-6) - 1.0) / 2.0, 0.0, 1.0))


def exposure(img_bgr: np.ndarray) -> float:
    """Penalize blown highlights / crushed shadows. Lenient on dark images (festival nights)."""
    g = _gray(img_bgr)
    clipped = float(np.mean((g < 6) | (g > 250)))
    mean = float(g.mean())
    darkness_penalty = max(0.0, (60 - mean) / 60) * 0.4  # very dark → up to -0.4
    brightness_penalty = max(0.0, (mean - 210) / 45) * 0.4
    return float(np.clip(1.0 - min(0.6, clipped * 1.5) - darkness_penalty - brightness_penalty, 0.0, 1.0))


def people_score(face_boxes: list[list[float]]) -> float:
    """face_boxes: normalized [x1,y1,x2,y2]. Rewards faces, bigger and more central ones."""
    if not face_boxes:
        return 0.15  # stage/landscape shots are still fine
    areas = [(b[2] - b[0]) * (b[3] - b[1]) for b in face_boxes]
    biggest = max(range(len(areas)), key=areas.__getitem__)
    b = face_boxes[biggest]
    cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
    centrality = 1.0 - min(1.0, math.hypot(cx - 0.5, cy - 0.45) / 0.6)
    n = min(len(face_boxes), 5) / 5
    size = min(1.0, areas[biggest] * 12)
    return float(np.clip(0.35 + 0.25 * n + 0.25 * size + 0.15 * centrality, 0.0, 1.0))
