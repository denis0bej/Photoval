"""AI photo selection (AGENTS.md §6): score (+ bonus if the member appears) → drop near-duplicates
(CLIP cosine > threshold) → MMR for diversity → top-N per phase, chronological."""

import uuid
from dataclasses import dataclass, field
from datetime import datetime

import numpy as np

PHASES = ("pre", "during", "post")
ME_BONUS = 0.15


@dataclass
class Candidate:
    id: uuid.UUID
    kind: str  # photo | video
    phase: str
    taken_at: datetime
    score: float
    emb: np.ndarray  # normalized CLIP embedding
    has_me: bool = False
    face_boxes: list[list[float]] = field(default_factory=list)
    key: str = ""  # original (photo) or proxy (video) in storage
    best_segment: dict | None = None

    @property
    def adjusted(self) -> float:
        return self.score + (ME_BONUS if self.has_me else 0.0)


def mmr_select(
    cands: list[Candidate], n: int, dedupe: float = 0.92, lam: float = 0.75, fill: bool = False
) -> list[Candidate]:
    """Greedy Maximal Marginal Relevance with a hard near-duplicate cutoff.
    fill=True tops up with the remaining best candidates (still MMR-ordered) when the cutoff leaves fewer
    than n, e.g. a collage must not have empty slots just because someone shot a burst."""
    if n <= 0 or not cands:
        return []
    pool = sorted(cands, key=lambda c: -c.adjusted)
    embs = np.stack([c.emb for c in pool]).astype(np.float32)
    rel = np.array([c.adjusted for c in pool], dtype=np.float32)
    chosen: list[int] = []
    max_sim = np.full(len(pool), -1.0, dtype=np.float32)
    alive = np.ones(len(pool), dtype=bool)
    while len(chosen) < n and alive.any():
        mmr = np.where(alive, lam * rel - (1 - lam) * np.maximum(max_sim, 0), -np.inf)
        i = int(np.argmax(mmr))
        chosen.append(i)
        alive[i] = False
        sims = embs @ embs[i]
        max_sim = np.maximum(max_sim, sims)
        alive &= sims <= dedupe  # near-duplicates of a chosen shot are gone for good
    if fill and len(chosen) < n:
        alive = np.ones(len(pool), dtype=bool)
        alive[chosen] = False
        while len(chosen) < n and alive.any():
            mmr = np.where(alive, lam * rel - (1 - lam) * np.maximum(max_sim, 0), -np.inf)
            i = int(np.argmax(mmr))
            chosen.append(i)
            alive[i] = False
            max_sim = np.maximum(max_sim, embs @ embs[i])
    return [pool[i] for i in chosen]


def allocate(total: int, available: dict[str, int], weights: dict[str, float]) -> dict[str, int]:
    """Split `total` picks across phases by weight, capped by availability; leftovers are redistributed."""
    alloc = {p: 0 for p in weights}
    remaining = min(total, sum(available.get(p, 0) for p in weights))
    while remaining > 0:
        open_phases = [p for p in weights if alloc[p] < available.get(p, 0)]
        if not open_phases:
            break
        wsum = sum(weights[p] for p in open_phases) or 1.0
        # give to the phase furthest below its weighted share
        p = max(open_phases, key=lambda q: weights[q] / wsum * total - alloc[q])
        alloc[p] += 1
        remaining -= 1
    return alloc


def select_per_phase(
    cands: list[Candidate], total: int, weights: dict[str, float], dedupe: float = 0.92
) -> dict[str, list[Candidate]]:
    by_phase = {p: [c for c in cands if c.phase == p] for p in weights}
    # dedupe inside each phase first so availability counts are honest
    deduped = {p: mmr_select(by_phase[p], len(by_phase[p]), dedupe) for p in weights}
    alloc = allocate(total, {p: len(v) for p, v in deduped.items()}, weights)
    out = {}
    for p in weights:
        picked = deduped[p][: alloc[p]]  # mmr order = relevance+diversity order
        out[p] = sorted(picked, key=lambda c: c.taken_at)
    return out
