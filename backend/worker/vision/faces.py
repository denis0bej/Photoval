"""Face detection (SCRFD det_10g) + recognition (ArcFace w600k_r50) on onnxruntime.

A minimal re-implementation of insightface's FaceAnalysis using the same buffalo_l ONNX models,
because the `insightface` pip package needs a C++ compiler on Windows. Images are BGR uint8 (cv2)."""

import threading
from dataclasses import dataclass
from functools import lru_cache

import cv2
import numpy as np

from worker.vision.runtime import buffalo_model, onnx_session

ARCFACE_DST = np.array(
    [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]],
    dtype=np.float32,
)


@dataclass
class DetectedFace:
    bbox: np.ndarray  # [x1, y1, x2, y2] in pixels
    score: float
    kps: np.ndarray  # (5, 2) landmarks
    emb: np.ndarray | None = None  # (512,) L2-normalized

    def norm_bbox(self, w: int, h: int) -> list[float]:
        x1, y1, x2, y2 = self.bbox
        return [
            float(np.clip(x1 / w, 0, 1)),
            float(np.clip(y1 / h, 0, 1)),
            float(np.clip(x2 / w, 0, 1)),
            float(np.clip(y2 / h, 0, 1)),
        ]

    @property
    def area(self) -> float:
        x1, y1, x2, y2 = self.bbox
        return float(max(0, x2 - x1) * max(0, y2 - y1))


def _nms(dets: np.ndarray, thresh: float) -> list[int]:
    x1, y1, x2, y2, scores = dets[:, 0], dets[:, 1], dets[:, 2], dets[:, 3], dets[:, 4]
    areas = (x2 - x1 + 1) * (y2 - y1 + 1)
    order = scores.argsort()[::-1]
    keep = []
    while order.size > 0:
        i = order[0]
        keep.append(int(i))
        xx1 = np.maximum(x1[i], x1[order[1:]])
        yy1 = np.maximum(y1[i], y1[order[1:]])
        xx2 = np.minimum(x2[i], x2[order[1:]])
        yy2 = np.minimum(y2[i], y2[order[1:]])
        inter = np.maximum(0.0, xx2 - xx1 + 1) * np.maximum(0.0, yy2 - yy1 + 1)
        ovr = inter / (areas[i] + areas[order[1:]] - inter)
        order = order[np.where(ovr <= thresh)[0] + 1]
    return keep


class SCRFD:
    strides = (8, 16, 32)
    num_anchors = 2

    def __init__(self, input_size: int = 640):
        self.session = onnx_session(buffalo_model("det_10g.onnx"))
        self.input_name = self.session.get_inputs()[0].name
        self.output_names = [o.name for o in self.session.get_outputs()]
        self.input_size = input_size
        self._centers: dict[tuple[int, int, int], np.ndarray] = {}

    def _anchor_centers(self, h: int, w: int, stride: int) -> np.ndarray:
        key = (h, w, stride)
        if key not in self._centers:
            c = np.stack(np.mgrid[:h, :w][::-1], axis=-1).astype(np.float32)
            c = (c * stride).reshape((-1, 2))
            c = np.stack([c] * self.num_anchors, axis=1).reshape((-1, 2))
            self._centers[key] = c
        return self._centers[key]

    def detect(self, img: np.ndarray, thresh: float = 0.5, nms_thresh: float = 0.4) -> list[DetectedFace]:
        size = self.input_size
        ih, iw = img.shape[:2]
        if ih / iw > 1.0:
            nh, nw = size, int(size * iw / ih)
        else:
            nw, nh = size, int(size * ih / iw)
        scale = nh / ih
        det_img = np.zeros((size, size, 3), dtype=np.uint8)
        det_img[:nh, :nw] = cv2.resize(img, (nw, nh))
        blob = cv2.dnn.blobFromImage(det_img, 1.0 / 128, (size, size), (127.5, 127.5, 127.5), swapRB=True)
        outs = self.session.run(self.output_names, {self.input_name: blob})
        if outs[0].ndim == 3:  # batched export
            outs = [o[0] for o in outs]

        scores_l, boxes_l, kps_l = [], [], []
        fmc = len(self.strides)
        for idx, stride in enumerate(self.strides):
            scores = outs[idx].reshape(-1)
            bbox_preds = outs[idx + fmc] * stride
            kps_preds = outs[idx + fmc * 2] * stride
            centers = self._anchor_centers(size // stride, size // stride, stride)
            pos = np.where(scores >= thresh)[0]
            if pos.size == 0:
                continue
            c = centers[pos]
            b = bbox_preds[pos]
            boxes = np.stack(
                [c[:, 0] - b[:, 0], c[:, 1] - b[:, 1], c[:, 0] + b[:, 2], c[:, 1] + b[:, 3]], axis=-1
            )
            k = kps_preds[pos].reshape(-1, 5, 2) + c[:, None, :]
            scores_l.append(scores[pos])
            boxes_l.append(boxes / scale)
            kps_l.append(k / scale)

        if not scores_l:
            return []
        scores = np.concatenate(scores_l)
        boxes = np.concatenate(boxes_l)
        kpss = np.concatenate(kps_l)
        dets = np.hstack([boxes, scores[:, None]]).astype(np.float32)
        keep = _nms(dets, nms_thresh)
        return [DetectedFace(bbox=boxes[i], score=float(scores[i]), kps=kpss[i]) for i in keep]


class ArcFace:
    def __init__(self):
        self.session = onnx_session(buffalo_model("w600k_r50.onnx"))
        self.input_name = self.session.get_inputs()[0].name

    @staticmethod
    def align(img: np.ndarray, kps: np.ndarray) -> np.ndarray:
        m, _ = cv2.estimateAffinePartial2D(kps.astype(np.float32), ARCFACE_DST, method=cv2.LMEDS)
        return cv2.warpAffine(img, m, (112, 112), borderValue=0.0)

    def embed(self, img: np.ndarray, faces: list[DetectedFace]) -> None:
        if not faces:
            return
        crops = [self.align(img, f.kps) for f in faces]
        blob = cv2.dnn.blobFromImages(crops, 1.0 / 127.5, (112, 112), (127.5, 127.5, 127.5), swapRB=True)
        feats = self.session.run(None, {self.input_name: blob})[0]
        feats = feats / np.linalg.norm(feats, axis=1, keepdims=True)
        for f, e in zip(faces, feats, strict=True):
            f.emb = e.astype(np.float32)


class FaceAnalyzer:
    def __init__(self):
        self.det = SCRFD()
        self.rec = ArcFace()
        self._lock = threading.Lock()

    def detect(
        self, img_bgr: np.ndarray, min_score: float = 0.6, min_size_px: int = 24
    ) -> list[DetectedFace]:
        with self._lock:
            return [
                f
                for f in self.det.detect(img_bgr, thresh=min_score)
                if min(f.bbox[2] - f.bbox[0], f.bbox[3] - f.bbox[1]) >= min_size_px
            ]

    def embed(self, img_bgr: np.ndarray, faces: list[DetectedFace]) -> None:
        with self._lock:
            self.rec.embed(img_bgr, faces)

    def analyze(
        self, img_bgr: np.ndarray, min_score: float = 0.6, min_size_px: int = 24
    ) -> list[DetectedFace]:
        with self._lock:
            faces = [
                f
                for f in self.det.detect(img_bgr, thresh=min_score)
                if min(f.bbox[2] - f.bbox[0], f.bbox[3] - f.bbox[1]) >= min_size_px
            ]
            self.rec.embed(img_bgr, faces)
        return faces


@lru_cache
def get_analyzer() -> FaceAnalyzer:
    return FaceAnalyzer()
