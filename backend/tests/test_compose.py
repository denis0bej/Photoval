import numpy as np

from worker.render.compose import H, W, compose, smart_crop_box

T = W / H


def test_landscape_with_faces_trims_to_4_5_centered_on_faces():
    x, y, w, h = smart_crop_box(1600, 1000, [[0.70, 0.3, 0.80, 0.5]], T)
    assert (y, h) == (0, 1000) and w == 800
    assert x <= 0.70 * 1600 and x + w >= 0.80 * 1600  # face inside


def test_wide_group_keeps_every_face():
    faces = [[0.05, 0.4, 0.12, 0.5], [0.85, 0.4, 0.95, 0.5]]
    x, _, w, _ = smart_crop_box(1600, 1000, faces, T)
    assert x <= 0.05 * 1600 and x + w >= 0.95 * 1600


def test_no_faces_square_and_portrait_untouched():
    assert smart_crop_box(1600, 1000, [], T)[2] == 1000
    assert smart_crop_box(1000, 1600, [[0.4, 0.4, 0.6, 0.6]], T) == (0, 0, 1000, 1600)


def test_compose_output_size():
    img = np.random.default_rng(0).integers(0, 255, (1000, 1600, 3), dtype=np.uint8)
    for kw in ({}, {"smart": True, "face_boxes": [[0.4, 0.4, 0.5, 0.5]]}):
        assert compose(img, W, H, **kw).shape == (H, W, 3)
