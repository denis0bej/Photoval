"""Shared ML runtime helpers: device selection, ONNX sessions, model downloads.
Rule (AGENTS.md §10): models are loaded once per process, lazily."""

import logging
import shutil
import urllib.request
import zipfile
from functools import lru_cache
from pathlib import Path

from app.config import get_settings

log = logging.getLogger(__name__)


def disable_windows_power_throttling() -> None:
    """Windows 11 may put long-running background processes (no window, e.g. our API and worker started
    from a terminal) into EcoQoS: parked on efficiency cores at low clock, which made CPU face inference
    ~10x slower. Opt this process out. No-op on other OSes or if the call fails."""
    import sys

    if sys.platform != "win32":
        return
    try:
        import ctypes
        from ctypes import wintypes

        class _Throttling(ctypes.Structure):
            _fields_ = [
                ("Version", wintypes.ULONG),
                ("ControlMask", wintypes.ULONG),
                ("StateMask", wintypes.ULONG),
            ]

        k = ctypes.WinDLL("kernel32", use_last_error=True)
        k.GetCurrentProcess.restype = wintypes.HANDLE
        k.SetProcessInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
        k.SetProcessInformation.restype = wintypes.BOOL
        state = _Throttling(1, 0x1, 0x0)  # EXECUTION_SPEED throttling: never
        if not k.SetProcessInformation(k.GetCurrentProcess(), 4, ctypes.byref(state), ctypes.sizeof(state)):
            log.warning("could not disable EcoQoS (error %s)", ctypes.get_last_error())
    except Exception:  # noqa: BLE001
        log.warning("could not disable EcoQoS", exc_info=True)


@lru_cache
def torch_device() -> str:
    import torch

    want = get_settings().device
    return "cuda" if want == "cuda" and torch.cuda.is_available() else "cpu"


@lru_cache
def ort_providers() -> list[str]:
    if get_settings().onnx_device == "cuda":
        try:
            import torch  # noqa: F401  — loads CUDA/cuDNN DLLs before onnxruntime (Windows)
        except ImportError:
            pass
    import onnxruntime as ort

    if hasattr(ort, "preload_dlls") and get_settings().onnx_device == "cuda":
        try:
            ort.preload_dlls()
        except Exception:  # noqa: BLE001
            log.warning("onnxruntime.preload_dlls failed; continuing")
    available = ort.get_available_providers()
    if get_settings().onnx_device == "cuda" and "CUDAExecutionProvider" in available:
        return ["CUDAExecutionProvider", "CPUExecutionProvider"]
    return ["CPUExecutionProvider"]


def onnx_session(path: Path):
    import onnxruntime as ort

    opts = ort.SessionOptions()
    opts.log_severity_level = 3
    return ort.InferenceSession(str(path), sess_options=opts, providers=ort_providers())


def download(url: str, dest: Path) -> Path:
    if dest.exists():
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    log.info("downloading %s", url)
    with urllib.request.urlopen(url) as r, open(tmp, "wb") as f:
        shutil.copyfileobj(r, f, length=1 << 20)
    tmp.rename(dest)
    return dest


BUFFALO_URL = "https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip"


def buffalo_model(name: str) -> Path:
    """InsightFace buffalo_l ONNX files (det_10g.onnx = SCRFD, w600k_r50.onnx = ArcFace).
    Note: research / non-commercial license — fine for a hackathon demo."""
    d = get_settings().models_dir / "buffalo_l"
    target = d / name
    if not target.exists():
        z = download(BUFFALO_URL, get_settings().models_dir / "buffalo_l.zip")
        with zipfile.ZipFile(z) as zf:
            for member in zf.namelist():
                base = Path(member).name
                if base.endswith(".onnx"):
                    d.mkdir(parents=True, exist_ok=True)
                    with zf.open(member) as src, open(d / base, "wb") as out:
                        shutil.copyfileobj(src, out)
    return target
