import numpy as np

from worker.render.compose import H, W, compose, smart_crop_box

T = W / H


def test_landscape_with_faces_trims_to_0_7_centered_on_faces():
    x, y, w, h = smart_crop_box(1600, 1000, [[0.70, 0.3, 0.80, 0.5]], T)
    assert (y, h) == (0, 1000) and w == 700
    assert x <= 0.70 * 1600 and x + w >= 0.80 * 1600  # face inside


def test_wide_group_keeps_every_face():
    faces = [[0.05, 0.4, 0.12, 0.5], [0.85, 0.4, 0.95, 0.5]]
    x, _, w, _ = smart_crop_box(1600, 1000, faces, T)
    assert x <= 0.05 * 1600 and x + w >= 0.95 * 1600


def test_no_faces_square_and_portrait_untouched():
    assert smart_crop_box(1600, 1000, [], T)[2] == 850
    assert smart_crop_box(1000, 1600, [[0.4, 0.4, 0.6, 0.6]], T) == (0, 0, 1000, 1600)


def test_compose_output_size():
    img = np.random.default_rng(0).integers(0, 255, (1000, 1600, 3), dtype=np.uint8)
    for kw in ({}, {"smart": True, "face_boxes": [[0.4, 0.4, 0.5, 0.5]]}):
        assert compose(img, W, H, **kw).shape == (H, W, 3)


def _white_square(h, w, box):
    img = np.zeros((h, w, 3), np.uint8)
    x1, y1, x2, y2 = box
    img[int(y1 * h) : int(y2 * h), int(x1 * w) : int(x2 * w)] = 255
    return img


def test_cover_crop_keeps_an_edge_face():
    """A 0.65-aspect photo (cover mode) with a face at the left edge: the crop shifts to keep it."""
    box = [0.0, 0.40, 0.10, 0.47]
    img = _white_square(1000, 650, box)
    out = compose(img, W, H, [box], smart=True)
    _, _, s, _, _ = __import__("worker.render.compose", fromlist=["_layout"])._layout(
        650, 1000, W, H, [box], True
    )
    expected = (0.10 * 650 * s) * (0.07 * 1000 * s)
    assert (out[:, :, 0] > 200).sum() > 0.9 * expected  # (before: only ~33% of the face survived)


def test_cover_crop_without_faces_is_unchanged_centre_crop():
    img = np.random.default_rng(1).integers(0, 255, (1000, 650, 3), dtype=np.uint8)
    assert np.array_equal(compose(img, W, H, [], smart=True), compose(img, W, H))


def test_faces_too_far_apart_fall_back_to_the_whole_photo():
    from worker.render.compose import _layout

    boxes = [[0.0, 0.1, 0.08, 0.16], [0.92, 0.8, 1.0, 0.86]]  # 0.62-aspect photo, faces in opposite corners
    _, cover, *_ = _layout(620, 1000, W, H, boxes, True)
    assert cover is False


def test_focus_points_at_an_edge_face_in_cover_mode():
    from worker.render.compose import load_still

    box = [0.02, 0.5, 0.12, 0.57]
    still, focus = load_still(_white_square(1000, 650, box), [box])
    ys, xs = np.nonzero(still[:, :, 0] > 200)
    assert 0 <= focus[0] <= 1 and 0 <= focus[1] <= 1
    assert (
        abs(xs.mean() / still.shape[1] - focus[0]) < 0.03
        and abs(ys.mean() / still.shape[0] - focus[1]) < 0.03
    )
