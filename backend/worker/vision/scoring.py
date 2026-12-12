"""The approved selection score (AGENTS.md §6). The 'member appears' bonus is added at selection time."""

WEIGHTS = {"aesthetic": 0.30, "sharpness": 0.20, "exposure": 0.10, "people": 0.20, "vibe": 0.20}


def combine(scores: dict[str, float]) -> float:
    return round(sum(w * float(scores.get(k, 0.0)) for k, w in WEIGHTS.items()), 4)
