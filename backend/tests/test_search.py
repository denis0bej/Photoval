import uuid

import numpy as np
import pytest
from fastapi import HTTPException

from app.models import FACE_DIM
from app.routers import search


def test_normalize_vectors_valid_and_unit_length():
    raw = [2.0] * FACE_DIM
    out = search._normalize_vectors([raw])
    assert len(out) == 1
    assert out[0].shape == (FACE_DIM,)
    assert abs(float(np.linalg.norm(out[0])) - 1.0) < 1e-5


@pytest.mark.parametrize(
    "bad",
    [
        [[0.1] * 10],  # wrong dimension
        [[float("nan")] * FACE_DIM],  # non-finite
        [[float("inf")] * FACE_DIM],  # non-finite
        [[0.0] * FACE_DIM],  # zero norm
    ],
)
def test_normalize_vectors_rejects_invalid(bad):
    with pytest.raises(HTTPException) as exc:
        search._normalize_vectors(bad)
    assert exc.value.status_code == 422


def test_match_many_keeps_highest_similarity_per_media(monkeypatch):
    m1, m2 = uuid.uuid4(), uuid.uuid4()
    f1a, f1b, f2 = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    responses = [
        {m1: (f1a, 0.52)},
        {m1: (f1b, 0.78), m2: (f2, 0.61)},
        {m1: (f1a, 0.60)},
    ]
    it = iter(responses)
    monkeypatch.setattr(search, "_match", lambda db, emb, member, threshold: next(it))

    embs = [np.ones(FACE_DIM, dtype=np.float32) for _ in range(3)]
    best = search._match_many(None, embs, None, 0.40)  # type: ignore[arg-type]
    assert best == {m1: (f1b, 0.78), m2: (f2, 0.61)}


def _kps(nose_offset_ratio: float) -> np.ndarray:
    # Eyes at x=100 and x=200 (mid=150, dist=100), nose shifted by nose_offset_ratio * 100
    return np.array(
        [
            [100.0, 100.0],
            [200.0, 100.0],
            [150.0 + nose_offset_ratio * 100.0, 150.0],
            [120.0, 200.0],
            [180.0, 200.0],
        ],
        dtype=np.float32,
    )


def test_evaluate_pose_framing_checks():
    ok, status, *_ = search._evaluate_pose([0.45, 0.45, 0.55, 0.55], _kps(0.0), "center")
    assert not ok and status == "too_far"

    ok, status, *_ = search._evaluate_pose([0.0, 0.3, 0.24, 0.7], _kps(0.0), "center")
    assert not ok and status == "off_center"


def test_evaluate_pose_roll_invariant_when_phone_tilted():
    # Eyes rotated 90 degrees with nose straight ahead along the face midline
    kps_tilted = np.array(
        [[100.0, 100.0], [100.0, 200.0], [140.0, 150.0], [180.0, 120.0], [180.0, 180.0]],
        dtype=np.float32,
    )
    ok, status, _, yaw, _ = search._evaluate_pose([0.3, 0.25, 0.7, 0.75], kps_tilted, "center")
    assert ok and status == "captured" and abs(yaw) < 1e-4


def test_evaluate_pose_yaw_center_and_both_sides():
    box = [0.3, 0.25, 0.7, 0.75]

    ok, status, _, _, _ = search._evaluate_pose(box, _kps(0.05), "center")
    assert ok and status == "captured"

    ok, status, _, _, _ = search._evaluate_pose(box, _kps(0.30), "center")
    assert not ok and status == "adjust"

    ok, status, _, _, side = search._evaluate_pose(box, _kps(0.28), "side_any")
    assert ok and status == "captured" and side == "pos"

    ok, status, _, _, _ = search._evaluate_pose(box, _kps(0.28), "side_neg")
    assert not ok and status == "adjust"

    ok, status, _, _, side = search._evaluate_pose(box, _kps(-0.28), "side_neg")
    assert ok and status == "captured" and side == "neg"
