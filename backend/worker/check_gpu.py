"""`python -m worker.check_gpu` — verifies torch/onnxruntime CUDA, downloads and warms up all models."""

import time

import numpy as np


def main() -> None:
    import torch

    print(f"torch {torch.__version__} cuda={torch.cuda.is_available()}", end="")
    print(f" ({torch.cuda.get_device_name(0)})" if torch.cuda.is_available() else "")

    from worker.vision.runtime import ort_providers

    print("onnxruntime providers:", ort_providers())

    from worker import ffmpeg_tools as ff

    print("ffmpeg:", ff.binary("ffmpeg"), "| nvenc:", ff.has_nvenc())

    t = time.time()
    from worker.vision.faces import get_analyzer

    faces = get_analyzer().analyze(np.zeros((480, 640, 3), np.uint8))
    print(f"faces model ok ({len(faces)} faces on blank) in {time.time() - t:.1f}s")

    t = time.time()
    from PIL import Image

    from worker.vision.clip import get_clip

    r = get_clip().analyze([Image.new("RGB", (512, 512), (40, 20, 60))])[0]
    print(f"clip+aesthetic ok (aesthetic_raw={r['aesthetic_raw']:.2f}) in {time.time() - t:.1f}s")


if __name__ == "__main__":
    main()
